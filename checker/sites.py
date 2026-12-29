"""Site inventory: loads the URL list, probes storefronts for live products.

A site is "alive" when its storefront answers and exposes at least one
product variant (via /products.json or the product.js fallback), because the
checkout flow needs a variant id to build a cart.
"""
import asyncio
import json
import os
import random
import re
import time
from pathlib import Path

import aiohttp

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}
MAX_VARIANTS = 40


def extract_variants(payload, limit=MAX_VARIANTS):
    """Pull variant id + price pairs out of a products.json payload."""
    out = []
    products = (payload or {}).get("products") if isinstance(payload, dict) else None
    for p in products or []:
        ptitle = (p.get("title") or "").strip()
        for v in p.get("variants") or []:
            try:
                price = float(v.get("price") or 0)
            except (TypeError, ValueError):
                price = 0.0
            vid = v.get("id")
            if not vid:
                continue
            out.append({
                "id": str(vid),
                "price": round(price, 2),
                "title": f"{ptitle} / {v.get('title') or ''}".strip(" /"),
                "available": bool(v.get("available", True)),
            })
    if not out:
        return []
    # Available variants first, then cheapest first so amount-range picking is easy.
    out.sort(key=lambda v: (not v["available"], v["price"]))
    seen, dedup = set(), []
    for v in out:
        if v["id"] in seen:
            continue
        seen.add(v["id"])
        dedup.append(v)
        if len(dedup) >= limit:
            break
    return dedup


def _dead(host, error, ms, title=""):
    return {"host": host, "alive": False, "variants": [], "price": 0.0,
            "title": title, "error": error, "ms": ms, "checked_at": time.time()}


def _alive(host, variants, title, ms):
    prices = [v["price"] for v in variants if v["price"] > 0]
    return {"host": host, "alive": True, "variants": variants,
            "price": min(prices) if prices else 0.0, "title": title,
            "error": None, "ms": ms, "checked_at": time.time()}


def _title_from_html(html):
    m = re.search(r"<title[^>]*>(.*?)</title>", html or "", re.S | re.I)
    return re.sub(r"\s+", " ", m.group(1)).strip()[:120] if m else ""


async def probe_host(session, host, timeout=14):
    """Probe one myshopify host. Returns a state dict, never raises."""
    t0 = time.time()
    try:
        url = f"https://{host}/products.json?limit=25"
        async with session.get(url, headers=HEADERS, ssl=False,
                               timeout=aiohttp.ClientTimeout(total=timeout),
                               allow_redirects=True) as r:
            if r.status == 200:
                try:
                    data = await r.json(content_type=None)
                except Exception:
                    data = None
                variants = extract_variants(data)
                if variants:
                    return _alive(host, variants, variants[0]["title"], round((time.time() - t0) * 1000))
            elif r.status in (401, 423):
                return _dead(host, "storefront locked", round((time.time() - t0) * 1000))

        # Fallback: scrape product handles from the homepage and read product.js
        async with session.get(f"https://{host}/", headers=HEADERS, ssl=False,
                               timeout=aiohttp.ClientTimeout(total=timeout),
                               allow_redirects=True) as r:
            html = await r.text(errors="ignore")
            final = str(r.url)
            if "/password" in final:
                return _dead(host, "password protected", round((time.time() - t0) * 1000))
            if r.status >= 400:
                return _dead(host, f"HTTP {r.status}", round((time.time() - t0) * 1000))
            title = _title_from_html(html)
            handles = []
            for h in re.findall(r"/products/([A-Za-z0-9][A-Za-z0-9\-_]{1,90})", html):
                if h not in handles and h not in ("all",):
                    handles.append(h)
                if len(handles) >= 4:
                    break
            for h in handles:
                try:
                    async with session.get(f"https://{host}/products/{h}.js",
                                           headers={**HEADERS, "Accept": "application/json"},
                                           ssl=False, timeout=aiohttp.ClientTimeout(total=timeout)) as pr:
                        if pr.status != 200:
                            continue
                        pj = await pr.json(content_type=None)
                except Exception:
                    continue
                variants = []
                for v in pj.get("variants") or []:
                    try:
                        price = float(v.get("price") or 0) / 100.0
                    except (TypeError, ValueError):
                        price = 0.0
                    if v.get("id"):
                        variants.append({"id": str(v["id"]), "price": round(price, 2),
                                         "title": (pj.get("title") or "").strip(),
                                         "available": bool(v.get("available", True))})
                variants.sort(key=lambda v: (not v["available"], v["price"]))
                if variants:
                    return _alive(host, variants[:MAX_VARIANTS],
                                  (pj.get("title") or title or host)[:120],
                                  round((time.time() - t0) * 1000))
            ids = re.findall(r"gid://shopify/ProductVariant/(\d+)", html)
            if ids:
                variants = [{"id": ids[0], "price": 0.0, "title": title or host, "available": True}]
                return _alive(host, variants, title or host, round((time.time() - t0) * 1000))
            return _dead(host, "no products found", round((time.time() - t0) * 1000), title)
    except asyncio.TimeoutError:
        return _dead(host, "timeout", round((time.time() - t0) * 1000))
    except Exception as e:  # network/server variance, never fatal to a scan
        return _dead(host, f"{type(e).__name__}: {e}"[:120], round((time.time() - t0) * 1000))


