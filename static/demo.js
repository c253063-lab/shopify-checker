/* Client-side demo backend for the static GitHub Pages build.
   Mirrors the Flask API shape so the real UI runs unchanged. Results are
   simulated for preview only — the Python backend does live checks. */
(function () {
  'use strict';

  const apiBase = String(window.CHECKER_API || '').replace(/\/+$/, '');
  const isPages = /\.github\.io$/i.test(location.hostname);
  const force = /[?&]demo=1\b/.test(location.search) || window.CHECKER_FORCE_DEMO === true;
  const enabled = window.CHECKER_FORCE_DEMO === true ? true : (force || (isPages && !apiBase));
  if (!enabled) { window.CheckerDemo = { enabled: false }; return; }

  /* ---------- deterministic rng ---------- */
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  let rand = mulberry32(20261230);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const rint = (lo, hi) => Math.floor(rand() * (hi - lo + 1)) + lo;

  /* ---------- data ---------- */
  const HOSTS = {
    alive: ["ch-sponser-sport-food.myshopify.com", "champagne-gallery-gifts.myshopify.com", "chapterorganics.myshopify.com", "charliesjewels.myshopify.com", "cheap-boots.myshopify.com", "cheeky-rascals-uk.myshopify.com", "chemical-villa.myshopify.com", "chic-allie.myshopify.com", "childrens-art-factory.myshopify.com", "choco-palace-dates-sweets.myshopify.com", "christ-church-university-shop.myshopify.com", "chuao-chocolatier.myshopify.com", "cicelyswardrobe.myshopify.com", "circulon-gb.myshopify.com", "citystandarddata.myshopify.com", "clarity-aloft.myshopify.com", "classique-4.myshopify.com", "cleanbeauty-cl.myshopify.com", "cleclothingco.myshopify.com", "clionadh-cosmetics.myshopify.com", "cloth-kind.myshopify.com", "clothingstore003.myshopify.com", "clubrideapparel.myshopify.com", "coba-the-coffee-bar.myshopify.com", "cocomatsnmore.myshopify.com", "coffeekreis.myshopify.com", "coligny-creek-egg-co.myshopify.com", "collinstreet.myshopify.com", "colortrak.myshopify.com", "coming-soon-shop.myshopify.com", "companionfresh.myshopify.com", "comsetiques-omy.myshopify.com", "conscious-alliance-1.myshopify.com", "contemporary-judaica.myshopify.com", "cookery-store.myshopify.com", "coolwoostore.myshopify.com", "coral-port-distribution.myshopify.com", "corlison.myshopify.com"],
    dead: ["cosmeria.myshopify.com", "cote-cache.myshopify.com", "couchpotatocompany.myshopify.com", "couthie.myshopify.com", "cozidi.myshopify.com", "craft-and-quilting.myshopify.com", "craftsmans-apron.myshopify.com", "crazy-cupsltd.myshopify.com", "creative-sewing-studio.myshopify.com", "crimson-tutoring-usa.myshopify.com", "crossfire-trading.myshopify.com", "crystal-cosmetics-store-latvia.myshopify.com", "cub-shrub.myshopify.com", "cult-of-youth-jewellery.myshopify.com", "curatedwines.myshopify.com"],
    unknown: ["custom-amenities-inc.myshopify.com", "cutcardstock.myshopify.com", "cyberbadger.myshopify.com", "d-one-milano.myshopify.com", "d28d16-2.myshopify.com", "d65d9c-4b.myshopify.com", "d91be2-2.myshopify.com"],
  };
  const DEAD_ERRORS = ["no products found", "HTTP 404", "timeout", "password protected", "storefront locked"];
  const ALIVE_PRICES = [4.99, 7.5, 9.95, 12.0, 14.99, 18.5, 24.99, 29.0, 34.5, 39.99, 44.0, 55.0, 64.99, 79.0, 95.0, 120.0];
  const PROXY_STUBS = [
    ["175.29.133.8:5433", "175.29.133.8", "ID"], ["103.204.108.142:12345", "103.204.108.142", "ID"],
    ["ro-buk.pvdata.host:8080", "86.104.12.", "RO"], ["au-per.pvdata.host:8080", "103.108.44.", "AU"],
    ["mx-mex.pvdata.host:8080", "189.203.11.", "MX"], ["us-nyc.pvdata.host:8080", "104.28.61.", "US"],
    ["my-kua.pvdata.host:8080", "115.134.22.", "MY"], ["ca-tor.pvdata.host:8080", "142.112.9.", "CA"],
    ["tw-tai.pvdata.host:8080", "36.229.14.", "TW"], ["jp-tok.pvdata.host:8080", "126.33.7.", "JP"],
    ["nl-ams.pvdata.host:8080", "185.107.80.", "NL"], ["se-kis.pvdata.host:8080", "46.246.3.", "SE"],
    ["lt-sia.pvdata.host:8080", "185.38.4.", "LT"], ["kr-seo.pvdata.host:8080", "211.34.9.", "KR"],
    ["au-syd.pvdata.host:8080", "103.106.5.", "AU"], ["th-ban.pvdata.host:8080", "171.100.2.", "TH"],
    ["dk-cop.pvdata.host:8080", "87.61.10.", "DK"], ["be-bru.pvdata.host:8080", "91.123.4.", "BE"],
    ["ca-mon.pvdata.host:8080", "142.112.10.", "CA"], ["au-mel.pvdata.host:8080", "103.106.6.", "AU"],
    ["hk-hon.pvdata.host:8080", "203.80.5.", "HK"], ["de-fra.pvdata.host:8080", "185.220.70.", "DE"],
    ["nz-auc.pvdata.host:8080", "122.56.8.", "NZ"], ["rs-bel.pvdata.host:8080", "178.23.5.", "RS"],
    ["se-sto.pvdata.host:8080", "46.246.4.", "SE"], ["au-bri.pvdata.host:8080", "103.106.7.", "AU"],
    ["de-ber.pvdata.host:8080", "185.220.71.", "DE"], ["ie-dub.pvdata.host:8080", "87.32.5.", "IE"],
    ["md-chi.pvdata.host:8080", "89.28.6.", "MD"], ["fr-par.pvdata.host:8080", "51.15.7.", "FR"],
    ["it-mil.pvdata.host:8080", "93.57.8.", "IT"],
  ];

  function titleFor(host) {
    return host.replace('.myshopify.com', '').split(/[-_]/).map((w) => w ? w[0].toUpperCase() + w.slice(1) : '').join(' ');
  }

  const now0 = Date.now() / 1000;
  const sites = [];
  HOSTS.alive.forEach((host) => {
    sites.push({
      host: host, status: 'alive', alive: true, title: titleFor(host),
      price: pick(ALIVE_PRICES), variants: rint(3, 34), ms: rint(90, 640),
      checked_at: now0 - rint(30, 3600), error: '',
    });
  });
  HOSTS.dead.forEach((host) => {
    sites.push({
      host: host, status: 'dead', alive: false, title: titleFor(host), price: 0,
      variants: 0, ms: rint(180, 4200), checked_at: now0 - rint(30, 3600),
      error: pick(DEAD_ERRORS),
    });
  });
  HOSTS.unknown.forEach((host) => {
    sites.push({ host: host, status: 'unknown', alive: false, title: '', price: 0, variants: 0, ms: 0, checked_at: 0, error: '' });
  });

  const proxies = PROXY_STUBS.map((p, i) => {
    const status = i < 2 ? 'working' : (i < 12 ? 'unchecked' : (i % 5 === 0 ? 'dead' : 'unchecked'));
    const isWorking = status === 'working';
    const oct = isWorking || (i < 26 && i % 4 === 0) ? rint(10, 220) : 0;
    return {
      raw: 'demo-proxy-' + (i + 1), label: p[0] + ' (user)', host: p[0].split(':')[0], port: 8080,
      status: status, exit_ip: isWorking ? p[1] + oct : '',
      ms: isWorking ? rint(140, 720) : 0, checked_at: isWorking ? now0 - rint(60, 1800) : 0,
      error: status === 'dead' ? pick(['timeout', 'HTTP 407', 'connection refused']) : '',
    };
  });
  // Seed names/regions for simulated exits.
  proxies.forEach((p, i) => { p._region = PROXY_STUBS[i][1]; p._cc = PROXY_STUBS[i][2]; });

  let scan = { scanning: false, progress: { running: false, done: 0, total: 0, alive: 0, dead: 0, errors: 0, current: '', started_at: 0, stopped: false }, lastFinished: 0, lastTick: 0 };
  let pxVal = { validating: false, progress: { running: false, done: 0, total: 0, working: 0, started_at: 0 }, lastTick: 0 };

  const STORE_KEY = 'checker_demo_people_v1';
  let people = { users: [{ id: 'u1', name: 'admin', email: 'admin@localhost', role: 'Operator', created_at: now0 }], admins: [{ id: 'a1', name: 'admin', email: 'admin@localhost', role: 'Administrator', created_at: now0 }] };
  try { const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (saved && saved.users && saved.admins) people = saved; } catch (e) {}
  function savePeople() { try { localStorage.setItem(STORE_KEY, JSON.stringify(people)); } catch (e) {} }

  /* ---------- counters / summaries ---------- */
  function siteCounts() {
    const c = { total: sites.length, alive: 0, dead: 0, unknown: 0 };
    sites.forEach((s) => { c[s.status]++; });
    return c;
  }
  function proxyCounts() {
    const c = { total: proxies.length, working: 0, dead: 0, unchecked: 0 };
    proxies.forEach((p) => { c[p.status]++; });
    return c;
  }
  function sitesSummary() {
    return {
      counts: siteCounts(), total: sites.length, alive: siteCounts().alive,
      scanned: sites.length - siteCounts().unknown, scanning: scan.scanning,
      progress: Object.assign({}, scan.progress), last_scan_finished: scan.lastFinished,
    };
  }
  function proxiesSummary() {
    return Object.assign({}, proxyCounts(), { validating: pxVal.validating, progress: Object.assign({}, pxVal.progress) });
  }

  /* ---------- demo jobs ---------- */
  const jobs = [];
  let jobSeq = 0;
  let cardSeq = 0;

  function parseCards(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const raw = line.trim();
      if (!raw) continue;
      const p = raw.split(/[|/\s,;]+/).filter(Boolean);
      if (p.length < 4) continue;
      const [cc, mm, yy, cvv] = p;
      if (!/^\d{12,19}$/.test(cc) || !/^\d{1,2}$/.test(mm) || +mm < 1 || +mm > 12) continue;
      if (!/^\d{2}$|^\d{4}$/.test(yy) || !/^\d{3,4}$/.test(cvv)) continue;
      let year = parseInt(yy, 10); if (yy.length === 2) year += 2000;
      if (year < 2020 || year > 2099) continue;
      out.push({ cc: cc, mm: String(+mm).padStart(2, '0'), year: year, cvv: cvv, raw: cc + '|' + String(+mm).padStart(2, '0') + '|' + String(year % 100).padStart(2, '0') + '|' + cvv });
      if (out.length >= 5000) break;
    }
    return out;
  }

  const AMOUNTS = { '1-5': [1, 5], '5-10': [5, 10], '10-25': [10, 25], '25-50': [25, 50], '50-100': [50, 100], '100-250': [100, 250], 'any': [1, 120] };
  const DECLINES = ['CARD_DECLINED', 'INSUFFICIENT_FUNDS', 'DO_NOT_HONOR', 'INCORRECT_CVV', 'EXPIRED_CARD', 'PAYMENT_FAILED', 'GENERIC_ERROR'];
  const ERRORS = ['CAPTCHA_REQUIRED', 'Throttled', 'No payment method', 'Site not supported', 'Timeout'];

  function simOutcome(card, opts) {
    const bt = opts.gate === 'braintree';
    const r = rand();
    const aliveHosts = sites.filter((s) => s.status === 'alive');
    let host = 'braintree';
    if (!bt) {
      if (opts.site && opts.site !== 'auto') host = String(opts.site).replace(/^https?:\/\//, '').split('/')[0];
      else host = aliveHosts.length ? pick(aliveHosts).host : 'no-alive-sites';
    }
    const rng = AMOUNTS[opts.amount] || [1, 5];
    const base = {
      i: 0, card: card.raw, site: host, currency: 'USD',
      gate: bt ? 'Braintree 3DS2' : 'Shopify Payments', time: +(Math.random() * 30 + 7).toFixed(2),
      price: +(Math.random() * (rng[1] - rng[0]) + rng[0]).toFixed(2),
    };
    if (bt) base.price = 1.0;
    if (bt ? r < 0.07 : r < 0.075) {
      return Object.assign(base, {
        status: bt ? 'PASSED' : 'CHARGED', bucket: 'charged',
        response: bt ? 'Passed | ENROLLED | authenticate_successful' : 'ORDER_PLACED',
      });
    }
    if (r < 0.195) {
      return Object.assign(base, { status: 'OTP', bucket: 'dead', response: bt ? 'OTP Required | ENROLLED | challenge_required' : 'OTP_REQUIRED' });
    }
    if (r < 0.265) {
      return Object.assign(base, { status: 'ERROR', bucket: 'error', response: pick(ERRORS), price: 0 });
    }
    return Object.assign(base, { status: 'DECLINED', bucket: 'dead', response: pick(DECLINES) });
  }

  function jobElapsed(j) {
    let base = j.activeSeconds;
    if ((j.status === 'running') && j.resumeAt) base += Math.max(0, Date.now() / 1000 - j.resumeAt);
    return Math.round(base * 10) / 10;
  }

  function advanceJob(j) {
    if (j.status !== 'running') return;
    const nowMs = Date.now();
    const ticks = Math.min(6, Math.floor((nowMs - j.lastTick) / 260));
    if (ticks <= 0) return;
    j.lastTick = nowMs;
    for (let t = 0; t < ticks; t++) {
      const n = Math.min(j.opts.concurrency, j.total - j.done);
      for (let k = 0; k < n; k++) {
        if (j.next >= j.cards.length) break;
        const card = j.cards[j.next++];
        const res = simOutcome(card, j.opts);
        res.i = j.results.length + 1;
        j.results.push(res);
        j.done++;
        if (res.bucket === 'charged') j.charged++;
        else if (res.bucket === 'dead') { j.dead++; if (res.status === 'OTP') j.otp++; }
        else j.errors++;
      }
      if (j.done >= j.total) {
        j.activeSeconds += Math.max(0, Date.now() / 1000 - j.resumeAt);
        j.resumeAt = null;
        j.status = 'done';
        break;
      }
    }
  }

  function jobSummary(j) {
    return { id: j.id, status: j.status, total: j.total, done: j.done, charged: j.charged, dead: j.dead, errors: j.errors, otp: j.otp, elapsed: jobElapsed(j), opts: j.opts, created_at: j.created_at, site: j.opts.site || 'auto' };
  }

  function statsAll() {
    let checked = 0, charged = 0, dead = 0, errors = 0, active = 0;
    jobs.forEach((j) => { advanceJob(j); checked += j.done; charged += j.charged; dead += j.dead; errors += j.errors; if (j.status === 'running') active++; });
    return {
      jobs: jobs.length, active_jobs: active, checked: checked, charged: charged, dead: dead, errors: errors,
      hit_rate: checked ? Math.round((charged / checked) * 10000) / 100 : 0,
      sites: sitesSummary(), proxies: proxiesSummary(), now: Date.now() / 1000,
    };
  }

  function siteRow(s) {
    return { host: s.host, status: s.status, alive: s.alive, price: s.price, variants: s.variants, title: s.title, error: s.error, ms: s.ms, checked_at: s.checked_at };
  }
  function proxyRow(p) {
    return { raw: p.raw, label: p.label, host: p.host, port: p.port, status: p.status, exit_ip: p.exit_ip || '', ms: p.ms || 0, checked_at: p.checked_at || 0, error: p.error || '' };
  }

  /* ---------- scan / validate simulation ---------- */
  function tickScan() {
    if (!scan.scanning) return;
    const nowMs = Date.now();
    if (nowMs - scan.lastTick < 420) return;
    scan.lastTick = nowMs;
    const p = scan.progress;
    const step = Math.max(1, Math.ceil(p.total / 4));
    for (let k = 0; k < step; k++) {
      const un = sites.find((s) => s.status === 'unknown');
      if (!un) break;
      const alive = /^(custom|cutcardstock|d-one)/.test(un.host);
      un.status = alive ? 'alive' : 'dead';
      un.alive = alive;
      un.checked_at = Date.now() / 1000;
      if (alive) {
        un.price = pick(ALIVE_PRICES); un.variants = rint(3, 20); un.title = titleFor(un.host);
        un.ms = rint(110, 500); un.error = '';
      } else {
        un.error = pick(DEAD_ERRORS); un.ms = rint(180, 1600);
      }
      p.done++; p.current = un.host;
      if (alive) p.alive++; else p.dead++;
    }
    if (!sites.some((s) => s.status === 'unknown')) {
      scan.scanning = false; scan.progress.running = false; scan.lastFinished = Date.now() / 1000;
    }
  }

  function tickProxyValidation() {
    if (!pxVal.validating) return;
    const nowMs = Date.now();
    if (nowMs - pxVal.lastTick < 380) return;
    pxVal.lastTick = nowMs;
    const p = pxVal.progress;
    for (let k = 0; k < 2; k++) {
      const next = proxies.find((pr) => pr.status === 'unchecked');
      if (!next) break;
      const works = rand() < 0.55;
      next.status = works ? 'working' : 'dead';
      next.checked_at = Date.now() / 1000;
      if (works) {
        next.ms = rint(120, 900); next.exit_ip = next._region + rint(10, 240); next.error = '';
      } else {
        next.ms = rint(900, 4500); next.exit_ip = ''; next.error = pick(['timeout', 'HTTP 407', 'connection refused']);
      }
      p.done++; if (works) p.working++;
    }
    if (!proxies.some((pr) => pr.status === 'unchecked')) {
      pxVal.validating = false; pxVal.progress.running = false;
    }
  }

  function advanceBackground() { tickScan(); tickProxyValidation(); }

  /* ---------- bin table (demo stub) ---------- */
  const BIN_TABLE = {
    '411111': { scheme: 'VISA', type: 'CREDIT', brand: 'CLASSIC', bank: 'JPMORGAN CHASE BANK, N.A.', country: 'United States', flag: '🇺🇸' },
    '444796': { scheme: 'VISA', type: 'DEBIT', brand: 'CLASSIC', bank: 'BANCO DE BOGOTA', country: 'Colombia', flag: '🇨🇴' },
    '426684': { scheme: 'VISA', type: 'DEBIT', brand: 'CLASSIC', bank: 'BANCO AV VILLAS', country: 'Colombia', flag: '🇨🇴' },
    '555534': { scheme: 'MASTERCARD', type: 'CREDIT', brand: 'STANDARD', bank: 'BARCLAYS BANK', country: 'United Kingdom', flag: '🇬🇧' },
    '421383': { scheme: 'VISA', type: 'DEBIT', brand: 'ELECTRON', bank: 'UNICREDIT', country: 'Italy', flag: '🇮🇹' },
    '446540': { scheme: 'VISA', type: 'CREDIT', brand: 'CLASSIC', bank: 'CAIXABANK', country: 'Spain', flag: '🇪🇸' },
    '464018': { scheme: 'VISA', type: 'DEBIT', brand: 'ELECTRON', bank: 'BANCO POPOLARE', country: 'Italy', flag: '🇮🇹' },
  };

  /* ---------- api dispatch ---------- */
  async function api(path, opts) {
    advanceBackground();
    const [pathname, qs] = path.split('?');
    const params = new URLSearchParams(qs || '');
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    const body = (opts && opts.body) || {};
    const parts = pathname.split('/').filter(Boolean);
    let m;

    if (pathname === '/api/bootstrap') {
      const st = statsAll();
      return { stats: st, sites: sitesSummary(), proxies: proxiesSummary(), jobs: jobs.slice().reverse().map(jobSummary), amounts: Object.keys(AMOUNTS) };
    }
    if (pathname === '/api/stats') return statsAll();

    if (pathname === '/api/sites') {
      const q = (params.get('q') || '').toLowerCase();
      const status = params.get('status') || 'all';
      const page = Math.max(1, parseInt(params.get('page') || '1', 10));
      const per = Math.min(200, Math.max(1, parseInt(params.get('per') || '60', 10)));
      let rows = sites.filter((s) => (status === 'all' || s.status === status) && (!q || s.host.includes(q)));
      const total = rows.length;
      rows = rows.slice((page - 1) * per, page * per).map(siteRow);
      return { total: total, page: page, per: per, pages: Math.max(1, Math.ceil(total / per)), rows: rows };
    }
    if (pathname === '/api/sites/status') return sitesSummary();
    if (pathname === '/api/sites/alive') return { sites: sites.filter((s) => s.status === 'alive').map((s) => ({ host: s.host, price: s.price, variants: s.variants })) };
    if (pathname === '/api/sites/scan' && method === 'POST') {
      const un = sites.filter((s) => s.status === 'unknown').length;
      if (!scan.scanning && un > 0) {
        scan.scanning = true; scan.lastTick = 0;
        scan.progress = { running: true, done: 0, total: un, alive: 0, dead: 0, errors: 0, current: '', started_at: Date.now() / 1000, stopped: false };
      }
      return Object.assign({ started: scan.scanning }, sitesSummary());
    }
    if (pathname === '/api/sites/scan/stop' && method === 'POST') {
      scan.scanning = false; scan.progress.running = false; scan.progress.stopped = true;
      return sitesSummary();
    }

    if (pathname === '/api/proxies' && method === 'GET') return { proxies: proxies.map(proxyRow), summary: proxiesSummary() };
    if (pathname === '/api/proxies' && method === 'POST') {
      let added = 0;
      for (const line of String(body.text || '').split(/\r?\n/)) {
        const raw = line.trim();
        if (!raw || proxies.some((p) => p.label.startsWith(raw.split(':')[0]))) continue;
        const bits = raw.split(':');
        if (bits.length < 2) continue;
        proxies.push({
          raw: 'demo-proxy-' + (proxies.length + 1), label: bits[0] + ':' + bits[1] + (bits[2] ? ' (' + bits[2] + ')' : ''),
          host: bits[0], port: parseInt(bits[1], 10) || 8080, status: 'unchecked', exit_ip: '', ms: 0, checked_at: 0, error: '',
          _region: rint(10, 220) + '.', _cc: 'XX',
        });
        added++;
      }
      return Object.assign({ added: added }, proxiesSummary());
    }
    if (pathname === '/api/proxies/delete' && method === 'POST') {
      const i = proxies.findIndex((p) => p.raw === body.raw);
      if (i >= 0) proxies.splice(i, 1);
      return Object.assign({ removed: i >= 0 }, proxiesSummary());
    }
    if (pathname === '/api/proxies/validate' && method === 'POST') {
      if (!pxVal.validating) {
        const un = proxies.filter((p) => p.status === 'unchecked').length;
        if (un > 0) {
          pxVal.validating = true; pxVal.lastTick = 0;
          pxVal.progress = { running: true, done: 0, total: un, working: 0, started_at: Date.now() / 1000 };
        } else { pxVal.validating = false; pxVal.progress.running = false; }
      }
      return { started: pxVal.validating, summary: proxiesSummary() };
    }
    if (pathname === '/api/proxies/status') return { summary: proxiesSummary(), proxies: proxies.map(proxyRow) };

    if (pathname === '/api/jobs' && method === 'GET') { jobs.forEach(advanceJob); return { jobs: jobs.slice().reverse().map(jobSummary) }; }
    if (pathname === '/api/jobs' && method === 'POST') {
      const cards = parseCards(body.cards_text || '');
      if (!cards.length) throw new Error('No valid cards. Use cc|mm|yy|cvv, one per line.');
      jobSeq++;
      const conc = Math.max(1, Math.min(25, parseInt(body.concurrency || '8', 10) || 8));
      const j = {
        id: 'demo-' + String(jobSeq).padStart(3, '0'), cards: cards, results: [], next: 0,
        total: cards.length, done: 0, charged: 0, dead: 0, errors: 0, otp: 0, status: 'running',
        activeSeconds: 0, resumeAt: Date.now() / 1000, lastTick: Date.now(), created_at: Date.now() / 1000,
        opts: {
          gate: body.gate === 'braintree' ? 'braintree' : 'shopify', amount: AMOUNTS[body.amount] ? body.amount : '1-5',
          concurrency: conc, site_mode: (!body.site || body.site === 'auto') ? 'auto' : 'fixed',
          site: (!body.site || body.site === 'auto') ? '' : String(body.site).replace(/^https?:\/\//, '').split('/')[0],
          proxy_mode: (!body.proxy || body.proxy === 'auto') ? 'auto' : 'fixed', proxy: (!body.proxy || body.proxy === 'auto') ? '' : String(body.proxy),
        },
      };
      jobs.push(j);
      return { id: j.id, total: cards.length, skipped: 0, opts: j.opts };
    }
    if ((m = pathname.match(/^\/api\/jobs\/([^/]+)$/)) && method === 'GET') {
      const j = jobs.find((x) => x.id === m[1]);
      if (!j) throw new Error('job not found');
      advanceJob(j);
      const since = Math.max(0, parseInt(params.get('since') || '0', 10) || 0);
      return {
        id: j.id, status: j.status, total: j.total, done: j.done, charged: j.charged, dead: j.dead,
        errors: j.errors, otp: j.otp, active: 0, elapsed: jobElapsed(j), paused: j.status === 'paused',
        results: j.results.slice(since), count: j.results.length, opts: j.opts, created_at: j.created_at,
      };
    }
    if ((m = pathname.match(/^\/api\/jobs\/([^/]+)\/pause$/)) && method === 'POST') {
      const j = jobs.find((x) => x.id === m[1]);
      if (!j) throw new Error('job not found');
      if (body.paused && j.status === 'running') {
        j.activeSeconds += Math.max(0, Date.now() / 1000 - j.resumeAt); j.resumeAt = null; j.status = 'paused';
      } else if (!body.paused && j.status === 'paused') {
        j.resumeAt = Date.now() / 1000; j.lastTick = Date.now(); j.status = 'running';
      }
      return { status: j.status };
    }
    if ((m = pathname.match(/^\/api\/jobs\/([^/]+)\/stop$/)) && method === 'POST') {
      const j = jobs.find((x) => x.id === m[1]);
      if (!j) throw new Error('job not found');
      if (j.status === 'running' || j.status === 'paused') {
        if (j.status === 'running' && j.resumeAt) j.activeSeconds += Math.max(0, Date.now() / 1000 - j.resumeAt);
        j.resumeAt = null; j.status = 'stopped';
      }
      return { status: j.status };
    }

    if ((m = pathname.match(/^\/api\/bin\/(\d{6,8})$/))) {
      const hit = BIN_TABLE[m[1].slice(0, 6)];
      if (!hit) throw new Error('not found');
      return hit;
    }

    if ((m = pathname.match(/^\/api\/people\/(users|admins)$/)) && method === 'GET') return { rows: people[m[1]] };
    if ((m = pathname.match(/^\/api\/people\/(users|admins)$/)) && method === 'POST') {
      if (!body.name || !String(body.name).trim()) throw new Error('name required');
      const kind = m[1];
      const row = { id: 'p' + Math.random().toString(36).slice(2, 9), name: String(body.name).trim(), email: String(body.email || '').trim(), role: String(body.role || (kind === 'admins' ? 'Administrator' : 'Operator')), created_at: Date.now() / 1000 };
      people[kind].push(row); savePeople();
      return { row: row, rows: people[kind] };
    }
    if ((m = pathname.match(/^\/api\/people\/(users|admins)\/delete$/)) && method === 'POST') {
      const kind = m[1];
      people[kind] = people[kind].filter((r) => r.id !== body.id); savePeople();
      return { rows: people[kind] };
    }

    throw new Error('demo: unknown endpoint ' + pathname);
  }

  window.CheckerDemo = { enabled: true, api: api };
})();
