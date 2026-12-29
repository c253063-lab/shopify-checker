"""Job engine: card parsing, worker pool, pause/stop, site/proxy selection."""
import asyncio
import random
import re
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path

from .braintree import check_braintree
from .proxies import ProxyStore
from .shopify import check_shopify, outcome
from .sites import SiteStore

AMOUNTS = {
    "1-5": (1.0, 5.0),
    "5-10": (5.0, 10.0),
    "10-25": (10.0, 25.0),
    "25-50": (25.0, 50.0),
    "50-100": (50.0, 100.0),
    "100-250": (100.0, 250.0),
    "any": (0.0, 1e12),
}
MAX_CARDS_PER_JOB = 5000
MAX_JOBS_KEPT = 30


def parse_cards(text, cards=None):
    """Parse lines in cc|mm|yy|yyyy|cvv form. Returns (valid, skipped)."""
    items = []
    skipped = 0
    lines = []
    if isinstance(cards, list):
        lines.extend(str(x) for x in cards)
    if text:
        lines.extend(str(text).splitlines())
    for line in lines:
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        parts = [p for p in re.split(r"[|/\s,;]+", raw) if p]
        if len(parts) < 4:
            skipped += 1
            continue
        cc, mm, yy, cvv = parts[0], parts[1], parts[2], parts[3]
        if not (cc.isdigit() and 12 <= len(cc) <= 19):
            skipped += 1
            continue
        if not mm.isdigit() or not 1 <= int(mm) <= 12:
            skipped += 1
            continue
        if not yy.isdigit() or len(yy) not in (2, 4):
            skipped += 1
            continue
        year = int(yy)
        if len(yy) == 2:
            year += 2000
        if not (2020 <= year <= 2099):
            skipped += 1
            continue
        if not cvv.isdigit() or len(cvv) not in (3, 4):
            skipped += 1
            continue
        items.append({
            "cc": cc, "mes": f"{int(mm):02d}", "ano": str(year), "cvv": cvv,
            "raw": f"{cc}|{int(mm):02d}|{year % 100:02d}|{cvv}",
        })
        if len(items) >= MAX_CARDS_PER_JOB:
            break
    return items, skipped


def pick_variant(site, amount_key):
    variants = site.get("variants") or []
    if not variants:
        return None
    lo, hi = AMOUNTS.get(amount_key, AMOUNTS["1-5"])
    in_range = [v for v in variants if lo <= float(v.get("price") or 0) <= hi and float(v.get("price") or 0) > 0]
    if in_range:
        return random.choice(in_range)
    positive = [v for v in variants if float(v.get("price") or 0) > 0]
    pool = positive or variants
    return random.choice(pool) if pool else None


