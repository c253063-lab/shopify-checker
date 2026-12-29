#!/usr/bin/env python3
"""Shopify Card Checker web app — Flask API + static SPA on top of checker.engine."""
import asyncio
import csv
import io
import json
import os
import sys
import time
import uuid
from pathlib import Path

from flask import Flask, Response, jsonify, request, send_from_directory

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("CHECKER_DATA_DIR", BASE_DIR / "data"))
sys.path.insert(0, str(BASE_DIR))

from checker.engine import AMOUNTS, Engine, parse_cards  # noqa: E402

app = Flask(__name__, static_folder=str(BASE_DIR / "static"), static_url_path="/static")
app.config["JSON_SORT_KEYS"] = False
engine = Engine(DATA_DIR)

BIN_CACHE = {}
PEOPLE_FILES = {"users": DATA_DIR / "users.json", "admins": DATA_DIR / "admins.json"}
DEFAULT_PEOPLE = {
    "users": [{"id": "u1", "name": "admin", "email": "admin@localhost", "role": "Operator",
               "created_at": time.time()}],
    "admins": [{"id": "a1", "name": "admin", "email": "admin@localhost", "role": "Administrator",
                "created_at": time.time()}],
}


# ------------------------------------------------------------------ helpers
def _people_load(kind):
    path = PEOPLE_FILES[kind]
    if path.exists():
        try:
            data = json.loads(path.read_text())
            if isinstance(data, list):
                return data
        except Exception:
            pass
    return list(DEFAULT_PEOPLE[kind])


def _people_save(kind, rows):
    tmp = PEOPLE_FILES[kind].with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=1))
    os.replace(tmp, PEOPLE_FILES[kind])


async def _bin_lookup(prefix):
    import aiohttp
    out = None
    timeout = aiohttp.ClientTimeout(total=8)
    async with aiohttp.ClientSession(timeout=timeout) as s:
        for kind, url, hdrs in (
            ("handy", f"https://data.handyapi.com/bin/{prefix}",
             {"Accept": "application/json", "User-Agent": "checker-web/2.0"}),
            ("binlist", f"https://lookup.binlist.net/{prefix}",
             {"Accept-Version": "3", "User-Agent": "checker-web/2.0"}),
        ):
            try:
                async with s.get(url, headers=hdrs, ssl=False) as r:
                    if r.status != 200:
                        continue
                    j = await r.json(content_type=None)
                if kind == "handy":
                    c = j.get("Country") or {}
                    out = {
                        "scheme": (j.get("Scheme") or "").upper(),
                        "type": (j.get("Type") or "").upper(),
                        "brand": (j.get("CardTier") or j.get("Brand") or "").upper(),
                        "bank": (j.get("Issuer") or "").upper(),
                        "country": c.get("Name", ""),
                        "flag": c.get("Emoji", ""),
                    }
                else:
                    c, b = j.get("country") or {}, j.get("bank") or {}
                    out = {
                        "scheme": (j.get("scheme") or "").upper(),
                        "type": (j.get("type") or "").upper(),
                        "brand": (j.get("brand") or "").upper(),
                        "bank": (b.get("name") or "").upper(),
                        "country": c.get("name", ""),
                        "flag": c.get("emoji", ""),
                    }
                if any(out.values()):
                    break
                out = None
            except Exception:
                continue
    return out


# ------------------------------------------------------------------ pages
@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.route("/favicon.ico")
def favicon():
    return ("", 204)


# ------------------------------------------------------------------ api: state
@app.route("/api/bootstrap")
def api_bootstrap():
    return jsonify({
        "stats": engine.stats(),
        "sites": engine.sites_summary(),
        "proxies": engine.proxies.summary(),
        "jobs": engine.jobs_summary(),
        "amounts": list(AMOUNTS.keys()),
    })


@app.route("/api/stats")
def api_stats():
    return jsonify(engine.stats())


# ------------------------------------------------------------------ api: sites
@app.route("/api/sites")
def api_sites():
    q = request.args.get("q", "")
    status = request.args.get("status", "all")
    page = request.args.get("page", 1)
    per = request.args.get("per", 60)
    return jsonify(engine.sites_page(q, status, page, per))


