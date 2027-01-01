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
  // π positions use their own wording when a "<key>Pi" string exists.
  function tp(date, key, vars) {
    const k = key + 'Pi';
    return isPi(date) && (dict()[k] || window.I18N.en[k]) ? t(k, vars) : t(key, vars);
  }
  // Plural forms: a "<key>_one" / "_few" / "_many" string is used when the count calls for it.
  const plural = (n) => { try { return new Intl.PluralRules(S.lang || 'en').select(n); } catch { return n === 1 ? 'one' : 'other'; } };
  const countOf = (v) => { const x = Number(String(v).replace(/[^\d.]/g, '')); return Number.isFinite(x) ? x : null; };
  function t(key, vars) {
    const d = dict();
    const cnt = vars && (vars.d !== undefined && /Soon/.test(key) ? countOf(vars.d) : vars.n !== undefined ? countOf(vars.n) : null);
    if (cnt !== null) {
      const cat = plural(cnt);
      if (cat !== 'other' && typeof d[key + '_' + cat] === 'string') key = key + '_' + cat;
    }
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
  const isPi = (d) => typeof d === 'string' && d.startsWith('pi:');
  const piN = (d) => Number(d.slice(3));
  const fmtNum = (n) => new Intl.NumberFormat(S.lang).format(n);
  const fmtLong = (d) => (isPi(d) ? t('piPos', { n: fmtNum(piN(d)) }) : fmt(d, { year: 'numeric', month: 'long', day: 'numeric' }));
  const fmtWeekday = (d) => (isPi(d) ? (S.piCtx[d] || '…') : fmt(d, { weekday: 'long' }));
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
    const list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']);
    for (const raw of list) {
      const full = String(raw || '').toLowerCase();
      let code = full.split('-')[0];
      if (code === 'tl') code = 'fil';
      if (code === 'in') code = 'id';
      if (window.I18N[code]) return code;
    }
    return 'en';
  }
  function applyStatic() {
    document.documentElement.lang = S.lang;
    document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = t(n.getAttribute('data-t')); });
    const sel = $('#lang');
    sel.replaceChildren(...window.LANGS.map((l) => el('option', { value: l.code, selected: l.code === S.lang, 'aria-label': l.label }, '🌐 ' + l.code.toUpperCase())));
    const wd = $('#weekdays');
    const base = new Date(Date.UTC(2023, 0, 1)); // a Sunday
    wd.replaceChildren(...Array.from({ length: 7 }, (_, i) => el('div', { class: i === 0 ? 'sun' : i === 6 ? 'sat' : null }, new Intl.DateTimeFormat(S.lang, { weekday: 'short', timeZone: 'UTC' }).format(new Date(base.getTime() + i * 864e5)))));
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
    S.myRetired = r.retired || [];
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
    S.retiredDays = S.retiredDays || new Set();
    (r.retired || []).forEach((d) => S.retiredDays.add(d));
    S.capsules = S.capsules || {};
    S.capsules[y] = new Set(r.capsules || []);
    S.fpCounts = S.fpCounts || {};
    S.fpCounts[y] = r.footprints || {};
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
    if (view === 'plaza') renderPlaza();
    window.scrollTo(0, 0);
  }
  function refreshAll() { S.yearCache = {}; show(S.view); }

  // Everyone's days (set on the server): nobody keeps them, anyone can leave a wish.
  function commonOf(date) {
    return (S.config.commonDays || []).find((c) => c.date === date || (c.md && c.md === date.slice(5))) || null;
  }
  function commonName(c) { return t('common_' + c.id); }
  // Stars with footprints glow brighter: 1–2, 3–9, 10+.
  function fpGlow(date) {
    const n = (S.fpCounts && S.fpCounts[Number(date.slice(0, 4))] || {})[date] || 0;
    return n >= 10 ? ' fp3' : n >= 3 ? ' fp2' : n >= 1 ? ' fp1' : '';
  }
  const isSealedCap = (date) => Boolean(S.capsules && S.capsules[Number(date.slice(0, 4))] && S.capsules[Number(date.slice(0, 4))].has(date));
  const isFutureDate = (date) => !isPi(date) && date > localToday();

  function badgeChip(badge, streak) {
    if (!badge) return null;
    const label = { silver: t('badgeSilver'), gold: t('badgeGold'), legend: t('badgeLegend') }[badge];
    return el('span', { class: 'chip ' + badge }, `${badge === 'legend' ? '👑' : '🏅'} ${label} · ${t('streakSilver', { n: streak })}`);
  }

  // ✦ next to a name: one for each kept day (up to three, then a number).
  function markEl(n) {
    if (!n) return null;
    return el('span', { class: 'kmark', title: t('markTitle', { n }), 'aria-label': t('markTitle', { n }) }, n > 3 ? '✦' + n : '✦'.repeat(n));
  }

  function keeperCard(info) {
    const d = info.day;
    return el('div', { class: 'keeper-card' },
      el('div', { class: 'muted small' }, t('keeper')),
      el('div', { class: 'keeper-name' }, '@' + d.username, markEl(info.keeperMarks)),
      orgLine(d.org),
      d.locked
        ? el('p', { class: 'keeper-msg capsule-msg' }, '🔒 ' + t('capsuleLocked', { date: fmtLong(d.date) }))
        : d.message ? el('p', { class: 'keeper-msg' }, `“${d.message}”`) : null,
      el('div', { class: 'chips' },
        d.capsule && !d.locked ? el('span', { class: 'chip capsule-chip' }, d.sealed ? '💌 ' + t('capsuleSealedChip', { date: fmtLong(d.date) }) : '💌 ' + t('capsuleOpenedChip')) : null,
        info.byOperator ? el('span', { class: 'chip op-chip' }, '🛠 ' + t('opChip')) : null,
        (d.retired ? el('span', { class: 'chip ret-chip' }, '🏅 ' + t('retChip', { md: fmtMd(d.retired), amount: fmtPi(d.amount) }))
          : el('span', { class: 'chip gold' }, '✦ ' + tp(d.date, 'keptWith', { amount: fmtPi(d.amount) }))),
        el('span', { class: 'chip' }, t('keeperNo', { n: d.serial })),
        badgeChip(info.badge, info.streak),
        el('span', { class: 'chip' }, '🎉 ' + t('cheers', { n: info.cheers })),
        info.joins && info.joins.length ? el('span', { class: 'chip join-chip' }, '🤝 ' + t('joinCount', { n: info.joins.length })) : null));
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
          class: 'star' + fpGlow(date) + (who ? ' lit' : '') + (who && isSealedCap(date) ? ' capsule' : '') + (common ? ' common' : '') + (mine ? ' mine' : '') + (date === today ? ' now' : '') + (date === S.skyFound ? ' found' : '') + (S.retiredDays && S.retiredDays.has(date) ? ' ret' : ''),
          style: who || common ? `--tw:${((d * 7 + m * 13) % 30) / 10}s` : null,
          'aria-label': `${fmtLong(date)} — ${mine ? t('cellMine') : who ? t('cellKept', { name: who }) : common ? t('cellCommon', { name: commonName(common) }) : t('cellFree')}`,
          onclick: () => openDay(date),
        }));
      }
      rows.push(el('div', { class: 'sky-row' }, ...cells));
    }
    if (S.skyMode === 'pi') { box.replaceChildren(el('p', { class: 'sky-slogan' }, t('slogan')), skyToggle(), piPanel()); return; }
    box.replaceChildren(
      el('p', { class: 'sky-slogan' }, t('slogan')),
      skyToggle(),
      el('div', { class: 'sky-head' },
        el('button', { class: 'sky-nav', type: 'button', disabled: y <= yearMin, 'aria-label': t('prevYear'), onclick: () => { S.skyYear--; renderSky(); } }, '‹'),
        el('div', { class: 'sky-title' },
          el('b', null, String(y)),
          el('span', null, t('skyCount', { n: kept, total })),
          el('span', { class: 'sky-live' }, el('i', { 'aria-hidden': 'true' }), t('skyLive'))),
        el('button', { class: 'sky-nav', type: 'button', disabled: y >= yearMax, 'aria-label': t('nextYear'), onclick: () => { S.skyYear++; renderSky(); } }, '›')),
      el('div', { class: 'sky-grid', role: 'group', 'aria-label': t('skyTitle', { year: y }) }, ...rows),
      skyNames(y),
      el('p', { class: 'sky-hint' }, t('skyHint')));
  }

  // Names on today's star: who left a footprint today.
  function skyNames(y) {
    const today = localToday();
    const line = el('button', { class: 'sky-fp', type: 'button', hidden: true, onclick: () => {
      const fp = document.querySelector('#todayHero .fp');
      if (fp) fp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } });
    if (y !== Number(today.slice(0, 4))) return line;
    api('/api/footprints/' + today).then((r) => {
      if (!r.count) return;
      const names = r.items.slice(0, 3).map((f) => '@' + f.username);
      const more = r.count - names.length;
      line.hidden = false;
      line.replaceChildren(el('span', { class: 'sky-fp-dot', 'aria-hidden': 'true' }), '👣 ' + t('skyFp', { md: fmtShort(today) }) + ' ',
        el('b', null, names.join(' · ')), more > 0 ? ' ' + t('skyFpMore', { n: more }) : '');
    }).catch(() => {});
    return line;
  }
  function fmtShort(date) {
    return new Intl.DateTimeFormat(S.lang, { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(toDate(date));
  }

  // "Pi ecosystem days": days kept for apps, communities and shops.
  async function renderEco() {
    const box = $('#eco'); if (!box) return;
    let r;
    try { r = S.orgs || (S.orgs = await api('/api/orgs')); } catch { box.hidden = true; return; }
    const today = localToday();
    const dates = r.list.filter((x) => !isPi(x.date));
    const next = dates.filter((x) => x.date >= today).concat(dates.filter((x) => x.date < today).reverse(), r.list.filter((x) => isPi(x.date)));
    const row = (x) => el('li', null, el('button', { type: 'button', class: 'eco-row', onclick: () => openDay(x.date) },
      el('span', { class: 'eco-ic', 'aria-hidden': 'true' }, ORG_ICON[x.org.type] || '🌐'),
      el('span', { class: 'eco-txt' }, el('b', null, x.org.name, x.org.verified ? el('span', { class: 'org-ok' }, ' ✓') : null), el('small', null, fmtLong(x.date) + ' · ' + (x.joined ? '🤝 ' + t('joinedTag') + ' · ' : '👑 ') + '@' + x.username)),
      el('span', { class: 'eco-go', 'aria-hidden': 'true' }, '›')));
    box.hidden = false;
    box.replaceChildren(...[
      el('h2', null, '🌐 ' + t('ecoTitle')),
      el('p', { class: 'muted small' }, t('ecoSub')),
      el('div', { class: 'eco-count' },
        el('span', null, el('b', null, fmtNum(r.count)), ' ' + t('ecoDays', { n: r.count })),
        el('span', null, el('b', null, fmtNum(r.verified)), ' ' + t('ecoVerified'))),
      next.length ? el('ul', { class: 'eco-list' }, ...next.slice(0, 5).map(row)) : el('p', { class: 'muted small' }, t('ecoEmpty')),
      next.length > 5 ? el('button', { class: 'link-btn', type: 'button', onclick: () => openSheet([
        el('h2', { class: 'title', id: 'sheetTitle' }, '🌐 ' + t('ecoTitle')),
        el('p', { class: 'muted', style: 'margin:0' }, t('ecoSub')),
        el('ul', { class: 'eco-list' }, ...next.map(row))]) }, t('ecoAll', { n: next.length })) : null,
      el('button', { class: 'btn btn-gold btn-block', type: 'button', style: 'margin-top:10px', onclick: () => show('calendar') }, '✦ ' + t('ecoCta'))].filter(Boolean));
  }

  async function renderToday() {
    renderSky();
    renderEco();
    renderReminder();
    renderEvent();
    renderBirthday();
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
        const d = info.day;
        hero.append(el('div', { class: 'stage' },
          el('div', { class: 'stage-crown', 'aria-hidden': 'true' }, '👑'),
          el('p', { class: 'stage-eyebrow' }, t('stageEyebrow')),
          el('p', { class: 'stage-name' }, '@' + d.username, markEl(info.keeperMarks)),
          d.locked ? el('p', { class: 'stage-msg' }, '🔒 ' + t('capsuleLocked', { date: fmtLong(d.date) }))
            : d.message ? el('p', { class: 'stage-msg' }, `“${d.message}”`) : null,
          el('div', { class: 'chips', style: 'justify-content:center' },
            info.byOperator ? el('span', { class: 'chip op-chip' }, '🛠 ' + t('opChip')) : null,
            el('span', { class: 'chip gold' }, t('keeperNo', { n: d.serial })),
            el('span', { class: 'chip' }, '🎉 ' + t('cheers', { n: info.cheers }))),
          el('button', { class: 'btn btn-gold btn-block', type: 'button', style: 'margin-top:10px', onclick: () => openDay(today) }, '🎉 ' + t('stageCheer'))));
        S.stageKeeper = d.username;
      } else {
        hero.append(el('p', { style: 'font-weight:700;margin:0' }, t('todayFree')), el('p', { class: 'muted' }, t('todayFreeSub')),
          el('button', { class: 'btn btn-gold', type: 'button', onclick: () => openDay(today) }, '✦ ' + t('keepThisDay')));
      }
    } catch { /* offline */ }
    const fp = el('div', { class: 'fp', 'aria-live': 'polite' });
    hero.append(fp);
    renderFootprints(fp, today, false, hero.querySelector('.stage') ? S.stageKeeper : null);

    api('/api/stats').then((s) => {
      $('#stats').replaceChildren(
        el('div', { class: 'stat' }, el('b', null, s.daysKept), el('span', null, t('statsDays', { n: s.daysKept }))),
        el('div', { class: 'stat' }, el('b', null, s.keepers), el('span', null, t('statsKeepers', { n: s.keepers }))),
        el('div', { class: 'stat' }, el('b', null, s.joins || 0), el('span', null, t('statsJoins'))),
        ...(s.operatorDays ? [el('p', { class: 'stat-note' }, '🛠 ' + t('opNote', { n: s.operatorDays }))] : []));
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
        class: 'cell' + ((first + d - 1) % 7 === 0 ? ' sun' : (first + d - 1) % 7 === 6 ? ' sat' : '') + (who ? ' kept' : '') + (who && isSealedCap(date) ? ' capsule' : '') + (common ? ' common' : '') + (mine ? ' mine' : '') + (date === today ? ' today' : ''),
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
    let joins = [];
    try { joins = (S.myJoins || (S.myJoins = (await api('/api/my-joins')).joins)); } catch { /* offline */ }
    const ret = S.myRetired || [];
    const retCard = ret.length ? el('div', { class: 'card ret-mine', style: 'margin-top:12px' },
      el('h3', null, '🏅 ' + t('mineRetired', { n: ret.length })),
      el('ul', { class: 'eco-list' }, ...ret.map((r) => el('li', null, el('button', { type: 'button', class: 'eco-row', onclick: () => {
        const nowY = new Date().getFullYear();
        const y = r.years.includes(nowY) ? nowY : r.years[r.years.length - 1];
        openDay(`${y}-${r.md}`);
      } },
        el('span', { class: 'eco-ic', 'aria-hidden': 'true' }, '🏅'),
        el('span', { class: 'eco-txt' }, el('b', null, t('retEvery', { md: fmtMd(r.md) })), el('small', null, t('retMineLine', { n: r.years.length, amount: fmtPi(r.amount) }))),
        el('span', { class: 'eco-go', 'aria-hidden': 'true' }, '›')))))) : null;
    const joinedCard = joins.length ? el('div', { class: 'card', style: 'margin-top:12px' },
      el('h3', null, '🤝 ' + t('mineJoined', { n: joins.length })),
      el('ul', { class: 'eco-list' }, ...joins.map((j) => el('li', null, el('button', { type: 'button', class: 'eco-row', onclick: () => openDay(j.date) },
        el('span', { class: 'eco-ic', 'aria-hidden': 'true' }, j.org ? ORG_ICON[j.org.type] : '🤝'),
        el('span', { class: 'eco-txt' }, el('b', null, fmtLong(j.date)), el('small', null, fmtPi(j.amount) + ' Pi' + (j.message ? ' · “' + j.message + '”' : ''))),
        el('span', { class: 'eco-go', 'aria-hidden': 'true' }, '›')))))) : null;
    if (!days.length && (joinedCard || retCard)) {
      box.replaceChildren(...[el('div', { class: 'card' }, el('p', null, t('mineEmpty')),
        el('button', { class: 'btn btn-gold', type: 'button', onclick: () => show('calendar') }, '▦ ' + t('tabCalendar'))), retCard, joinedCard].filter(Boolean));
      return;
    }
    if (!days.length) {
      box.replaceChildren(el('div', { class: 'card' }, el('p', null, t('mineEmpty')),
        el('button', { class: 'btn btn-gold', type: 'button', onclick: () => show('calendar') }, '▦ ' + t('tabCalendar'))));
      return;
    }
    const best = Math.max(...days.map((d) => d.streak));
    box.replaceChildren(
      el('div', { class: 'mine-sum' },
        el('div', { class: 'stat' }, el('b', null, days.length), el('span', null, t('mineTotal'))),
        el('div', { class: 'stat' }, el('b', null, t('mineBestN', { n: best })), el('span', null, t('mineBest'))),
        el('p', { class: 'stat-note' }, 'ⓘ ' + t('mineBestHelp'))),
      el('ul', { class: 'list', style: 'margin-top:12px' }, ...days.map((d) => el('li', { class: 'card day-item' },
        el('div', null,
          el('div', { class: 'd' }, fmtLong(d.date)),
          el('div', { class: 'chips' },
            (d.retired ? el('span', { class: 'chip ret-chip' }, '🏅 ' + t('retChip', { md: fmtMd(d.retired), amount: fmtPi(d.amount) }))
          : el('span', { class: 'chip gold' }, '✦ ' + tp(d.date, 'keptWith', { amount: fmtPi(d.amount) }))),
            badgeChip(d.badge, d.streak))),
        el('div', { class: 'row', style: 'flex:none;flex-direction:column;gap:6px' },
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => openDay(d.date) }, t('open')),
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => showCertificate(d) }, t('certificate')))))),
      retCard || '', joinedCard || '');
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
        el('div', { class: 'stat' }, el('b', null, d.daysKept), el('span', null, t('statsDays', { n: d.daysKept })))),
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


  // ---------- today's footprints: one free line a day ----------
  async function renderFootprints(box, date, expanded, toKeeper) {
    let r;
    try { r = await api('/api/footprints/' + date); } catch { return; }
    const lim = (S.config.limits && S.config.limits.footprint) || 60;
    const input = el('input', { type: 'text', maxlength: lim, placeholder: t('fpPh'), 'aria-label': t('fpPh') });
    const form = r.left
      ? el('p', { class: 'fp-done' }, '✓ ' + t('fpLeft'))
      : el('form', { onsubmit: async (e) => {
        e.preventDefault();
        if (!input.value.trim()) return;
        if (!(await ensureLogin())) return;
        try {
          await api('/api/footprints/' + date, { method: 'POST', body: { text: input.value } });
          toast(t('fpDone'));
        } catch (er) { toast(errText(er.code)); }
        renderFootprints(box, date, expanded, toKeeper);
      } }, input, el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, t('fpSend')));
    const shown = expanded ? r.items : r.items.slice(0, 3);
    const rest = r.count - shown.length;
    box.replaceChildren(...[
      el('h3', null, el('span', null, '👣 ' + (toKeeper ? t('fpTitleTo', { name: toKeeper }) : t('fpTitle'))), el('small', null, t('fpCount', { n: r.count }))),
      el('p', { class: 'fp-sub' }, toKeeper ? t('fpSubTo') : t('fpSub')),
      r.open ? form : null,
      shown.length ? el('ul', null, ...shown.map((f) => el('li', null,
        el('b', null, '@' + f.username, markEl(f.keeper)), el('span', null, f.text),
        f.canDelete ? el('button', { class: 'link-btn', type: 'button', 'aria-label': t('delete'), onclick: async () => {
          try { await api(`/api/footprints/${date}/${f.id}`, { method: 'DELETE' }); renderFootprints(box, date, expanded, toKeeper); } catch (er) { toast(errText(er.code)); }
        } }, '✕') : null))) : el('p', { class: 'fp-sub' }, t('fpEmpty')),
      !expanded && rest > 0 ? el('button', { class: 'link-btn fp-more', type: 'button', onclick: () => renderFootprints(box, date, true, toKeeper) }, t('fpMore', { n: rest }) + ' ›') : null,
    ].filter(Boolean));
  }


  // ---------- Plaza: today's question + 007 quiz (shared with Dibutades) + today's footprints ----------
  const DBT = 'https://dibutades-app.vercel.app';
  function visitorId() {
    let v = store('dk_vid');
    if (!v) { v = 'v' + Math.random().toString(36).slice(2) + Date.now().toString(36); store('dk_vid', v); }
    return v;
  }
  const pick = (ko, en) => (S.lang === 'ko' ? (ko || en) : (en || ko)) || '';
  async function dbt(path, body) {
    const res = await fetch(DBT + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    if (!res.ok) throw new Error('dbt_' + res.status);
    return res.json();
  }
  const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);
  function pollBars(p, mine, onPick) {
    const total = p.total || 0;
    const voted = mine !== null && mine !== undefined;
    return el('div', { class: 'pz-opts' }, ...p.options.map((o, i) => {
      const n = (p.counts || [])[i] || 0;
      const kids = [el('span', { class: 'pz-o-t' }, pick(o.ko, o.en))];
      if (voted) kids.push(el('span', { class: 'pz-o-n' }, pct(n, total) + '%'));
      const b = el(voted ? 'div' : 'button', { class: 'pz-opt' + (voted && i === mine ? ' me' : ''), type: voted ? null : 'button', onclick: voted ? null : () => onPick(i) },
        voted ? el('span', { class: 'pz-fill', style: `width:${pct(n, total)}%` }) : null, ...kids);
      return b;
    }));
  }
  async function renderPlazaPoll() {
    const box = $('#plazaPoll');
    let p;
    try { p = await dbt('/api/poll/today?vid=' + encodeURIComponent(visitorId())); }
    catch { box.replaceChildren(el('p', { class: 'muted small' }, t('pzPollFail'))); return; }
    const draw = (q) => {
      const mine = q.myChoice;
      const voted = mine !== null && mine !== undefined;
      box.replaceChildren(...[
        el('div', { class: 'pz-head' }, el('span', { class: 'pz-k' }, '🗳️ ' + t('pzPoll') + (q.theme ? ' · ' + pick(q.theme, q.themeEn) : '')),
          el('span', { class: 'pz-meta' }, t('pzVoters', { n: fmtNum(q.total || 0) }) + (q.verified ? ' · ' + t('pzVerified', { n: fmtNum(q.verified) }) : ''))),
        el('p', { class: 'pz-q' }, pick(q.ko, q.en)),
        pollBars(q, mine, async (i) => {
          try {
            const r = await dbt('/api/poll/vote', { choice: i, visitorId: visitorId(), accessToken: S.token || undefined });
            draw(r);
            if (q.options[i] && q.options[i].other) document.querySelector('#plazaFp input') && document.querySelector('#plazaFp input').focus({ preventScroll: false });
          } catch { toast(t('pzPollFail')); }
        }),
        voted ? el('div', { class: 'pz-after' }, el('span', null, t('pzVoted')),
          el('button', { class: 'link-btn', type: 'button', onclick: () => { const f = $('#plazaFp'); f.scrollIntoView({ behavior: 'smooth', block: 'start' }); const inp = f.querySelector('input'); if (inp) setTimeout(() => inp.focus({ preventScroll: true }), 400); } }, t('pzToFp'))) : el('p', { class: 'pz-note' }, t('pzOther')),
      ].filter(Boolean));
    };
    draw(p);
  }
  async function renderPlazaPast() {
    const box = $('#plazaPast');
    let items = [], i = 0, open = false;
    const head = el('button', { class: 'pz-toggle', type: 'button', 'aria-expanded': 'false' }, el('span', null, t('pzPast')), el('span', { class: 'pz-arrow', 'aria-hidden': 'true' }, '▾'));
    const body = el('div', { class: 'pz-past-body', hidden: true });
    const paint = () => {
      if (!items.length) { body.replaceChildren(el('p', { class: 'muted small' }, t('pzPastNone'))); return; }
      const it = items[i];
      const total = (it.counts || []).reduce((a, b) => a + b, 0);
      const opts = (it.options || []).map((o, k) => ({ o, n: (it.counts || [])[k] || 0 }));
      const top = Math.max(0, ...opts.map((x) => x.n));
      const day = String(it.day || it.date || '').slice(0, 10);
      body.replaceChildren(
        el('div', { class: 'pz-head' }, el('span', { class: 'pz-meta' }, /^\d{4}-\d{2}-\d{2}$/.test(day) ? fmt(day, { month: 'long', day: 'numeric', weekday: 'short' }) : ''), el('span', { class: 'pz-meta' }, t('pzVoters', { n: fmtNum(total) }))),
        el('p', { class: 'pz-q' }, pick(it.ko, it.en)),
        el('div', { class: 'pz-opts' }, ...opts.map(({ o, n }) => el('div', { class: 'pz-opt' + (n === top && n > 0 ? ' me' : '') }, el('span', { class: 'pz-fill', style: `width:${pct(n, total)}%` }), el('span', { class: 'pz-o-t' }, pick(o.ko, o.en)), el('span', { class: 'pz-o-n' }, pct(n, total) + '%')))),
        el('div', { class: 'pz-nav' },
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: i >= items.length - 1 ? true : null, onclick: () => { i++; paint(); } }, t('pzPrev')),
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: i <= 0 ? true : null, onclick: () => { i--; paint(); } }, t('pzNext'))));
    };
    head.addEventListener('click', async () => {
      open = !open; body.hidden = !open; head.setAttribute('aria-expanded', String(open)); head.lastChild.textContent = open ? '▴' : '▾';
      if (open && !items.length) { try { items = (await dbt('/api/poll/history?n=14')).items || []; } catch { items = []; } i = 0; paint(); }
    });
    box.replaceChildren(head, body);
  }
  async function renderPlazaQuiz() {
    const box = $('#plazaQuiz');
    let q;
    try { q = await dbt('/api/quiz'); } catch { box.replaceChildren(el('p', { class: 'muted small' }, t('pzQuizFail'))); return; }
    let st = {}; try { st = JSON.parse(store('dk_quiz') || '{}'); } catch { st = {}; }
    const head = () => el('div', { class: 'pz-head' }, el('span', { class: 'pz-k pz-k-red' }, t('pzQuiz')), st.n ? el('span', { class: 'pz-streak' }, t('pzStreak', { n: st.n })) : el('span', { class: 'pz-meta' }, `${q.no}/${q.count}`));
    const question = el('p', { class: 'pz-q' }, pick(q.q, q.qEn));
    const showResult = (r) => {
      const label = r.a === 'scam' ? t('pzScam') : t('pzSafe');
      const s = r.stats || {};
      box.replaceChildren(head(), question,
        el('div', { class: 'pz-res ' + (r.correct ? 'ok' : 'no') },
          el('b', null, (r.correct ? t('pzRight') : t('pzWrong')) + ' · ' + t('pzAnswer', { a: label })),
          el('p', null, pick(r.x, r.xEn)),
          s.total ? el('small', null, t('pzQuizStat', { n: fmtNum(s.total), p: pct(s.right || 0, s.total) })) : null,
          el('small', null, t('pzQuizCome'))));
    };
    if (st.date === q.date && st.res) { showResult(st.res); return; }
    const answer = async (c) => {
      try {
        const r = await dbt('/api/quiz/answer', { choice: c, visitorId: visitorId() });
        const y = new Date(toDate(q.date).getTime() - 864e5); const yIso = iso(y.getUTCFullYear(), y.getUTCMonth(), y.getUTCDate());
        st = { date: q.date, n: r.correct ? ((st.date === yIso ? st.n || 0 : 0) + 1) : 0, res: r };
        store('dk_quiz', JSON.stringify(st));
        showResult(r);
      } catch { toast(t('pzQuizFail')); }
    };
    box.replaceChildren(head(), question, el('div', { class: 'pz-two' },
      el('button', { class: 'pz-scam', type: 'button', onclick: () => answer('scam') }, t('pzScam')),
      el('button', { class: 'pz-safe', type: 'button', onclick: () => answer('safe') }, t('pzSafe'))));
  }
  async function renderPlaza() {
    const today = localToday();
    const date = $('#plazaDate');
    date.replaceChildren(el('div', { class: 'pz-d' }, `${Number(today.slice(5, 7))}.${Number(today.slice(8))}`, el('small', null, fmtWeekday(today))), el('div', { class: 'pz-dinfo' }, el('span', null, '…')));
    api('/api/day/' + today).then((info) => {
      const right = el('div', { class: 'pz-dinfo' });
      if (info.kept) right.append(el('span', null, t('pzKeeper')), el('b', null, '@' + info.day.username, markEl(info.keeperMarks)));
      else right.append(el('span', null, t('pzNoKeeper')), el('button', { class: 'btn btn-gold btn-sm', type: 'button', onclick: () => openDay(today) }, '✦ ' + t('pzKeep')));
      date.replaceChild(right, date.lastChild);
    }).catch(() => {});
    renderPlazaPoll();
    renderPlazaPast();
    renderPlazaQuiz();
    renderFootprints($('#plazaFp .fp'), today, false, null);
  }

  // Footprints left on a day nobody keeps (shown above the adopt form).
  function footprintList(date) {
    const box = el('div', { class: 'card album', hidden: true });
    if (date > localToday()) return box;
    api('/api/footprints/' + date).then((r) => {
      if (!r.count) return;
      box.hidden = false;
      box.replaceChildren(
        el('h3', null, '👣 ' + t('fpOnDay'), el('small', null, ' · ' + r.count)),
        el('ul', { class: 'album-list' }, ...r.items.slice(0, 6).map((f) => el('li', null, el('b', null, '@' + f.username, markEl(f.keeper)), el('span', null, f.text)))));
    }).catch(() => {});
    return box;
  }

  // ---------- the day's album: footprints left on a kept day ----------
  function albumSection(date, day, isOwner) {
    const box = el('div', { class: 'card album', hidden: true });
    api('/api/footprints/' + date).then((r) => {
      if (!r.count) return;
      box.hidden = false;
      box.replaceChildren(...[
        el('h3', null, '📖 ' + t('albumTitle'), el('small', null, ' · 👣 ' + r.count)),
        el('p', { class: 'muted small', style: 'margin:0 0 8px' }, t('albumSub', { name: day.username })),
        el('ul', { class: 'album-list' }, ...r.items.slice(0, 6).map((f) => el('li', null, el('b', null, '@' + f.username, markEl(f.keeper)), el('span', null, f.text)))),
        isOwner ? el('button', { class: 'btn btn-gold btn-block', type: 'button', onclick: async () => {
          const url = await drawAlbumCard(date, day, r);
          showImage(t('albumTitle'), url, `daykeeper-album-${date}.png`, t('albumShare', { date: fmtLong(date) }), () => openDay(date));
        } }, '🖼 ' + t('albumCard')) : null,
      ].filter(Boolean));
    }).catch(() => {});
    return box;
  }

  async function drawAlbumCard(date, day, r) {
    const W = 1080; const H = 1350;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const serif = 'Georgia, "Noto Serif KR", serif'; const sans = 'system-ui, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    skyBackground(x, W, H);
    x.strokeStyle = 'rgba(244,183,64,.8)'; x.lineWidth = 3; x.strokeRect(46, 46, W - 92, H - 92);
    const logo = await loadImg('/logo-400.png');
    if (logo) x.drawImage(logo, W / 2 - 45, 86, 90, 90);
    x.textAlign = 'center';
    x.fillStyle = '#FFE7A8'; x.font = `700 30px ${sans}`; x.fillText('👑 ' + t('albumTitle').toUpperCase(), W / 2, 225);
    x.fillStyle = '#fff'; x.font = `800 68px ${serif}`; x.fillText(fmtLong(date), W / 2, 310);
    x.fillStyle = '#FFE7A8'; x.font = `700 44px ${sans}`; x.fillText('@' + day.username, W / 2, 380);
    x.fillStyle = 'rgba(255,255,255,.85)'; x.font = `600 32px ${sans}`; x.fillText(t('albumCount', { n: r.count }), W / 2, 440);
    // footprints as cards
    let y = 500;
    x.textAlign = 'left';
    for (const f of r.items.slice(0, 9)) {
      x.fillStyle = 'rgba(255,255,255,.08)'; x.fillRect(110, y, W - 220, 78);
      x.fillStyle = '#B9B0FF'; x.font = `700 24px ${sans}`; x.fillText('@' + f.username + (f.keeper ? ' ✦' : ''), 136, y + 30);
      x.fillStyle = '#fff'; x.font = `500 28px ${sans}`;
      let text = f.text; while (x.measureText(text).width > W - 280 && text.length > 1) text = text.slice(0, -2) + '…';
      x.fillText(text, 136, y + 64);
      y += 90;
    }
    x.textAlign = 'center';
    if (r.count > 9) { x.fillStyle = 'rgba(255,255,255,.7)'; x.font = `500 26px ${sans}`; x.fillText(t('groupMore'), W / 2, y + 20); }
    x.fillStyle = 'rgba(255,255,255,.6)'; x.font = `400 28px ${sans}`;
    x.fillText(t('tagline') + '  ·  ' + location.host, W / 2, H - 90);
    return cv.toDataURL('image/png');
  }

  // ---------- reminders for keepers ----------
  // The next moment worth reminding: the day itself if it is still ahead,
  // otherwise its yearly anniversary.
  function nextOccurrence(date, today) {
    if (date >= today) return date;
    const y = Number(today.slice(0, 4));
    const md = date.slice(5);
    let next = `${y}-${md}`;
    if (md === '02-29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) next = `${y}-03-01`;
    if (next < today) next = md === '02-29' ? `${y + 1}-02-28` : `${y + 1}-${md}`;
    return next;
  }
  const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);

  function renderReminder() {
    const box = $('#reminder');
    if (!box) return;
    const today = localToday();
    let best = null;
    (S.myDates ? [...S.myDates] : []).filter((date) => !isPi(date)).forEach((date) => {
      const when = nextOccurrence(date, today);
      const days = daysBetween(today, when);
      if (days <= 7 && (!best || days < best.days)) best = { date, when, days, anniv: when !== date };
    });
    if (!best) { box.hidden = true; return; }
    const years = Number(best.when.slice(0, 4)) - Number(best.date.slice(0, 4));
    const title = best.days === 0
      ? (best.anniv ? t('remindTodayAnniv', { n: years }) : t('remindToday'))
      : (best.anniv ? t('remindSoonAnniv', { n: years, d: best.days }) : t('remindSoon', { d: best.days }));
    box.hidden = false;
    box.replaceChildren(
      el('span', { class: 'rem-badge' }, best.days === 0 ? '🎉' : 'D-' + best.days),
      el('div', { class: 'rem-text' }, el('b', null, title), el('span', null, fmtLong(best.date))),
      el('button', { class: 'btn btn-gold btn-sm', type: 'button', onclick: () => openDay(best.date) }, t('open')));
  }

  // ---------- add my day to the phone's calendar ----------
  function calendarCard(date) {
    const ymd = date.replace(/-/g, '');
    const nextDay = (() => { const x = toDate(date); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10).replace(/-/g, ''); })();
    const appUrl = location.origin;
    const text = t('calTitle', { date: fmtLong(date) });
    const details = t('calDetails') + '\n' + appUrl;
    const g = 'https://calendar.google.com/calendar/render?action=TEMPLATE'
      + '&text=' + encodeURIComponent(text)
      + '&dates=' + ymd + '/' + nextDay
      + '&details=' + encodeURIComponent(details)
      + '&recur=' + encodeURIComponent('RRULE:FREQ=YEARLY');
    const ics = `/api/ics/${date}?lang=${encodeURIComponent(S.lang)}`;
    return el('div', { class: 'card cal-card' },
      el('h3', null, '🔔 ' + t('calHead')),
      el('p', { class: 'muted small', style: 'margin:0 0 8px' }, t('calHelp')),
      el('div', { class: 'row' },
        el('a', { class: 'btn btn-primary btn-sm', href: ics, download: `daykeeper-${date}.ics` }, '📅 ' + t('calIcs'))));
  }

  // ---------- New Year event: count down to everyone's New Year's Day ----------
  function nextNewYear() {
    const today = localToday();
    const y = Number(today.slice(0, 4));
    if (today.slice(5) === '01-01') return { date: today, days: 0 };
    if (today.slice(5, 7) !== '12') return null; // the banner runs through December
    const target = `${y + 1}-01-01`;
    const days = Math.round((toDate(target) - toDate(today)) / 864e5);
    return { date: target, days };
  }
  async function renderEvent() {
    const box = $('#event');
    const ny = nextNewYear();
    if (!ny || Number(ny.date.slice(0, 4)) > S.config.yearMax) { box.hidden = true; return; }
    let together = 0;
    try { together = (await api('/api/day/' + ny.date)).together || 0; } catch { /* offline */ }
    const year = ny.date.slice(0, 4);
    box.hidden = false;
    box.replaceChildren(...[
      el('div', { class: 'event-glow', 'aria-hidden': 'true' }),
      el('div', { class: 'event-tag' }, '🎆 ' + t('nyTag')),
      el('div', { class: 'event-title' }, ny.days === 0 ? t('nyToday', { year }) : t('nyTitle', { year })),
      ny.days === 0 ? null : el('div', { class: 'event-count' }, el('b', null, 'D-' + ny.days), el('span', null, t('nyLeft'))),
      el('p', { class: 'event-sub' }, t('nySub', { n: together })),
      el('div', { class: 'row' },
        el('button', { class: 'btn btn-gold', type: 'button', onclick: () => openDay(ny.date) }, '🤝 ' + t('commonJoin')),
        el('button', { class: 'btn btn-ghost-dark', type: 'button', onclick: () => fireworks(4000) }, '🎇 ' + t('nyPreview')))].filter(Boolean));
    if (ny.days === 0 && !S.nyShown) { S.nyShown = true; setTimeout(() => fireworks(7000), 600); }
  }

  // ---------- fireworks (full-screen canvas, ignores taps) ----------
  function fireworks(ms) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const old = document.getElementById('fw');
    if (old) old.remove();
    const cv = el('canvas', { id: 'fw', class: 'fw', 'aria-hidden': 'true' });
    document.body.append(cv);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = (cv.width = innerWidth * dpr); const H = (cv.height = innerHeight * dpr);
    const x = cv.getContext('2d');
    const colors = ['#F4B740', '#FFE7A8', '#DDE6F5', '#9EF0C0', '#B9B0FF', '#FF9DB5'];
    const parts = [];
    const burst = () => {
      const cx = W * (0.15 + Math.random() * 0.7); const cy = H * (0.12 + Math.random() * 0.4);
      const col = colors[(Math.random() * colors.length) | 0];
      for (let i = 0; i < 70; i++) {
        const a = (Math.PI * 2 * i) / 70; const v = (1.5 + Math.random() * 3.5) * dpr;
        parts.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, col });
      }
    };
    const end = performance.now() + ms;
    let next = 0;
    const tick = (now) => {
      if (now < end && now > next) { burst(); next = now + 380 + Math.random() * 420; }
      x.globalCompositeOperation = 'destination-out';
      x.fillStyle = 'rgba(0,0,0,0.22)'; x.fillRect(0, 0, W, H);
      x.globalCompositeOperation = 'lighter';
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.x += p.vx; p.y += p.vy; p.vy += 0.05 * dpr; p.vx *= 0.985; p.life -= 0.012;
        if (p.life <= 0) { parts.splice(i, 1); continue; }
        x.globalAlpha = p.life; x.fillStyle = p.col;
        x.beginPath(); x.arc(p.x, p.y, 2.2 * dpr, 0, Math.PI * 2); x.fill();
      }
      x.globalAlpha = 1;
      if (now < end || parts.length) requestAnimationFrame(tick); else cv.remove();
    };
    requestAnimationFrame(tick);
  }

  // ---------- My birthday stars: one month-day across every open year ----------
  function renderBirthday() {
    const box = $('#bday');
    if (box.dataset.lang === S.lang) return; // redraw when the language changes
    box.dataset.lang = S.lang;
    const mSel = el('select', { id: 'bdM', 'aria-label': t('bdMonth') }, ...Array.from({ length: 12 }, (_, i) =>
      el('option', { value: i + 1 }, new Intl.DateTimeFormat(S.lang, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, i, 1))))));
    const dSel = el('select', { id: 'bdD', 'aria-label': t('bdDay') });
    const fillDays = () => {
      const n = new Date(Date.UTC(2020, Number(mSel.value), 0)).getUTCDate(); // 2020 is a leap year, so Feb 29 is offered
      const keep = Math.min(Number(dSel.value || 1), n);
      dSel.replaceChildren(...Array.from({ length: n }, (_, i) => el('option', { value: i + 1, selected: i + 1 === keep }, t('bdDayN', { n: i + 1 }))));
    };
    mSel.addEventListener('change', fillDays);
    fillDays();
    const out = el('div', { class: 'bd-out', 'aria-live': 'polite' });
    box.replaceChildren(
      el('h2', null, '🎂 ' + t('bdTitle')),
      el('p', { class: 'muted small', style: 'margin:0 0 8px' }, t('bdSub')),
      el('form', { class: 'bd-form', onsubmit: (e) => { e.preventDefault(); findBirthday(Number(mSel.value), Number(dSel.value), out); } },
        mSel, dSel, el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, '✦ ' + t('bdFind'))),
      out);
  }

  async function findBirthday(m, d, out) {
    const md = `${pad(m)}-${pad(d)}`;
    let r;
    try { r = await api('/api/same-day/' + md); } catch (e) { toast(errText(e.code)); return; }
    const today = localToday();
    const years = Object.keys(r.years).map(Number).sort((a, b) => a - b);
    const kept = years.filter((y) => r.years[y]).length;
    const mineN = years.filter((y) => S.myDates.has(`${y}-${md}`)).length;
    const free = years.filter((y) => !r.years[y] && !commonOf(`${y}-${md}`)).length;
    const stars = years.map((y) => {
      const date = `${y}-${md}`;
      const who = r.years[y]; const common = !who && commonOf(date); const mine = S.myDates.has(date);
      return el('button', {
        type: 'button', class: 'bd-star' + (who ? ' lit' : '') + (common ? ' common' : '') + (mine ? ' mine' : '') + (date.slice(0, 4) === today.slice(0, 4) ? ' now' : ''),
        'aria-label': `${fmtLong(date)} — ${mine ? t('cellMine') : who ? t('cellKept', { name: who }) : common ? t('cellCommon', { name: commonName(common) }) : t('cellFree')}`,
        onclick: () => openDay(date),
      }, el('i', { 'aria-hidden': 'true' }), el('span', null, String(y).slice(2)));
    });
    const label = new Intl.DateTimeFormat(S.lang, { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, m - 1, d)));
    out.replaceChildren(
      el('div', { class: 'bd-sky' },
        el('div', { class: 'bd-head' }, el('b', null, label), el('span', null, t('bdCount', { total: years.length, n: kept }))),
        el('div', { class: 'bd-stars' }, ...stars),
        el('p', { class: 'bd-hint' }, mineN ? t('bdMine', { n: mineN }) : free ? t('bdFree', { n: free }) : t('bdAllKept'))),
      bdPiLine(md),
      el('button', { class: 'btn btn-gold btn-block', type: 'button', style: 'margin-top:10px', onclick: async () => {
        const url = await drawBirthdayCard(label, md, years, r.years, kept);
        showImage(t('bdCardTitle'), url, `daykeeper-birthday-${md}.png`, t('bdShareText', { date: label }));
      } }, '🖼 ' + t('bdCardBtn')));
  }

  // My birthday hidden inside π (MMDD).
  function bdPiLine(md) {
    const q = md.replace('-', '');
    const line = el('button', { class: 'bd-pi', type: 'button', hidden: true });
    piChunk(0).then((d0) => {
      const pos = d0.indexOf(q) + 1;
      if (!pos) return;
      line.hidden = false;
      line.replaceChildren(el('span', null, t('bdPi', { q, n: fmtNum(pos) })), ' ›');
      line.onclick = () => {
        S.skyMode = 'pi'; S.piShow = { n: pos, len: q.length, q };
        renderSky();
        $('#sky').scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    }).catch(() => {});
    return line;
  }

  // ---------- π positions: keep one digit of π ----------
  // 30,000,000 digits after the point, in 30 chunks of 1,000,000 (two digits per byte).
  const PI_MAX = 30000000, PI_CHUNK = 1000000, PI_CHUNKS = 30;
  const PAIRS = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0'));
  S.piCtx = {}; S.piChunks = new Map();
  function piChunk(i) {
    if (!S.piChunks.has(i)) {
      const p = fetch(`/pi/${String(i).padStart(3, '0')}.bin?v=2`).then((r) => {
        if (!r.ok) throw new Error('pi_chunk');
        return r.arrayBuffer();
      }).then((buf) => {
        const b = new Uint8Array(buf); const parts = new Array(b.length);
        for (let k = 0; k < b.length; k++) parts[k] = PAIRS[b[k]];
        return parts.join('');
      });
      p.catch(() => S.piChunks.delete(i));
      S.piChunks.set(i, p);
      // keep memory small on phones: chunk 0 plus the 3 most recent
      for (const k of S.piChunks.keys()) { if (S.piChunks.size <= 4) break; if (k !== 0 && k !== i) S.piChunks.delete(k); }
    }
    return S.piChunks.get(i);
  }
  // digits at 0-based [a, b)
  async function piSlice(a, b) {
    a = Math.max(0, a); b = Math.min(PI_MAX, b);
    let out = '';
    for (let i = Math.floor(a / PI_CHUNK); i * PI_CHUNK < b; i++) {
      const d = await piChunk(i); const base = i * PI_CHUNK;
      out += d.slice(Math.max(a, base) - base, Math.min(b, base + PI_CHUNK) - base);
    }
    return out;
  }
  // "…58979 [3] 23846…" around position n (1 = first digit after the point).
  async function piContext(n, len, side) {
    const a = Math.max(0, n - 1 - side); const b = Math.min(PI_MAX, n - 1 + len + side);
    const d = await piSlice(a, b); const m = n - 1 - a;
    return (a === 0 ? '3.' : '…') + d.slice(0, m) + '［' + d.slice(m, m + len) + '］' + d.slice(m + len) + (b < PI_MAX ? '…' : '');
  }
  // First place of a full date YYYYMMDD (1900–2100), from the precomputed index.
  const DATE0 = Date.UTC(1900, 0, 1);
  async function piDatePos(q) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(q); if (!m) return -1;
    const y = +m[1], mo = +m[2], d = +m[3]; if (y < 1900 || y > 2100) return -1;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return -1;
    if (!S.piDates) S.piDates = fetch('/pi/dates.bin?v=2').then((r) => r.arrayBuffer()).then((buf) => new DataView(buf));
    const dv = await S.piDates; const idx = Math.round((dt - DATE0) / 864e5);
    return dv.getUint32(idx * 4, true); // 0 = not in the first 30,000,000
  }
  // Scan chunks from `from` until found or `upto`; reports progress.
  async function piScan(q, from, upto, onStep, stop) {
    let tail = from > 0 ? (await piChunk(from - 1)).slice(1 - q.length || PI_CHUNK) : '';
    for (let i = from; i < upto; i++) {
      if (stop()) return { pos: 0, next: i };
      onStep(i);
      const d = await piChunk(i); const hay = tail + d; const k = hay.indexOf(q);
      if (k >= 0) return { pos: i * PI_CHUNK - tail.length + k + 1, next: i + 1 };
      tail = q.length > 1 ? d.slice(1 - q.length) : '';
    }
    return { pos: 0, next: upto };
  }
  function skyToggle() {
    const mode = S.skyMode === 'pi' ? 'pi' : 'day';
    const b = (m, label) => el('button', { type: 'button', class: 'seg' + (mode === m ? ' on' : ''), 'aria-pressed': String(mode === m),
      onclick: () => { if (S.skyMode !== m) { S.skyMode = m; renderSky(); } } }, label);
    return el('div', { class: 'sky-seg', role: 'group' }, b('day', '📅 ' + t('modeDay')), b('pi', t('modePi')));
  }

  function piPanel() {
    const out = el('div', { class: 'pi-out', 'aria-live': 'polite' });
    const keptLine = el('p', { class: 'pi-kept' });
    const nIn = el('input', { type: 'number', min: 1, max: PI_MAX, inputmode: 'numeric', placeholder: t('piPosPh'), 'aria-label': t('piPosPh') });
    const qIn = el('input', { type: 'text', inputmode: 'numeric', maxlength: 12, placeholder: t('piFindPh'), 'aria-label': t('piFindPh') });
    let job = 0; // a new search cancels the old one
    const show = async (n, len, q) => {
      out.replaceChildren(el('p', { class: 'pi-kept' }, t('piLoading')));
      let ctx;
      let digit;
      try { ctx = await piContext(n, len, 7); digit = await piSlice(n - 1, n); } catch { out.replaceChildren(el('p', { class: 'pi-kept' }, t('piLoadFail'))); return; }
      S.piCtx['pi:' + n] = len === 1 ? ctx : null;
      let map = S.piMap;
      if (!map) { try { map = (await api('/api/pi/map')).kept; S.piMap = map; } catch { map = {}; } }
      const who = map[String(n)];
      const id = 'pi:' + n;
      const mine = S.myDates && S.myDates.has(id);
      out.replaceChildren(
        el('div', { class: 'pi-res' },
          el('p', { class: 'pi-res-pos' }, q ? t('piFoundAt', { q, n: fmtNum(n) }) : t('piPos', { n: fmtNum(n) })),
          q ? null : el('p', { class: 'pi-digit' }, t('piDigitIs', { n: fmtNum(n) }), el('b', null, digit)),
          el('p', { class: 'pi-ctx' }, ctx),
          q ? el('p', { class: 'pi-note' }, t('piKeepNote', { n: fmtNum(n), d: digit })) : null,
          el('p', { class: 'pi-who' }, mine ? '★ ' + t('cellMine') : who ? t('piKeptBy', { name: who }) : t('piFree')),
          el('button', { class: 'btn ' + (who ? 'btn-ghost-dark' : 'btn-gold') + ' btn-block', type: 'button', onclick: () => openDay(id) },
            who ? t('open') : '✦ ' + t('piKeep', { n: fmtNum(n) }))));
    };
    const goN = (e) => {
      e.preventDefault(); job++;
      const n = Math.floor(Number(nIn.value));
      if (!(n >= 1 && n <= PI_MAX)) { toast(t('piRange')); return; }
      show(n, 1);
    };
    const find = async (q, from) => {
      const my = ++job;
      // a full date has its own index for all 30,000,000 digits
      if (from === 0 && q.length === 8) {
        try {
          const p = await piDatePos(q);
          if (my !== job) return;
          if (p > 0) { show(p, 8, q); return; }
          if (p === 0) { out.replaceChildren(el('p', { class: 'pi-kept' }, t('piNotFoundAll', { q }))); return; }
        } catch { /* fall back to scanning */ }
      }
      const upto = Math.min(PI_CHUNKS, from + 10);
      const prog = el('p', { class: 'pi-kept' });
      const stopBtn = el('button', { class: 'pi-chip', type: 'button', onclick: () => { job++; } }, t('piStop'));
      out.replaceChildren(el('div', { class: 'pi-scan' }, prog, stopBtn));
      let r;
      try {
        r = await piScan(q, from, upto, (i) => { prog.textContent = t('piScanning', { q, n: fmtNum((i + 1) * PI_CHUNK) }); }, () => my !== job);
      } catch { out.replaceChildren(el('p', { class: 'pi-kept' }, t('piLoadFail'))); return; }
      if (my !== job && !r.pos) { out.replaceChildren(el('p', { class: 'pi-kept' }, t('piStopped', { n: fmtNum(r.next * PI_CHUNK) }))); return; }
      if (r.pos) { show(r.pos, q.length, q); return; }
      if (r.next >= PI_CHUNKS) { out.replaceChildren(el('p', { class: 'pi-kept' }, t('piNotFoundAll', { q }))); return; }
      out.replaceChildren(el('div', { class: 'pi-scan' },
        el('p', { class: 'pi-kept' }, t('piNotYet', { q, n: fmtNum(r.next * PI_CHUNK) })),
        el('button', { class: 'btn btn-gold btn-sm', type: 'button', onclick: () => find(q, r.next) }, t('piMore', { n: fmtNum(Math.min(PI_CHUNKS, r.next + 10) * PI_CHUNK) }))));
    };
    const goQ = (e) => {
      e.preventDefault();
      const q = qIn.value.replace(/\D/g, '');
      if (q) find(q, 0);
    };
    api('/api/pi/map').then((r) => { S.piMap = r.kept; keptLine.textContent = t('piKeptCount', { n: fmtNum(Object.keys(r.kept).length) }); }).catch(() => {});
    if (S.piShow) { const p = S.piShow; S.piShow = null; qIn.value = p.q || ''; show(p.n, p.len, p.q); }
    return el('div', { class: 'pi-panel' },
      el('p', { class: 'pi-big' }, '3.14159 26535 89793 23846…'),
      el('p', { class: 'pi-sub' }, t('piSub')),
      keptLine,
      el('form', { class: 'pi-form', onsubmit: goQ }, qIn, el('button', { class: 'btn btn-gold btn-sm', type: 'submit' }, t('piFind'))),
      el('form', { class: 'pi-form', onsubmit: goN }, nIn, el('button', { class: 'btn btn-ghost-dark btn-sm', type: 'submit' }, t('piGo'))),
      el('div', { class: 'pi-quick' },
        el('button', { type: 'button', class: 'pi-chip', onclick: () => { job++; show(314, 1); } }, t('piPosShort', { n: 314 })),
        ...['2019', '0314', '20190314'].map((q) => el('button', { type: 'button', class: 'pi-chip', onclick: () => { qIn.value = q; find(q, 0); } }, '“' + q + '”'))),
      out,
      el('p', { class: 'pi-rule' }, 'ⓘ ' + t('piRule')));
  }

  // ---------- shareable images ----------
  function starAt(x, cx, cy, r, fill, glow) {
    x.save();
    x.shadowColor = glow; x.shadowBlur = r * 2.2;
    x.fillStyle = fill; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
    x.restore();
  }
  function skyBackground(x, W, H) {
    const g = x.createRadialGradient(W / 2, 0, 10, W / 2, H * 0.3, H);
    g.addColorStop(0, '#3A2F8F'); g.addColorStop(0.45, '#221C55'); g.addColorStop(1, '#120F2E');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    for (let i = 0; i < 140; i++) { // faint background stars, same every time
      const sx = (i * 997) % W; const sy = (i * 571) % H;
      x.fillStyle = `rgba(255,255,255,${0.08 + ((i * 37) % 10) / 60})`;
      x.beginPath(); x.arc(sx, sy, 1.2 + (i % 3) * 0.6, 0, Math.PI * 2); x.fill();
    }
  }
  async function drawBirthdayCard(label, md, years, owners, kept) {
    const W = 1080; const H = 1080;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const serif = 'Georgia, "Noto Serif KR", serif'; const sans = 'system-ui, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    skyBackground(x, W, H);
    const logo = await loadImg('/logo-400.png');
    if (logo) x.drawImage(logo, W / 2 - 50, 70, 100, 100);
    x.textAlign = 'center';
    x.fillStyle = 'rgba(255,255,255,.7)'; x.font = `700 30px ${sans}`; x.fillText('DAYKEEPER', W / 2, 215);
    x.fillStyle = '#FFE7A8'; x.font = `700 64px ${serif}`; x.fillText(t('bdCardHead'), W / 2, 305);
    x.fillStyle = '#fff'; x.font = `800 92px ${serif}`; x.fillText(label, W / 2, 410);
    // 21 stars on an arc, one per year
    const n = years.length; const cx = W / 2; const cy = 985; const R = 450;
    years.forEach((y, i) => {
      const a = Math.PI + (Math.PI * (i + 0.5)) / n;
      const sx = cx + Math.cos(a) * R; const sy = cy + Math.sin(a) * R * 0.62;
      const date = `${y}-${md}`;
      const who = owners[y]; const common = !who && commonOf(date); const mine = S.myDates.has(date);
      if (mine) starAt(x, sx, sy, 17, '#FFE7A8', '#FFFFFF');
      else if (who) starAt(x, sx, sy, 14, '#F4B740', '#F4B740');
      else if (common) starAt(x, sx, sy, 14, '#DDE6F5', '#C8DAFF');
      else starAt(x, sx, sy, 9, 'rgba(255,255,255,.35)', 'rgba(255,255,255,0)');
      x.fillStyle = 'rgba(255,255,255,.6)'; x.font = `600 22px ${sans}`;
      x.fillText(String(y).slice(2), sx, sy + 44);
    });
    x.fillStyle = '#fff'; x.font = `600 40px ${sans}`;
    x.fillText(t('bdCount', { total: n, n: kept }), W / 2, 500);
    x.fillStyle = 'rgba(255,255,255,.75)'; x.font = `400 30px ${sans}`;
    x.fillText(t('bdCardFoot'), W / 2, 552);
    x.fillStyle = 'rgba(255,255,255,.55)'; x.font = `600 26px ${sans}`;
    x.fillText(location.host, W / 2, H - 40);
    return cv.toDataURL('image/png');
  }

  async function drawGroupCard(date, common, names) {
    const W = 1080; const H = 1350;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const serif = 'Georgia, "Noto Serif KR", serif'; const sans = 'system-ui, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    skyBackground(x, W, H);
    x.strokeStyle = 'rgba(221,230,245,.7)'; x.lineWidth = 3; x.strokeRect(46, 46, W - 92, H - 92);
    const logo = await loadImg('/logo-400.png');
    if (logo) x.drawImage(logo, W / 2 - 50, 90, 100, 100);
    x.textAlign = 'center';
    x.fillStyle = '#DDE6F5'; x.font = `700 30px ${sans}`; x.fillText('✧ ' + t('commonTitle').toUpperCase() + ' ✧', W / 2, 240);
    x.fillStyle = '#fff'; x.font = `800 76px ${serif}`; x.fillText(commonName(common), W / 2, 330);
    x.fillStyle = '#FFE7A8'; x.font = `600 44px ${serif}`; x.fillText(fmtLong(date), W / 2, 395);
    x.fillStyle = 'rgba(255,255,255,.85)'; x.font = `600 36px ${sans}`;
    x.fillText(t('groupKept', { n: names.length }), W / 2, 470);
    // names as a field of small stars
    x.font = `600 26px ${sans}`;
    const shown = names.slice(0, 150);
    const lines = []; let line = '';
    shown.forEach((nm) => {
      const piece = '✦ @' + nm + '   ';
      if (x.measureText(line + piece).width > W - 180) { lines.push(line); line = ''; }
      line += piece;
    });
    if (line) lines.push(line);
    let y = 545;
    const maxLines = 22;
    lines.slice(0, maxLines).forEach((l, i) => { x.fillStyle = i % 2 ? '#DDE6F5' : '#FFE7A8'; x.fillText(l.trim(), W / 2, y); y += 36; });
    if (lines.length > maxLines || names.length > shown.length) {
      x.fillStyle = 'rgba(255,255,255,.7)'; x.fillText(t('groupMore'), W / 2, y + 10);
    }
    if (!names.length) { x.fillStyle = 'rgba(255,255,255,.75)'; x.font = `400 32px ${sans}`; x.fillText(t('groupEmpty'), W / 2, 600); }
    x.fillStyle = 'rgba(255,255,255,.6)'; x.font = `400 28px ${sans}`;
    x.fillText(t('tagline') + '  ·  ' + location.host, W / 2, H - 90);
    return cv.toDataURL('image/png');
  }
  async function showGroupCard(date, common) {
    let names = [];
    try { names = (await api(`/api/day/${date}/together`)).names; } catch (e) { toast(errText(e.code)); return; }
    const url = await drawGroupCard(date, common, names);
    showImage(t('groupCardBtn'), url, `daykeeper-together-${date}.png`, t('groupShareText', { name: commonName(common) }), () => openDay(date));
  }

  // Show an image with share / save buttons.
  function showImage(title, url, filename, text, back) {
    const share = el('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: async () => {
      try {
        const blob = await (await fetch(url)).blob();
        const file = new File([blob], filename, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return; }
      } catch { /* fall through to download */ }
      const a = el('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove();
    } }, '📤 ' + t('shareSave'));
    openSheet([
      el('h2', { class: 'title', id: 'sheetTitle' }, title),
      el('div', { class: 'stack cert' },
        el('img', { src: url, alt: title }),
        share,
        el('p', { class: 'muted small', style: 'margin:0' }, t('shareHint')),
        back ? el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: back }, '← ' + t('goBack')) : null)]);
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
    if (isPi(date) && !S.piCtx[date]) { try { S.piCtx[date] = await piContext(piN(date), 1, 7); } catch { /* offline */ } }
    let info;
    try { info = await api('/api/day/' + date); } catch (e) { toast(errText(e.code)); return; }
    const head = [
      el('h2', { class: 'title', id: 'sheetTitle' }, fmtLong(date)),
      el('p', { class: 'muted', style: 'margin:0' }, fmtWeekday(date)),
      statusLine(date, info),
    ];
    if (!info.kept && info.common) openSheet([...head, commonView(date, info)]);
    else if (!info.kept) openSheet([...head, footprintList(date), adoptForm(date, info), isPi(date) || info.reserved ? null : retireOffer(date)].filter(Boolean));
    else openSheet([...head, keptView(date, info)]);
  }

  // What this day is right now, said before anything else: kept / everyone's / being paid / open.
  function statusLine(date, info) {
    let cls, txt;
    if (info.kept && info.day && info.day.retired) { cls = 'st-ret'; txt = '🏅 ' + t('stRetired', { name: info.day.username, md: fmtMd(info.day.retired) }); }
    else if (info.kept) { cls = 'st-kept'; txt = '👑 ' + tp(date, 'stKept', { name: info.day ? info.day.username : '' }); }
    else if (info.common) { cls = 'st-common'; txt = '✧ ' + t('stCommon'); }
    else if (info.reserved) { cls = 'st-busy'; txt = '⏳ ' + tp(date, 'stBusy'); }
    else { cls = 'st-free'; txt = '✦ ' + tp(date, 'stFree', { min: fmtPi(S.config.minPrice) }); }
    const kids = [el('span', { class: 'status ' + cls }, txt)];
    if (!isPi(date)) kids.push(el('button', { class: 'link-btn sky-find', type: 'button', onclick: () => {
      S.skyMode = 'day'; S.skyYear = Number(date.slice(0, 4)); S.skyFound = date;
      closeSheet(); if (S.view !== 'today') show('today');
      setTimeout(() => { renderSky(); const st = $('#sky'); if (st) st.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
    } }, '★ ' + t('stOnSky', { y: date.slice(0, 4) })));
    return el('div', { class: 'status-row' }, ...kids);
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
      wishSection(date, info, { title: t('commonWishTitle'), ph: t('commonWishPh'), empty: t('commonNoWishes'), common: true }),
      el('button', { class: 'btn btn-silver btn-block', type: 'button', onclick: () => showGroupCard(date, info.common) }, '🖼 ' + t('groupCardBtn')));
  }

  function wishSection(date, info, txt) {
    const v = info.viewer || {};
    const wishInput = el('input', { type: 'text', maxlength: S.config.limits.wish, placeholder: txt.ph, 'aria-label': txt.ph });
    const wishForm = v.wished ? el('p', { class: 'muted small' }, t('wishOnce')) : el('form', { class: 'wish-form', onsubmit: async (e) => {
      e.preventDefault();
      if (!wishInput.value.trim()) return;
      if (!(await ensureLogin())) return;
      try {
        await api(`/api/day/${date}/wish`, { method: 'POST', body: { text: wishInput.value } });
        toast(txt.common ? t('commonWishDone') : t('wishDone'));
        if (txt.common) fireworks(4500);
        openDay(date);
      } catch (er) { toast(errText(er.code)); }
    } }, wishInput, el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, t('send')));
    return el('div', { class: 'card' },
      el('h3', null, txt.title),
      wishForm,
      info.wishes.length ? el('ul', { class: 'wishes' }, ...info.wishes.map((w) => el('li', null,
        el('div', null, el('b', null, '@' + w.username, markEl(w.keeper)), w.text),
        (v.isOwner || v.isAdmin || w.mine) ? el('button', { class: 'link-btn', type: 'button', onclick: async () => {
          try { await api(`/api/day/${date}/wish/${w.id}`, { method: 'DELETE' }); openDay(date); } catch (e) { toast(errText(e.code)); }
        } }, t('delete')) : null))) : el('p', { class: 'muted small' }, txt.empty));
  }

  function adoptForm(date, info, init) {
    const c = S.config;
    const d0 = init || {};
    if (info.reserved) return el('div', { class: 'stack' }, el('p', { class: 'card' }, tp(date, 'reservedNow')),
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => openDay(date) }, '↻ ' + t('recheck')));
    const minS = fmtPi(c.minPrice);
    const amount = el('input', { id: 'amt', type: 'number', inputmode: 'decimal', min: c.minPrice, max: c.maxPrice, step: 'any', value: d0.amount ? fmtPi(d0.amount) : minS, required: true, 'aria-describedby': 'amtHelp' });
    const msg = el('textarea', { id: 'msg', maxlength: c.limits.message, placeholder: tp(date, 'messagePh') }, d0.message || '');
    const msgCount = el('div', { class: 'counter', 'aria-hidden': 'true' }, `${[...(d0.message || '')].length}/${c.limits.message}`);
    msg.addEventListener('input', () => { msgCount.textContent = `${[...msg.value].length}/${c.limits.message}`; });
    const q = el('input', { id: 'q', type: 'text', maxlength: c.limits.question, placeholder: t('questionPh'), value: d0.question || '' });
    const opts = [1, 2, 3, 4].map((n) => el('input', { type: 'text', maxlength: c.limits.option, 'aria-label': t('optionLabel', { n }), placeholder: t('optionLabel', { n }), value: (d0.options || [])[n - 1] || '' }));
    const agree = el('input', { id: 'agree', type: 'checkbox', checked: Boolean(d0.agreed) });
    const capsule = el('input', { id: 'capsule', type: 'checkbox', checked: Boolean(d0.capsule) });
    const capsuleBox = isFutureDate(date) ? el('label', { class: 'check capsule-box', for: 'capsule' }, capsule,
      el('span', null, el('b', null, '💌 ' + t('capsuleLabel')), el('br'), el('small', { class: 'muted' }, t('capsuleHelp', { date: fmtLong(date) })))) : null;
    const submit = el('button', { class: 'btn btn-primary btn-block', type: 'submit', disabled: true }, '👁 ' + tp(date, 'previewBtn'));
    const orgF = orgFields(d0.org, 'a');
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
      const org = orgF.value();
      if (org && !org.name) { toast(errText('org_name')); orgF.name.focus(); return; }
      if (org && org.url && !/^https:\/\/([a-z0-9-]+\.)*(pinet|minepi)\.com(\/|$)/i.test(org.url)) { toast(errText('org_url')); return; }
      showPreview(date, info, { amount: Number(amount.value), message: msg.value.trim(), question, options, agreed: true, capsule: Boolean(capsuleBox && capsule.checked), org });
    } },
      el('p', { class: 'card', style: 'margin:0' }, '✦ ' + tp(date, 'waiting')),
      el('p', { class: 'small muted lock-note', style: 'margin:0' }, '🔒 ' + tp(date, 'lockNote')),
      el('div', { class: 'field' },
        el('label', { for: 'amt' }, tp(date, 'amountLabel')),
        el('div', { class: 'amount-row' }, amount, el('span', null, 'Pi')),
        el('div', { class: 'quick' }, ...quick),
        el('small', { id: 'amtHelp', class: 'muted' }, t('amountHelp', { min: minS }))),
      el('div', { class: 'field' }, el('label', { for: 'msg' }, tp(date, 'messageLabel')), msg, msgCount),
      capsuleBox,
      orgF.node,
      el('details', { class: 'q', open: Boolean(d0.question) }, el('summary', null, t('addQuestion')),
        el('div', { class: 'field' }, el('label', { for: 'q' }, t('questionLabel')), q),
        el('div', { class: 'opts' }, ...opts)),
      el('label', { class: 'check', for: 'agree' }, agree, el('span', null, tp(date, 'rulesCheck'))),
      submit);
    setTimeout(sync, 0);
    return form;
  }

  // ---------- ecosystem days (app / community / shop) ----------
  const ORG_ICON = { app: '🧩', community: '🤝', shop: '🏪' };
  function orgFields(o0, idp) {
    const o = o0 || {};
    const on = el('input', { id: idp + 'org', type: 'checkbox', checked: Boolean(o.type) });
    const type = el('select', { id: idp + 'otype', 'aria-label': t('orgType') }, ...['app', 'community', 'shop'].map((k) =>
      el('option', { value: k, selected: o.type === k }, ORG_ICON[k] + ' ' + t('org_' + k))));
    const name = el('input', { id: idp + 'oname', type: 'text', maxlength: 40, placeholder: t('orgNamePh'), value: o.name || '' });
    const url = el('input', { id: idp + 'ourl', type: 'url', inputmode: 'url', placeholder: 'https://yourapp.pinet.com', value: o.url || '' });
    const box = el('div', { class: 'org-box', hidden: !on.checked },
      el('div', { class: 'field' }, el('label', { for: idp + 'otype' }, t('orgType')), type),
      el('div', { class: 'field' }, el('label', { for: idp + 'oname' }, t('orgName')), name),
      el('div', { class: 'field' }, el('label', { for: idp + 'ourl' }, t('orgUrl')), url, el('small', { class: 'muted' }, t('orgUrlHelp'))));
    on.addEventListener('change', () => { box.hidden = !on.checked; });
    const node = el('div', { class: 'org-wrap' },
      el('label', { class: 'check', for: idp + 'org' }, on, el('span', null, el('b', null, '🌐 ' + t('orgToggle')), el('br'), el('small', { class: 'muted' }, t('orgToggleHelp')))),
      box);
    return { node, value: () => (on.checked ? { type: type.value, name: name.value.trim(), url: url.value.trim() } : null), on, name };
  }
  function orgLine(org, opts) {
    if (!org) return null;
    const o = opts || {};
    return el('div', { class: 'org-line' },
      el('span', { class: 'org-tag' }, `${ORG_ICON[org.type] || '🌐'} ${t('orgDayOf_' + org.type)}`),
      el('b', null, org.name),
      org.verified ? el('span', { class: 'org-ok', title: t('orgVerified') }, '✓ ' + t('orgVerified')) : el('span', { class: 'org-wait' }, t('orgUnverified')),
      org.url && org.verified && !o.noLink ? el('a', { class: 'org-link', href: org.url, target: '_blank', rel: 'noopener noreferrer' }, t('orgOpen') + ' ↗') : null);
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
    const fake = { date, username: name, amount: draft.amount, message: draft.message, serial: nextNo, capsule: draft.capsule, sealed: draft.capsule, org: draft.org ? { ...draft.org, verified: false } : null };
    const cert = await drawCertificate({ ...fake, streak: 1, badge: null, txid: '' }, true);
    const pay = el('button', { class: 'btn btn-primary btn-block', type: 'button' }, tp(date, 'keepFor', { amount: fmtPi(draft.amount) }));
    pay.addEventListener('click', async () => {
      if (!(await ensureLogin())) return;
      pay.disabled = true;
      pay.textContent = t('paying');
      await keepDay(date, draft);
      pay.disabled = false;
      pay.textContent = tp(date, 'keepFor', { amount: fmtPi(draft.amount) });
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
      prepayCard(date, draft),
      el('p', { class: 'small muted', style: 'margin:0' }, '✓ ' + tp(date, 'rulesCheck')),
      pay,
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => openSheet([
        el('h2', { class: 'title', id: 'sheetTitle' }, fmtLong(date)),
        el('p', { class: 'muted', style: 'margin:0' }, fmtWeekday(date)),
        adoptForm(date, info, draft)]) }, '← ' + t('previewEdit')))]);
  }

  // ---------- retired dates (영구 결번): the same month-day, every year, one keeper ----------
  function fmtMd(md) { return fmt('2024-' + md, { month: 'long', day: 'numeric' }); }
  function retireOffer(date) {
    const md = date.slice(5);
    return el('div', { class: 'card ret-offer' },
      el('h3', null, '🏅 ' + t('retOfferTitle', { md: fmtMd(md) })),
      el('p', { class: 'small muted', style: 'margin:0 0 4px' }, t('retOfferSub')),
      el('p', { class: 'small ret-note', style: 'margin:0 0 8px' }, 'ⓘ ' + t('retNote')),
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: async () => {
        if (!(await ensureLogin())) return;
        retireForm(md, date);
      } }, '🏅 ' + t('retOfferBtn', { min: fmtPi(S.config.retireMin || 314) })));
  }

  async function retireForm(md, backDate) {
    let info;
    try { info = await api('/api/retire/' + md); } catch (e) { toast(errText(e.code)); return; }
    if (info.retired) { toast(errText('already_retired')); return; }
    const c = S.config; const min = c.retireMin || 314; const max = c.retireMax || 100000;
    const yearChips = el('div', { class: 'ret-years' }, ...info.years.map((y) => el('span', {
      class: 'ret-y ' + (y.common ? 'c' : y.keeper ? 'k' : 'm'), title: y.common ? t('retYCommon') : y.keeper ? '@' + y.keeper : t('retYMine') },
      ...[String(y.y), y.keeper ? el('small', null, '@' + y.keeper) : y.common ? el('small', null, '✧') : null].filter(Boolean))));
    const amount = el('input', { id: 'ramt', type: 'number', inputmode: 'decimal', min, max, step: 'any', value: fmtPi(min) });
    const msg = el('input', { id: 'rmsg', type: 'text', maxlength: 80, placeholder: t('retMsgPh') });
    const c1 = el('input', { id: 'rc1', type: 'checkbox' }); const c2 = el('input', { id: 'rc2', type: 'checkbox' });
    const next = el('button', { class: 'btn btn-primary btn-block', type: 'submit', disabled: true }, t('retNext'));
    const sync = () => { const a = Number(amount.value); next.disabled = !(a >= min && a <= max && c1.checked && c2.checked); };
    amount.addEventListener('input', sync); c1.addEventListener('change', sync); c2.addEventListener('change', sync);
    const step1 = el('form', { class: 'stack', onsubmit: (e) => {
      e.preventDefault();
      retireConfirm(md, backDate, info, { amount: Number(amount.value), message: msg.value.trim() });
    } },
      el('p', { class: 'card', style: 'margin:0' }, t('retExplain', { md: fmtMd(md), n: info.mine }), el('br'), el('small', { class: 'ret-note' }, 'ⓘ ' + t('retNote'))),
      el('div', { class: 'field' }, el('label', null, t('retYearsLabel')), yearChips, el('small', { class: 'muted' }, t('retLegend'))),
      el('div', { class: 'field' }, el('label', { for: 'ramt' }, t('retAmount')), el('div', { class: 'amount-row' }, amount, el('span', null, 'Pi')),
        el('small', { class: 'muted' }, t('retMinHelp', { min: fmtPi(min) }))),
      el('div', { class: 'field' }, el('label', { for: 'rmsg' }, t('retMsg')), msg),
      el('label', { class: 'check', for: 'rc1' }, c1, el('span', null, t('retC1'))),
      el('label', { class: 'check', for: 'rc2' }, c2, el('span', null, t('retC2'))),
      next,
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => openDay(backDate) }, '← ' + t('cancel')));
    openSheet([el('h2', { class: 'title', id: 'sheetTitle' }, '🏅 ' + t('retTitle', { md: fmtMd(md) })), step1]);
    sync();
  }

  // Second confirmation: the whole decision on one screen, then the Pi wallet.
  function retireConfirm(md, backDate, info, draft) {
    const label = () => '🏅 ' + t('retPay', { amount: fmtPi(draft.amount) });
    const pay = el('button', { class: 'btn btn-gold btn-block', type: 'button', onclick: async () => {
      pay.disabled = true; pay.textContent = t('paying');
      await retirePay(md, backDate, draft);
      pay.disabled = false; pay.textContent = label();
    } }, label());
    const kept = info.years.filter((y) => y.keeper).map((y) => `${y.y} @${y.keeper}`);
    openSheet([
      el('h2', { class: 'title', id: 'sheetTitle' }, t('retSureTitle')),
      el('div', { class: 'card ret-sum' },
        el('p', { class: 'ret-big' }, '🏅 ' + t('retSumMd', { md: fmtMd(md) })),
        el('ul', null, ...[
          el('li', null, t('retSumYears', { n: info.mine })),
          kept.length ? el('li', null, t('retSumKept', { list: kept.join(', ') })) : null,
          info.years.some((y) => y.common) ? el('li', null, t('retSumCommon')) : null,
          el('li', null, t('retSumFuture')),
          el('li', null, t('retSumAmount', { amount: fmtPi(draft.amount) })),
          draft.message ? el('li', null, t('retSumMsg', { msg: draft.message })) : null,
          el('li', null, t('retNote')),
          el('li', null, el('b', null, t('retSumFinal')))].filter(Boolean))),
      pay,
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => retireForm(md, backDate) }, '← ' + t('retBack'))]);
  }

  async function retirePay(md, backDate, draft) {
    let r;
    try { r = await api('/api/retire/reserve', { method: 'POST', body: { md, ...draft, confirm1: true, confirm2: true } }); } catch (e) { toast(errText(e.code)); return; }
    const done = async (paymentId, txid) => {
      try {
        await api('/api/payments/complete', { method: 'POST', body: { paymentId, txid } });
        toast(t('retSuccess', { md: fmtMd(md) }));
        S.yearCache = {}; S.retiredDays = new Set();
        await loadMyDates();
        await openDay(backDate);
      } catch (e) { toast(errText(e.code)); }
    };
    if (S.config.devMode && !isPiBrowser) {
      try {
        const f = await api('/api/dev/fake-payment', { method: 'POST', body: { amount: r.amount, metadata: r.metadata } });
        await api('/api/payments/approve', { method: 'POST', body: { paymentId: f.paymentId } });
        await done(f.paymentId, f.txid);
      } catch (e) { toast(errText(e.code)); }
      return;
    }
    await new Promise((resolve) => {
      window.Pi.createPayment({ amount: r.amount, memo: r.memo, metadata: r.metadata }, {
        onReadyForServerApproval: (paymentId) => { api('/api/payments/approve', { method: 'POST', body: { paymentId } }).catch((e) => toast(errText(e.code))); },
        onReadyForServerCompletion: (paymentId, txid) => { done(paymentId, txid).finally(resolve); },
        onCancel: () => { toast(errText('cancelled')); resolve(); },
        onError: () => { toast(errText('generic')); resolve(); },
      });
    });
  }

  // ---------- "together": others join a kept day; the keeper stays the first payer ----------
  function joinSection(date, info) {
    const v = info.viewer || {};
    const joins = info.joins || [];
    const full = joins.length >= (info.joinMax || 100);
    const canJoin = !v.isOwner && !v.joined && !full;
    const item = (j) => el('li', { class: 'join-item' },
      el('div', { class: 'join-head' }, el('b', null, '@' + j.username, markEl(j.keeper)), el('span', { class: 'chip gold' }, fmtPi(j.amount) + ' Pi')),
      orgLine(j.org),
      j.message ? el('p', { class: 'join-msg' }, `“${j.message}”`) : null,
      el('div', { class: 'join-acts' },
        j.mine ? el('button', { class: 'link-btn', type: 'button', onclick: () => joinEdit(date, j) }, t('joinEditBtn')) : null,
        v.isAdmin && j.org ? el('button', { class: 'link-btn', type: 'button', onclick: async () => {
          try { await api(`/api/day/${date}/join/${j.id}/verify`, { method: 'POST', body: { verified: !j.org.verified } }); S.orgs = null; openDay(date); } catch (e) { toast(errText(e.code)); }
        } }, j.org.verified ? t('orgUnverify') : '✓ ' + t('orgVerify')) : null));
    return el('div', { class: 'card join-card' },
      el('h3', null, '🤝 ' + tp(date, 'joinTitle') + (joins.length ? ` · ${joins.length}` : '')),
      el('p', { class: 'muted small', style: 'margin:0 0 8px' }, tp(date, 'joinSub', { name: info.day.username })),
      joins.length ? el('ul', { class: 'join-list' }, ...joins.map(item)) : el('p', { class: 'muted small' }, tp(date, 'joinEmpty')),
      v.joined ? el('p', { class: 'small join-done' }, '✓ ' + tp(date, 'joinDone')) : null,
      v.isOwner ? el('p', { class: 'small join-owner' }, '👑 ' + tp(date, 'joinOwner')) : null,
      full ? el('p', { class: 'small muted' }, t('joinFull')) : null,
      canJoin ? el('button', { class: 'btn btn-gold btn-block', type: 'button', onclick: async () => {
        if (!(await ensureLogin())) return;
        joinForm(date, info);
      } }, '🤝 ' + tp(date, 'joinBtn', { min: fmtPi(S.config.minPrice) })) : null);
  }

  function joinForm(date, info) {
    const c = S.config;
    const amount = el('input', { id: 'jamt', type: 'number', inputmode: 'decimal', min: c.minPrice, max: c.maxPrice, step: 'any', value: fmtPi(c.minPrice) });
    const msg = el('input', { id: 'jmsg', type: 'text', maxlength: 80, placeholder: tp(date, 'joinMsgPh') });
    const orgF = orgFields(null, 'j');
    const agree = el('input', { id: 'jagree', type: 'checkbox' });
    const name = S.user ? S.user.username : t('previewYou');
    const pv = el('div', { class: 'join-item join-preview' });
    const draw = () => {
      const o = orgF.value();
      pv.replaceChildren(...[
        el('div', { class: 'join-head' }, el('b', null, '@' + name), el('span', { class: 'chip gold' }, (fmtPi(Number(amount.value) || 0)) + ' Pi')),
        o && o.name ? orgLine({ ...o, verified: false }, { noLink: true }) : null,
        msg.value.trim() ? el('p', { class: 'join-msg' }, `“${msg.value.trim()}”`) : null].filter(Boolean));
    };
    [amount, msg].forEach((x) => x.addEventListener('input', draw));
    orgF.node.addEventListener('input', draw); orgF.node.addEventListener('change', draw);
    const pay = el('button', { class: 'btn btn-primary btn-block', type: 'submit', disabled: true }, '🤝 ' + tp(date, 'joinPay', { amount: fmtPi(c.minPrice) }));
    const sync = () => {
      const a = Number(amount.value);
      const ok = Number.isFinite(a) && a >= c.minPrice && a <= c.maxPrice;
      pay.disabled = !(ok && agree.checked);
      pay.textContent = '🤝 ' + tp(date, 'joinPay', { amount: ok ? fmtPi(a) : '…' });
    };
    amount.addEventListener('input', sync); agree.addEventListener('change', sync);
    const form = el('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault();
      const org = orgF.value();
      if (org && !org.name) { toast(errText('org_name')); return; }
      if (org && org.url && !/^https:\/\/([a-z0-9-]+\.)*(pinet|minepi)\.com(\/|$)/i.test(org.url)) { toast(errText('org_url')); return; }
      pay.disabled = true; pay.textContent = t('paying');
      await joinDay(date, { amount: Number(amount.value), message: msg.value.trim(), org });
      sync();
    } },
      el('p', { class: 'card', style: 'margin:0' }, '👑 ' + tp(date, 'joinKeeperStays', { name: info.day.username })),
      el('div', { class: 'field' }, el('label', { for: 'jamt' }, tp(date, 'joinAmount')), el('div', { class: 'amount-row' }, amount, el('span', null, 'Pi')),
        el('small', { class: 'muted' }, t('amountHelp', { min: fmtPi(c.minPrice) }))),
      el('div', { class: 'field' }, el('label', { for: 'jmsg' }, tp(date, 'joinMsg')), msg),
      orgF.node,
      el('div', { class: 'field' }, el('label', null, '👁 ' + t('joinPreview')), pv),
      el('div', { class: 'card prepay' }, el('ul', null,
        el('li', null, el('span', { class: 'pp-icon' }, '👁'), el('div', null, el('b', null, t('ppShownT')), el('p', null, t('joinShown')))),
        el('li', null, el('span', { class: 'pp-icon' }, '✏️'), el('div', null, el('b', null, t('ppEditT')), el('p', null, t('joinEditInfo')))),
        el('li', null, el('span', { class: 'pp-icon' }, '🔒'), el('div', null, el('b', null, t('ppOnceT')), el('p', null, tp(date, 'joinOnce')))))),
      el('label', { class: 'check', for: 'jagree' }, agree, el('span', null, tp(date, 'joinAgree'))),
      pay,
      el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => openDay(date) }, '← ' + t('cancel')));
    openSheet([el('h2', { class: 'title', id: 'sheetTitle' }, '🤝 ' + fmtLong(date)), el('p', { class: 'muted', style: 'margin:0' }, fmtWeekday(date)), form]);
    draw(); sync();
  }

  async function joinDay(date, draft) {
    let r;
    try { r = await api('/api/join/reserve', { method: 'POST', body: { date, ...draft } }); } catch (e) { toast(errText(e.code)); return; }
    const done = async (paymentId, txid) => {
      try {
        await api('/api/payments/complete', { method: 'POST', body: { paymentId, txid } });
        toast(tp(date, 'joinSuccess'));
        S.orgs = null; S.myJoins = null;
        await openDay(date);
      } catch (e) { toast(errText(e.code)); }
    };
    if (S.config.devMode && !isPiBrowser) {
      try {
        const f = await api('/api/dev/fake-payment', { method: 'POST', body: { amount: r.amount, metadata: r.metadata } });
        await api('/api/payments/approve', { method: 'POST', body: { paymentId: f.paymentId } });
        await done(f.paymentId, f.txid);
      } catch (e) { toast(errText(e.code)); }
      return;
    }
    await new Promise((resolve) => {
      window.Pi.createPayment({ amount: r.amount, memo: r.memo, metadata: r.metadata }, {
        onReadyForServerApproval: (paymentId) => { api('/api/payments/approve', { method: 'POST', body: { paymentId } }).catch((e) => toast(errText(e.code))); },
        onReadyForServerCompletion: (paymentId, txid) => { done(paymentId, txid).finally(resolve); },
        onCancel: () => { toast(errText('cancelled')); resolve(); },
        onError: () => { toast(errText('generic')); resolve(); },
      });
    });
  }

  function joinEdit(date, j) {
    const msg = el('input', { id: 'jemsg', type: 'text', maxlength: 80, value: j.message || '' });
    const orgF = orgFields(j.org, 'je');
    openSheet([el('h2', { class: 'title', id: 'sheetTitle' }, '🤝 ' + fmtLong(date)),
      el('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        const org = orgF.value();
        if (org && !org.name) { toast(errText('org_name')); return; }
        try { await api(`/api/day/${date}/join`, { method: 'PUT', body: { message: msg.value, org } }); S.orgs = null; openDay(date); } catch (er) { toast(errText(er.code)); }
      } },
        el('div', { class: 'field' }, el('label', { for: 'jemsg' }, tp(date, 'joinMsg')), msg),
        orgF.node,
        el('div', { class: 'row' },
          el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => openDay(date) }, t('cancel')),
          el('button', { class: 'btn btn-primary', type: 'submit' }, t('save'))))]);
  }

  // Before paying: what is shown, how to change or remove it, what the Pi includes.
  function prepayCard(date, draft) {
    const shown = [t('ppName', { name: S.user ? '@' + S.user.username : t('previewYou') })];
    if (draft.message) shown.push(t('ppMsg'));
    if (draft.question) shown.push(t('ppPoll'));
    if (draft.org) shown.push(t('ppOrg', { name: draft.org.name }));
    shown.push(t('ppNo'), t('ppAmount', { amount: fmtPi(draft.amount) }));
    const row = (icon, title, body) => el('li', null, el('span', { class: 'pp-icon', 'aria-hidden': 'true' }, icon),
      el('div', null, el('b', null, title), el('p', null, body)));
    return el('div', { class: 'card prepay' },
      el('h3', null, t('ppTitle')),
      el('ul', null,
        row('👁', t('ppShownT'), t('ppShown', { list: shown.join(', ') }) + (draft.capsule ? ' ' + t('ppCapsule', { date: fmtLong(date) }) : '')),
        row('✏️', t('ppEditT'), t('ppEdit')),
        row('🎁', t('ppInclT'), tp(date, 'ppIncl')),
        row('🔒', t('ppOnceT'), tp(date, 'ppOnce'))));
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
        S.yearCache = {}; S.orgs = null;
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
    if (date <= localToday()) parts.push(albumSection(date, d, v.isOwner));
    if (info.common) parts.unshift(el('p', { class: 'small muted', style: 'margin:0' }, `✧ ${t('commonTitle')} · ${commonName(info.common)} — ${t('commonKeptBefore')}`));

    // celebrate
    const cheerBtn = el('button', { class: 'btn ' + (v.cheered ? 'btn-ghost' : 'btn-gold') + ' btn-block', type: 'button', disabled: v.cheered, onclick: async () => {
      if (!(await ensureLogin())) return;
      try { await api(`/api/day/${date}/cheer`, { method: 'POST' }); openDay(date); } catch (e) { toast(errText(e.code)); }
    } }, '🎉 ' + (v.cheered ? t('cheered') : t('cheer')));
    parts.push(cheerBtn);
    parts.push(joinSection(date, info));
    if (v.isAdmin && d.org) parts.push(el('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: async () => {
      try { await api(`/api/day/${date}/verify`, { method: 'POST', body: { verified: !d.org.verified } }); S.orgs = null; openDay(date); } catch (e) { toast(errText(e.code)); }
    } }, d.org.verified ? '↩ ' + t('orgUnverify') : '✓ ' + t('orgVerify')));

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
    parts.push(wishSection(date, info, { title: tp(date, 'wishesTitle'), ph: t('wishPh'), empty: t('noWishes') }));

    // owner tools
    if (v.isOwner || v.isAdmin) {
      parts.push(el('div', { class: 'row' },
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => editDay(date, d) }, '✎ ' + t('edit')),
        v.isOwner ? el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => showCertificate({ ...d, streak: info.streak, badge: info.badge }) }, '📜 ' + t('certificate')) : null));
    }
    if (v.isOwner && !isPi(date)) parts.push(calendarCard(date));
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
    const cap = el('input', { id: 'ecap', type: 'checkbox', checked: Boolean(d.capsule) });
    const orgE = orgFields(d.org, 'e');
    const capBox = isFutureDate(date) ? el('label', { class: 'check capsule-box', for: 'ecap' }, cap,
      el('span', null, el('b', null, '💌 ' + t('capsuleLabel')), el('br'), el('small', { class: 'muted' }, t('capsuleHelp', { date: fmtLong(date) })))) : null;
    openSheet([
      el('h2', { class: 'title', id: 'sheetTitle' }, fmtLong(date)),
      el('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        const question = q.value.trim();
        try {
          const body = { message: msg.value, question, options: question ? opts.map((o) => o.value.trim()).filter(Boolean) : [] };
          if (capBox) body.capsule = cap.checked;
          body.org = orgE.value();
          if (body.org && !body.org.name) { toast(errText('org_name')); return; }
          await api('/api/day/' + date, { method: 'PUT', body });
          S.orgs = null;
          S.yearCache = {};
          openDay(date);
        } catch (er) { toast(errText(er.code)); }
      } },
        el('div', { class: 'field' }, el('label', { for: 'emsg' }, t('messageLabel')), msg),
        capBox,
        orgE.node,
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
    x.fillText(tp(d.date, 'certTitle'), W / 2, 400);
    x.fillStyle = '#1E1A3C'; x.font = `700 96px ${serif}`;
    x.fillText(fmtLong(d.date), W / 2, 560);
    x.fillStyle = '#5B5775'; x.font = `400 40px ${sans}`;
    x.fillText(fmtWeekday(d.date), W / 2, 620);
    x.fillText(tp(d.date, 'certKeptBy'), W / 2, 720);
    x.fillStyle = '#4B3FD8'; x.font = `800 78px ${sans}`;
    x.fillText('@' + d.username, W / 2, 810);
    let y = 900;
    if (d.message) {
      x.fillStyle = '#1E1A3C'; x.font = `italic 400 44px ${serif}`;
      wrapLines(x, `“${d.message}”`, W - 260).slice(0, 3).forEach((l) => { x.fillText(l, W / 2, y); y += 58; });
    }
    y = Math.max(y + 20, 1040);
    x.fillStyle = '#6B4A00'; x.font = `700 38px ${sans}`;
    const meta = [tp(d.date, 'keptWith', { amount: fmtPi(d.amount) }), t('keeperNo', { n: d.serial })];
    if (d.badge) meta.push(t('streakSilver', { n: d.streak }));
    x.fillText(meta.join('  ·  '), W / 2, y);
    x.fillStyle = '#5B5775'; x.font = `400 28px ${sans}`;
    if (d.txid) x.fillText('tx ' + String(d.txid).slice(0, 16) + '…', W / 2, y + 60);
    x.fillText(tp(d.date, 'tagline'), W / 2, H - 110);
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
  // Today's and total visitors, shown at the bottom of every page.
  async function countVisit() {
    let vid = store('dk_vid');
    if (!vid) { vid = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join(''); store('dk_vid', vid); }
    try {
      const r = await api('/api/visit', { method: 'POST', body: { vid } });
      S.visits = r;
      renderVisits();
    } catch { /* offline: leave the counter hidden */ }
  }
  function renderVisits() {
    const box = $('#visits');
    if (!box || !S.visits) return;
    const nf = new Intl.NumberFormat(S.lang);
    box.hidden = false;
    box.replaceChildren(
      el('span', null, '👀 ' + t('visitToday') + ' ', el('b', null, nf.format(S.visits.today))),
      el('span', { class: 'dot', 'aria-hidden': 'true' }, '·'),
      el('span', null, t('visitTotal') + ' ', el('b', null, nf.format(S.visits.total))));
  }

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

    $('#lang').addEventListener('change', (e) => { S.lang = e.target.value; store('dk_lang', S.lang); applyStatic(); renderVisits(); show(S.view); });
    $('#loginBtn').addEventListener('click', login);
    countVisit();
    document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
    $('#prevMonth').addEventListener('click', () => moveMonth(-1));
    $('#nextMonth').addEventListener('click', () => moveMonth(1));
    $('#yearSel').addEventListener('change', (e) => { S.calYear = Number(e.target.value); renderCalendar(); });
    $('#jumpForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#jumpDate').value;
      if (!v) return;
      S.calYear = Number(v.slice(0, 4)); S.calMonth = Number(v.slice(5, 7)) - 1;
      S.skyYear = S.calYear; S.skyFound = v;
      renderCalendar();
      openDay(v);
    });
    $('#sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

    show(/plaza/.test(location.hash) ? 'plaza' : 'today');   // dibutades → daykeeper…/#plaza opens the Plaza
    if (isPiBrowser) login(); // sign in automatically inside Pi Browser
  }

  init();
})();
