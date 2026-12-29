/* Card Checker web app — frontend logic */
(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (ts) => {
    if (!ts) return '—';
    const d = new Date(ts * 1000);
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const API_BASE = String(window.CHECKER_API || '').replace(/\/+$/, '');
  const DEMO_ENABLED = !!(window.CheckerDemo && window.CheckerDemo.enabled);

  async function api(path, opts) {
    if (DEMO_ENABLED) return window.CheckerDemo.api(path, opts || {});
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.body) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch(API_BASE + path, init);
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function toast(msg, kind) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => { el.classList.add('out'); }, 2600);
    setTimeout(() => { el.remove(); }, 2900);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }

  const state = {
    page: 'checker',
    stats: null,
    jobs: [],
    sites: { counts: { total: 0, alive: 0, dead: 0, unknown: 0 }, scanning: false, progress: {} },
    proxies: { total: 0, working: 0, dead: 0, unchecked: 0, validating: false, progress: {} },
    aliveList: [],
    proxyEntries: [],
    jobId: null,
    job: null,
    since: 0,
    results: [],
    filter: 'all',
    pollTimer: null,
    sitesView: { page: 1, q: '', status: 'all', pages: 1, total: 0, rows: [] },
    _aliveCount: null,
    _proxyWorking: null,
    _aliveLoaded: false,
    _proxiesLoaded: false,
    _searchTimer: null,
    _sitesTick: 0,
    _tick: 0,
  };

  /* ------------------------------------------------------------------ router */
  const PAGES = {
    dashboard: 'Dashboard', sites: 'Sites', proxies: 'Proxies', checker: 'Card Checker',
    fixcard: 'Fix Card', users: 'Users', admins: 'Admins',
  };

  function route() {
    const hash = location.hash.replace(/^#\/?/, '') || 'checker';
    const page = PAGES[hash] ? hash : 'checker';
    state.page = page;
    $$('.nav-item').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
    $$('.page').forEach((sec) => sec.classList.toggle('active', sec.id === 'page-' + page));
    $('#pageTitle').textContent = PAGES[page];
    $('#crumb').textContent = 'Operations / ' + PAGES[page];
    if (page === 'dashboard') refreshDashboard();
    if (page === 'sites') { loadSites(); refreshSitesStatus(); }
    if (page === 'proxies') loadProxies();
    if (page === 'users') loadPeople('users');
    if (page === 'admins') loadPeople('admins');
    if (page === 'checker') refreshAliveList();
  }

  /* ------------------------------------------------------------------ global refresh */
  async function refreshGlobal() {
    try { applyGlobal(await api('/api/bootstrap')); } catch (e) {}
  }

  function applyGlobal(b) {
    state.stats = b.stats;
    state.jobs = b.jobs || [];
    state.sites = b.sites;
    state.proxies = b.proxies;
    state.proxies.validating = !!b.proxies.validating;

    const sc = b.sites.counts;
    const pc = b.proxies;
    $('#topSites').textContent = sc.alive + ' alive sites';
    $('#topProxies').textContent = pc.working + ' working proxies';
    const nb = $('#navSites');
    nb.textContent = sc.alive;
    nb.classList.toggle('zero', !sc.alive);
    $('#aliveBadge').textContent = sc.alive + ' alive';

    updateSitesSummary(b.sites);
    updateProxiesSummary(b.proxies);

    if (state.page === 'dashboard') renderDashboard(b.stats, b.jobs || []);

    if (state._aliveCount !== sc.alive || !state._aliveLoaded) {
      state._aliveCount = sc.alive;
      state._aliveLoaded = true;
      refreshAliveList();
    }
    if (state._proxyWorking !== pc.working || !state._proxiesLoaded) {
      state._proxyWorking = pc.working;
      state._proxiesLoaded = true;
      loadProxiesQuiet();
    }
    if (b.proxies.validating) {
      $('#proxySpinner').classList.add('on');
      $('#validateProxiesBtn').disabled = true;
    } else {
      $('#proxySpinner').classList.remove('on');
      $('#validateProxiesBtn').disabled = false;
    }
  }

  async function refreshAliveList() {
    try {
      const d = await api('/api/sites/alive');
      state.aliveList = d.sites || [];
      updateSiteSelect();
    } catch (e) {}
  }

  function updateSiteSelect() {
    const sel = $('#siteSelect');
    if (!sel) return;
    const cur = sel.value;
    const alive = state.aliveList;
    let html = `<option value="auto">Auto — random alive site (${alive.length} alive)</option>`;
    if (alive.length) {
      html += '<optgroup label="Alive sites">';
      for (const s of alive) {
        html += `<option value="${esc(s.host)}">${esc(s.host.replace('.myshopify.com', ''))}</option>`;
      }
      html += '</optgroup>';
    }
    if (cur && cur !== 'auto' && !alive.some((s) => s.host === cur)) {
      html += `<option value="${esc(cur)}">${esc(cur)}</option>`;
    }
    sel.innerHTML = html;
    sel.value = cur && Array.from(sel.options).some((o) => o.value === cur) ? cur : 'auto';
  }

  function updateProxySelect() {
    const sel = $('#proxySelect');
    if (!sel) return;
    const cur = sel.value;
    const working = state.proxyEntries.filter((p) => p.status === 'working');
    let html = `<option value="auto">Auto — random proxy from pool (${working.length} working)</option>`;
    if (working.length) {
      html += '<optgroup label="Working proxies">';
      for (const p of working) {
        html += `<option value="${esc(p.raw)}">${esc(p.label)}${p.exit_ip ? ' · ' + esc(p.exit_ip) : ''}</option>`;
      }
      html += '</optgroup>';
    }
    if (cur && cur !== 'auto' && !working.some((p) => p.raw === cur)) {
      html += `<option value="${esc(cur)}">${esc(cur)}</option>`;
    }
    sel.innerHTML = html;
    sel.value = cur && Array.from(sel.options).some((o) => o.value === cur) ? cur : 'auto';
  }

  /* ------------------------------------------------------------------ card checker */
  const AMOUNT_LABELS = {
    'all': 'All', 'alive': 'Alive', 'dead': 'Dead', 'errors': 'Errors',
  };

  function countCards(text) {
    let ok = 0, bad = 0;
    for (const line of String(text || '').split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const p = t.split(/[|/\s,;]+/).filter(Boolean);
      const valid = p.length >= 4 && /^\d{12,19}$/.test(p[0]) && /^\d{1,2}$/.test(p[1]) &&
        +p[1] >= 1 && +p[1] <= 12 && /^\d{2,4}$/.test(p[2]) && /^\d{3,4}$/.test(p[3]);
      if (valid) ok++; else bad++;
    }
    return { ok, bad };
  }

  function updateCardsHint() {
    const { ok, bad } = countCards($('#cardsInput').value);
    const hint = $('#cardsHint');
    hint.textContent = ok + ' valid card' + (ok === 1 ? '' : 's') + ' parsed' + (bad ? ' · ' + bad + ' invalid line' + (bad === 1 ? '' : 's') : '');
    hint.classList.toggle('warn', bad > 0);
  }

  function statusMeta(status) {
    const s = String(status || '').toUpperCase();
    if (s === 'CHARGED' || s === 'PASSED' || s === 'ORDER_PLACED') return { cls: 'charged', label: s === 'PASSED' ? 'PASSED' : 'CHARGED', resp: 'charged' };
    if (s === 'DECLINED') return { cls: 'declined', label: 'DECLINED', resp: 'declined' };
    if (s === 'OTP') return { cls: 'otp', label: 'OTP', resp: 'declined' };
    return { cls: 'error', label: s || 'ERROR', resp: 'error' };
  }

  function rowHtml(r) {
    const st = statusMeta(r.status);
    const host = String(r.site || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const price = Number(r.price || 0).toFixed(2) + (r.currency && r.currency !== 'USD' ? ' ' + esc(r.currency) : '');
    return `<tr data-i="${r.i}">
      <td class="card-cell">${esc(r.card)}</td>
      <td><span class="status-pill ${st.cls}"><i></i>${esc(st.label)}</span></td>
      <td class="response ${st.resp}" title="${esc(r.response)}">${esc(r.response || '—')}</td>
      <td class="site-cell" title="${esc(r.site)}">${esc(host || '—')}</td>
      <td class="price-cell">${price}</td>
      <td class="gate-cell">${esc(r.gate || '—')}</td>
      <td class="time-cell">${Number(r.time || 0).toFixed(2)}s</td>
    </tr>`;
  }

  function passFilter(r) {
    return state.filter === 'all' ? true : r.bucket === state.filter;
  }

  function filterResults(rows) {
    return rows.filter(passFilter);
  }

  function renderResults() {
    const rows = filterResults(state.results);
    const shown = rows.slice(-800).reverse();
    $('#resultsBody').innerHTML = shown.map(rowHtml).join('');
    updateResultsEmpty();
  }

  function appendResultRows(newRows) {
    const rows = newRows.filter(passFilter);
    if (!rows.length) return;
    const tbody = $('#resultsBody');
    const html = rows.slice().reverse().map(rowHtml).join('');
    tbody.insertAdjacentHTML('afterbegin', html);
    while (tbody.children.length > 800) tbody.removeChild(tbody.lastElementChild);
    updateResultsEmpty();
  }

  function updateResultsEmpty() {
    const empty = $('#resultsEmpty');
    const rows = filterResults(state.results);
    empty.classList.toggle('hidden', rows.length > 0);
    if (!rows.length) {
      const map = {
        all: ['No results yet', 'Paste cards on the left and hit Check cards. Results stream in live.'],
        alive: ['No hits yet', 'Charged cards will show up here.'],
        dead: ['No declines yet', 'Declined and OTP results land here.'],
        errors: ['No errors yet', 'Errors, captchas and blocks land here.'],
      };
      const m = map[state.filter] || map.all;
      $('.empty-title', empty).textContent = m[0];
      $('.empty-sub', empty).textContent = m[1];
    }
  }

  function updateJobUI() {
    const j = state.job;
    const live = j && (j.status === 'running' || j.status === 'paused');
    $('#startBtn').disabled = !!live;
    $('#pauseBtn').disabled = !live;
    $('#stopBtn').disabled = !live;
    $('#pauseBtn').textContent = j && j.status === 'paused' ? 'Resume' : 'Pause';
    $('#progressSpinner').classList.toggle('on', !!j && j.status === 'running');

    const tabs = { all: 0, alive: 0, dead: 0, errors: 0 };
    if (j) {
      const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
      $('#progressFill').style.width = pct + '%';
      let text;
      if (j.status === 'running') text = 'Checking ' + j.done + '/' + j.total + ' · ' + j.elapsed.toFixed(1) + 's';
      else if (j.status === 'paused') text = 'Paused — ' + j.done + '/' + j.total + ' · ' + j.elapsed.toFixed(1) + 's';
      else if (j.status === 'done') text = 'Finished — ' + j.done + '/' + j.total + ' in ' + j.elapsed.toFixed(1) + 's';
      else text = 'Stopped — ' + j.done + '/' + j.total + ' · ' + j.elapsed.toFixed(1) + 's';
      $('#progressText').textContent = text;
      $('#sumLive').textContent = 'Live ' + j.done + '/' + j.total;
      $('#sumAlive').textContent = 'Alive ' + j.charged;
      $('#sumDead').textContent = 'Dead ' + j.dead;
      $('#sumErrors').textContent = 'Errors ' + j.errors;
      $('#sumTime').textContent = j.elapsed.toFixed(1) + 's';
      $('#statDone').textContent = 'Done ' + j.done + '/' + j.total;
      $('#statCharged').textContent = 'Charged ' + j.charged;
      $('#statDead').textContent = 'Dead ' + j.dead;
      $('#statErrors').textContent = 'Errors ' + j.errors;
      tabs.all = j.done; tabs.alive = j.charged; tabs.dead = j.dead; tabs.errors = j.errors;
    } else {
      $('#progressFill').style.width = '0%';
      $('#progressText').textContent = 'Idle — paste cards to start';
      $('#sumLive').textContent = 'Live 0/0';
      $('#sumAlive').textContent = 'Alive 0';
      $('#sumDead').textContent = 'Dead 0';
      $('#sumErrors').textContent = 'Errors 0';
      $('#sumTime').textContent = '';
      $('#statDone').textContent = 'Done 0/0';
      $('#statCharged').textContent = 'Charged 0';
      $('#statDead').textContent = 'Dead 0';
      $('#statErrors').textContent = 'Errors 0';
    }
    $$('#resultTabs .tab').forEach((t) => {
      const key = t.dataset.filter;
      t.textContent = AMOUNT_LABELS[key] + ' (' + (tabs[key] || 0) + ')';
      t.classList.toggle('active', key === state.filter);
    });
  }

  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  function startPolling() {
    stopPolling();
    pollJob();
    state.pollTimer = setInterval(pollJob, 600);
  }

  async function pollJob() {
    if (!state.jobId) return;
    const jid = state.jobId;
    try {
      const data = await api('/api/jobs/' + jid + '?since=' + state.since);
      if (jid !== state.jobId) return;
      state.job = data;
      state.since = data.count;
      if (data.results && data.results.length) {
        state.results.push.apply(state.results, data.results);
        appendResultRows(data.results);
      }
      updateJobUI();
      if (data.status === 'done' || data.status === 'stopped') {
        stopPolling();
        refreshGlobal();
        if (data.status === 'done') {
          toast('Job finished — ' + data.charged + ' charged of ' + data.total, data.charged ? 'ok' : '');
        }
      }
    } catch (e) {
      stopPolling();
      toast('Job lost: ' + e.message, 'err');
    }
  }

  async function startCheck() {
    const cardsText = $('#cardsInput').value;
    if (!cardsText.trim()) { toast('Paste some cards first', 'warn'); return; }
    const conc = Math.max(1, Math.min(25, parseInt($('#concInput').value, 10) || 8));
    $('#concInput').value = conc;
    const payload = {
      cards_text: cardsText,
      site: $('#siteSelect').value,
      proxy: $('#proxySelect').value,
      gate: $('#gateSelect').value,
      amount: $('#amountSelect').value,
      concurrency: conc,
    };
    $('#startBtn').disabled = true;
    try {
      const res = await api('/api/jobs', { method: 'POST', body: payload });
      state.jobId = res.id;
      state.job = null;
      state.since = 0;
      state.results = [];
      state.filter = 'all';
      renderResults();
      updateJobUI();
      if (res.skipped) toast('Skipped ' + res.skipped + ' invalid card lines', 'warn');
      startPolling();
    } catch (e) {
      $('#startBtn').disabled = false;
      toast(e.message, 'err');
    }
  }

  async function togglePause() {
    if (!state.job || !state.jobId) return;
    try {
      const paused = state.job.status !== 'paused';
      await api('/api/jobs/' + state.jobId + '/pause', { method: 'POST', body: { paused: paused } });
      pollJob();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function stopJob() {
    if (!state.jobId) return;
    try {
      await api('/api/jobs/' + state.jobId + '/stop', { method: 'POST', body: {} });
      pollJob();
    } catch (e) { toast(e.message, 'err'); }
  }

  function downloadResults(fmt) {
    if (!state.results.length) { toast('Run a check first', 'warn'); return; }
    const rows = filterResults(state.results);
    if (!rows.length) { toast('Nothing in this filter', 'warn'); return; }
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    let content, mime;
    if (fmt === 'csv') {
      const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const lines = [['card', 'status', 'response', 'site', 'price', 'currency', 'gate', 'time_s'].map(q).join(',')];
      for (const r of rows) {
        lines.push([r.card, r.status, r.response, r.site, Number(r.price || 0).toFixed(2), r.currency, r.gate, r.time].map(q).join(','));
      }
      content = lines.join('\n') + '\n';
      mime = 'text/csv';
    } else {
      content = rows.map((r) => [r.card, r.status, r.response, r.site, Number(r.price || 0).toFixed(2),
        r.gate, Number(r.time || 0).toFixed(2) + 's'].join('|')).join('\n') + '\n';
      mime = 'text/plain';
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'results_' + (state.jobId || 'check') + '_' + state.filter + '_' + stamp + '.' + fmt;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('Downloaded ' + rows.length + ' rows (' + state.filter + ')', 'ok');
  }

  async function copyHits() {
    const hits = state.results.filter((r) => r.bucket === 'charged').map((r) => r.card);
    if (!hits.length) { toast('No hits to copy yet', 'warn'); return; }
    await copyText(hits.join('\n'));
    toast('Copied ' + hits.length + ' hit' + (hits.length === 1 ? '' : 's'), 'ok');
  }

  function setFilter(f) {
    state.filter = f;
    $$('#resultTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.filter === f));
    renderResults();
    if (state.job) updateJobUI();
  }

  function openJob(jid) {
    state.jobId = jid;
    state.job = null;
    state.since = 0;
    state.results = [];
    state.filter = 'all';
    renderResults();
    updateJobUI();
    location.hash = '#/checker';
    startPolling();
  }

  function bindChecker() {
    $('#cardsInput').addEventListener('input', updateCardsHint);
    $('#uploadBtn').addEventListener('click', () => $('#cardsFile').click());
    $('#cardsFile').addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $('#cardsInput').value = String(reader.result || '');
        updateCardsHint();
        const c = countCards($('#cardsInput').value);
        toast('Loaded ' + file.name + ' — ' + c.ok + ' valid cards', 'ok');
      };
      reader.readAsText(file);
      ev.target.value = '';
    });
    $('#gateSelect').addEventListener('change', () => {
      const bt = $('#gateSelect').value === 'braintree';
      $('#gateTag').textContent = bt ? 'Braintree' : 'Shopify';
      $('#siteSelect').disabled = bt;
      $('#amountSelect').disabled = bt;
    });
    $('#startBtn').addEventListener('click', startCheck);
    $('#pauseBtn').addEventListener('click', togglePause);
    $('#stopBtn').addEventListener('click', stopJob);
    $('#clearBtn').addEventListener('click', () => {
      state.results = [];
      renderResults();
      toast('Results cleared from view');
    });
    $('#dlTxt').addEventListener('click', () => downloadResults('txt'));
    $('#dlCsv').addEventListener('click', () => downloadResults('csv'));
    $('#copyHits').addEventListener('click', copyHits);
    $('#resultTabs').addEventListener('click', (ev) => {
      const tab = ev.target.closest('.tab');
      if (tab) setFilter(tab.dataset.filter);
    });
    updateCardsHint();
    updateJobUI();
  }

  /* ------------------------------------------------------------------ dashboard */
  async function refreshDashboard() {
    try {
      const [stats, jobs] = await Promise.all([api('/api/stats'), api('/api/jobs')]);
      state.stats = stats;
      state.jobs = jobs.jobs || [];
      renderDashboard(stats, state.jobs);
    } catch (e) {}
  }

  function renderDashboard(stats, jobs) {
    if (!stats) return;
    const sc = stats.sites.counts;
    const px = stats.proxies;
    $('#dSites').textContent = sc.alive;
    $('#dSitesSub').textContent = 'of ' + sc.total + ' sites · ' + sc.unknown + ' unscanned';
    $('#dProxies').textContent = px.working;
    $('#dProxiesSub').textContent = 'of ' + px.total + ' in pool';
    $('#dChecked').textContent = stats.checked;
    $('#dActive').textContent = stats.active_jobs + ' job' + (stats.active_jobs === 1 ? '' : 's') + ' running';
    $('#dCharged').textContent = stats.charged;
    $('#dDead').textContent = stats.dead + ' dead · ' + stats.errors + ' errors';
    $('#dRate').textContent = stats.hit_rate + '%';

    const body = $('#recentJobsBody');
    const rows = (jobs || []).slice(0, 12);
    $('#jobsEmpty').classList.toggle('hidden', rows.length > 0);
    body.innerHTML = rows.map((j) => {
      const st = j.status;
      const cls = st === 'running' ? 'alive' : st === 'done' ? 'charged' : st === 'paused' ? 'otp' : 'error';
      const when = j.opts && j.opts._when ? j.opts._when : fmtTime(j.created_at);
      return `<tr>
        <td class="host-cell">${esc(j.id)}</td>
        <td class="muted">${when}</td>
        <td class="num">${j.total}</td>
        <td class="num" style="color:var(--gold)">${j.charged}</td>
        <td class="num" style="color:var(--red)">${j.dead}</td>
        <td class="num">${j.errors}</td>
        <td class="num">${Number(j.elapsed || 0).toFixed(1)}s</td>
        <td><span class="status-pill ${cls}"><i></i>${esc((st || '').toUpperCase())}</span></td>
        <td><button class="icon-del" data-open-job="${esc(j.id)}">View</button></td>
      </tr>`;
    }).join('');
  }

  function bindDashboard() {
    $('#dashNewCheck').addEventListener('click', () => { location.hash = '#/checker'; });
    document.addEventListener('click', (ev) => {
      const go = ev.target.closest('[data-goto]');
      if (go) { location.hash = '#/' + go.dataset.goto; return; }
      const open = ev.target.closest('[data-open-job]');
      if (open) openJob(open.dataset.openJob);
    });
  }

  /* ------------------------------------------------------------------ sites */
  function updateSitesSummary(s) {
    if (!s) return;
    const c = s.counts || { total: 0, alive: 0, dead: 0, unknown: 0 };
    const p = s.progress || {};
    const scanning = !!s.scanning;
    state.sites = s;
    $('#sitesTotal').textContent = 'Total ' + c.total;
    $('#sitesAlive').textContent = 'Alive ' + c.alive;
    $('#sitesDead').textContent = 'Dead ' + c.dead;
    $('#sitesUnknown').textContent = 'Unknown ' + c.unknown;
    $('#scanSpinner').classList.toggle('on', scanning);
    $('#scanBtn').disabled = scanning;
    $('#scanStopBtn').disabled = !scanning;
    if (scanning) {
      const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
      $('#scanFill').style.width = pct + '%';
      $('#scanText').textContent = 'Scanning ' + p.done + '/' + p.total + ' · ' + p.alive + ' alive · ' + p.dead + ' dead' + (p.current ? ' · ' + p.current : '');
      $('#sitesSub').textContent = 'Scanning storefronts — ' + pct + '% done';
    } else {
      const pct = c.total ? Math.round(((c.total - c.unknown) / c.total) * 100) : 0;
      $('#scanFill').style.width = pct + '%';
      if (p.done) {
        $('#scanText').textContent = 'Last scan: ' + p.done + '/' + p.total + ' checked · ' + p.alive + ' alive · ' + p.dead + ' dead' + (p.stopped ? ' (stopped)' : '');
      } else {
        $('#scanText').textContent = 'No scan running — ' + c.alive + ' alive of ' + c.total + ' sites';
      }
      $('#sitesSub').textContent = c.total + ' sites · ' + c.alive + ' alive · ' + c.dead + ' dead · ' + c.unknown + ' unscanned';
    }
  }

  async function refreshSitesStatus() {
    try { updateSitesSummary(await api('/api/sites/status')); } catch (e) {}
  }

  async function loadSites() {
    const v = state.sitesView;
    try {
      const data = await api('/api/sites?q=' + encodeURIComponent(v.q) + '&status=' + v.status + '&page=' + v.page + '&per=50');
      v.rows = data.rows;
      v.pages = data.pages;
      v.total = data.total;
      v.page = data.page;
      renderSitesTable();
    } catch (e) { toast(e.message, 'err'); }
  }

  function renderSitesTable() {
    const v = state.sitesView;
    const body = $('#sitesBody');
    if (!v.rows.length) {
      body.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:28px">No sites match this filter.</td></tr>';
    } else {
      body.innerHTML = v.rows.map((s) => {
        const cls = s.status === 'alive' ? 'alive' : s.status === 'dead' ? 'dead' : 'unknown';
        const label = s.status === 'alive' ? 'ALIVE' : s.status === 'dead' ? 'DEAD' : 'UNKNOWN';
        return `<tr>
          <td class="host-cell">${esc(s.host)}</td>
          <td><span class="status-pill ${cls}"><i></i>${label}</span></td>
          <td class="num">${s.price ? '$' + Number(s.price).toFixed(2) : '—'}</td>
          <td class="num">${s.variants || '—'}</td>
          <td class="title-cell" title="${esc(s.title || s.error)}">${esc(s.title || s.error || '—')}</td>
          <td class="num">${s.ms ? s.ms + ' ms' : '—'}</td>
          <td class="muted">${fmtTime(s.checked_at)}</td>
          <td>${s.status === 'alive' ? '<button class="icon-del" data-use-site="' + esc(s.host) + '">Use</button>' : ''}</td>
        </tr>`;
      }).join('');
    }
    $('#sitesPagerInfo').textContent = 'Page ' + v.page + ' of ' + v.pages + ' · ' + v.total + ' sites';
    $('#sitesPrev').disabled = v.page <= 1;
    $('#sitesNext').disabled = v.page >= v.pages;
  }

  function selectSite(host) {
    const sel = $('#siteSelect');
    if (!Array.from(sel.options).some((o) => o.value === host)) {
      const o = document.createElement('option');
      o.value = host;
      o.textContent = host;
      sel.appendChild(o);
    }
    sel.value = host;
    location.hash = '#/checker';
    toast('Site locked: ' + host, 'ok');
  }

  function bindSites() {
    $('#siteSearch').addEventListener('input', () => {
      clearTimeout(state._searchTimer);
      state._searchTimer = setTimeout(() => {
        state.sitesView.q = $('#siteSearch').value.trim().toLowerCase();
        state.sitesView.page = 1;
        loadSites();
      }, 280);
    });
    $('#siteFilter').addEventListener('change', () => {
      state.sitesView.status = $('#siteFilter').value;
      state.sitesView.page = 1;
      loadSites();
    });
    $('#sitesPrev').addEventListener('click', () => {
      if (state.sitesView.page > 1) { state.sitesView.page--; loadSites(); }
    });
    $('#sitesNext').addEventListener('click', () => {
      if (state.sitesView.page < state.sitesView.pages) { state.sitesView.page++; loadSites(); }
    });
    $('#scanBtn').addEventListener('click', async () => {
      try {
        const r = await api('/api/sites/scan', { method: 'POST', body: { concurrency: 40 } });
        updateSitesSummary(r);
        toast(r.scanning ? 'Scan started — probing storefronts' : 'Scan started', 'ok');
        state._sitesTick = 0;
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#scanStopBtn').addEventListener('click', async () => {
      try {
        await api('/api/sites/scan/stop', { method: 'POST', body: {} });
        toast('Stopping scan…', 'warn');
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#sitesBody').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-use-site]');
      if (btn) selectSite(btn.dataset.useSite);
    });
  }

  /* ------------------------------------------------------------------ proxies */
  function updateProxiesSummary(s) {
    if (!s) return;
    $('#pxTotal').textContent = 'Total ' + s.total;
    $('#pxWorking').textContent = 'Working ' + s.working;
    $('#pxDead').textContent = 'Dead ' + s.dead;
    $('#pxUnchecked').textContent = 'Unchecked ' + s.unchecked;
    if (!s.validating) {
      $('#proxySpinner').classList.remove('on');
      $('#validateProxiesBtn').disabled = false;
      const p = s.progress || {};
      if (p.done) {
        $('#proxyText').textContent = 'Last validation: ' + p.done + '/' + p.total + ' checked · ' + s.working + ' working';
      } else {
        $('#proxyText').textContent = 'Idle — ' + s.working + ' working of ' + s.total + ' proxies';
      }
      const pct = s.total ? Math.round(((s.total - s.unchecked) / s.total) * 100) : 0;
      $('#proxyFill').style.width = pct + '%';
    }
  }

  function renderProxyProgress(p) {
    if (!p) return;
    $('#proxySpinner').classList.add('on');
    $('#validateProxiesBtn').disabled = true;
    $('#proxyText').textContent = 'Validating ' + p.done + '/' + p.total + ' · ' + p.working + ' working';
    $('#proxyFill').style.width = (p.total ? Math.round((p.done / p.total) * 100) : 0) + '%';
  }

  function renderProxiesTable(rows) {
    const body = $('#proxiesBody');
    $('#proxiesEmpty').classList.toggle('hidden', rows.length > 0);
    if (!rows.length) { body.innerHTML = ''; return; }
    body.innerHTML = rows.map((p) => {
      const label = p.status === 'working' ? 'WORKING' : p.status === 'dead' ? 'DEAD' : 'UNCHECKED';
      return `<tr>
        <td class="host-cell">${esc(p.label)}</td>
        <td><span class="status-pill ${p.status}"><i></i>${label}</span></td>
        <td class="num">${esc(p.exit_ip || '—')}</td>
        <td class="num">${p.ms ? p.ms + ' ms' : '—'}</td>
        <td class="muted">${fmtTime(p.checked_at)}</td>
        <td class="title-cell" title="${esc(p.error)}">${esc(p.error || '—')}</td>
        <td><button class="icon-del" data-del-proxy="${esc(p.raw)}">Remove</button></td>
      </tr>`;
    }).join('');
  }

  async function loadProxies() {
    try {
      const data = await api('/api/proxies');
      state.proxyEntries = data.proxies || [];
      updateProxiesSummary(data.summary);
      renderProxiesTable(state.proxyEntries);
      updateProxySelect();
      if (data.summary.validating) renderProxyProgress(data.summary.progress);
    } catch (e) {}
  }

  async function loadProxiesQuiet() {
    try {
      const data = await api('/api/proxies');
      state.proxyEntries = data.proxies || [];
      updateProxySelect();
      if (state.page === 'proxies') {
        renderProxiesTable(state.proxyEntries);
        updateProxiesSummary(data.summary);
      }
    } catch (e) {}
  }

  function bindProxies() {
    $('#addProxiesBtn').addEventListener('click', async () => {
      const text = $('#proxyInput').value;
      if (!text.trim()) { toast('Paste proxies first', 'warn'); return; }
      try {
        const r = await api('/api/proxies', { method: 'POST', body: { text: text } });
        $('#proxyInput').value = '';
        toast('Added ' + r.added + ' prox' + (r.added === 1 ? 'y' : 'ies') + (r.added ? '' : ' (duplicates or invalid lines skipped)'), r.added ? 'ok' : 'warn');
        await loadProxies();
        refreshGlobal();
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#validateProxiesBtn').addEventListener('click', async () => {
      try {
        const r = await api('/api/proxies/validate', { method: 'POST', body: {} });
        state.proxies = r.summary;
        state.proxies.validating = true;
        renderProxyProgress(r.summary.progress || { done: 0, total: r.summary.total, working: 0 });
        toast(r.started ? 'Proxy validation started' : 'Validation already running', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#proxiesBody').addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-del-proxy]');
      if (!btn) return;
      try {
        await api('/api/proxies/delete', { method: 'POST', body: { raw: btn.dataset.delProxy } });
        await loadProxies();
        refreshGlobal();
      } catch (e) { toast(e.message, 'err'); }
    });
  }

  /* ------------------------------------------------------------------ fix card */
  function luhn(num) {
    let sum = 0, dbl = false;
    for (let i = num.length - 1; i >= 0; i--) {
      let d = num.charCodeAt(i) - 48;
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      dbl = !dbl;
    }
    return num.length >= 12 && sum % 10 === 0;
  }

  function tokenizeLine(raw) {
    const parts = String(raw).trim().split(/\s+/);
    const tokens = [];
    for (const p of parts) {
      const segs = p.split(/[|,;]+/).filter(Boolean);
      for (const s of segs) {
        if (/^\d{1,2}\/\d{2,4}$/.test(s)) tokens.push.apply(tokens, s.split('/'));
        else tokens.push(s);
      }
    }
    return tokens;
  }

  function normalizeLine(raw) {
    const tokens = tokenizeLine(raw);
    if (tokens.length < 4) return { error: 'need cc, mm, yy, cvv' };
    const mmTok = tokens[tokens.length - 3];
    const yyTok = tokens[tokens.length - 2];
    const cvvTok = tokens[tokens.length - 1];
    const cc = tokens.slice(0, tokens.length - 3).join('').replace(/\D/g, '');
    if (!/^\d{12,19}$/.test(cc)) return { error: 'bad card number' };
    if (!/^\d{1,2}$/.test(mmTok)) return { error: 'bad month' };
    const mm = parseInt(mmTok, 10);
    if (mm < 1 || mm > 12) return { error: 'month out of range' };
    if (!/^\d{2}$|^\d{4}$/.test(yyTok)) return { error: 'bad year' };
    let year = parseInt(yyTok, 10);
    if (yyTok.length === 2) year += 2000;
    if (year < 2020 || year > 2099) return { error: 'year out of range' };
    if (!/^\d{3,4}$/.test(cvvTok)) return { error: 'bad cvv' };
    return {
      card: cc + '|' + String(mm).padStart(2, '0') + '|' + String(year % 100).padStart(2, '0') + '|' + cvvTok,
      cc: cc, luhn: luhn(cc),
    };
  }

  function runFix() {
    const lines = $('#fixInput').value.split(/\r?\n/);
    const out = [];
    const issues = [];
    let valid = 0, luhnOk = 0, rejected = 0;
    let firstCc = '';
    lines.forEach((line, idx) => {
      const raw = line.trim();
      if (!raw) return;
      const r = normalizeLine(raw);
      if (r.error) {
        rejected++;
        issues.push({ bad: true, text: 'line ' + (idx + 1) + ': ' + r.error + ' — ' + raw.slice(0, 60) });
      } else {
        valid++;
        if (r.luhn) luhnOk++;
        if (!firstCc) firstCc = r.cc;
        out.push(r.card + (r.luhn ? '' : '  # luhn failed'));
        if (!r.luhn) issues.push({ bad: false, text: 'line ' + (idx + 1) + ': luhn check failed — ' + r.card });
      }
    });
    $('#fixOutput').value = out.join('\n');
    $('#fixValid').textContent = 'Valid ' + valid;
    $('#fixLuhn').textContent = 'Luhn passed ' + luhnOk;
    $('#fixInvalid').textContent = 'Rejected ' + rejected;
    $('#fixIssues').innerHTML = issues.map((i) => `<div class="fix-issue ${i.bad ? 'bad' : ''}">${esc(i.text)}</div>`).join('');
    if (firstCc && firstCc.length >= 6) lookupBin(firstCc.slice(0, 6));
    else resetBin();
    if (!valid) toast('No valid cards found', 'warn');
  }

  function resetBin() {
    $('#binPrefix').textContent = '—';
    ['#binScheme', '#binType', '#binBrand', '#binBank', '#binCountry'].forEach((id) => { $(id).textContent = '—'; });
    $('#binNote').textContent = "First valid card's first 6 digits are looked up automatically.";
  }

  async function lookupBin(prefix) {
    $('#binPrefix').textContent = prefix;
    ['#binScheme', '#binType', '#binBrand', '#binBank', '#binCountry'].forEach((id) => { $(id).textContent = '…'; });
    $('#binNote').textContent = 'Looking up BIN…';
    try {
      const d = await api('/api/bin/' + prefix);
      $('#binScheme').textContent = d.scheme || '—';
      $('#binType').textContent = d.type || '—';
      $('#binBrand').textContent = d.brand || '—';
      $('#binBank').textContent = d.bank || '—';
      $('#binCountry').textContent = ((d.flag || '') + ' ' + (d.country || '')).trim() || '—';
      $('#binNote').textContent = 'BIN data from public lookup (handyapi / binlist).';
    } catch (e) {
      ['#binScheme', '#binType', '#binBrand', '#binBank', '#binCountry'].forEach((id) => { $(id).textContent = '—'; });
      $('#binNote').textContent = 'No BIN data found for ' + prefix;
    }
  }

  function bindFix() {
    $('#fixBtn').addEventListener('click', runFix);
    $('#fixCopy').addEventListener('click', async () => {
      const out = $('#fixOutput').value;
      if (!out) { toast('Nothing to copy', 'warn'); return; }
      await copyText(out);
      toast('Output copied', 'ok');
    });
    $('#fixClear').addEventListener('click', () => {
      $('#fixInput').value = '';
      $('#fixOutput').value = '';
      $('#fixIssues').innerHTML = '';
      $('#fixValid').textContent = 'Valid 0';
      $('#fixLuhn').textContent = 'Luhn passed 0';
      $('#fixInvalid').textContent = 'Rejected 0';
      resetBin();
    });
  }

  /* ------------------------------------------------------------------ people */
  async function loadPeople(kind) {
    try {
      const d = await api('/api/people/' + kind);
      renderPeople(kind, d.rows || []);
    } catch (e) {}
  }

  function renderPeople(kind, rows) {
    const tbody = $(kind === 'users' ? '#usersBody' : '#adminsBody');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center;padding:24px">Nobody here yet.</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((r) => `<tr>
      <td class="host-cell">${esc(r.name)}</td>
      <td class="muted">${esc(r.email || '—')}</td>
      <td>${esc(r.role || '—')}</td>
      <td class="muted">${fmtTime(r.created_at)}</td>
      <td><button class="icon-del" data-del-person="${esc(r.id)}" data-kind="${kind}">Remove</button></td>
    </tr>`).join('');
  }

  async function addPerson(kind) {
    const prefix = kind === 'users' ? 'user' : 'admin';
    const name = $('#' + prefix + 'Name').value.trim();
    const email = $('#' + prefix + 'Email').value.trim();
    const role = $('#' + prefix + 'Role').value.trim();
    if (!name) { toast('Name is required', 'warn'); return; }
    try {
      const d = await api('/api/people/' + kind, { method: 'POST', body: { name: name, email: email, role: role } });
      renderPeople(kind, d.rows || []);
      $('#' + prefix + 'Name').value = '';
      $('#' + prefix + 'Email').value = '';
      $('#' + prefix + 'Role').value = '';
      toast('Added ' + name, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }

  function bindPeople() {
    $('#addUserBtn').addEventListener('click', () => addPerson('users'));
    $('#addAdminBtn').addEventListener('click', () => addPerson('admins'));
    document.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-del-person]');
      if (!btn) return;
      const kind = btn.dataset.kind;
      try {
        const d = await api('/api/people/' + kind + '/delete', { method: 'POST', body: { id: btn.dataset.delPerson } });
        renderPeople(kind, d.rows || []);
      } catch (e) { toast(e.message, 'err'); }
    });
  }

  /* ------------------------------------------------------------------ global tick */
  async function globalTick() {
    state._tick++;
    const d = new Date();
    $('#clock').textContent = d.toLocaleTimeString([], { hour12: false });

    if (state.sites.scanning && state.page === 'sites') {
      try {
        const s = await api('/api/sites/status');
        updateSitesSummary(s);
        state._sitesTick++;
        if (state._sitesTick % 3 === 0) loadSites();
      } catch (e) {}
    }

    if (state.proxies.validating) {
      try {
        const s = await api('/api/proxies/status');
        state.proxies = s.summary;
        updateProxiesSummary({ ...s.summary, validating: s.summary.validating });
        if (state.page === 'proxies') {
          state.proxyEntries = s.proxies || [];
          renderProxiesTable(state.proxyEntries);
        }
        if (s.summary.validating) {
          renderProxyProgress(s.summary.progress);
        } else {
          state.proxies.validating = false;
          toast('Proxy validation done — ' + s.summary.working + ' working', s.summary.working ? 'ok' : 'warn');
          loadProxiesQuiet();
          refreshGlobal();
        }
      } catch (e) {}
    }

    if (state._tick % 4 === 0) refreshGlobal();
  }

  function init() {
    if (DEMO_ENABLED) {
      const chip = document.createElement('span');
      chip.className = 'chip chip-gold';
      chip.title = 'Static demo on GitHub Pages — results are simulated, not live checks. Run the Python backend for real checks.';
      chip.innerHTML = '<i class="dot dot-gold"></i><span>Demo mode</span>';
      $('.top-status').insertBefore(chip, $('.top-status').firstChild);
      $('#progressText').textContent = 'Demo mode — simulated results, no live checks';
      const sub = document.createElement('div');
      sub.className = 'panel-sub';
      sub.style.marginTop = '2px';
      sub.textContent = 'Simulated results for UI preview. Run the Python backend for live checks.';
      $('.results-title').after(sub);
    }
    bindChecker();
    bindDashboard();
    bindSites();
    bindProxies();
    bindFix();
    bindPeople();
    window.addEventListener('hashchange', route);
    route();
    refreshGlobal();
    loadProxiesQuiet();
    setInterval(globalTick, 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
