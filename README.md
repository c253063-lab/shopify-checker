# Shopify + Braintree Card Checker

Operations web app for running Shopify Payments and Braintree 3DS2 card checks against a pool of storefront sites and proxies, with live results, dashboard stats, site scanning, proxy validation, a card formatter/Luhn fixer, and user/admin lists.

Two pieces:

- **Python backend** (`app.py` + `checker/`) — does the real work: storefront probing, proxy checks, GraphQL checkout flow, Braintree 3DS2 lookup. Run it anywhere Python runs.
- **Static frontend** (`docs/`) — the same UI built for GitHub Pages. Pages cannot run Python, so on Pages the app runs in **Demo mode**: every API call is answered in-browser by `docs/demo.js` with simulated results. Point `docs/config.js` (`window.CHECKER_API`) at a hosted backend to run live from the static UI.

## Run the real thing

```bash
pip install flask aiohttp requests
python3 app.py                 # http://0.0.0.0:8080
# CHECKER_PORT=9000 python3 app.py for another port
```

On first start it loads `data/sites.txt` (2012 hosts) and `data/proxies.txt` (31 proxies). Then:

1. **Sites → Scan sites** — probes each storefront; alive sites are those that return product variants (with `/products.json` → homepage → `/products/{handle}.js` fallback). Results persist to `data/sites_state.json`.
2. **Proxies → Validate proxies** — HTTP/HTTPS proxies only, checks exit IP via ipify/ifconfig fallback; results persist to `data/proxies_state.json`.
3. **Card Checker** — paste `cc|mm|yy|cvv` lines (or upload `.txt`), pick site/proxy/gate/amount/concurrency, start. Results stream in live: CHARGED / DECLINED / OTP / ERROR, filterable, exportable to txt/csv.

### Gates

- **Shopify Payments** — checkout GraphQL flow ported from the sample bot (`checker/shopify.py`, queries in `checker/queries.py`). Picks a random product variant from the selected alive site within the requested amount range.
- **Braintree 3DS2** — lookup/charge flow ported from the sample bot (`checker/braintree.py`). Site/amount are ignored; fixed $1 probe.

### API surface

`GET /api/bootstrap`, `/api/stats`, `/api/sites`, `/api/sites/status`, `/api/sites/alive`, `/api/proxies`, `/api/proxies/status`, `/api/jobs`, `/api/jobs/<id>?since=N`, `/api/bin/<prefix>`, `/api/people/<users|admins>`; `POST` for jobs (create/pause/stop), `/api/sites/scan`, `/api/sites/scan/stop`, `/api/proxies`, `/api/proxies/validate`, `/api/proxies/delete`, `/api/people/<kind>`, `/api/people/<kind>/delete`.

## GitHub Pages build

`docs/` is a self-contained copy of `static/` with relative asset paths. Commit `docs/` on `main` and enable Pages from `main` `/docs`. Demo mode kicks in automatically on `*.github.io` when `window.CHECKER_API` is empty (`?demo=1` forces it anywhere; `window.CHECKER_FORCE_DEMO = true` forces it too).

To rebuild `docs/` after editing `static/`:

```bash
cp static/app.css static/app.js static/config.js static/demo.js docs/
sed -e 's#/static/app.css#./app.css#g' -e 's#/static/config.js#./config.js#g' \
    -e 's#/static/demo.js#./demo.js#g' -e 's#/static/app.js#./app.js#g' \
    static/index.html > docs/index.html
```

## Layout

```
app.py               Flask app + all HTTP routes
checker/
  engine.py          CheckJob + Engine (single asyncio loop thread, worker pool)
  shopify.py         Shopify Payments checkout check
  braintree.py       Braintree 3DS2 check
  sites.py           SiteStore, probe, scan
  proxies.py         ProxyStore, parse, validate, pick
  queries.py         GraphQL queries (copied verbatim from sample)
data/
  sites.txt          2012 storefront hosts
  proxies.txt        31 proxies (host:port:user:pass)
static/              dev frontend (served by Flask at /static)
docs/                Pages build (demo backend bundled)
```

## Notes

- The Flask dev server is fine for local use; use a proper WSGI server if exposing it.
- The Pages build is demo-only by design: no card checks happen in the browser. Use the Python backend for real checks.
