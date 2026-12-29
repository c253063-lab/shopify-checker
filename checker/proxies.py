"""Proxy pool: parse, persist, validate, and hand out proxy URLs.

Accepted line formats:
    host:port
    host:port:user:pass
    http://user:pass@host:port
    https://host:port
"""
import asyncio
import json
import os
import random
import time
from pathlib import Path
from urllib.parse import urlparse

import aiohttp


def parse_proxy(line):
    line = (line or "").strip()
    if not line or line.startswith("#"):
        return None
    if "://" in line:
        url = line
    elif line.count(":") == 3:
        host, port, user, pw = line.split(":", 3)
        url = f"http://{user}:{pw}@{host}:{port}"
    elif line.count(":") == 1:
        host, port = line.split(":", 1)
        url = f"http://{host}:{port}"
    else:
        return None
    try:
        u = urlparse(url)
        if not u.hostname or not u.port:
            return None
        label = f"{u.hostname}:{u.port}"
        if u.username:
            label += f" ({u.username})"
        return {"raw": line, "url": url, "label": label, "host": u.hostname, "port": u.port}
    except Exception:
        return None


async def _probe_proxy(session, url, timeout=12):
    t0 = time.time()
    last = ""
    for target in ("https://api.ipify.org?format=json", "https://ifconfig.me/ip"):
        try:
            async with session.get(target, proxy=url, ssl=False,
                                   timeout=aiohttp.ClientTimeout(total=timeout)) as r:
                if r.status != 200:
                    last = f"HTTP {r.status}"
                    continue
                txt = (await r.text()).strip()
                if not txt:
                    continue
                ip = txt
                if txt.startswith("{"):
                    try:
                        ip = json.loads(txt).get("ip") or txt
                    except Exception:
                        ip = txt
                ip = ip.strip()[:64]
                if ip:
                    return True, ip, round((time.time() - t0) * 1000), ""
        except asyncio.TimeoutError:
            last = "timeout"
        except Exception as e:
            last = f"{type(e).__name__}: {e}"[:100]
    return False, "", round((time.time() - t0) * 1000), last or "unreachable"


class ProxyStore:
    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.path = self.data_dir / "proxies.txt"
        self.state_path = self.data_dir / "proxies_state.json"
        self.raw = []
        self.state = {}
        self.validating = False
        self.progress = {"running": False, "done": 0, "total": 0, "working": 0, "started_at": 0}
        self._stop = False
        self._load()

    def _load(self):
        if self.path.exists():
            seen = set()
            for line in self.path.read_text(errors="ignore").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and line not in seen:
                    seen.add(line)
                    self.raw.append(line)
        if self.state_path.exists():
            try:
                data = json.loads(self.state_path.read_text())
                if isinstance(data, dict):
                    self.state = data
            except Exception:
                self.state = {}

    def save(self):
        try:
            self.path.write_text("\n".join(self.raw) + ("\n" if self.raw else ""))
            tmp = self.state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.state, separators=(",", ":")))
            os.replace(tmp, self.state_path)
        except Exception:
            pass

    # ---------- pool ops ----------
    def add(self, text):
        added = 0
        for line in (text or "").splitlines():
            line = line.strip()
            if not line or line in self.raw or not parse_proxy(line):
                continue
            self.raw.append(line)
            added += 1
        if added:
            self.save()
        return added

    def remove(self, raw):
        if raw in self.raw:
            self.raw.remove(raw)
            self.state.pop(raw, None)
            self.save()
            return True
        return False

    def working_raw(self):
        return [r for r in self.raw if self.state.get(r, {}).get("working")]

    def counts(self):
        working = sum(1 for r in self.raw if self.state.get(r, {}).get("working"))
        checked = sum(1 for r in self.raw if r in self.state)
        return {"total": len(self.raw), "working": working,
                "dead": checked - working, "unchecked": len(self.raw) - checked}

    def summary(self):
        return {**self.counts(), "validating": self.validating,
                "progress": dict(self.progress)}

    def list_entries(self):
        out = []
        for r in self.raw:
            p = parse_proxy(r)
            if not p:
                continue
            st = self.state.get(r, {})
            if not st:
                status = "unchecked"
            elif st.get("working"):
                status = "working"
            else:
                status = "dead"
            out.append({"raw": r, "label": p["label"], "host": p["host"], "port": p["port"],
                        "status": status, "exit_ip": st.get("exit_ip", ""),
                        "ms": st.get("ms", 0), "checked_at": st.get("checked_at", 0),
                        "error": st.get("error", "")})
        return out

    def pick(self, mode="auto", raw=None):
        """Return a proxy URL or None (direct). Never raises."""
        if mode == "fixed" and raw:
            p = parse_proxy(raw)
            return p["url"] if p else None
        working = self.working_raw()
        if working:
            p = parse_proxy(random.choice(working))
            return p["url"] if p else None
        return None

    # ---------- validation ----------
    def start_validate(self, concurrency=12):
        if self.validating:
            return False
        self.validating = True
        self._stop = False
        asyncio.ensure_future(self.validate_all(concurrency))
        return True

    async def validate_all(self, concurrency=12):
        raws = list(self.raw)
        self.progress = {"running": True, "done": 0, "total": len(raws),
                         "working": 0, "started_at": time.time()}
        queue = asyncio.Queue()
        for r in raws:
            queue.put_nowait(r)
        connector = aiohttp.TCPConnector(limit=concurrency)
        try:
            async with aiohttp.ClientSession(connector=connector) as session:
                async def worker():
                    while True:
                        try:
                            raw = queue.get_nowait()
                        except asyncio.QueueEmpty:
                            return
                        p = parse_proxy(raw)
                        if not p:
                            self.state[raw] = {"working": False, "error": "bad format",
                                               "checked_at": time.time()}
                        else:
                            ok, ip, ms, err = await _probe_proxy(session, p["url"])
                            self.state[raw] = {"working": ok, "exit_ip": ip, "ms": ms,
                                               "error": err, "checked_at": time.time()}
                            if ok:
                                self.progress["working"] += 1
                        self.progress["done"] += 1
                workers = [asyncio.ensure_future(worker()) for _ in range(max(1, concurrency))]
                await asyncio.gather(*workers, return_exceptions=True)
        finally:
            self.save()
            self.progress["running"] = False
            self.validating = False