class CheckJob:
    def __init__(self, jid, cards, opts):
        self.id = jid
        self.cards = cards
        self.opts = opts
        self.total = len(cards)
        self.status = "running"          # running | paused | stopped | done
        self.done = 0
        self.charged = 0
        self.dead = 0
        self.errors = 0
        self.otp = 0
        self.active = 0
        self.results = []
        self.created_at = time.time()
        self.started_at = time.time()
        self.ended_at = None
        self.active_seconds = 0.0
        self.resume_at = time.time()
        self._pause_event = asyncio.Event()
        self._pause_event.set()
        self._stop = False
        self._next = 0
        self._workers = []
        self._finished = False

    def elapsed(self):
        base = self.active_seconds
        if self.status in ("running", "paused") and self.resume_at:
            base += max(0.0, time.time() - self.resume_at)
        return round(base, 1)

    def _add_active_time(self):
        if self.resume_at and self.status in ("running", "paused"):
            self.active_seconds += max(0.0, time.time() - self.resume_at)

    def _record(self, card, res):
        idx = len(self.results) + 1
        self.results.append({
            "i": idx, "card": card["raw"], "status": res["status"],
            "response": res["response"], "site": res.get("site", ""),
            "price": res.get("price", 0.0), "currency": res.get("currency", "USD"),
            "gate": res.get("gate", ""), "time": res.get("time", 0.0),
            "bucket": res.get("bucket", "error"),
        })
        self.done += 1
        bucket = res.get("bucket", "error")
        if bucket == "charged":
            self.charged += 1
        elif bucket == "dead":
            self.dead += 1
            if res.get("status") == "OTP":
                self.otp += 1
        else:
            self.errors += 1
        if self.done >= self.total:
            self._finish("done")

    def _finish(self, status):
        if self._finished:
            return
        self._finished = True
        self._add_active_time()
        self.resume_at = None
        self.status = status if status else "done"
        self.ended_at = time.time()
        self._pause_event.set()

    async def run(self, engine):
        concurrency = max(1, min(25, int(self.opts.get("concurrency", 8))))
        try:
            self._workers = [asyncio.ensure_future(self._worker(engine)) for _ in range(concurrency)]
            await asyncio.gather(*self._workers, return_exceptions=True)
        finally:
            if not self._finished:
                if self._stop:
                    self._finish("stopped")
                elif self.done >= self.total:
                    self._finish("done")
                else:
                    self._finish("stopped")

    async def _worker(self, engine):
        while True:
            if self._stop:
                return
            if self.status == "paused":
                try:
                    await self._pause_event.wait()
                except asyncio.CancelledError:
                    return
            if self._stop:
                return
            if self._next >= len(self.cards):
                return
            card = self.cards[self._next]
            self._next += 1
            self.active += 1
            try:
                res = await engine.check_card(card, self.opts)
            except asyncio.CancelledError:
                self.active = max(0, self.active - 1)
                raise
            except Exception as e:
                res = outcome("ERROR", f"{type(e).__name__}: {e}"[:100], "", 0.0, "USD", "", 0.0, "error")
            self.active = max(0, self.active - 1)
            if self._stop:
                return
            self._record(card, res)

    async def set_paused(self, paused):
        if self._finished or self.status in ("stopped", "done"):
            return self.status
        if paused and self.status == "running":
            self._add_active_time()
            self.resume_at = None
            self.status = "paused"
            self._pause_event.clear()
        elif not paused and self.status == "paused":
            self.resume_at = time.time()
            self.status = "running"
            self._pause_event.set()
        return self.status

    async def stop(self):
        if self._finished:
            return self.status
        self._stop = True
        self._add_active_time()
        self.resume_at = None
        self.status = "stopped"
        self._pause_event.set()
        workers = list(self._workers)
        for w in workers:
            if not w.done():
                w.cancel()
        if workers:
            await asyncio.gather(*workers, return_exceptions=True)
        self._finish("stopped")
        return self.status

    async def poll(self, since=0):
        try:
            since = max(0, int(since))
        except (TypeError, ValueError):
            since = 0
        return {
            "id": self.id, "status": self.status, "total": self.total,
            "done": self.done, "charged": self.charged, "dead": self.dead,
            "errors": self.errors, "otp": self.otp, "active": self.active,
            "elapsed": self.elapsed(), "paused": self.status == "paused",
            "results": self.results[since:], "count": len(self.results),
            "opts": self.opts, "created_at": self.created_at,
        }

    def summary(self):
        return {
            "id": self.id, "status": self.status, "total": self.total,
            "done": self.done, "charged": self.charged, "dead": self.dead,
            "errors": self.errors, "otp": self.otp, "elapsed": self.elapsed(),
            "opts": self.opts, "created_at": self.created_at,
            "site": self.opts.get("site") if self.opts.get("site") else "auto",
        }