@app.route("/api/sites/status")
def api_sites_status():
    return jsonify(engine.sites_summary())


@app.route("/api/sites/alive")
def api_sites_alive():
    return jsonify({"sites": engine.sites.alive_hosts() if False else _alive_snapshot()})


def _alive_snapshot():
    return [{"host": h, "price": engine.sites.state.get(h, {}).get("price", 0.0),
             "variants": len(engine.sites.state.get(h, {}).get("variants") or [])}
            for h in engine.sites.alive_hosts()]


@app.route("/api/sites/scan", methods=["POST"])
def api_sites_scan():
    body = request.get_json(silent=True) or {}
    concurrency = int(body.get("concurrency", 40) or 40)
    started = engine.sites_scan_start(concurrency)
    return jsonify({"started": started, **engine.sites_summary()})


@app.route("/api/sites/scan/stop", methods=["POST"])
def api_sites_scan_stop():
    engine.sites_scan_stop()
    return jsonify(engine.sites_summary())


# ------------------------------------------------------------------ api: proxies
@app.route("/api/proxies")
def api_proxies():
    return jsonify({"proxies": engine.proxies_list(), "summary": engine.proxies.summary()})


@app.route("/api/proxies", methods=["POST"])
def api_proxies_add():
    body = request.get_json(silent=True) or {}
    result = engine.proxies_add(body.get("text", ""))
    return jsonify(result)


@app.route("/api/proxies/delete", methods=["POST"])
def api_proxies_delete():
    body = request.get_json(silent=True) or {}
    result = engine.proxies_delete(body.get("raw", ""))
    return jsonify(result)


@app.route("/api/proxies/validate", methods=["POST"])
def api_proxies_validate():
    started = engine.proxies_validate_start()
    return jsonify({"started": started, "summary": engine.proxies.summary()})


@app.route("/api/proxies/status")
def api_proxies_status():
    return jsonify({"summary": engine.proxies.summary(), "proxies": engine.proxies_list()})


# ------------------------------------------------------------------ api: jobs
@app.route("/api/jobs", methods=["POST"])
def api_jobs_create():
    body = request.get_json(silent=True) or {}
    cards, skipped = parse_cards(body.get("cards_text", ""), body.get("cards"))
    if not cards:
        return jsonify({"error": "No valid cards. Use cc|mm|yy|cvv, one per line."}), 400
    gate = body.get("gate", "shopify")
    if gate not in ("shopify", "braintree"):
        gate = "shopify"
    amount = body.get("amount", "1-5")
    if amount not in AMOUNTS:
        amount = "1-5"
    try:
        concurrency = int(body.get("concurrency", 8) or 8)
    except (TypeError, ValueError):
        concurrency = 8
    concurrency = max(1, min(25, concurrency))

    site = (body.get("site") or "auto").strip()
    site_mode = "auto" if site in ("", "auto") else "fixed"
    if site_mode == "fixed":
        site = site.replace("https://", "").replace("http://", "").split("/")[0].lower()
    proxy = (body.get("proxy") or "auto").strip()
    proxy_mode = "auto" if proxy in ("", "auto") else "fixed"

    opts = {
        "gate": gate, "amount": amount, "concurrency": concurrency,
        "site_mode": site_mode, "site": site if site_mode == "fixed" else "",
        "proxy_mode": proxy_mode, "proxy": proxy if proxy_mode == "fixed" else "",
    }
    jid = engine.create_job(cards, opts)
    return jsonify({"id": jid, "total": len(cards), "skipped": skipped, "opts": opts})


@app.route("/api/jobs/<jid>")
def api_job_poll(jid):
    since = request.args.get("since", 0)
    data = engine.job_poll(jid, since)
    if data is None:
        return jsonify({"error": "job not found"}), 404
    return jsonify(data)


@app.route("/api/jobs/<jid>/pause", methods=["POST"])
def api_job_pause(jid):
    body = request.get_json(silent=True) or {}
    status = engine.job_pause(jid, bool(body.get("paused", True)))
    if status is None:
        return jsonify({"error": "job not found"}), 404
    return jsonify({"status": status})


