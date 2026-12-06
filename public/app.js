/* Daykeeper front end — plain JavaScript, no build step. */
(function () {
  'use strict';

  // ---------- state ----------
  const S = {
    config: null,
    lang: 'en',
    token: null,
    user: null,
    view: 'today',
    calYear: 0,
    calMonth: 0, // 0-11
    skyYear: 0,
    yearCache: {},
    myDates: new Set(),
    pendingIncomplete: null,
  };

  // ---------- small helpers ----------
  const $ = (s) => document.querySelector(s);
  const pad = (n) => String(n).padStart(2, '0');
  const isPiBrowser = /PiBrowser/i.test(navigator.userAgent);

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    kids.flat().forEach((c) => { if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return n;
  }

  function dict() { return window.I18N[S.lang] || window.I18N.en; }
  function t(key, vars) {
    const d = dict();
    let s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), d);
    if (s === undefined) s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), window.I18N.en) || key;
    if (typeof s === 'string' && vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ''));
    return s;
  }
  function errText(code) {
    const d = dict().errors || {};
    const s = d[code] || d.generic || 'Error';
    return s.replace('{min}', S.config ? S.config.minPrice : 1);
  }

  function toDate(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
  function iso(y, m, d) { return `${y}-${pad(m + 1)}-${pad(d)}`; }
  function localToday() { const n = new Date(); return iso(n.getFullYear(), n.getMonth(), n.getDate()); }
  function fmt(isoDate, opts) { return new Intl.DateTimeFormat(S.lang, { timeZone: 'UTC', ...opts }).format(toDate(isoDate)); }
  const fmtLong = (d) => fmt(d, { year: 'numeric', month: 'long', day: 'numeric' });
  const fmtWeekday = (d) => fmt(d, { weekday: 'long' });
  const fmtPi = (n) => String(Number(n)).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

  let toastTimer;
  function toast(msg) {
    const b = $('#toast');
    b.textContent = msg;
    b.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { b.hidden = true; }, 3800);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (S.token) headers.Authorization = 'Bearer ' + S.token;
    const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok || data.ok === false) {
      const e = new Error(data.error || 'generic');
      e.code = data.error || 'generic';
      throw e;
    }
    return data;
  }

  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } return null; }

  // ---------- language ----------
  function pickLang() {
    const saved = store('dk_lang');
    if (saved && window.I18N[saved]) return saved;
    const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
    return window.I18N[nav] ? nav : 'en';
  }
  function applyStatic() {
    document.documentElement.lang = S.lang;
    document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = t(n.getAttribute('data-t')); });
    const sel = $('#lang');
    sel.replaceChildren(...window.LANGS.map((l) => el('option', { value: l.code, selected: l.code === S.lang }, l.label)));
    const wd = $('#weekdays');
    const base = new Date(Date.UTC(2023, 0, 1)); // a Sunday
    wd.replaceChildren(...Array.from({ length: 7 }, (_, i) => el('div', null, new Intl.DateTimeFormat(S.lang, { weekday: 'short', timeZone: 'UTC' }).format(new Date(base.getTime() + i * 864e5)))));
    renderUser();
  }

  // ---------- Pi sign-in ----------
  function renderUser() {
    const btn = $('#loginBtn');
    const chip = $('#userChip');
    if (S.user) {
      btn.hidden = true;
      chip.hidden = false;
      chip.textContent = '@' + S.user.username;
    } else {
      btn.hidden = false;
      chip.hidden = true;
      btn.textContent = t('login');
    }
  }

  function withTimeout(p, ms) {
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
  }

  async function login() {
    const btn = $('#loginBtn');
    btn.disabled = true;
    btn.textContent = t('loggingIn');
    try {
      if (S.config.devMode && !isPiBrowser) {
        const name = new URLSearchParams(location.search).get('dev') || 'devkeeper';
        S.token = 'dev:' + name;
      } else {
        if (!window.Pi) throw new Error('no_pi');
        const auth = await withTimeout(window.Pi.authenticate(['username', 'payments'], (p) => { S.pendingIncomplete = p; }), 15000);
        S.token = auth.accessToken;
      }
      const me = await api('/api/me', { method: 'POST' });
      S.user = me.user;
      $('#piNotice').hidden = true;
      if (S.pendingIncomplete) {
        const p = S.pendingIncomplete;
        S.pendingIncomplete = null;
        api('/api/payments/incomplete', { method: 'POST', body: { payment: p } })
          .then((r) => { if (r.resolved === 'completed' && r.date) { toast(t('keptSuccess', { date: fmtLong(r.date) })); refreshAll(); } })
          .catch(() => {});
      }
      await loadMyDates();
      refreshAll();
    } catch (e) {
      S.token = null;
      $('#piNotice').hidden = false;
    } finally {
      btn.disabled = false;
      renderUser();
    }
  }

  async function loadMyDates() {
    if (!S.user) { S.myDates = new Set(); return []; }
    const r = await api('/api/my-days');
    S.myDates = new Set(r.days.map((d) => d.date));
    return r.days;
  }

  async function ensureLogin() {
    if (S.user) return true;
    await login();
    return Boolean(S.user);
  }

  // ---------- data ----------
  async function yearMap(y, force) {
    if (!force && S.yearCache[y]) return S.yearCache[y];
    const r = await api('/api/year/' + y);
    S.yearCache[y] = r.days;
    return r.days;
  }

  // ---------- views ----------
  function show(view) {
    S.view = view;
    document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === view)));
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== 'view-' + view; });
    // The tab buttons sit right under the star calendar on Today, and at the top of the other pages.
    const nav = $('.tabs');
    if (view === 'today') $('#sky').after(nav); else $('#view-' + view).prepend(nav);
    const head = $('.top');
    if (head) document.documentElement.style.setProperty('--head', head.offsetHeight + 'px');
    if (view === 'today') renderToday();
    if (view === 'calendar') renderCalendar();
    if (view === 'mine') renderMine();
    if (view === 'about') renderAbout();
    window.scrollTo(0, 0);
  }
  function refreshAll() { S.yearCache = {}; show(S.view); }

  // Everyone's days (set on the server): nobody keeps them, anyone can leave a wish.
  function commonOf(date) {
    return (S.config.commonDays || []).find((c) => c.date === date || (c.md && c.md === date.slice(5))) || null;
  }
  function commonName(c) { return t('common_' + c.id); }

  function badgeChip(badge, streak) {
    if (!badge) return null;
    const label = { silver: t('badgeSilver'), gold: t('badgeGold'), legend: t('badgeLegend') }[badge];
    return el('span', { class: 'chip ' + badge }, `${badge === 'legend' ? '👑' : '🏅'} ${label} · ${t('streakSilver', { n: streak })}`);
  }

  function keeperCard(info) {
    const d = info.day;
    return el('div', { class: 'keeper-card' },
      el('div', { class: 'muted small' }, t('keeper')),
      el('div', { class: 'keeper-name' }, '@' + d.username),
      d.message ? el('p', { class: 'keeper-msg' }, `“${d.message}”`) : null,
      el('div', { class: 'chips' },
        el('span', { class: 'chip gold' }, '✦ ' + t('keptWith', { amount: fmtPi(d.amount) })),
        el('span', { class: 'chip' }, t('keeperNo', { n: d.serial })),
        badgeChip(info.badge, info.streak),
        el('span', { class: 'chip' }, '🎉 ' + t('cheers', { n: info.cheers }))));
  }

  // ---------- "A year of stars": every day of the year as a star ----------
  async function renderSky() {
    const box = $('#sky');
    const y = S.skyYear;
    const { yearMin, yearMax } = S.config;
    let map = {};
    try { map = await yearMap(y); } catch { /* offline */ }
    if (S.skyYear !== y) return;
    const today = localToday();
    const isLeap = new Date(Date.UTC(y, 1, 29)).getUTCMonth() === 1;
    const total = isLeap ? 366 : 365;
    const kept = Object.keys(map).length;
    const rows = [];
    for (let m = 0; m < 12; m++) {
      const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      const cells = [el('span', { class: 'sky-m', 'aria-hidden': 'true' }, String(m + 1))];
      for (let d = 1; d <= 31; d++) {
        if (d > days) { cells.push(el('span', { class: 'star void', 'aria-hidden': 'true' })); continue; }
        const date = iso(y, m, d);
        const who = map[date];
        const mine = S.myDates.has(date);
        const common = !who && commonOf(date);
        cells.push(el('button', {
          type: 'button',
          class: 'star' + (who ? ' lit' : '') + (common ? ' common' : '') + (mine ? ' mine' : '') + (date === today ? ' now' : ''),
          style: who || common ? `--tw:${((d * 7 + m * 13) % 30) / 10}s` : null,
          'aria-label': `${fmtLong(date)} — ${mine ? t('cellMine') : who ? t('cellKept', { name: who }) : common ? t('cellCommon', { name: commonName(common) }) : t('cellFree')}`,
          onclick: () => openDay(date),
        }));
      }
      rows.push(el('div', { class: 'sky-row' }, ...cells));
    }
    box.replaceChildren(
      el('div', { class: 'sky-head' },
        el('button', { class: 'sky-nav', type: 'button', disabled: y <= yearMin, 'aria-label': t('prevYear'), onclick: () => { S.skyYear--; renderSky(); } }, '‹'),
        el('div', { class: 'sky-title' },
          el('b', null, String(y)),
          el('span', null, t('skyCount', { n: kept, total })),
          el('span', { class: 'sky-live' }, el('i', { 'aria-hidden': 'true' }), t('skyLive'))),
        el('button', { class: 'sky-nav', type: 'button', disabled: y >= yearMax, 'aria-label': t('nextYear'), onclick: () => { S.skyYear++; renderSky(); } }, '›')),
      el('div', { class: 'sky-grid', role: 'group', 'aria-label': t('skyTitle', { year: y }) }, ...rows),
      el('p', { class: 'sky-hint' }, t('skyHint')));
  }

  async function renderToday() {
    renderSky();
    const today = localToday();
    const hero = $('#todayHero');
    hero.replaceChildren(
      el('p', { class: 'eyebrow' }, t('todayIs')),
      el('p', { class: 'big-date' }, fmtLong(today)),
      el('p', { class: 'weekday' }, fmtWeekday(today)));
    try {
      const info = await api('/api/day/' + today);
      if (!info.kept && info.common) {
        hero.append(commonCard(info.common, info.together),
          el('button', { class: 'btn btn-silver btn-block', type: 'button', style: 'margin-top:10px', onclick: () => openDay(today) }, '🤝 ' + t('commonJoin')));
      } else if (info.kept) {
        hero.append(el('p', { class: 'eyebrow' }, '☀ ' + t('todayKeptBy')), keeperCard(info),
          el('button', { class: 'btn btn-ghost btn-block', type: 'button', style: 'margin-top:10px', onclick: () => openDay(today) }, t('open')));
      } else {
        hero.append(el('p', { style: 'font-weight:700;margin:0' }, t('todayFree')), el('p', { class: 'muted' }, t('todayFreeSub')),
          el('button', { class: 'btn btn-gold', type: 'button', onclick: () => openDay(today) }, '✦ ' + t('keepThisDay')));
      }
    } catch { /* offline */ }

    api('/api/stats').then((s) => {
      $('#stats').replaceChildren(
        el('div', { class: 'stat' }, el('b', null, s.daysKept), el('span', null, t('statsDays'))),
        el('div', { class: 'stat' }, el('b', null, s.keepers), el('span', null, t('statsKeepers'))));
    }).catch(() => {});

    api('/api/same-day/' + today.slice(5)).then((r) => {
      const nowY = Number(today.slice(0, 4));
      const pills = Object.entries(r.years).map(([y, name]) => {
        const date = `${y}-${today.slice(5)}`;
        const mine = S.myDates.has(date);
        return el('button', {
          type: 'button',
          class: 'year-pill' + (name ? ' kept' : '') + (!name && commonOf(date) ? ' common' : '') + (mine ? ' mine' : '') + (Number(y) === nowY ? ' now' : ''),
          'aria-label': `${fmtLong(date)} — ${name ? t('cellKept', { name }) : commonOf(date) ? t('cellCommon', { name: commonName(commonOf(date)) }) : t('cellFree')}`,
          onclick: () => openDay(date),
        }, y);
      });
      const strip = $('#sameDay');
      strip.replaceChildren(...pills);
      const cur = strip.querySelector('.now');
      if (cur) strip.scrollLeft = cur.offsetLeft - strip.clientWidth / 2 + cur.clientWidth / 2;
    }).catch(() => {});

    // the next 7 days
    const days = [];
    const start = toDate(today);
    for (let i = 0; i < 7; i++) {
      const d = new Date(start.getTime() + i * 864e5);
      days.push(iso(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
    const years = [...new Set(days.map((d) => Number(d.slice(0, 4))))].filter((y) => y <= S.config.yearMax);
    Promise.all(years.map((y) => yearMap(y))).then(() => {
      const items = days.filter((d) => (S.yearCache[Number(d.slice(0, 4))] || {})[d]).map((d) =>
        el('li', null, el('button', { type: 'button', onclick: () => openDay(d) },
          el('span', null, fmt(d, { month: 'short', day: 'numeric', weekday: 'short' })),
          el('b', null, '@' + S.yearCache[Number(d.slice(0, 4))][d]))));
      $('#weekList').replaceChildren(...(items.length ? items : [el('li', { class: 'muted small' }, t('weekEmpty'))]));
    }).catch(() => {});
  }

  async function renderCalendar() {
    const { yearMin, yearMax } = S.config;
    const y = S.calYear;
    const m = S.calMonth;
    $('#monthLabel').textContent = new Intl.DateTimeFormat(S.lang, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m, 1)));
    $('#prevMonth').disabled = y === yearMin && m === 0;
    $('#nextMonth').disabled = y === yearMax && m === 11;
    const ys = $('#yearSel');
    if (ys.options.length !== yearMax - yearMin + 1) {
      ys.replaceChildren(...Array.from({ length: yearMax - yearMin + 1 }, (_, i) => el('option', { value: yearMin + i }, yearMin + i)));
    }
    ys.value = String(y);
    const jd = $('#jumpDate');
    jd.min = `${yearMin}-01-01`;
    jd.max = `${yearMax}-12-31`;

    let map = {};
    try { map = await yearMap(y); } catch { /* offline */ }
    if (S.calYear !== y || S.calMonth !== m) return; // user moved on

    const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
    const total = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const today = localToday();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push(el('div', { class: 'cell blank', 'aria-hidden': 'true' }));
    let keptN = 0;
    for (let d = 1; d <= total; d++) {
      const date = iso(y, m, d);
      const who = map[date];
      const mine = S.myDates.has(date);
      if (who) keptN++;
      const common = !who && commonOf(date);
      const label = `${fmtLong(date)} — ${mine ? t('cellMine') : who ? t('cellKept', { name: who }) : common ? t('cellCommon', { name: commonName(common) }) : t('cellFree')}`;
      cells.push(el('button', {
        type: 'button', role: 'gridcell',
        class: 'cell' + (who ? ' kept' : '') + (common ? ' common' : '') + (mine ? ' mine' : '') + (date === today ? ' today' : ''),
        'aria-label': label, onclick: () => openDay(date),
      }, el('span', { class: 'n' }, d), who ? el('span', { class: 'who' }, mine ? '★' : '@' + who) : common ? el('span', { class: 'who' }, t('commonShort')) : null));
    }
    $('#grid').replaceChildren(...cells);
    $('#keptCount').textContent = t('keptCount', { n: keptN, total });
  }

  function moveMonth(delta) {
    let m = S.calMonth + delta;
    let y = S.calYear;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }
    if (y < S.config.yearMin || y > S.config.yearMax) return;
    S.calMonth = m;
    S.calYear = y;
    renderCalendar();
  }

  async function renderMine() {
    const box = $('#mine');
    if (!S.user) {
      box.replaceChildren(el('div', { class: 'card' }, el('p', null, t('mineLogin')),
        el('button', { class: 'btn btn-primary', type: 'button', onclick: login }, t('login'))));
      return;
    }
    let days = [];
    try { days = await loadMyDates(); } catch { /* offline */ }
    if (!days.length) {
      box.replaceChildren(el('div', { class: 'card' }, el('p', null, t('mineEmpty')),
        el('button', { class: 'btn btn-gold', type: 'button', onclick: () => show('calendar') }, '▦ ' + t('tabCalendar'))));
      return;
    }
    const best = Math.max(...days.map((d) => d.streak));
    box.replaceChildren(
      el('div', { class: 'mine-sum' },
        el('div', { class: 'stat' }, el('b', null, days.length), el('span', null, t('mineTotal'))),
        el('div', { class: 'stat' }, el('b', null, best), el('span', null, t('mineBest')))),
      el('ul', { class: 'list', style: 'margin-top:12px' }, ...days.map((d) => el('li', { class: 'card day-item' },
        el('div', null,
          el('div', { class: 'd' }, fmtLong(d.date)),
          el('div', { class: 'chips' },
            el('span', { class: 'chip gold' }, '✦ ' + t('keptWith', { amount: fmtPi(d.amount) })),
            badgeChip(d.badge, d.streak))),
        el('div', { class: 'row', style: 'flex:none;flex-direction:column;gap:6px' },
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => openDay(d.date) }, t('open')),
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => showCertificate(d) }, t('certificate')))))));
  }

  function renderAbout() {
    const c = S.config;
    $('#about').replaceChildren(
      el('h2', null, t('aboutTitle')),
      el('ol', { class: 'steps' },
        el('li', null, el('span', { class: 'num' }, '1'), el('div', null, el('b', null, t('about1t')), el('div', { class: 'muted' }, t('about1', { min: c.yearMin, max: c.yearMax })))),
        el('li', null, el('span', { class: 'num' }, '2'), el('div', null, el('b', null, t('about2t')), el('div', { class: 'muted' }, t('about2', { min: fmtPi(c.minPrice) })))),
        el('li', null, el('span', { class: 'num' }, '3'), el('div', null, el('b', null, t('about3t')), el('div', { class: 'muted' }, t('about3'))))),
      el('h2', null, t('rulesTitle')),
      el('ul', { class: 'rules' }, ...t('rules').map((r) => el('li', null, r))),
      el('p', { class: 'small' }, el('a', { href: '/privacy.html' }, t('privacy')), ' · ', el('a', { href: '/terms.html' }, t('terms'))));
    renderTransparency();
  }

  async function renderTransparency() {
    const box = $('#transparency');
    let d;
    try { d = await api('/api/transparency'); } catch { box.replaceChildren(); return; }
    const catName = (k) => t('alloc_' + k);
    const rows = d.allocation.map((a) => el('li', null,
      el('span', { class: 'alloc-dot alloc-' + a.key, 'aria-hidden': 'true' }),
      el('span', null, el('b', null, `${catName(a.key)} · ${a.pct}%`), el('small', { class: 'muted' }, t('allocDesc_' + a.key))),
      el('span', { class: 'alloc-num' }, el('span', null, t('allocAllocated', { n: fmtPi(a.allocatedPi) })), el('small', { class: 'muted' }, t('allocUsed', { n: fmtPi(a.usedPi) })))));
    const recs = d.records.length ? el('ul', { class: 'wishes' }, ...d.records.map((r) => el('li', null,
      el('div', null,
        el('b', null, `${new Intl.DateTimeFormat(S.lang, { dateStyle: 'medium' }).format(new Date(r.at))} · ${catName(r.category)} · ${fmtPi(r.amount)} Pi`),
        r.note || '',
        r.txid ? el('div', null, el('a', { class: 'small', href: `https://blockexplorer.minepi.com/mainnet/transactions/${encodeURIComponent(r.txid)}`, target: '_blank', rel: 'noopener' }, '⛓ ' + t('onChainShort'))) : null),
      S.user && S.user.isAdmin ? el('button', { class: 'link-btn', type: 'button', onclick: async () => {
        try { await api('/api/admin/spend/' + r.id, { method: 'DELETE' }); renderTransparency(); } catch (e) { toast(errText(e.code)); }
      } }, t('delete')) : null))) : el('p', { class: 'muted small' }, t('allocNoRecords'));

    const parts = [
      el('h2', null, t('transTitle')),
      el('p', { class: 'muted small', style: 'margin-top:0' }, t('transSub')),
      el('div', { class: 'stats', style: 'margin:10px 0' },
        el('div', { class: 'stat' }, el('b', null, fmtPi(d.totalPi)), el('span', null, t('transTotal'))),
        el('div', { class: 'stat' }, el('b', null, d.daysKept), el('span', null, t('statsDays')))),
      el('ul', { class: 'alloc' }, ...rows),
      el('h3', { style: 'margin-top:14px' }, t('transRecords')),
      recs,
    ];
    if (S.user && S.user.isAdmin) {
      const cat = el('select', { 'aria-label': t('adminCategory') }, ...d.allocation.map((a) => el('option', { value: a.key }, catName(a.key))));
      const amt = el('input', { type: 'number', step: 'any', min: '0', placeholder: 'Pi', 'aria-label': 'Pi' });
      const note = el('input', { type: 'text', maxlength: 100, placeholder: t('adminNote'), 'aria-label': t('adminNote') });
      const tx = el('input', { type: 'text', maxlength: 100, placeholder: 'txid', 'aria-label': 'txid' });
      parts.push(el('form', { class: 'card admin-form', onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/spend', { method: 'POST', body: { category: cat.value, amount: Number(amt.value), note: note.value, txid: tx.value } });
          renderTransparency();
        } catch (er) { toast(errText(er.code)); }
      } }, el('b', null, '🔧 ' + t('adminAdd')), cat, amt, note, tx, el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, t('save'))));
    }
    box.replaceChildren(...parts);
  }

  // ---------- day sheet ----------
  let lastFocus = null;
  function openSheet(children) {
    lastFocus = document.activeElement;
    $('#sheetBody').replaceChildren(...children);
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => { const f = $('#sheet .sheet-close'); if (f) f.focus(); }, 30);
  }
  function closeSheet() {
    $('#sheet').hidden = true;
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  async function openDay(date) {
    let info;
    try { info = await api('/api/day/' + date); } catch (e) { toast(errText(e.code)); return; }
    const head = [
      el('h2', { class: 'title', id: 'sheetTitle' }, fmtLong(date)),
      el('p', { class: 'muted', style: 'margin:0' }, fmtWeekday(date)),
    ];
    if (!info.kept && info.common) openSheet([...head, commonView(date, info)]);
    else if (!info.kept) openSheet([...head, adoptForm(date, info)]);
    else openSheet([...head, keptView(date, info)]);
  }

  // The silver card for an everyone's day.
  function commonCard(c, together) {
    return el('div', { class: 'common-card' },
      el('div', { class: 'common-icon', 'aria-hidden': 'true' }, c.icon),
      el('div', { class: 'common-eyebrow' }, '✧ ' + t('commonTitle') + ' ✧'),
      el('div', { class: 'common-name' }, commonName(c)),
      el('p', { class: 'common-why' }, t('commonWhy_' + c.id)),
      el('div', { class: 'chips', style: 'justify-content:center' },
        el('span', { class: 'chip silver-chip' }, c.md ? t('commonEvery') : t('commonOnce')),
        together === undefined ? null : el('span', { class: 'chip silver-chip' }, '🤝 ' + t('commonTogether', { n: together }))));
  }

  function commonView(date, info) {
    return el('div', { class: 'stack' },
      commonCard(info.common, info.together),
      el('p', { class: 'card small', style: 'margin:0' }, t('commonRule')),
      wishSection(date, info, { title: t('commonWishTitle'), ph: t('commonWishPh'), empty: t('commonNoWishes') }));
  }

  function wishSection(date, info, txt) {
    const v = info.viewer || {};
    const wishInput = el('input', { type: 'text', maxlength: S.config.limits.wish, placeholder: txt.ph, 'aria-label': txt.ph });
    const wishForm = v.wished ? el('p', { class: 'muted small' }, t('wishOnce')) : el('form', { class: 'wish-form', onsubmit: async (e) => {
      e.preventDefault();
      if (!wishInput.value.trim()) return;
      if (!(await ensureLogin())) return;
      try { await api(`/api/day/${date}/wish`, { method: 'POST', body: { text: wishInput.value } }); toast(t('wishDone')); openDay(date); } catch (er) { toast(errText(er.code)); }
    } }, wishInput, el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, t('send')));
    return el('div', { class: 'card' },
      el('h3', null, txt.title),
      wishForm,
      info.wishes.length ? el('ul', { class: 'wishes' }, ...info.wishes.map((w) => el('li', null,
        el('div', null, el('b', null, '@' + w.username), w.text),
        (v.isOwner || v.isAdmin || w.mine) ? el('button', { class: 'link-btn', type: 'button', onclick: async () => {
          try { await api(`/api/day/${date}/wish/${w.id}`, { method: 'DELETE' }); openDay(date); } catch (e) { toast(errText(e.code)); }
        } }, t('delete')) : null))) : el('p', { class: 'muted small' }, txt.empty));
  }

  function adoptForm(date, info, init) {
    const c = S.config;
    const d0 = init || {};
    if (info.reserved) return el('div', { class: 'stack' }, el('p', { class: 'card' }, t('reservedNow')));
    const minS = fmtPi(c.minPrice);
    const amount = el('input', { id: 'amt', type: 'number', inputmode: 'decimal', min: c.minPrice, max: c.maxPrice, step: 'any', value: d0.amount ? fmtPi(d0.amount) : minS, required: true, 'aria-describedby': 'amtHelp' });
    const msg = el('textarea', { id: 'msg', maxlength: c.limits.message, placeholder: t('messagePh') }, d0.message || '');
    const msgCount = el('div', { class: 'counter', 'aria-hidden': 'true' }, `${[...(d0.message || '')].length}/${c.limits.message}`);
    msg.addEventListener('input', () => { msgCount.textContent = `${[...msg.value].length}/${c.limits.message}`; });
    const q = el('input', { id: 'q', type: 'text', maxlength: c.limits.question, placeholder: t('questionPh'), value: d0.question || '' });
    const opts = [1, 2, 3, 4].map((n) => el('input', { type: 'text', maxlength: c.limits.option, 'aria-label': t('optionLabel', { n }), placeholder: t('optionLabel', { n }), value: (d0.options || [])[n - 1] || '' }));
    const agree = el('input', { id: 'agree', type: 'checkbox', checked: Boolean(d0.agreed) });
    const submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', disabled: true }, '👁 ' + t('previewBtn'));
    const sync = () => {
      const v = Number(amount.value);
      const okAmt = Number.isFinite(v) && v >= c.minPrice && v <= c.maxPrice;
      submit.disabled = !(okAmt && agree.checked);
    };
    amount.addEventListener('input', sync);
    agree.addEventListener('change', sync);
    const quick = [c.minPrice, c.minPrice * 3, c.minPrice * 5, c.minPrice * 10].map((v) =>
      el('button', { type: 'button', onclick: () => { amount.value = fmtPi(v); sync(); } }, fmtPi(v) + ' Pi'));

    const form = el('form', { class: 'stack', onsubmit: (e) => {
      e.preventDefault();
      const question = q.value.trim();
      const options = question ? opts.map((o) => o.value.trim()).filter(Boolean) : [];
      if (question && options.length < 2) { toast(errText('need_two_options')); return; }
      showPreview(date, info, { amount: Number(amount.value), message: msg.value.trim(), question, options, agreed: true });
    } },
      el('p', { class: 'card', style: 'margin:0' }, '✦ ' + t('waiting')),
      el('div', { class: 'field' },
        el('label', { for: 'amt' }, t('amountLabel')),
        el('div', { class: 'amount-row' }, amount, el('span', null, 'Pi')),
        el('div', { class: 'quick' }, ...quick),
        el('small', { id: 'amtHelp', class: 'muted' }, t('amountHelp', { min: minS }))),
      el('div', { class: 'field' }, el('label', { for: 'msg' }, t('messageLabel')), msg, msgCount),
      el('details', { class: 'q', open: Boolean(d0.question) }, el('summary', null, t('addQuestion')),
        el('div', { class: 'field' }, el('label', { for: 'q' }, t('questionLabel')), q),
        el('div', { class: 'opts' }, ...opts)),
      el('label', { class: 'check', for: 'agree' }, agree, el('span', null, t('rulesCheck'))),
      submit);
    setTimeout(sync, 0);
    return form;
  }

  // Where the Pi goes, in plain numbers for a given amount.
  function allocationList(amount) {
    return el('ul', { class: 'alloc' }, ...(S.config.allocation || []).map((a) => el('li', null,
      el('span', { class: 'alloc-dot alloc-' + a.key, 'aria-hidden': 'true' }),
      el('span', null, el('b', null, t('alloc_' + a.key)), el('small', { class: 'muted' }, t('allocDesc_' + a.key))),
      el('span', { class: 'alloc-num' }, amount === undefined ? `${a.pct}%` : `${fmtPi(Math.round(amount * a.pct * 1e5) / 1e7)} Pi`))));
  }

  // Step 2: show exactly what the keeper will get, before paying.
  async function showPreview(date, info, draft) {
    const head = [
      el('h2', { class: 'title', id: 'sheetTitle' }, t('previewTitle')),
      el('p', { class: 'muted', style: 'margin:0' }, t('previewSub')),
    ];
    let nextNo = '?';
    try { const s = await api('/api/stats'); nextNo = s.daysKept + 1; } catch { /* keep ? */ }
    const name = S.user ? S.user.username : t('previewYou');
    const fake = { date, username: name, amount: draft.amount, message: draft.message, serial: nextNo };
    const cert = await drawCertificate({ ...fake, streak: 1, badge: null, txid: '' }, true);
    const pay = el('button', { class: 'btn btn-primary btn-block', type: 'button' }, t('keepFor', { amount: fmtPi(draft.amount) }));
    pay.addEventListener('click', async () => {
      if (!(await ensureLogin())) return;
      pay.disabled = true;
      pay.textContent = t('paying');
      await keepDay(date, draft);
      pay.disabled = false;
      pay.textContent = t('keepFor', { amount: fmtPi(draft.amount) });
    });
    openSheet([...head, el('div', { class: 'stack' },
      el('div', { class: 'hero card', style: 'padding:16px' },
        el('p', { class: 'eyebrow' }, '☀ ' + t('previewOnDay', { date: fmtLong(date) })),
        keeperCard({ day: fake, badge: null, streak: 1, cheers: 0 }),
        draft.question ? el('div', { class: 'card poll', style: 'margin-top:10px;text-align:left' },
          el('div', { class: 'muted small' }, t('pollTitle')),
          el('h3', { style: 'margin:2px 0 4px' }, draft.question),
          ...draft.options.map((o) => el('div', { class: 'opt-preview' }, o))) : null),
      el('div', { class: 'cert' }, el('img', { src: cert, alt: `${t('certTitle')} — ${t('previewTitle')}` })),
      el('div', { class: 'card' },
        el('h3', null, t('allocForYou', { amount: fmtPi(draft.amount) })),
        allocationList(draft.amount),
        el('p', { class: 'small muted', style: 'margin:6px 0 0' }, t('allocNote'))),
      el('p', { class: 'small muted', style: 'margin:0' }, '✓ ' + t('rulesCheck')),
      pay,
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => openSheet([
        el('h2', { class: 'title', id: 'sheetTitle' }, fmtLong(date)),
        el('p', { class: 'muted', style: 'margin:0' }, fmtWeekday(date)),
        adoptForm(date, info, draft)]) }, '← ' + t('previewEdit')))]);
  }

  // Reserve → Pi payment → server approve → server complete.
  async function keepDay(date, draft) {
    let r;
    try {
      r = await api('/api/adopt/reserve', { method: 'POST', body: { date, ...draft } });
    } catch (e) { toast(errText(e.code)); return; }

    const done = async (paymentId, txid) => {
      try {
        await api('/api/payments/complete', { method: 'POST', body: { paymentId, txid } });
        toast(t('keptSuccess', { date: fmtLong(date) }));
        await loadMyDates();
        S.yearCache = {};
        await openDay(date);
        if (S.view !== 'mine') show(S.view);
      } catch (e) { toast(errText(e.code)); }
    };
    const release = () => api('/api/adopt/release', { method: 'POST', body: { date } }).catch(() => {});

    // Local test mode (no Pi wallet available)
    if (S.config.devMode && !isPiBrowser) {
      try {
        const f = await api('/api/dev/fake-payment', { method: 'POST', body: { amount: r.amount, metadata: r.metadata } });
        await api('/api/payments/approve', { method: 'POST', body: { paymentId: f.paymentId } });
        await done(f.paymentId, f.txid);
      } catch (e) { toast(errText(e.code)); release(); }
      return;
    }

    await new Promise((resolve) => {
      window.Pi.createPayment({ amount: r.amount, memo: r.memo, metadata: r.metadata }, {
        onReadyForServerApproval: (paymentId) => {
          api('/api/payments/approve', { method: 'POST', body: { paymentId } }).catch((e) => toast(errText(e.code)));
        },
        onReadyForServerCompletion: (paymentId, txid) => { done(paymentId, txid).finally(resolve); },
        onCancel: () => { toast(errText('cancelled')); release(); resolve(); },
        onError: () => { toast(errText('generic')); release(); resolve(); },
      });
    });
  }

  function keptView(date, info) {
    const d = info.day;
    const v = info.viewer || {};
    const parts = [keeperCard(info)];
    if (info.common) parts.unshift(el('p', { class: 'small muted', style: 'margin:0' }, `✧ ${t('commonTitle')} · ${commonName(info.common)} — ${t('commonKeptBefore')}`));

    // celebrate
    const cheerBtn = el('button', { class: 'btn ' + (v.cheered ? 'btn-ghost' : 'btn-gold') + ' btn-block', type: 'button', disabled: v.cheered, onclick: async () => {
      if (!(await ensureLogin())) return;
      try { await api(`/api/day/${date}/cheer`, { method: 'POST' }); openDay(date); } catch (e) { toast(errText(e.code)); }
    } }, '🎉 ' + (v.cheered ? t('cheered') : t('cheer')));
    parts.push(cheerBtn);

    // keeper's question
    if (d.question) {
      const total = info.tally.reduce((a, b) => a + b, 0) || 0;
      parts.push(el('div', { class: 'card poll' },
        el('div', { class: 'muted small' }, t('pollTitle')),
        el('h3', { style: 'margin:2px 0 4px' }, d.question),
        ...d.options.map((o, i) => {
          const pct = total ? Math.round((info.tally[i] / total) * 100) : 0;
          return el('button', { type: 'button', class: v.myVote === i ? 'mine' : '', 'aria-pressed': String(v.myVote === i), onclick: async () => {
            if (!(await ensureLogin())) return;
            try { await api(`/api/day/${date}/vote`, { method: 'POST', body: { option: i } }); openDay(date); } catch (e) { toast(errText(e.code)); }
          } }, el('span', { class: 'bar', style: `width:${pct}%` }), el('span', null, (v.myVote === i ? '✓ ' : '') + o), el('span', { class: 'muted small' }, `${pct}% · ${t('votes', { n: info.tally[i] })}`));
        })));
    }

    // wishes
    parts.push(wishSection(date, info, { title: t('wishesTitle'), ph: t('wishPh'), empty: t('noWishes') }));

    // owner tools
    if (v.isOwner || v.isAdmin) {
      parts.push(el('div', { class: 'row' },
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => editDay(date, d) }, '✎ ' + t('edit')),
        v.isOwner ? el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => showCertificate({ ...d, streak: info.streak, badge: info.badge }) }, '📜 ' + t('certificate')) : null));
    }
    if (d.txid && !String(d.txid).startsWith('faketx_')) {
      parts.push(el('p', { class: 'small' }, el('a', { href: `https://blockexplorer.minepi.com/mainnet/transactions/${encodeURIComponent(d.txid)}`, target: '_blank', rel: 'noopener' }, '⛓ ' + t('onChain'))));
    }
    return el('div', { class: 'stack' }, ...parts);
  }

  function editDay(date, d) {
    const c = S.config;
    const msg = el('textarea', { id: 'emsg', maxlength: c.limits.message }, d.message || '');
    const q = el('input', { id: 'eq', type: 'text', maxlength: c.limits.question, value: d.question || '' });
    const opts = [0, 1, 2, 3].map((i) => el('input', { type: 'text', maxlength: c.limits.option, value: (d.options || [])[i] || '', 'aria-label': t('optionLabel', { n: i + 1 }), placeholder: t('optionLabel', { n: i + 1 }) }));
    openSheet([
      el('h2', { class: 'title', id: 'sheetTitle' }, fmtLong(date)),
      el('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        const question = q.value.trim();
        try {
          await api('/api/day/' + date, { method: 'PUT', body: { message: msg.value, question, options: question ? opts.map((o) => o.value.trim()).filter(Boolean) : [] } });
          openDay(date);
        } catch (er) { toast(errText(er.code)); }
      } },
        el('div', { class: 'field' }, el('label', { for: 'emsg' }, t('messageLabel')), msg),
        el('div', { class: 'field' }, el('label', { for: 'eq' }, t('questionLabel')), q),
        el('div', { class: 'opts', style: 'display:grid;grid-template-columns:1fr 1fr;gap:6px' }, ...opts),
        el('div', { class: 'row' },
          el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => openDay(date) }, t('cancel')),
          el('button', { class: 'btn btn-primary', type: 'submit' }, t('save')))),
    ]);
  }

  // ---------- certificate (drawn on a canvas) ----------
  function loadImg(src) {
    return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
  }
  function wrapLines(ctx, text, maxW) {
    const words = text.split(/(\s+)/);
    const lines = [];
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (ctx.measureText(test).width > maxW && line.trim()) { lines.push(line.trim()); line = w.trimStart(); } else line = test;
    }
    if (line.trim()) lines.push(line.trim());
    // break very long words (e.g. no spaces in CJK)
    return lines.flatMap((l) => {
      if (ctx.measureText(l).width <= maxW) return [l];
      const out = []; let cur = '';
      for (const ch of [...l]) { if (ctx.measureText(cur + ch).width > maxW) { out.push(cur); cur = ch; } else cur += ch; }
      if (cur) out.push(cur);
      return out;
    });
  }
  async function drawCertificate(d, preview) {
    const W = 1080; const H = 1350;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const serif = 'Georgia, "Noto Serif KR", serif';
    const sans = 'system-ui, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    x.fillStyle = '#FBF6EC'; x.fillRect(0, 0, W, H);
    x.strokeStyle = '#2B2466'; x.lineWidth = 10; x.strokeRect(40, 40, W - 80, H - 80);
    x.strokeStyle = '#F4B740'; x.lineWidth = 4; x.strokeRect(66, 66, W - 132, H - 132);
    const logo = await loadImg('/logo-400.png');
    if (logo) x.drawImage(logo, W / 2 - 70, 120, 140, 140);
    x.textAlign = 'center';
    x.fillStyle = '#5B5775'; x.font = `600 34px ${sans}`;
    x.fillText('DAYKEEPER', W / 2, 315);
    x.fillStyle = '#2B2466'; x.font = `700 58px ${serif}`;
    x.fillText(t('certTitle'), W / 2, 400);
    x.fillStyle = '#1E1A3C'; x.font = `700 96px ${serif}`;
    x.fillText(fmtLong(d.date), W / 2, 560);
    x.fillStyle = '#5B5775'; x.font = `400 40px ${sans}`;
    x.fillText(fmtWeekday(d.date), W / 2, 620);
    x.fillText(t('certKeptBy'), W / 2, 720);
    x.fillStyle = '#4B3FD8'; x.font = `800 78px ${sans}`;
    x.fillText('@' + d.username, W / 2, 810);
    let y = 900;
    if (d.message) {
      x.fillStyle = '#1E1A3C'; x.font = `italic 400 44px ${serif}`;
      wrapLines(x, `“${d.message}”`, W - 260).slice(0, 3).forEach((l) => { x.fillText(l, W / 2, y); y += 58; });
    }
    y = Math.max(y + 20, 1040);
    x.fillStyle = '#6B4A00'; x.font = `700 38px ${sans}`;
    const meta = [t('keptWith', { amount: fmtPi(d.amount) }), t('keeperNo', { n: d.serial })];
    if (d.badge) meta.push(t('streakSilver', { n: d.streak }));
    x.fillText(meta.join('  ·  '), W / 2, y);
    x.fillStyle = '#5B5775'; x.font = `400 28px ${sans}`;
    if (d.txid) x.fillText('tx ' + String(d.txid).slice(0, 16) + '…', W / 2, y + 60);
    x.fillText(t('tagline'), W / 2, H - 110);
    if (preview) {
      x.save();
      x.translate(W / 2, H / 2);
      x.rotate(-Math.PI / 7);
      x.fillStyle = 'rgba(75, 63, 216, 0.10)';
      x.font = `900 150px ${sans}`;
      x.fillText(t('previewMark'), 0, 0);
      x.restore();
    }
    return cv.toDataURL('image/png');
  }
  async function showCertificate(d) {
    const url = await drawCertificate(d, false);
    openSheet([
      el('h2', { class: 'title', id: 'sheetTitle' }, t('certificate')),
      el('div', { class: 'stack cert' },
        el('img', { src: url, alt: `${t('certTitle')} — ${fmtLong(d.date)} — @${d.username}` }),
        el('a', { class: 'btn btn-primary btn-block', href: url, download: `daykeeper-${d.date}.png` }, t('certDownload')),
        el('p', { class: 'muted small' }, t('certHint')),
        el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => openDay(d.date) }, t('open'))),
    ]);
  }

  // ---------- start ----------
  async function init() {
    S.lang = pickLang();
    try { S.config = (await api('/api/config')); } catch { S.config = { minPrice: 1, maxPrice: 10000, yearMin: new Date().getFullYear() - 10, yearMax: new Date().getFullYear() + 10, limits: { message: 80, question: 60, option: 24, wish: 60 }, allocation: [], commonDays: [] }; }
    const now = new Date();
    S.calYear = Math.min(Math.max(now.getFullYear(), S.config.yearMin), S.config.yearMax);
    S.calMonth = now.getMonth();
    S.skyYear = S.calYear;
    applyStatic();

    if (window.Pi && !S.config.devMode) {
      try { window.Pi.init({ version: '2.0', sandbox: Boolean(S.config.sandbox) }); } catch { /* not in Pi Browser */ }
    }
    if (!isPiBrowser && !S.config.devMode) $('#piNotice').hidden = false;

    $('#lang').addEventListener('change', (e) => { S.lang = e.target.value; store('dk_lang', S.lang); applyStatic(); show(S.view); });
    $('#loginBtn').addEventListener('click', login);
    document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
    $('#prevMonth').addEventListener('click', () => moveMonth(-1));
    $('#nextMonth').addEventListener('click', () => moveMonth(1));
    $('#yearSel').addEventListener('change', (e) => { S.calYear = Number(e.target.value); renderCalendar(); });
    $('#jumpForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#jumpDate').value;
      if (!v) return;
      S.calYear = Number(v.slice(0, 4)); S.calMonth = Number(v.slice(5, 7)) - 1;
      renderCalendar();
      openDay(v);
    });
    $('#sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

    show('today');
    if (isPiBrowser) login(); // sign in automatically inside Pi Browser
  }

  init();
})();