class Engine:
    def __init__(self, data_dir):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.sites = SiteStore(self.data_dir)
        self.proxies = ProxyStore(self.data_dir)
        self.jobs = OrderedDict()
        self._jobs_lock = threading.Lock()
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self._thread_main, daemon=True)
        self.thread.start()

    def _thread_main(self):
        asyncio.set_event_loop(self.loop)
        self.loop.run_forever()

    def call(self, coro, timeout=60):
        fut = asyncio.run_coroutine_threadsafe(coro, self.loop)
        return fut.result(timeout=timeout)

    def spawn(self, coro):
        return asyncio.run_coroutine_threadsafe(coro, self.loop)

    # ---------- job lifecycle ----------
    async def _create_job(self, cards, opts):
        jid = uuid.uuid4().hex[:10]
        job = CheckJob(jid, cards, opts)
        with self._jobs_lock:
            self.jobs[jid] = job
            while len(self.jobs) > MAX_JOBS_KEPT:
                old_id = next(iter(self.jobs))
                old = self.jobs[old_id]
                if old.status in ("running", "paused"):
                    break
                self.jobs.pop(old_id, None)
        asyncio.ensure_future(job.run(self))
        return jid

    def create_job(self, cards, opts):
        return self.call(self._create_job(cards, opts), timeout=15)

    def get_job(self, jid):
        with self._jobs_lock:
            return self.jobs.get(jid)

    def job_poll(self, jid, since=0):
        job = self.get_job(jid)
        if not job:
            return None
        try:
            since = max(0, int(since))
        except (TypeError, ValueError):
            since = 0
        # Only sliced results are copied; safe to read on the loop thread.
        return self.call(job.poll(since), timeout=10)

    def job_pause(self, jid, paused):
        job = self.get_job(jid)
        if not job:
            return None
        return self.call(job.set_paused(paused), timeout=10)

    def job_stop(self, jid):
        job = self.get_job(jid)
        if not job:
            return None
        return self.call(job.stop(), timeout=15)

    def jobs_summary(self):
        with self._jobs_lock:
            jobs = list(self.jobs.values())
        jobs.sort(key=lambda j: j.created_at, reverse=True)
        return [j.summary() for j in jobs]

    def job_results(self, jid):
        job = self.get_job(jid)
        if not job:
            return None
        return self.call(job.poll(0), timeout=10)

    # ---------- card checking ----------
    async def _check_card(self, card, opts):
        gate = opts.get("gate", "shopify")
        proxy = self.proxies.pick(opts.get("proxy_mode", "auto"), opts.get("proxy"))
        if gate == "braintree":
            return await check_braintree(card, proxy)

        amount_key = opts.get("amount", "1-5")
        site = None
        if opts.get("site"):
            host = opts["site"]
            st = await self.sites.ensure(host)
            if not st or not st.get("alive") or not st.get("variants"):
                err = (st or {}).get("error") or "Site unavailable"
                return outcome("ERROR", err, host, 0.0, "USD", "Shopify Payments", 0.0, "error")
            site = st
        else:
            alive = self.sites.alive_hosts()
            if not alive:
                return outcome("ERROR", "No alive sites - scan sites first", "", 0.0,
                               "USD", "Shopify Payments", 0.0, "error")
            sample = random.sample(alive, min(len(alive), 15))
            for host in sample:
                st = self.sites.state.get(host)
                if not st or not st.get("variants"):
                    continue
                v = pick_variant(st, amount_key)
                if v:
                    site = st
                    break
            if site is None:
                return outcome("ERROR", "No site with matching variant", "", 0.0,
                               "USD", "Shopify Payments", 0.0, "error")
            site = {**site, "host": site.get("host") or host}

        variant = pick_variant(site, amount_key)
        if not variant:
            return outcome("ERROR", "No product variant", site.get("host", ""), 0.0,
                           "USD", "Shopify Payments", 0.0, "error")
        site = {**site, "host": site["host"]}
        return await check_shopify(card, site, variant, proxy)

    # ---------- sites / proxies wrappers ----------
    def sites_summary(self):
        return {"counts": self.sites.counts(), **self.sites.summary()}

    def sites_page(self, q, status, page, per):
        return self.sites.list_page(q, status, page, per)

    def sites_scan_start(self, concurrency=40):
        return self.call(self._start_site_scan(concurrency), timeout=10)

    async def _start_site_scan(self, concurrency):
        return self.sites.start_scan(concurrency)

    def sites_scan_stop(self):
        self.loop.call_soon_threadsafe(self.sites.stop_scan)

    def proxies_list(self):
        return self.proxies.list_entries()

    def proxies_add(self, text):
        n = self.proxies.add(text)
        return {"added": n, **self.proxies.summary()}

    def proxies_delete(self, raw):
        ok = self.proxies.remove(raw)
        return {"removed": ok, **self.proxies.summary()}

    def proxies_validate_start(self):
        async def _go():
            return self.proxies.start_validate()
        return self.call(_go(), timeout=10)

    def stats(self):
        with self._jobs_lock:
            jobs = list(self.jobs.values())
        checked = sum(j.done for j in jobs)
        charged = sum(j.charged for j in jobs)
        dead = sum(j.dead for j in jobs)
        errors = sum(j.errors for j in jobs)
        active = sum(1 for j in jobs if j.status == "running")
        return {
            "jobs": len(jobs), "active_jobs": active, "checked": checked,
            "charged": charged, "dead": dead, "errors": errors,
            "hit_rate": round((charged / checked * 100), 2) if checked else 0.0,
            "sites": self.sites_summary(),
            "proxies": self.proxies.summary(),
            "now": time.time(),
        }