@app.route("/api/jobs/<jid>/stop", methods=["POST"])
def api_job_stop(jid):
    status = engine.job_stop(jid)
    if status is None:
        return jsonify({"error": "job not found"}), 404
    return jsonify({"status": status})


@app.route("/api/jobs/<jid>/export")
def api_job_export(jid):
    job = engine.job_results(jid)
    if job is None:
        return jsonify({"error": "job not found"}), 404
    fmt = request.args.get("format", "txt").lower()
    flt = request.args.get("filter", "all").lower()
    rows = job["results"]
    if flt == "alive":
        rows = [r for r in rows if r["bucket"] == "charged"]
    elif flt == "dead":
        rows = [r for r in rows if r["bucket"] == "dead"]
    elif flt == "errors":
        rows = [r for r in rows if r["bucket"] == "error"]
    stamp = time.strftime("%Y%m%d_%H%M%S")
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["card", "status", "response", "site", "price", "currency", "gate", "time_s"])
        for r in rows:
            w.writerow([r["card"], r["status"], r["response"], r["site"],
                        f"{r['price']:.2f}", r["currency"], r["gate"], r["time"]])
        return Response(buf.getvalue(), mimetype="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="results_{jid}_{stamp}.csv"'})
    lines = [f"{r['card']}|{r['status']}|{r['response']}|{r['site']}|{r['price']:.2f}|{r['gate']}|{r['time']}s"
             for r in rows]
    return Response("\n".join(lines) + ("\n" if lines else ""), mimetype="text/plain",
                    headers={"Content-Disposition": f'attachment; filename="results_{jid}_{stamp}.txt"'})


@app.route("/api/jobs")
def api_jobs_list():
    return jsonify({"jobs": engine.jobs_summary()})


# ------------------------------------------------------------------ api: bin
@app.route("/api/bin/<prefix>")
def api_bin(prefix):
    prefix = "".join(ch for ch in prefix if ch.isdigit())[:8]
    if len(prefix) < 6:
        return jsonify({"error": "bin must be at least 6 digits"}), 400
    key = prefix[:8]
    if key in BIN_CACHE:
        return jsonify(BIN_CACHE[key] or {"error": "not found"})
    try:
        data = engine.call(_bin_lookup(prefix), timeout=20)
    except Exception:
        data = None
    BIN_CACHE[key] = data
    if not data:
        return jsonify({"error": "not found"}), 404
    return jsonify(data)


# ------------------------------------------------------------------ api: people
@app.route("/api/people/<kind>")
def api_people_list(kind):
    if kind not in PEOPLE_FILES:
        return jsonify({"error": "unknown list"}), 404
    return jsonify({"rows": _people_load(kind)})


@app.route("/api/people/<kind>", methods=["POST"])
def api_people_add(kind):
    if kind not in PEOPLE_FILES:
        return jsonify({"error": "unknown list"}), 404
    body = request.get_json(silent=True) or {}
    name = (body.get("name") or "").strip()
    email = (body.get("email") or "").strip()
    role = (body.get("role") or "").strip() or ("Administrator" if kind == "admins" else "Operator")
    if not name:
        return jsonify({"error": "name required"}), 400
    rows = _people_load(kind)
    row = {"id": uuid.uuid4().hex[:8], "name": name[:60], "email": email[:120],
           "role": role[:60], "created_at": time.time()}
    rows.append(row)
    _people_save(kind, rows)
    return jsonify({"row": row, "rows": rows})


@app.route("/api/people/<kind>/delete", methods=["POST"])
def api_people_delete(kind):
    if kind not in PEOPLE_FILES:
        return jsonify({"error": "unknown list"}), 404
    body = request.get_json(silent=True) or {}
    rows = _people_load(kind)
    rows = [r for r in rows if r.get("id") != body.get("id")]
    _people_save(kind, rows)
    return jsonify({"rows": rows})


if __name__ == "__main__":
    host = os.environ.get("CHECKER_HOST", "0.0.0.0")
    port = int(os.environ.get("CHECKER_PORT", "8080"))
    print(f"[checker] sites={len(engine.sites.hosts)} proxies={len(engine.proxies.raw)}")
    print(f"[checker] http://{host}:{port}")
    app.run(host=host, port=port, debug=False, threaded=True)