class SiteStore:
    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.path = self.data_dir / "sites.txt"
        self.state_path = self.data_dir / "sites_state.json"
        self.hosts = []
        self.state = {}
        self.scanning = False
        self._scan_stop = False
        self.scan_progress = {"running": False, "done": 0, "total": 0, "alive": 0,
                              "dead": 0, "errors": 0, "current": "", "started_at": 0,
                              "stopped": False}
        self.last_scan_finished = 0
        self._load()

    def _load(self):
        if self.path.exists():
            for line in self.path.read_text(errors="ignore").splitlines():
                line = line.strip()
                if not line:
                    continue
                host = re.sub(r"^https?://", "", line).split("/")[0].split("?")[0].lower()
                if host and host not in self.hosts:
                    self.hosts.append(host)
        if self.state_path.exists():
            try:
                raw = json.loads(self.state_path.read_text())
                if isinstance(raw, dict):
                    self.state = {h: v for h, v in raw.items() if isinstance(v, dict)}
            except Exception:
                self.state = {}

    def save(self):
        try:
            tmp = self.state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.state, separators=(",", ":")))
            os.replace(tmp, self.state_path)
        except Exception:
            pass

    # ---------- lookups ----------
    def alive_hosts(self):
        return [h for h in self.hosts if self.state.get(h, {}).get("alive")]

    def counts(self):
        alive = dead = unknown = 0
        for h in self.hosts:
            st = self.state.get(h)
            if not st:
                unknown += 1
            elif st.get("alive"):
                alive += 1
            else:
                dead += 1
        return {"total": len(self.hosts), "alive": alive, "dead": dead, "unknown": unknown}

    def summary(self):
        return {
            "total": len(self.hosts),
            "alive": len(self.alive_hosts()),
            "scanned": sum(1 for h in self.hosts if h in self.state),
            "scanning": self.scanning,
            "progress": dict(self.scan_progress),
            "last_scan_finished": self.last_scan_finished,
        }

    def list_page(self, q="", status="all", page=1, per=60):
        q = (q or "").strip().lower()
        page = max(1, int(page or 1))
        per = min(200, max(1, int(per or 60)))
        rows = []
        for h in self.hosts:
            st = self.state.get(h)
            if st is None:
                st_state = "unknown"
            else:
                st_state = "alive" if st.get("alive") else "dead"
            if status != "all" and st_state != status:
                continue
            if q and q not in h:
                continue
            rows.append({
                "host": h,
                "status": st_state,
                "alive": bool(st and st.get("alive")),
                "price": st.get("price", 0.0) if st else 0.0,
                "variants": len(st.get("variants") or []) if st else 0,
                "title": (st.get("title") or "") if st else "",
                "error": (st.get("error") or "") if st else "",
                "ms": st.get("ms", 0) if st else 0,
                "checked_at": st.get("checked_at", 0) if st else 0,
            })
        total = len(rows)
        start = (page - 1) * per
        return {"total": total, "page": page, "per": per, "pages": max(1, (total + per - 1) // per),
                "rows": rows[start:start + per]}

    async def ensure(self, host):
        """Return state for a host, probing it on the fly if never scanned."""
        host = re.sub(r"^https?://", "", host.strip()).split("/")[0].lower()
        st = self.state.get(host)
        if st and st.get("alive") and st.get("variants"):
            return st
        connector = aiohttp.TCPConnector(ssl=False)
        async with aiohttp.ClientSession(connector=connector) as session:
            st = await probe_host(session, host)
        self.state[host] = st
        if host not in self.hosts:
            self.hosts.append(host)
        self.save()
        return st

    # ---------- full scan ----------
    def start_scan(self, concurrency=40):
        if self.scanning:
            return False
        self.scanning = True
        self._scan_stop = False
        asyncio.ensure_future(self.run_scan(max(4, min(64, int(concurrency or 40)))))
        return True

    def stop_scan(self):
        self._scan_stop = True

    async def run_scan(self, concurrency=40):
        hosts = list(self.hosts)
        self.scan_progress = {"running": True, "done": 0, "total": len(hosts),
                              "alive": 0, "dead": 0, "errors": 0, "current": "",
                              "started_at": time.time(), "stopped": False}
        connector = aiohttp.TCPConnector(limit=concurrency, ssl=False)
        timeout = aiohttp.ClientTimeout(total=20, connect=9)
        queue = asyncio.Queue()
        for h in hosts:
            queue.put_nowait(h)
        try:
            async with aiohttp.ClientSession(connector=connector, timeout=timeout) as session:
                async def worker():
                    while not self._scan_stop:
                        try:
                            host = queue.get_nowait()
                        except asyncio.QueueEmpty:
                            return
                        self.scan_progress["current"] = host
                        st = await probe_host(session, host)
                        self.state[host] = st
                        p = self.scan_progress
                        p["done"] += 1
                        if st["alive"]:
                            p["alive"] += 1
                        elif st.get("error") and st["error"] != "no products found":
                            p["errors"] += 1
                        else:
                            p["dead"] += 1
                        if p["done"] % 25 == 0:
                            self.save()
                workers = [asyncio.ensure_future(worker()) for _ in range(concurrency)]
                await asyncio.gather(*workers, return_exceptions=True)
        finally:
            self.save()
            self.scan_progress["running"] = False
            self.scan_progress["stopped"] = self._scan_stop
            self.scanning = False
            self.last_scan_finished = time.time()
