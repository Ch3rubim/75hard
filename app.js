(() => {
  'use strict';

  const C = window.APP_CONFIG || {};
  const DEMO = !C.SUPABASE_URL || !C.SUPABASE_ANON_KEY;
  const ME_KEY = 'hard75.me';
  const INSTALL_KEY = 'hard75.installDismissed';
  const REMINDER_KEY = 'hard75.reminderDismissed';
  const CODE_KEY = 'hard75.code';
  // An invite link carries the group code after '#code='. Keep it, then tidy the address bar.
  function takeCodeFromLink() {
    const m = location.hash.match(/code=([^&]+)/);
    if (!m) return false;
    try { localStorage.setItem(CODE_KEY, decodeURIComponent(m[1])); } catch { /* ignore */ }
    history.replaceState(null, '', location.pathname + location.search);
    return true;
  }
  takeCodeFromLink();
  const groupCode = () => localStorage.getItem(CODE_KEY) || '';
  const ROLLOVER_HOUR = 3; // a 12:30am check-in still counts for the day before

  // ---------- dates (all 'YYYY-MM-DD' in the phone's local time) ----------
  const DAY_MS = 86400000;
  const pad = n => String(n).padStart(2, '0');
  const dnum = s => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY_MS); };
  const dstr = n => new Date(n * DAY_MS).toISOString().slice(0, 10);
  const addDays = (s, k) => dstr(dnum(s) + k);
  const diffDays = (a, b) => dnum(a) - dnum(b);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const fmtDate = s => `${MONTHS[Number(s.slice(5, 7)) - 1].slice(0, 3)} ${Number(s.slice(8))}`;
  const weekday = s => WEEKDAYS[new Date(dnum(s) * DAY_MS).getUTCDay()];
  const fmtLong = s => `${weekday(s)}, ${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8))}`;
  const fmtBirthday = b => b ? `${MONTHS[Number(b.slice(0, 2)) - 1]} ${Number(b.slice(3))}` : '';

  function today() {
    if (DEMO) {
      const q = new URLSearchParams(location.search).get('today');
      if (q && /^\d{4}-\d{2}-\d{2}$/.test(q)) return q;
    }
    const d = new Date(Date.now() - ROLLOVER_HOUR * 3600000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function phaseOf(d) {
    const soft = { key: 'soft', name: '75 Soft', start: C.SOFT_START, end: C.SOFT_END };
    const hard = { key: 'hard', name: '75 Hard', start: C.HARD_START, end: C.HARD_END };
    let p;
    if (C.SOFT_START && d < C.SOFT_START) p = { ...soft, key: 'pre' };
    else if (C.SOFT_START && d <= C.SOFT_END) p = soft;
    else if (d < C.HARD_START) p = { ...hard, key: 'pre' };
    else if (d <= C.HARD_END) p = hard;
    else p = { ...hard, key: 'after' };
    p.length = diffDays(p.end, p.start) + 1;
    return p;
  }

  // ---------- backends ----------
  const Supa = {
    async call(fn, args, keepalive) {
      const key = C.SUPABASE_ANON_KEY;
      const headers = { 'Content-Type': 'application/json', apikey: key };
      if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
      // never let a stalled connection freeze the app
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(C.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/' + fn, {
          method: 'POST', headers, body: JSON.stringify(args || {}), signal: ctrl.signal, keepalive: !!keepalive,
        });
        if (!res.ok) throw new Error(`The server answered ${res.status}. Check your connection and try again.`);
        return await res.json();
      } catch (e) {
        if (e.name === 'AbortError') throw new Error('No answer from the server. Check your connection and try again.');
        throw e;
      } finally { clearTimeout(timer); }
    },
    board: (since, me) => Supa.call('get_board', { p_since: since, p_code: groupCode() || null, p_id: me && me.key ? me.id : null, p_key: me && me.key ? me.key : null }),
    join: (name, pin, birthday) => Supa.call('join_challenge', { p_name: name, p_pin: pin, p_birthday: birthday || '', p_code: groupCode() || null }),
    signIn: (id, pin) => Supa.call('sign_in', { p_id: id, p_pin: pin, p_code: groupCode() || null }),
    savePush: (id, key, sub) => Supa.call('save_push', { p_id: id, p_key: key, p_sub: sub }),
    deletePush: (id, key, endpoint) => Supa.call('delete_push', { p_id: id, p_key: key, p_endpoint: endpoint }),
    // keepalive: a save started as the app is closed still reaches the server
    saveDay: (id, key, day, ticks, water) => Supa.call('save_day', { p_id: id, p_key: key, p_day: day, p_ticks: ticks, p_water: water }, true),
    adminInfo: (id, key) => Supa.call('admin_info', { p_id: id, p_key: key }),
    adminSetCode: (id, key, code) => Supa.call('admin_set_code', { p_id: id, p_key: key, p_code: code }),
    adminResetPin: (id, key, target, pin) => Supa.call('admin_reset_pin', { p_id: id, p_key: key, p_target: target, p_pin: pin }),
    adminRemove: (id, key, target) => Supa.call('admin_remove', { p_id: id, p_key: key, p_target: target }),
    signOut: (id, key) => Supa.call('sign_out', { p_id: id, p_key: key }),
    setDone: (id, key, day, done) => Supa.call('set_checkin', { p_id: id, p_key: key, p_day: day, p_done: done }),
    restart: (id, key, day) => Supa.call('restart_count', { p_id: id, p_key: key, p_day: day }),
    cheer: (id, key, to, day) => Supa.call('send_cheer', { p_id: id, p_key: key, p_to: to, p_day: day }),
    savePlan: (id, key, p) => Supa.call('save_plan', {
      p_id: id, p_key: key, p_birthday: p.birthday || '', p_diet: p.diet, p_mods: p.mods,
      p_encourage: p.encourage, p_reading: p.reading, p_extras: p.extras,
    }),
  };

  // Demo mode: same calls, stored in this browser. Sample people use PIN 0000.
  const Demo = (() => {
    const KEY = 'hard75.demo.v2';
    const load = () => {
      let db = null;
      try { db = JSON.parse(localStorage.getItem(KEY)); } catch { db = null; }
      if (!db) { db = seed(); save(db); }
      return db;
    };
    const save = db => localStorage.setItem(KEY, JSON.stringify(db));
    const rand = (i, d, salt) => ((dnum(d) * 9301 + (i + 1) * 49297 + salt * 233) % 233280) / 233280;
    function seed() {
      const names = ['Avery', 'Jordan', 'Sam', 'Taylor', 'Morgan', 'Riley', 'Casey', 'Quinn', 'Noah', 'Ellie'];
      const t = today();
      const db = { people: [], pins: {}, checkins: [], resets: [], cheers: [] };
      names.forEach((name, i) => {
        const id = 'demo-' + i;
        db.people.push({
          id, name, birthday: i === 2 ? t.slice(5) : '',
          diet: i % 3 ? 'No sugar, no takeout. Meal prep on Sundays.' : '',
          mods: i === 1 ? 'One 90-minute session on work days.' : '',
          encourage: i % 3 ? 'Ask me if I got my outdoor workout in.' : '',
          reading: i % 2 ? 'Mere Christianity' : 'Bible in a year',
          extras: ['No social media', '', 'No caffeine\nCold shower', '', 'Sober-minded'][i % 5],
          joined: C.SOFT_START, admin: i === 0,
        });
        db.pins[id] = '0000';
        const reliability = 0.98 - i * 0.025;
        for (let d = C.SOFT_START; d < t; d = addDays(d, 1)) {
          if (rand(i, d, 1) < reliability) db.checkins.push([id, d]);
          else db.resets.push([id, d]);
        }
        if (rand(i, t, 2) < 0.6) db.checkins.push([id, t]);
      });
      names.forEach((_, i) => names.forEach((__, k) => {
        if (i !== k && rand(i * 7 + k, t, 3) < 0.18) db.cheers.push(['demo-' + i, 'demo-' + k, t]);
      }));
      return db;
    }
    const pinCheck = (db, id, pin) => !db.pins[id] ? 'no_user' : db.pins[id] === pin ? 'ok' : 'bad_pin';
    const newKey = (db, id) => { const k = 'demo-key-' + Math.random().toString(36).slice(2); (db.sessions = db.sessions || {})[k] = id; return k; };
    const auth = (db, id, key) => (db.sessions || {})[key] === id ? 'ok' : 'signed_out';
    const norm = c => (c || '').replace(/\s/g, '').toLowerCase();
    const codeOk = (db, code) => !db.code || norm(db.code) === norm(code);
    const adminOk = (db, id, key) => { const s = auth(db, id, key); if (s !== 'ok') return s; return db.people.find(p => p.id === id && p.admin) ? 'ok' : 'not_admin'; };
    const wait = v => new Promise(r => setTimeout(() => r(v), 120));
    return {
      board: (since, me) => {
        const db = load();
        if (!(me && me.key && auth(db, me.id, me.key) === 'ok') && !codeOk(db, groupCode())) return wait({ status: 'need_code' });
        return wait({
          status: 'ok',
          people: [...db.people].sort((a, b) => a.name.localeCompare(b.name)),
          checkins: db.checkins.filter(c => c[1] >= since),
          resets: db.resets.filter(c => c[1] >= since),
          cheers: db.cheers.filter(c => c[2] >= addDays(today(), -2)),
        });
      },
      join: (name, pin, birthday) => {
        const db = load();
        if (!codeOk(db, groupCode())) return wait({ status: 'need_code' });
        if (db.people.some(p => p.name.trim().toLowerCase() === name.trim().toLowerCase())) return wait({ status: 'name_taken' });
        const id = 'demo-' + Date.now();
        db.people.push({ id, name: name.trim(), birthday: birthday || '', diet: '', mods: '', encourage: '', reading: '', extras: '', joined: today() });
        db.pins[id] = pin;
        // a couple of friendly cheers so the demo shows what they look like
        db.cheers.push(['demo-0', id, today()], ['demo-5', id, today()]);
        const key = newKey(db, id);
        save(db);
        return wait({ status: 'ok', id, key });
      },
      signIn: (id, pin) => {
        const db = load();
        if (!codeOk(db, groupCode())) return wait({ status: 'need_code' });
        const s = pinCheck(db, id, pin);
        if (s !== 'ok') return wait({ status: s });
        const key = newKey(db, id); save(db);
        return wait({ status: 'ok', key });
      },
      signOut: (id, key) => { const db = load(); if (db.sessions) delete db.sessions[key]; save(db); return wait({ status: 'ok' }); },
      setDone: (id, pin, day, done) => {
        const db = load(); const s = auth(db, id, pin);
        if (s !== 'ok') return wait({ status: s });
        db.checkins = db.checkins.filter(c => !(c[0] === id && c[1] === day));
        if (done) db.checkins.push([id, day]);
        save(db); return wait({ status: 'ok' });
      },
      restart: (id, pin, day) => {
        const db = load(); const s = auth(db, id, pin);
        if (s !== 'ok') return wait({ status: s });
        db.checkins = db.checkins.filter(c => !(c[0] === id && c[1] === day));
        if (!db.resets.some(r => r[0] === id && r[1] === day)) db.resets.push([id, day]);
        save(db); return wait({ status: 'ok' });
      },
      cheer: (id, pin, to, day) => {
        const db = load(); const s = auth(db, id, pin);
        if (s !== 'ok') return wait({ status: s });
        if (to === id) return wait({ status: 'bad_target' });
        if (!db.cheers.some(c => c[0] === id && c[1] === to && c[2] === day)) db.cheers.push([id, to, day]);
        save(db); return wait({ status: 'ok' });
      },
      savePlan: (id, pin, p) => {
        const db = load(); const s = auth(db, id, pin);
        if (s !== 'ok') return wait({ status: s });
        const person = db.people.find(x => x.id === id);
        Object.assign(person, { birthday: p.birthday || '', diet: p.diet, mods: p.mods, encourage: p.encourage, reading: p.reading, extras: p.extras });
        save(db); return wait({ status: 'ok' });
      },
      savePush: (id, key) => { const db = load(); return wait({ status: auth(db, id, key) }); },
      deletePush: (id, key) => { const db = load(); return wait({ status: auth(db, id, key) }); },
      saveDay: (id, key) => { const db = load(); return wait({ status: auth(db, id, key) }); }, // demo: the phone copy is the only copy
      adminInfo: (id, key) => { const db = load(); const s = adminOk(db, id, key); return wait(s === 'ok' ? { status: 'ok', code: db.code || null } : { status: s }); },
      adminSetCode: (id, key, code) => {
        const db = load(); const s = adminOk(db, id, key);
        if (s !== 'ok') return wait({ status: s });
        if (norm(code).length < 6 || norm(code).length > 40) return wait({ status: 'bad_code' });
        db.code = code.trim(); save(db); return wait({ status: 'ok' });
      },
      adminResetPin: (id, key, target, pin) => {
        const db = load(); const s = adminOk(db, id, key);
        if (s !== 'ok') return wait({ status: s });
        if (!/^\d{4}$/.test(pin)) return wait({ status: 'bad_pin_format' });
        db.pins[target] = pin;
        for (const k of Object.keys(db.sessions || {})) if (db.sessions[k] === target && k !== key) delete db.sessions[k];
        save(db); return wait({ status: 'ok' });
      },
      adminRemove: (id, key, target) => {
        const db = load(); const s = adminOk(db, id, key);
        if (s !== 'ok') return wait({ status: s });
        if (target === id) return wait({ status: 'bad_target' });
        db.people = db.people.filter(p => p.id !== target);
        db.checkins = db.checkins.filter(c => c[0] !== target); db.resets = db.resets.filter(c => c[0] !== target);
        db.cheers = db.cheers.filter(c => c[0] !== target && c[1] !== target);
        save(db); return wait({ status: 'ok' });
      },
    };
  })();

  const api = DEMO ? Demo : Supa;

  const STATUS_TEXT = {
    bad_pin: "That PIN doesn't match. Try again.",
    locked: 'Too many wrong PINs. Wait 15 minutes, then try again.',
    no_user: "That name isn't in the group anymore. Pick your name again.",
    name_taken: 'Someone already joined with that name. Add your last initial.',
    bad_pin_format: 'Your PIN needs exactly 4 digits.',
    bad_name: 'Type your name to join.',
    bad_day: 'You can only check in for today or yesterday.',
    bad_target: "You can't cheer for yourself.",
    signed_out: 'This phone was signed out. Pick your name and enter your PIN.',
    need_code: 'The group code is needed. It’s in the WhatsApp chat.',
    bad_code: 'Make the code at least 6 letters or numbers.',
    not_admin: 'Only the organizer can do that.',
  };
  const statusText = s => STATUS_TEXT[s] || 'Something went wrong. Try again.';

  // ---------- state ----------
  const state = {
    people: [],
    done: new Set(),          // `${id}|${day}`
    resets: new Map(),        // id -> sorted days
    cheers: [],               // [from, to, day]
    loaded: false,
    loadError: '',
    me: loadMe(),
    tab: 'today',
    login: { step: 'pick', personId: null, error: '' },
    busy: false,
    drafts: {},               // unsaved form values, kept across re-renders
    fx: {},                   // animation moments for the next render
  };
  const draft = (id, fallback) => (id in state.drafts ? state.drafts[id] : fallback);
  const keep = id => e => { state.drafts[id] = e.target.value; };

  function loadMe() {
    try { const m = JSON.parse(localStorage.getItem(ME_KEY)); return m && m.id && (m.key || m.pin) ? m : null; } catch { return null; }
  }
  function saveMe(me) {
    state.me = me;
    if (me) localStorage.setItem(ME_KEY, JSON.stringify(me)); else localStorage.removeItem(ME_KEY);
  }

  const person = id => state.people.find(p => p.id === id);
  const isDone = (id, d) => state.done.has(id + '|' + d);
  const isBirthday = (p, d) => !!p.birthday && p.birthday === d.slice(5);
  const hasPlan = p => !!(p.diet || p.mods || p.encourage);
  const extrasOf = p => (p.extras || '').split('\n').map(x => x.trim()).filter(Boolean);
  const MAX_EXTRAS = 8;
  // Ideas from the group chat; anyone can type their own.
  const EXTRA_IDEAS = ['No social media', 'Sober-minded', 'No energy drinks', 'No caffeine', 'Cold shower or ice dip', 'Journal what I’m learning', 'In bed by 11'];
  const chips = (items, cls) => h('ul', { class: 'chips ' + (cls || '') }, items.map(x => h('li', { class: 'chip' }, x)));
  const cheersTo = (id, d) => state.cheers.filter(c => c[1] === id && c[2] === d).map(c => c[0]);
  const cheered = (from, to, d) => state.cheers.some(c => c[0] === from && c[1] === to && c[2] === d);

  function lastReset(id, phase, upTo) {
    let r = null;
    for (const d of state.resets.get(id) || []) if (d >= phase.start && d <= upTo) r = d;
    return r;
  }

  // Days done in a row, counting back from today (or yesterday if today isn't done yet).
  function streak(id, t, phase) {
    if (phase.key === 'pre') return 0;
    const end = phase.key === 'after' ? phase.end : t;
    const reset = lastReset(id, phase, end);
    let d = isDone(id, end) ? end : addDays(end, -1);
    let n = 0;
    while (d >= phase.start && (!reset || d > reset) && isDone(id, d)) { n++; d = addDays(d, -1); }
    return n;
  }
  // The day someone is on: today's number if done, otherwise the one they're working on.
  function dayNumber(id, t, phase) {
    const s = streak(id, t, phase);
    return isDone(id, t) || phase.key === 'after' ? s : s + 1;
  }
  const groupDay = (t, phase) => Math.min(diffDays(t, phase.start) + 1, phase.length);

  // ---------- data loading ----------
  const typing = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };

  async function refresh(opts) {
    try {
      const editsBefore = dayEdits;
      const data = await withTimeout(api.board(C.SOFT_START || C.HARD_START, state.me), 12000);
      if (data.status === 'need_code') {
        // a phone with a key never lands here, so any saved sign-in is stale
        if (state.me) saveMe(null);
        state.needCode = true; state.loaded = true; state.loadError = '';
        if (!(opts && opts.quiet && typing())) render();
        return;
      }
      state.needCode = false;
      state.people = data.people || [];
      state.done = new Set((data.checkins || []).map(([id, d]) => id + '|' + d));
      const resets = new Map();
      for (const [id, d] of data.resets || []) {
        if (!resets.has(id)) resets.set(id, []);
        resets.get(id).push(d);
      }
      for (const list of resets.values()) list.sort();
      state.resets = resets;
      state.cheers = data.cheers || [];
      // skip if anything was ticked while this was loading: the answer may predate it
      if (Array.isArray(data.days) && state.me && state.me.key && dayEdits === editsBefore) takeServerDays(state.me.id, data.days);
      state.loaded = true;
      state.loadError = '';
      if (state.me && !person(state.me.id)) saveMe(null);
      if (state.me && !state.me.key && state.me.pin) await upgradeSignIn();
    } catch (e) {
      state.loadError = e.message || 'Could not load the group.';
    }
    if (opts && opts.quiet && (typing() || document.getElementById('sheet').open)) return;
    render();
  }

  // Phones signed in before keys existed still hold a PIN: swap it for a key once.
  async function upgradeSignIn() {
    const { id, pin } = state.me;
    try {
      const r = await api.signIn(id, pin);
      if (r.status === 'ok') saveMe({ id, key: r.key });
      else if (r.status !== 'locked') saveMe(null);
    } catch { /* try again next refresh */ }
  }

  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise.finally(() => clearTimeout(timer)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The group took too long to load. Check your connection.')), ms); }),
    ]);
  }

  async function run(fn) {
    if (state.busy) return null;
    state.busy = true; render();
    try { return await fn(); }
    catch (e) { toast(e.message || 'Something went wrong. Try again.'); return null; }
    finally { state.busy = false; render(); }
  }

  // Runs a write; on a PIN problem signs this phone out so the person can sign in again.
  async function write(fn) {
    const r = await run(fn);
    if (!r) return false;
    if (r.status !== 'ok') {
      toast(statusText(r.status));
      if (r.status === 'signed_out' || r.status === 'no_user') {
        const sheet = document.getElementById('sheet');
        if (sheet.open) sheet.close();
        saveMe(null); render();
      }
      return false;
    }
    return true;
  }

  // ---------- tiny DOM helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // Icons are fixed strings written here, never data.
  const ICONS = {
    today: '<path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/><circle cx="12" cy="12" r="4"/>',
    group: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8"/><circle cx="17" cy="9" r="2.6"/><path d="M15.8 14.4c2.4.1 4.1 1.7 4.7 4.6"/>',
    plan: '<path d="M7 3.5h7.5L19 8v12.5H7z"/><path d="M14 3.5V8h5M10 12.5h6M10 16h6"/>',
    rules: '<path d="M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3z"/><path d="M5 16.5a3 3 0 0 1 3-3h11"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  };
  function icon(name, cls) {
    const s = h('span', { class: 'icon ' + (cls || ''), 'aria-hidden': 'true' });
    s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
    return s;
  }

  // The aurora: teal → blue → violet → pink. Days later in the run glow warmer.
  const AURORA = [[45, 226, 170], [56, 182, 255], [139, 92, 246], [244, 114, 182]];
  function auroraAt(t) {
    const x = Math.max(0, Math.min(1, t)) * (AURORA.length - 1);
    const i = Math.min(Math.floor(x), AURORA.length - 2), f = x - i;
    const c = AURORA[i].map((v, k) => Math.round(v + (AURORA[i + 1][k] - v) * f));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  // ---------- motion ----------
  // Screens are rebuilt on every render, so motion works by remembering the last value
  // drawn for a key and animating from it to the new one after the DOM is in place.
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lastVals = {};
  function tweenFrom(key, to, start) {
    const from = key in lastVals ? lastVals[key] : (start === undefined ? to : start);
    lastVals[key] = to;
    return reducedMotion() ? to : from;
  }
  const effects = [];
  const afterRender = fn => { effects.push(fn); };
  let fx = {}; // one-shot moments for this render: { checked, restarted, water, waterGoal, cheer, chip, tab }

  function countUp(el, from, to, ms, format) {
    const f = format || (v => String(Math.round(v)));
    if (from === to || reducedMotion()) { el.textContent = f(to); return; }
    const t0 = performance.now();
    const step = now => {
      const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      el.textContent = f(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    el.textContent = f(from);
    requestAnimationFrame(step);
  }

  const AURORA_HEX = ['#2DE2AA', '#38B6FF', '#8B5CF6', '#F472B6', '#FFFFFF'];
  // A one-off particle burst on a canvas laid over the page.
  function burst(x, y, opts) {
    if (reducedMotion()) return;
    const o = Object.assign({ colors: AURORA_HEX, count: 70, power: 9, gravity: 0.22, shapes: ['rect', 'circle'], up: 0.35 }, opts);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = document.createElement('canvas');
    c.className = 'fx-canvas';
    c.width = innerWidth * dpr; c.height = innerHeight * dpr;
    document.body.append(c);
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);
    const ps = Array.from({ length: o.count }, () => {
      const a = Math.random() * Math.PI * 2, s = o.power * (0.35 + Math.random() * 0.65);
      return {
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - o.power * o.up, r: 2 + Math.random() * 4,
        c: o.colors[Math.random() * o.colors.length | 0], rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
        life: 0, max: 45 + Math.random() * 40, shape: o.shapes[Math.random() * o.shapes.length | 0],
      };
    });
    const tick = () => {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      let alive = 0;
      for (const p of ps) {
        if (p.life++ > p.max) continue;
        alive++;
        p.vx *= 0.97; p.vy = p.vy * 0.97 + o.gravity; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
        ctx.globalAlpha = Math.max(0, 1 - p.life / p.max);
        ctx.fillStyle = p.c;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        if (p.shape === 'circle') { ctx.beginPath(); ctx.arc(0, 0, p.r * 0.7, 0, 7); ctx.fill(); }
        else ctx.fillRect(-p.r, -p.r * 0.4, p.r * 2, p.r * 0.8);
        ctx.restore();
      }
      if (alive) requestAnimationFrame(tick); else c.remove();
    };
    requestAnimationFrame(tick);
  }

  // Text (an emoji or "+500 mL") that floats up and fades out.
  function floatUp(parent, text, x, y, cls) {
    if (reducedMotion()) return;
    const el = h('span', { class: 'float-up ' + (cls || ''), 'aria-hidden': 'true', style: `left:${x}px;top:${y}px` }, text);
    parent.append(el);
    el.addEventListener('animationend', () => el.remove());
  }

  const centerOf = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };

  let ringCount = 0;
  function ring(frac, key) {
    const id = 'rg' + (++ringCount);
    const to = Math.max(0, Math.min(1, frac));
    const from = key ? tweenFrom('ring:' + key, to, 0) : to;
    const r = 88, circ = 2 * Math.PI * r;
    const el = h('div', { class: 'ring', 'aria-hidden': 'true' });
    el.innerHTML = `<svg viewBox="0 0 200 200"><defs><linearGradient id="${id}" x1="1" y1=".5" x2="0" y2=".5">
      <stop offset="0" stop-color="#2DE2AA"/><stop offset=".4" stop-color="#38B6FF"/><stop offset=".75" stop-color="#8B5CF6"/><stop offset="1" stop-color="#F472B6"/></linearGradient></defs>
      <circle cx="100" cy="100" r="${r}" class="ring-track"/>
      <circle cx="100" cy="100" r="${r}" class="ring-fill" stroke="url(#${id})" stroke-dasharray="${circ.toFixed(1)}"
        style="stroke-dashoffset:${(circ * (1 - from)).toFixed(1)}${to === 0 && from === 0 ? ';opacity:0' : ''}"/></svg>`;
    if (from !== to) afterRender(() => { const c = el.querySelector('.ring-fill'); c.style.opacity = '1'; c.style.strokeDashoffset = (circ * (1 - to)).toFixed(1); });
    return el;
  }

  // A number that counts from its last drawn value to the new one.
  function liveNum(key, value, cls, format, ms) {
    const from = tweenFrom('num:' + key, value, 0);
    const f = format || (v => String(Math.round(v)));
    const el = h('span', { class: cls || 'num' }, f(from));
    if (from !== value) afterRender(() => countUp(el, from, value, ms || 900, f));
    return el;
  }

  function avatar(p, cls) {
    let hsh = 0;
    for (const ch of p.name) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
    const a = auroraAt((hsh % 100) / 100), b = auroraAt(((hsh >> 7) % 100) / 100);
    return h('span', { class: 'avatar ' + (cls || ''), style: `background:linear-gradient(135deg, ${a}, ${b})`, 'aria-hidden': 'true' },
      (p.name.trim()[0] || '?').toUpperCase());
  }

  let toastTimer;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  // ---------- water (instant from this phone, saved to the server in the background) ----------
  const WATER_PREFIX = 'hard75.water.';
  const waterGoal = phase => phase.key === 'soft' ? 3000 : 3785; // 3 L in December, a gallon in 75 Hard
  const fmtL = ml => (Math.round(ml / 100) / 10).toFixed(1).replace(/\.0$/, '');
  function getWater(id, d) {
    try { const w = JSON.parse(localStorage.getItem(WATER_PREFIX + id + '.' + d)); return Array.isArray(w) ? w : []; } catch { return []; }
  }
  function setWater(id, d, log, fromServer) {
    localStorage.setItem(WATER_PREFIX + id + '.' + d, JSON.stringify(log));
    forgetOld(d);
    if (!fromServer) queueDaySave(id, d);
  }
  // forget per-day phone data older than two weeks
  function forgetOld(d) {
    const cutoff = addDays(d, -14);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(WATER_PREFIX) || k.startsWith(TICKS_PREFIX)) && k.slice(-10) < cutoff) localStorage.removeItem(k);
    }
  }

  // ---------- notifications ----------
  const PUSH_DISMISS_KEY = 'hard75.pushDismissed';
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!C.VAPID_PUBLIC_KEY;
  const swReady = pushSupported() ? navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).catch(() => null) : Promise.resolve(null);
  // on | off | blocked | needs-install (iPhone not on the home screen) | unsupported
  async function pushStatus() {
    if (isIOS() && !isStandalone()) return 'needs-install';
    if (!pushSupported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'blocked';
    const reg = await swReady;
    if (!reg) return 'unsupported';
    const sub = await reg.pushManager.getSubscription();
    return sub && Notification.permission === 'granted' ? 'on' : 'off';
  }
  const b64ToBytes = b64 => {
    const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  };
  async function turnOnPush() {
    const me = state.me;
    if (!me) return;
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { state.push = perm === 'denied' ? 'blocked' : 'off'; render(); return; }
    const reg = await swReady;
    try {
      const sub = (await reg.pushManager.getSubscription()) ||
        await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(C.VAPID_PUBLIC_KEY) });
      if (await write(() => api.savePush(me.id, me.key, sub.toJSON()))) {
        state.push = 'on';
        toast('Notifications are on. You’ll get a 9pm nudge and cheers.');
        render();
      }
    } catch (e) { toast('Couldn’t turn on notifications on this phone.'); }
  }
  async function turnOffPush(quiet, who) {
    const me = who || state.me;
    const reg = await swReady;
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) {
      if (me && me.key) await api.deletePush(me.id, me.key, sub.endpoint).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    state.push = 'off';
    if (!quiet) { toast('Notifications are off on this phone.'); render(); }
  }
  // Re-check once per load; a phone that's on re-sends its subscription in case it changed.
  async function syncPush() {
    state.push = await pushStatus();
    if (state.push === 'on' && state.me && state.me.key) {
      const reg = await swReady;
      const sub = await reg.pushManager.getSubscription();
      if (sub) api.savePush(state.me.id, state.me.key, sub.toJSON()).catch(() => {});
    }
    render();
  }

  // ---------- milestones ----------
  const MILESTONES = {
    soft: { 7: 'One week in.', 14: 'Two weeks of soft December.', 31: 'Soft December done. Jan 1, it gets real.' },
    hard: { 10: 'Double digits.', 25: 'A third of the way there.', 38: 'Halfway.', 50: 'Two thirds done.', 70: 'Five days left.', 75: 'Day 75. You did it. See you at dinner.' },
  };
  const milestoneFor = (phase, n) => (MILESTONES[phase.key] || {})[n] || null;

  // ---------- journal (on this phone only) ----------
  const JOURNAL_PREFIX = 'hard75.journal.';
  function getJournal(id) {
    try { const j = JSON.parse(localStorage.getItem(JOURNAL_PREFIX + id)); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
  }
  function setJournalEntry(id, d, text) {
    const j = getJournal(id);
    if (text.trim()) j[d] = text; else delete j[d];
    localStorage.setItem(JOURNAL_PREFIX + id, JSON.stringify(j));
  }

  // ---------- today's checklist (instant from this phone, saved to the server in the background) ----------
  const TICKS_PREFIX = 'hard75.ticks.';
  function getTicks(id, d) {
    try { const v = JSON.parse(localStorage.getItem(TICKS_PREFIX + id + '.' + d)); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); }
  }
  function setTicks(id, d, set, fromServer) {
    localStorage.setItem(TICKS_PREFIX + id + '.' + d, JSON.stringify([...set]));
    forgetOld(d);
    if (!fromServer) queueDaySave(id, d);
  }

  // ---------- saving the checklist and water to the server ----------
  // Every change shows at once from this phone's copy, then is saved to the server in the
  // background, so it survives a cleared browser, the WhatsApp browser, or a new phone.
  // Days changed here but not saved yet are listed in PENDING_KEY ("id|day" -> change count),
  // so a dropped connection or closed app is retried on the next load, and the server's copy
  // never overwrites a change that hasn't reached it.
  const PENDING_KEY = 'hard75.pendingDays';
  const getPending = () => { try { const p = JSON.parse(localStorage.getItem(PENDING_KEY)); return p && typeof p === 'object' ? p : {}; } catch { return {}; } };
  const setPending = p => { try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch { /* ignore */ } };
  let saveTimer = null, saving = false, dayEdits = 0;
  function queueDaySave(id, d) {
    dayEdits++;
    const p = getPending();
    p[id + '|' + d] = (p[id + '|' + d] || 0) + 1;
    setPending(p);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDays, 700);
  }
  async function saveDays() {
    clearTimeout(saveTimer); saveTimer = null;
    const me = state.me;
    if (saving || !me || !me.key) return;
    saving = true;
    try {
      for (const [k, n] of Object.entries(getPending())) {
        const [id, d] = k.split('|');
        let r;
        if (id === me.id) {
          try { r = await api.saveDay(id, me.key, d, [...getTicks(id, d)], getWater(id, d)); }
          catch { saveTimer = setTimeout(saveDays, 30000); return; } // offline: try again soon
        }
        if (r && r.status === 'signed_out') return; // keep it until they sign in again
        // saved, or for someone else / a day the server won't take any more: stop trying
        const p = getPending();
        if (p[k] === n) { delete p[k]; setPending(p); } // unless it changed again meanwhile
        else if (p[k]) saveTimer = setTimeout(saveDays, 700);
      }
    } finally { saving = false; }
  }
  // Takes the server's copy of each recent day, except days with changes still on their way.
  function takeServerDays(id, days) {
    const pending = getPending();
    const onServer = new Set();
    for (const [d, ticks, water] of days) {
      onServer.add(d);
      if (pending[id + '|' + d]) continue;
      setTicks(id, d, new Set(Array.isArray(ticks) ? ticks : []), true);
      setWater(id, d, Array.isArray(water) ? water : [], true);
    }
    // anything on this phone the server has never seen (from before saving existed) goes up once
    const t = today();
    for (const d of [addDays(t, -1), t]) {
      if (!onServer.has(d) && !pending[id + '|' + d] && (getTicks(id, d).size || getWater(id, d).length)) queueDaySave(id, d);
    }
  }

  // The day's list: the group rules for this phase, then the person's own extra rules.
  function tasksFor(me, t, phase) {
    const ml = getWater(me.id, t).reduce((a, b) => a + b, 0);
    const goal = waterGoal(phase);
    const waterDone = ml >= goal;
    const bday = isBirthday(me, t);
    const xmas = phase.key === 'soft' && t.slice(5) === '12-25';
    const freeFood = bday ? 'Birthday free pass on food 🎂' : xmas ? 'Christmas free pass on food 🎄' : null;
    const list = phase.key === 'soft' ? [
      { id: 'diet', label: 'Ate clean-ish', sub: freeFood || 'Good food choices today', auto: !!freeFood },
      { id: 'workout', label: 'Worked out 45 minutes', sub: 'Or this is your rest day for the week' },
      { id: 'water', label: 'Drank 3 L of water', sub: `${fmtL(ml)} of 3 L tracked below`, auto: waterDone },
      { id: 'read', label: 'Read', sub: 'A Bible chapter or 10 pages of nonfiction' },
      { id: 'pray', label: 'Prayed' },
    ] : [
      { id: 'diet', label: 'Followed my diet', sub: freeFood || 'No cheat meals, no alcohol', auto: !!freeFood },
      { id: 'w1', label: 'Workout 1', sub: '45 minutes' },
      { id: 'w2', label: 'Workout 2', sub: '45 minutes, one of the two outside' },
      { id: 'water', label: 'Drank a gallon of water', sub: `${fmtL(ml)} of 3.8 L tracked below`, auto: waterDone },
      { id: 'read', label: 'Read', sub: 'A Bible chapter or 10 pages of nonfiction' },
      { id: 'pray', label: 'Prayed 10 minutes' },
      { id: 'pic', label: 'Took my progress pic' },
    ];
    for (const x of extrasOf(me)) list.push({ id: 'x:' + x, label: x, sub: 'My extra rule', extra: true });
    const ticks = getTicks(me.id, t);
    for (const task of list) task.done = !!task.auto || ticks.has(task.id);
    return list;
  }

  const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
  const listNames = ids => {
    const names = ids.map(id => person(id)).filter(Boolean).map(p => p.name);
    if (names.length <= 2) return names.join(' and ');
    return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  };

  // ---------- render ----------
  const app = document.getElementById('app');

  function render() {
    const focusId = document.activeElement && document.activeElement.id;
    effects.length = 0;
    fx = state.fx; state.fx = {};
    app.replaceChildren(state.me ? mainView() : loginView());
    if (focusId) { const el = document.getElementById(focusId); if (el) el.focus(); }
    // two frames: let the browser paint the starting values before moving to the new ones
    const run = effects.splice(0);
    if (run.length) requestAnimationFrame(() => requestAnimationFrame(() => run.forEach(f => { try { f(); } catch (e) { console.warn(e); } })));
  }

  function demoBanner() {
    return DEMO ? h('p', { class: 'demo' }, 'Demo mode: data stays on this device. Sample people use PIN 0000.') : null;
  }

  // ----- login -----
  function loginView() {
    const L = state.login;
    const wrap = h('main', { class: 'login' },
      demoBanner(),
      h('header', { class: 'login-head' },
        h('p', { class: 'mark', 'aria-hidden': 'true' }, '75'),
        h('h1', {}, L.step === 'join' ? 'Join the group' : 'Who’s checking in?'),
        L.step === 'pick' ? h('p', { class: 'muted' }, `Jan 1 to Mar 16. ${state.people.length ? state.people.length + (state.people.length === 1 ? ' person in.' : ' people in.') : ''}`) : null));

    if (!state.loaded) {
      wrap.append(state.loadError ? errorBox(state.loadError) : h('p', { class: 'muted' }, 'Loading the group…'));
      return wrap;
    }

    if (state.needCode) { wrap.append(codeForm()); return wrap; }

    if (L.step === 'pin') {
      const p = person(L.personId);
      if (!p) { L.step = 'pick'; return loginView(); }
      wrap.append(pinForm(p, async pin => {
        const r = await run(() => api.signIn(p.id, pin));
        if (!r) return;
        if (r.status === 'need_code') { state.needCode = true; render(); return; }
        if (r.status === 'ok') { saveMe({ id: p.id, key: r.key }); state.tab = 'today'; L.step = 'pick'; L.error = ''; render(); refresh({ quiet: true }).then(syncPush); }
        else { L.error = statusText(r.status); state.fx.pinError = true; render(); }
      }, () => { L.step = 'pick'; L.error = ''; render(); }));
      return wrap;
    }

    if (L.step === 'join') { wrap.append(joinForm()); return wrap; }

    const list = h('ul', { class: 'names' }, state.people.map(p =>
      h('li', {}, h('button', { class: 'name-btn', onclick: () => { L.step = 'pin'; L.personId = p.id; L.error = ''; render(); } }, avatar(p), h('span', {}, p.name)))));
    wrap.append(
      state.people.length ? list : h('p', { class: 'muted' }, 'Nobody has joined yet. Be the first.'),
      h('button', { class: 'btn glass wide', onclick: () => { L.step = 'join'; L.error = ''; render(); } }, 'I’m not on the list yet'));
    return wrap;
  }

  function codeForm() {
    const input = h('input', { id: 'group-code', type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '40', value: draft('group-code', ''), oninput: keep('group-code') });
    return h('form', {
      class: 'stack', onsubmit: async e => {
        e.preventDefault();
        const v = input.value.trim();
        if (!v) return;
        localStorage.setItem(CODE_KEY, v);
        state.codeTried = true;
        await run(() => refresh());
        if (state.needCode) { state.fx.pinError = true; render(); }
        else { state.drafts = {}; state.codeTried = false; }
      },
    },
      h('label', { for: 'group-code', class: 'big-label' }, 'Enter the group code'),
      h('p', { class: 'hint' }, 'It’s in the WhatsApp chat. You only need it once on this phone.'),
      input,
      state.codeTried ? h('p', { class: 'error' }, 'That code doesn’t match. Check the chat and try again.') : null,
      h('button', { class: 'btn primary wide', type: 'submit', disabled: state.busy }, 'Continue'));
  }

  function pinForm(p, onDone, onBack) {
    const input = h('input', {
      id: 'pin', class: 'pin' + (fx.pinError ? ' shake' : ''), type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4',
      autocomplete: 'one-time-code', 'aria-label': 'PIN', required: true,
    });
    const submit = () => { const v = input.value.trim(); if (/^\d{4}$/.test(v)) onDone(v); };
    input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); if (input.value.length === 4) submit(); });
    const form = h('form', { class: 'stack pin-form', onsubmit: e => { e.preventDefault(); submit(); } },
      h('div', { class: 'pin-who' }, avatar(p, 'lg'), h('label', { for: 'pin', class: 'big-label' }, `Hi ${p.name}. Enter your PIN.`)),
      input,
      state.login.error ? h('p', { class: 'error' }, state.login.error) : null,
      h('button', { type: 'button', class: 'btn link', onclick: onBack }, 'Not you? Pick another name'));
    setTimeout(() => input.focus(), 0);
    return form;
  }

  function birthdayInputs(value, idPrefix) {
    const [m, d] = [draft(idPrefix + '-m', value ? value.slice(0, 2) : ''), draft(idPrefix + '-d', value ? value.slice(3) : '')];
    const month = h('select', { id: idPrefix + '-m', 'aria-label': 'Birthday month', onchange: keep(idPrefix + '-m') },
      h('option', { value: '' }, 'Month'),
      MONTHS.map((name, i) => h('option', { value: pad(i + 1), selected: pad(i + 1) === m }, name)));
    const day = h('select', { id: idPrefix + '-d', 'aria-label': 'Birthday day', onchange: keep(idPrefix + '-d') },
      h('option', { value: '' }, 'Day'),
      Array.from({ length: 31 }, (_, i) => h('option', { value: pad(i + 1), selected: pad(i + 1) === d }, i + 1)));
    const read = () => month.value && day.value ? `${month.value}-${day.value}` : '';
    return { el: h('div', { class: 'row-2' }, month, day), read };
  }

  function joinForm() {
    const L = state.login;
    const name = h('input', { id: 'join-name', type: 'text', maxlength: '40', autocomplete: 'given-name', required: true, value: draft('join-name', ''), oninput: keep('join-name') });
    const pin = h('input', { id: 'join-pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4', autocomplete: 'new-password', required: true, value: draft('join-pin', '') });
    pin.addEventListener('input', () => { pin.value = pin.value.replace(/\D/g, '').slice(0, 4); state.drafts['join-pin'] = pin.value; });
    const bday = birthdayInputs('', 'join-bday');
    const form = h('form', {
      class: 'stack', onsubmit: async e => {
        e.preventDefault();
        if (!name.value.trim()) { L.error = statusText('bad_name'); return render(); }
        if (!/^\d{4}$/.test(pin.value)) { L.error = statusText('bad_pin_format'); return render(); }
        const v = { name: name.value.trim(), pin: pin.value };
        const r = await run(() => api.join(v.name, v.pin, bday.read()));
        if (!r) return;
        if (r.status === 'need_code') { state.needCode = true; L.step = 'pick'; return render(); }
        if (r.status !== 'ok') { L.error = statusText(r.status); return render(); }
        saveMe({ id: r.id, key: r.key });
        L.step = 'pick'; L.error = ''; state.drafts = {};
        state.tab = 'plan';
        await refresh();
        toast('You’re in. Add your plan so the group can keep you accountable.');
      },
    },
      h('label', { for: 'join-name' }, 'Your name'), name,
      h('label', { for: 'join-pin' }, 'Pick a 4-digit PIN'),
      h('p', { class: 'hint' }, 'You type it once per phone.'),
      pin,
      h('label', { for: 'join-bday-m' }, 'Birthday'),
      h('p', { class: 'hint' }, 'Your birthday is a free pass on food.'),
      bday.el,
      L.error ? h('p', { class: 'error' }, L.error) : null,
      h('button', { class: 'btn primary wide', type: 'submit', disabled: state.busy }, 'Join the group'),
      h('button', { type: 'button', class: 'btn link', onclick: () => { L.step = 'pick'; L.error = ''; render(); } }, 'Back to the list'));
    setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) name.focus(); }, 0);
    return form;
  }

  function errorBox(msg) {
    return h('div', { class: 'error-box' }, h('p', {}, msg), h('button', { class: 'btn glass', onclick: refresh }, 'Try again'));
  }

  // ----- main -----
  function mainView() {
    const me = person(state.me.id);
    if (!me) return h('main', { class: 'screen' }, state.loadError ? errorBox(state.loadError) : h('p', { class: 'muted pad' }, 'Loading…'));
    const screens = { today: todayView, group: groupView, rules: rulesView, plan: planView };
    const t = today();
    const phase = phaseOf(t);
    const action = state.tab === 'today' ? actionBar(me, t, phase) : null;
    return h('div', { class: 'shell' + (action ? ' has-action' : '') },
      h('main', { class: 'screen' + (fx.tab ? ' enter' : ''), id: 'screen-' + state.tab },
        demoBanner(), state.loadError ? errorBox(state.loadError) : null, screens[state.tab](me, t, phase)),
      action,
      navBar());
  }

  function navBar() {
    const tabs = [['today', 'Today'], ['group', 'Group'], ['plan', 'My plan'], ['rules', 'Rules']];
    return h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tabs.map(([key, label]) =>
      h('button', {
        class: 'tab' + (state.tab === key ? ' on' : ''), 'aria-current': state.tab === key ? 'page' : null,
        onclick: () => {
          if (state.tab !== key) state.fx.tab = key;
          state.tab = key; render(); window.scrollTo(0, 0);
        },
      }, icon(key, fx.tab === key ? 'pop' : ''), h('span', {}, label))));
  }

  // ----- today -----
  function topBar(left, right) {
    return h('header', { class: 'topbar' }, h('p', {}, left), right ? h('p', { class: 'muted' }, right) : null);
  }

  function todayView(me, t, phase) {
    const box = h('div', { class: 'today' });
    const add = (...kids) => box.append(...kids.filter(k => k != null && k !== false));

    if (phase.key === 'pre') {
      const n = diffDays(phase.start, t);
      add(topBar(phase.name, fmtDate(t)),
        h('section', { class: 'hero' }, ring(0, 'today'),
          h('div', { class: 'hero-num' }, liveNum('today', n), h('span', { class: 'of' }, n === 1 ? 'day to go' : 'days to go'))),
        h('p', { class: 'hero-caption' }, `${phase.name} starts ${fmtLong(phase.start)}.`),
        planNudge(me, t), installCard());
      return box;
    }

    if (phase.key === 'after') {
      const n = streak(me.id, t, phase);
      let total = 0, best = 0, run = 0;
      for (let i = 0; i < phase.length; i++) {
        const d = addDays(phase.start, i);
        if (isDone(me.id, d)) { total++; run++; best = Math.max(best, run); } else run = 0;
      }
      const restarts = (state.resets.get(me.id) || []).filter(d => d >= phase.start && d <= phase.end).length;
      const stat = (num, label) => h('div', { class: 'stat' }, h('span', { class: 'stat-num' }, num), h('span', { class: 'muted small' }, label));
      add(topBar('75 Hard is finished'),
        h('section', { class: 'hero done' }, ring(n / phase.length, 'today'),
          h('div', { class: 'hero-num' }, liveNum('today', n), h('span', { class: 'of' }, 'days in your final run'))),
        h('p', { class: 'hero-caption' }, 'You did hard things.'),
        h('section', { class: 'card recap' }, h('h2', {}, 'Your 75'),
          h('div', { class: 'stats' }, stat(total, 'days checked in'), stat(best, 'longest run'), stat(restarts, restarts === 1 ? 'restart, owned' : 'restarts, owned'))),
        grid(me.id, t, phase), journalCard(me, t));
      return box;
    }

    const doneToday = isDone(me.id, t);
    const restartedToday = !doneToday && lastReset(me.id, phase, t) === t;
    const n = dayNumber(me.id, t, phase);
    const completed = streak(me.id, t, phase);
    const gd = groupDay(t, phase);
    const fans = cheersTo(me.id, t);
    const hero = h('section', { class: 'hero' + (doneToday ? ' done' : '') + (fx.checked ? ' pop' : '') + (fx.restarted ? ' reset' : '') },
      h('span', { class: 'hero-glow', 'aria-hidden': 'true' }),
      ring(completed / phase.length, 'today'),
      h('div', { class: 'hero-num' },
        h('span', { class: 'label' }, 'Day'),
        liveNum('today', n),
        h('span', { class: 'of' }, `of ${phase.length}`)));
    if (fx.checked) afterRender(() => {
      const [x, y] = centerOf(hero);
      burst(x, y, { count: 90, power: 11 });
      setTimeout(() => burst(x, y - 40, { count: 40, power: 7 }), 260);
      if (fx.milestone) {
        // a milestone gets a bigger show: fireworks from both sides
        setTimeout(() => burst(innerWidth * 0.15, innerHeight * 0.35, { count: 110, power: 13 }), 500);
        setTimeout(() => burst(innerWidth * 0.85, innerHeight * 0.3, { count: 110, power: 13 }), 750);
        setTimeout(() => burst(x, y, { count: 140, power: 15 }), 1050);
        if (navigator.vibrate) navigator.vibrate([30, 60, 30, 60, 80]);
      }
    });
    const milestone = doneToday ? milestoneFor(phase, n) : null;

    add(
      topBar(phase.key === 'soft' ? `75 Soft, day ${gd} of ${phase.length}` : `Group day ${gd} of ${phase.length}`, fmtDate(t)),
      hero,
      milestone ? h('p', { class: 'milestone' + (fx.milestone ? ' fresh' : '') }, milestone)
        : h('p', { class: 'hero-caption' }, doneToday ? 'Done for today. Rest up.'
          : restartedToday ? 'You owned it. Your new Day 1 starts tomorrow.' : 'Tick off each one, then check in.'),
      specialDay(me, t, phase),
      restartedToday ? null : checklist(me, t, phase, doneToday),
      waterCard(me, t, phase),
      journalCard(me, t),
      fans.length ? h('p', { class: 'cheers' }, h('span', { class: 'flame', 'aria-hidden': 'true' }, '🔥'),
        h('span', {}, `${listNames(fans)} cheered you on today.`)) : null);

    // Forgot to tap? The server takes the last two days, so offer the oldest open one first.
    const reset = lastReset(me.id, phase, t);
    const open = [addDays(t, -2), addDays(t, -1)].find(d =>
      d >= phase.start && (!me.joined || d >= me.joined) && (!reset || d > reset) && !isDone(me.id, d));
    if (open) {
      const label = open === addDays(t, -1) ? `Yesterday (${fmtDate(open)})` : `${weekday(open)} (${fmtDate(open)})`;
      add(h('div', { class: 'card catchup' },
        h('p', {}, `${label} isn’t checked in. Did you finish everything?`),
        h('div', { class: 'row-2' },
          h('button', {
            class: 'btn glass', disabled: state.busy, onclick: async () => {
              if (await write(() => api.setDone(me.id, state.me.key, open, true))) { state.fx.checkedDay = open; await refresh(); }
            },
          }, 'Yes, check it in'),
          h('button', { class: 'btn glass', disabled: state.busy, onclick: () => restartSheet(me, t, phase, open) }, 'No, I missed it'))));
    }

    add(notifyCard(), installCard(), planNudge(me, t), grid(me.id, t, phase),
      h('button', { class: 'btn link center', onclick: () => restartSheet(me, t, phase) }, 'I missed a day'));
    return box;
  }

  function checklist(me, t, phase, doneToday) {
    const tasks = tasksFor(me, t, phase);
    const left = tasks.filter(x => !x.done).length;
    const toggle = (task, btn) => {
      const ticks = getTicks(me.id, t);
      if (ticks.has(task.id)) ticks.delete(task.id); else ticks.add(task.id);
      setTicks(me.id, t, ticks);
      const nowDone = ticks.has(task.id);
      if (nowDone) {
        state.fx.ticked = task.id;
        if (navigator.vibrate) navigator.vibrate(12);
        const [x, y] = centerOf(btn.querySelector('.tick-box'));
        burst(x, y, { count: 16, power: 4, gravity: 0.12, shapes: ['circle'] });
        if (tasksFor(me, t, phase).every(k => k.done)) state.fx.unlocked = true;
      }
      render();
    };
    const rows = tasks.map(task => {
      const locked = doneToday || task.auto;
      const done = doneToday || task.done;
      const btn = h('button', {
        type: 'button', role: 'checkbox', 'aria-checked': done ? 'true' : 'false', disabled: locked,
        class: 'task' + (done ? ' done' : '') + (task.extra ? ' extra' : '') + (fx.ticked === task.id ? ' fresh' : '') + (fx.nudge && !done ? ' nudge' : ''),
        onclick: e => toggle(task, e.currentTarget),
      },
        h('span', { class: 'tick-box', 'aria-hidden': 'true' }),
        h('span', { class: 'task-text' }, h('span', { class: 'task-label' }, task.label), task.sub ? h('span', { class: 'task-sub' }, task.sub) : null));
      btn.firstChild.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6.5 12.5l3.6 3.6L17.5 8.6"/></svg>';
      return h('li', {}, btn);
    });
    return h('section', { class: 'card checklist' + (doneToday ? ' complete' : ''), id: 'checklist', 'aria-label': 'Today’s checklist' },
      h('div', { class: 'checklist-head' },
        h('h2', {}, 'Today’s list'),
        h('p', { class: 'muted small' }, doneToday ? 'All done' : left ? `${tasks.length - left} of ${tasks.length}` : 'Ready to check in')),
      h('div', { class: 'checklist-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${doneToday ? 100 : Math.round((tasks.length - left) / tasks.length * 100)}%` })),
      h('ul', { class: 'tasks' }, rows));
  }

  // The one thing people come here to do, in reach of the thumb.
  function actionBar(me, t, phase) {
    if (phase.key !== 'soft' && phase.key !== 'hard') return null;
    const doneToday = isDone(me.id, t);
    const n = dayNumber(me.id, t, phase);
    if (!doneToday && lastReset(me.id, phase, t) === t) {
      return h('div', { class: 'action done' }, h('div', { class: 'done-pill quiet', role: 'status' }, 'Day 1 starts tomorrow'));
    }
    if (!doneToday) {
      const left = tasksFor(me, t, phase).filter(x => !x.done).length;
      if (left) {
        return h('div', { class: 'action' }, h('button', {
          class: 'checkin locked', 'aria-describedby': 'checklist',
          onclick: () => {
            state.fx.nudge = true;
            render();
            const list = document.getElementById('checklist');
            if (list) list.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
          },
        }, h('span', { class: 'lock', 'aria-hidden': 'true' }, left), h('span', {}, left === 1 ? 'thing left on your list' : 'things left on your list')));
      }
      return h('div', { class: 'action' + (fx.unlocked ? ' unlocked' : '') }, h('button', {
        class: 'checkin' + (state.busy ? ' firing' : ''), disabled: state.busy, onclick: async () => {
          if (await write(() => api.setDone(me.id, state.me.key, t, true))) {
            state.fx.checked = true;
            state.fx.milestone = milestoneFor(phase, n);
            if (navigator.vibrate) navigator.vibrate([20, 40, 30]);
            await refresh();
          }
        },
      }, icon('check'), h('span', {}, `Check in day ${n}`)));
    }
    const pill = h('div', { class: 'done-pill', role: 'status' }, h('span', { class: 'dp-icon', 'aria-hidden': 'true' }), h('span', {}, `Day ${n} done`));
    pill.firstChild.innerHTML = '<svg viewBox="0 0 24 24"><circle class="dp-ring" cx="12" cy="12" r="10.5"/><path class="dp-check" d="M7 12.4l3.3 3.3L17.2 8.8"/></svg>';
    return h('div', { class: 'action done' + (fx.checked ? ' fresh' : '') },
      pill,
      h('button', {
        class: 'btn undo', disabled: state.busy, onclick: async () => {
          if (!confirm('Undo today’s check-in?')) return;
          if (await write(() => api.setDone(me.id, state.me.key, t, false))) await refresh();
        },
      }, 'Undo'));
  }

  const WAVE = 'M0 10 Q 12.5 4 25 10 T 50 10 T 75 10 T 100 10 T 125 10 T 150 10 T 175 10 T 200 10 V 24 H 0 Z';
  function waterCard(me, t, phase) {
    const log = getWater(me.id, t);
    const ml = log.reduce((a, b) => a + b, 0);
    const goal = waterGoal(phase);
    const pct = Math.min(100, ml / goal * 100);
    const reached = ml >= goal;
    const fromPct = tweenFrom('water-level', pct, 0);

    const wave = cls => { const w = h('span', { class: 'wave ' + cls, 'aria-hidden': 'true' }); w.innerHTML = `<svg viewBox="0 0 200 24" preserveAspectRatio="none"><path d="${WAVE}"/></svg>`; return w; };
    const fill = h('div', { class: 'water-fill', style: `height:${fromPct}%` }, wave('w1'), wave('w2'));
    const tank = h('div', {
      class: 'water-tank', role: 'progressbar', 'aria-label': 'Water today', 'aria-valuemin': '0', 'aria-valuemax': String(goal),
      'aria-valuenow': String(ml), 'aria-valuetext': `${fmtL(ml)} of ${fmtL(goal)} litres`,
    },
      fill,
      h('div', { class: 'water-readout' },
        liveNum('water', ml / 1000, 'water-num', v => fmtL(v * 1000), 700),
        h('span', { class: 'water-of' }, ` of ${fmtL(goal)} L`),
        reached ? h('span', { class: 'water-done' + (fx.waterGoal ? ' fresh' : '') }, '✓') : null));
    if (fromPct !== pct) afterRender(() => { fill.style.height = pct + '%'; });

    if (fx.water) afterRender(() => {
      const w = tank.clientWidth, hgt = tank.clientHeight;
      const surface = hgt * (1 - pct / 100);
      floatUp(tank, fx.water.label, w * 0.82, Math.max(22, Math.min(hgt - 22, surface - 4)), 'drop-label');
      for (let i = 0; !reducedMotion() && i < Math.min(14, 4 + fx.water.v / 100); i++) {
        const b = h('span', { class: 'bubble', 'aria-hidden': 'true', style: `left:${8 + Math.random() * 84}%;--s:${4 + Math.random() * 8}px;--d:${0.9 + Math.random() * 0.9}s;--delay:${Math.random() * 0.35}s;--rise:${Math.max(20, hgt - surface)}px` });
        fill.append(b);
        b.addEventListener('animationend', () => b.remove());
      }
      if (fx.waterGoal) {
        const r = tank.getBoundingClientRect();
        burst(r.left + r.width / 2, r.top + surface, { colors: ['#2DE2AA', '#38B6FF', '#9BE7FF', '#FFFFFF'], count: 80, power: 9, shapes: ['circle'], up: 0.6 });
      }
    });

    const add = (v, label) => {
      const before = getWater(me.id, t).reduce((a, b) => a + b, 0);
      setWater(me.id, t, [...getWater(me.id, t), v]);
      if (navigator.vibrate) navigator.vibrate(15);
      state.fx.water = { v, label };
      if (before < goal && before + v >= goal) {
        state.fx.waterGoal = true;
        state.fx.ticked = 'water';
        if (tasksFor(me, t, phase).every(k => k.done)) state.fx.unlocked = true;
        if (navigator.vibrate) navigator.vibrate([20, 40, 20, 40, 40]);
        toast(phase.key === 'soft' ? '3 L done. 💧' : 'Gallon done. 💧');
      }
      render();
    };
    return h('section', { class: 'card water' + (reached ? ' reached' : ''), 'aria-label': 'Water' },
      h('div', { class: 'water-head' }, h('h2', {}, 'Water'), h('p', { class: 'muted small' }, reached ? 'Goal reached' : `${fmtL(Math.max(0, goal - ml))} L to go`)),
      tank,
      h('div', { class: 'water-btns' },
        [[250, '+250 mL'], [500, '+500 mL'], [1000, '+1 L']].map(([v, label]) =>
          h('button', { type: 'button', class: 'btn glass water-add', onclick: () => add(v, label) }, label)),
        h('button', {
          type: 'button', class: 'btn glass water-undo', disabled: !log.length, 'aria-label': 'Undo last drink',
          onclick: () => { setWater(me.id, t, getWater(me.id, t).slice(0, -1)); render(); },
        }, '↶')));
  }

  function specialDay(me, t, phase) {
    if (isBirthday(me, t)) return h('p', { class: 'card special' }, '🎂 Happy birthday. Food is a free pass today. Everything else still counts.');
    if (phase.key === 'soft' && t.slice(5) === '12-25') return h('p', { class: 'card special' }, '🎄 Merry Christmas. Food is a free pass today.');
    return null;
  }

  function planNudge(me, t) {
    if (hasPlan(me)) return null;
    const due = C.PLAN_DUE && t <= C.PLAN_DUE ? ` by ${fmtLong(C.PLAN_DUE)}` : '';
    return h('div', { class: 'card' },
      h('p', {}, `Post your diet, changes to the rules and how we can encourage you${due}.`),
      h('button', { class: 'btn glass', onclick: () => { state.tab = 'plan'; render(); window.scrollTo(0, 0); } }, 'Write my plan'));
  }

  function notifyCard() {
    const st = state.push;
    if (st === 'unsupported') return reminderCard();
    if (!st || st === 'on' || st === 'blocked' || localStorage.getItem(PUSH_DISMISS_KEY)) return null;
    const hide = () => { localStorage.setItem(PUSH_DISMISS_KEY, '1'); render(); };
    if (st === 'needs-install') {
      return h('div', { class: 'card reminder' },
        h('p', {}, h('strong', {}, 'Want notifications? '), 'On iPhone, add 75 Hard to your home screen first: open this page in Safari, tap Share, then Add to Home Screen. Open it from there and turn them on.'),
        h('button', { class: 'btn link', onclick: hide }, 'Hide this'));
    }
    return h('div', { class: 'card reminder' },
      h('p', {}, h('strong', {}, 'Turn on notifications. '), 'A 9pm nudge if you haven’t checked in, and a ping when someone cheers you on.'),
      h('div', { class: 'row-2' },
        h('button', { class: 'btn primary', onclick: turnOnPush }, 'Turn on'),
        h('button', { class: 'btn link', onclick: hide }, 'No thanks')));
  }

  // A daily 9pm calendar event until the dinner. reminder.ics opens the phone's own calendar.
  function reminderCard() {
    if (localStorage.getItem(REMINDER_KEY)) return null;
    const hide = () => { localStorage.setItem(REMINDER_KEY, '1'); render(); };
    return h('div', { class: 'card reminder' },
      h('p', {}, h('strong', {}, 'Get a 9pm nudge. '), 'Adds a daily reminder to your calendar until March 16. You can change the time in your calendar.'),
      h('div', { class: 'row-2' },
        h('a', { class: 'btn glass', href: 'reminder.ics', onclick: () => setTimeout(hide, 500) }, 'Add reminder'),
        h('button', { class: 'btn link', onclick: hide }, 'No thanks')));
  }

  function journalCard(me, t) {
    const text = getJournal(me.id)[t] || '';
    return h('section', { class: 'card journal-card' },
      h('div', { class: 'checklist-head' }, h('h2', {}, 'Journal'), h('p', { class: 'muted small' }, 'Optional, only on this phone')),
      text ? h('p', { class: 'journal-preview' }, text.length > 140 ? text.slice(0, 140) + '…' : text)
        : h('p', { class: 'muted' }, 'What are you learning from your reading? Any thoughts along the way?'),
      h('button', { class: 'btn glass', onclick: () => journalSheet(me, t) }, text ? 'Keep writing' : 'Write today’s entry'));
  }

  function journalSheet(me, t) {
    const sheet = document.getElementById('sheet');
    let timer;
    const area = h('textarea', { id: 'journal-today', rows: '7', maxlength: '5000', placeholder: 'Write anything. Nobody else can see this.' }, getJournal(me.id)[t] || '');
    const saved = h('p', { class: 'hint', role: 'status' }, '');
    area.addEventListener('input', () => {
      clearTimeout(timer);
      saved.textContent = '';
      timer = setTimeout(() => { setJournalEntry(me.id, t, area.value); saved.textContent = 'Saved on this phone.'; }, 400);
    });
    const entries = Object.entries(getJournal(me.id)).filter(([d]) => d !== t).sort((a, b) => b[0].localeCompare(a[0]));
    const download = () => {
      setJournalEntry(me.id, t, area.value);
      const all = Object.entries(getJournal(me.id)).sort((a, b) => a[0].localeCompare(b[0]));
      const body = all.map(([d, x]) => `${fmtLong(d)}\n\n${x}\n`).join('\n---\n\n');
      const a = h('a', { href: URL.createObjectURL(new Blob([body], { type: 'text/plain' })), download: '75-hard-journal.txt' });
      document.body.append(a); a.click(); a.remove();
    };
    sheet.replaceChildren(h('form', { method: 'dialog', class: 'sheet-body' },
      h('span', { class: 'grabber', 'aria-hidden': 'true' }),
      h('h2', {}, `Journal, ${fmtDate(t)}`),
      h('p', { class: 'muted small' }, 'Saved on this phone only. Nobody else can read it, not even the organizer.'),
      area, saved,
      entries.length ? h('section', { class: 'journal-past' }, h('h3', { class: 'mini-title' }, 'Earlier entries'),
        entries.map(([d, x]) => h('div', { class: 'plan-part' }, h('h3', {}, fmtLong(d)), h('p', { class: 'pre' }, x)))) : null,
      h('div', { class: 'row-2' },
        h('button', { class: 'btn glass', type: 'button', onclick: download, disabled: !entries.length && !(getJournal(me.id)[t]) }, 'Download all'),
        h('button', { class: 'btn primary', value: 'close', onclick: () => { clearTimeout(timer); setJournalEntry(me.id, t, area.value); } }, 'Done'))));
    sheet.addEventListener('close', () => { clearTimeout(timer); setJournalEntry(me.id, t, area.value); render(); }, { once: true });
    sheet.showModal();
    setTimeout(() => area.focus(), 50);
  }

  function installCard() {
    if (isStandalone() || localStorage.getItem(INSTALL_KEY)) return null;
    return h('div', { class: 'card install' },
      h('p', {}, h('strong', {}, 'Put 75 Hard on your home screen. '),
        isIOS() ? 'Open this page in Safari, tap Share, then Add to Home Screen.' : 'Tap your browser’s menu, then Add to Home screen.'),
      h('button', { class: 'btn link', onclick: () => { localStorage.setItem(INSTALL_KEY, '1'); render(); } }, 'Done, hide this'));
  }

  let gridIntroDone = false;
  function grid(id, t, phase) {
    const reset = new Set(state.resets.get(id) || []);
    const cells = [];
    const intro = !gridIntroDone && !reducedMotion();
    gridIntroDone = true;
    const freshDay = fx.checked ? t : fx.checkedDay;
    for (let i = 0; i < phase.length; i++) {
      const d = addDays(phase.start, i);
      let cls = 'cell', label, style = null;
      if (isDone(id, d)) { cls += ' done'; label = 'done'; style = `--c:${auroraAt(i / (phase.length - 1))}`; }
      else if (reset.has(d)) { cls += ' missed'; label = 'missed, restarted'; }
      else if (d < t) { cls += ' empty'; label = 'not checked in'; }
      else if (d === t) { label = 'today, not done yet'; }
      else { cls += ' future'; label = 'coming up'; }
      if (d === t) cls += ' today';
      if (d === freshDay && isDone(id, d)) cls += ' fresh';
      if (intro) style = (style ? style + ';' : '') + `--i:${i}`;
      cells.push(h('li', { class: cls, style, title: `${fmtDate(d)}: ${label}`, 'aria-label': `${fmtDate(d)}: ${label}` }));
    }
    return h('section', { class: 'grid-wrap', 'aria-label': `Your ${phase.length} days` },
      h('div', { class: 'grid-head' }, h('h2', {}, `Your ${phase.length} days`), h('p', { class: 'legend' },
        h('span', {}, h('i', { class: 'cell done', style: `--c:${auroraAt(.3)}` }), 'Done'),
        h('span', {}, h('i', { class: 'cell missed' }), 'Restarted'))),
      h('ol', { class: 'grid' + (intro ? ' intro' : '') }, cells));
  }

  // ----- restart -----
  function restartSheet(me, t, phase, presetDay) {
    const y = addDays(t, -1);
    const options = [[t, 'Today']];
    if (y >= phase.start) options.push([y, 'Yesterday']);
    let pick = presetDay || null;
    const sheet = document.getElementById('sheet');
    const draw = () => {
      sheet.replaceChildren(h('form', { method: 'dialog', class: 'sheet-body' },
        h('span', { class: 'grabber', 'aria-hidden': 'true' }),
        h('h2', {}, 'Own it and restart'),
        h('p', { class: 'muted' }, `Your count goes back to Day 1 and you keep going with the group. We still finish together on ${fmtLong(C.HARD_END)}.`),
        presetDay ? null : h('fieldset', { class: 'choice' },
          h('legend', {}, 'Which day did you miss?'),
          options.map(([d, label]) => h('label', {},
            h('input', { type: 'radio', name: 'missed', value: d, checked: pick === d, onchange: () => { pick = d; draw(); } }),
            `${label} (${fmtDate(d)})`))),
        h('div', { class: 'row-2' },
          h('button', { class: 'btn glass', value: 'cancel' }, 'Cancel'),
          h('button', {
            class: 'btn danger', type: 'button', disabled: !pick || state.busy, onclick: async () => {
              const ok = await write(() => api.restart(me.id, state.me.key, pick));
              sheet.close();
              if (!ok) return;
              state.fx.restarted = true;
              await refresh();
              toast('Back to Day 1. Own it in the chat and keep going.');
            },
          }, 'Restart at Day 1'))));
    };
    draw();
    sheet.showModal();
  }

  // ----- group -----
  function cheerButton(me, p, t, big) {
    if (p.id === me.id) return null;
    const sent = cheered(me.id, p.id, t);
    const count = cheersTo(p.id, t).length;
    return h('button', {
      class: 'cheer' + (sent ? ' sent' : '') + (big ? ' big' : '') + (fx.cheered === p.id ? ' pop' : ''), disabled: sent || state.busy, 'aria-pressed': sent ? 'true' : 'false',
      'aria-label': sent ? `You cheered ${p.name} today` : `Cheer ${p.name} on`,
      onclick: async e => {
        e.stopPropagation();
        const [x, y] = centerOf(e.currentTarget);
        if (await write(() => api.cheer(me.id, state.me.key, p.id, t))) {
          if (navigator.vibrate) navigator.vibrate(20);
          state.fx.cheered = p.id;
          flames(x, y);
          await refresh();
          toast(`You cheered ${p.name} on.`);
          if (big) personSheet(p);
        }
      },
    }, h('span', { 'aria-hidden': 'true' }, '🔥'), big ? h('span', {}, sent ? 'Cheered today' : 'Send a cheer') : (count ? h('span', { class: 'cheer-n' }, count) : null));
  }

  function flames(x, y) {
    if (reducedMotion()) return;
    const layer = document.getElementById('sheet').open ? document.getElementById('sheet') : document.body;
    for (let i = 0; i < 7; i++) {
      setTimeout(() => floatUp(layer, '🔥', x + (Math.random() - 0.5) * 50, y - 10, 'flame-fly'), i * 60);
    }
    burst(x, y, { colors: ['#FFB347', '#FF7A59', '#F472B6', '#FFE08A'], count: 34, power: 6, up: 0.5 });
  }

  function personRow(me, p, t, phase, active) {
    const done = isDone(p.id, t);
    const n = active || phase.key === 'after' ? dayNumber(p.id, t, phase) : null;
    return h('li', { class: 'prow' + (done ? ' done' : '') },
      h('button', { class: 'pmain', onclick: () => personSheet(p) },
        avatar(p, done ? 'ringed' : ''),
        h('span', { class: 'who' },
          h('span', { class: 'pname' }, p.name, p.id === me.id ? h('span', { class: 'you' }, ' (you)') : null, isBirthday(p, t) ? ' 🎂' : null, p.admin ? h('span', { class: 'badge' }, 'Organizer') : null),
          h('span', { class: 'sub' }, n != null ? `Day ${n}` : '', !hasPlan(p) ? (n != null ? ', no plan yet' : 'No plan yet') : '')),
        done ? icon('check', 'done-mark') : null),
      cheerButton(me, p, t));
  }

  function groupView(me, t, phase) {
    const active = phase.key === 'soft' || phase.key === 'hard';
    const done = state.people.filter(p => isDone(p.id, t));
    const going = state.people.filter(p => !isDone(p.id, t));
    const meFirst = list => [...list.filter(p => p.id === me.id), ...list.filter(p => p.id !== me.id)];
    const total = state.people.length;
    const allDone = active && total > 1 && done.length === total;
    const countdown = phase.key === 'hard'
      ? (t === C.HARD_END ? 'Dinner together tonight 🍽️' : `Dinner together in ${diffDays(C.HARD_END, t)} days`)
      : phase.key === 'soft' ? `75 Hard starts in ${diffDays(C.HARD_START, t)} days` : null;
    const banner = allDone ? h('p', { class: 'card all-done' }, 'Everyone’s done today. 🔥') : null;
    if (allDone && lastVals.allDone !== t) afterRender(() => {
      const [x, y] = centerOf(banner);
      burst(x, y, { count: 120, power: 12 });
      setTimeout(() => burst(x, y, { count: 60, power: 8 }), 300);
    });
    lastVals.allDone = allDone ? t : null;

    const head = active
      ? h('section', { class: 'group-hero' },
        h('div', { class: 'hero small' + (done.length === total && total ? ' done' : '') }, ring(total ? done.length / total : 0, 'group'),
          h('div', { class: 'hero-num' }, liveNum('group', done.length), h('span', { class: 'of' }, `of ${total} done`))),
        h('div', { class: 'group-meta' },
          h('h1', {}, fmtLong(t)),
          h('p', { class: 'muted' }, phase.key === 'soft' ? `75 Soft, day ${groupDay(t, phase)} of ${phase.length}` : `Group day ${groupDay(t, phase)} of ${phase.length}`),
          countdown ? h('p', { class: 'countdown' }, countdown) : null,
          h('p', { class: 'muted' }, 'Tap 🔥 to cheer someone on.')))
      : h('section', { class: 'group-meta pad-top' }, h('h1', {}, 'The group'), h('p', { class: 'muted' }, `${total} ${total === 1 ? 'person' : 'people'} in.`));

    const section = (title, list) => list.length ? h('section', { class: 'plist' },
      h('h2', {}, title, h('span', { class: 'count' }, list.length)),
      h('ul', {}, meFirst(list).map(p => personRow(me, p, t, phase, active)))) : null;

    return h('div', {}, head, banner,
      active ? section('Still going', going) : null,
      active ? section('Done today', done) : section('Everyone', state.people));
  }

  function personSheet(p) {
    const t = today();
    const phase = phaseOf(t);
    const me = person(state.me.id);
    const sheet = document.getElementById('sheet');
    const part = (title, text) => h('section', { class: 'plan-part' },
      h('h3', {}, title), text ? h('p', { class: 'pre' }, text) : h('p', { class: 'muted' }, 'Not posted yet.'));
    const recent = [];
    if (phase.key !== 'pre') {
      for (let i = 13; i >= 0; i--) {
        const d = addDays(t, -i);
        if (d < phase.start || d > phase.end) continue;
        const done = isDone(p.id, d);
        recent.push(h('li', {
          class: 'cell' + (done ? ' done' : d === t ? ' today' : ' empty'),
          style: done ? `--c:${auroraAt(diffDays(d, phase.start) / (phase.length - 1))}` : null,
          'aria-label': `${fmtDate(d)}: ${done ? 'done' : 'not done'}`,
        }));
      }
    }
    const fans = cheersTo(p.id, t);
    sheet.replaceChildren(h('form', { method: 'dialog', class: 'sheet-body' },
      h('span', { class: 'grabber', 'aria-hidden': 'true' }),
      h('header', { class: 'sheet-head' },
        avatar(p, 'lg' + (isDone(p.id, t) ? ' ringed' : '')),
        h('div', {},
          h('h2', {}, p.name),
          h('p', { class: 'muted' }, phase.key === 'pre' ? 'Starting soon' : `Day ${dayNumber(p.id, t, phase)}${isDone(p.id, t) ? ', done today' : ', still going'}`))),
      me ? cheerButton(me, p, t, true) : null,
      fans.length ? h('p', { class: 'muted small' }, `🔥 from ${listNames(fans)} today`) : null,
      recent.length ? h('div', {}, h('h3', { class: 'mini-title' }, 'Last two weeks'), h('ol', { class: 'grid mini' }, recent)) : null,
      part('Diet', p.diet),
      part('Changes to the rules', p.mods),
      part('How to encourage me', p.encourage),
      extrasOf(p).length ? h('section', { class: 'plan-part' }, h('h3', {}, 'Extra rules'), chips(extrasOf(p))) : null,
      part('Reading', p.reading),
      p.birthday ? part('Birthday free pass', fmtBirthday(p.birthday)) : null,
      h('button', { class: 'btn glass wide', value: 'close' }, 'Close')));
    if (!sheet.open) sheet.showModal();
  }

  // ----- my plan -----
  function planView(me) {
    const field = (id, label, value, rows, hint, max) => [
      h('label', { for: id }, label),
      hint ? h('p', { class: 'hint' }, hint) : null,
      rows
        ? h('textarea', { id, rows: String(rows), maxlength: String(max || 2000), oninput: keep(id) }, draft(id, value || ''))
        : h('input', { id, type: 'text', value: draft(id, value || ''), maxlength: String(max || 300), oninput: keep(id) }),
    ];
    const bday = birthdayInputs(me.birthday || '', 'plan-bday');
    const currentExtras = () => state.drafts.extras || extrasOf(me);
    const setExtras = list => { state.drafts.extras = list; render(); };

    function extrasEditor() {
      const list = currentExtras();
      const input = h('input', { id: 'extra-new', type: 'text', maxlength: '60', placeholder: 'Type your own', value: draft('extra-new', ''), oninput: keep('extra-new'),
        onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } } });
      const add = x => {
        const v = x.trim().slice(0, 60);
        if (!v || list.some(y => y.toLowerCase() === v.toLowerCase()) || list.length >= MAX_EXTRAS) return;
        state.fx.chip = v;
        setExtras([...list, v]);
      };
      const addTyped = () => { const v = input.value; state.drafts['extra-new'] = ''; add(v); setTimeout(() => document.getElementById('extra-new')?.focus(), 0); };
      const ideas = EXTRA_IDEAS.filter(x => !list.some(y => y.toLowerCase() === x.toLowerCase()));
      return h('fieldset', { class: 'extras-edit' },
        h('legend', {}, 'My extra rules'),
        h('p', { class: 'hint' }, 'Anything you’re adding on top, like no social media. Checking in means you did these too.'),
        list.length ? h('ul', { class: 'chips' }, list.map((x, i) => h('li', { class: 'chip on' + (fx.chip === x ? ' pop' : '') }, h('span', {}, x),
          h('button', { type: 'button', class: 'chip-x', 'aria-label': `Remove ${x}`, onclick: () => setExtras(list.filter((_, k) => k !== i)) }, '×')))) : null,
        list.length < MAX_EXTRAS ? h('div', { class: 'extra-add' }, input, h('button', { type: 'button', class: 'btn glass', onclick: addTyped }, 'Add')) : h('p', { class: 'hint' }, `That’s the most you can add (${MAX_EXTRAS}).`),
        list.length < MAX_EXTRAS && ideas.length ? h('div', {}, h('p', { class: 'hint' }, 'Ideas from the chat'),
          h('ul', { class: 'chips' }, ideas.map(x => h('li', {}, h('button', { type: 'button', class: 'chip idea', onclick: () => add(x) }, '+ ' + x))))) : null);
    }

    const form = h('form', {
      class: 'stack', onsubmit: async e => {
        e.preventDefault();
        const val = id => document.getElementById(id).value.trim();
        const plan = { birthday: bday.read(), diet: val('plan-diet'), mods: val('plan-mods'), encourage: val('plan-encourage'), reading: val('plan-reading'), extras: currentExtras().join('\n') };
        if (!(await write(() => api.savePlan(me.id, state.me.key, plan)))) return;
        state.drafts = {};
        await refresh();
        toast('Plan saved. The group can see it now.');
      },
    },
      h('header', { class: 'plan-head' }, avatar(me, 'lg'), h('div', {}, h('h1', {}, 'My plan'),
        h('p', { class: 'muted' }, 'The whole group can read this. It’s how we keep each other accountable.'))),
      field('plan-diet', 'Diet', me.diet, 4, 'What you’re eating and cutting out. No cheat meals, no alcohol.'),
      extrasEditor(),
      field('plan-mods', 'Changes to the rules', me.mods, 3, 'For example, one 90-minute workout on work days.'),
      field('plan-encourage', 'How we can encourage you', me.encourage, 3),
      field('plan-reading', 'What you’re reading', me.reading, 0, 'Bible plan, book title, or both.'),
      h('label', { for: 'plan-bday-m' }, 'Birthday'),
      h('p', { class: 'hint' }, 'Your birthday is a free pass on food.'),
      bday.el,
      h('button', { class: 'btn primary wide', type: 'submit', disabled: state.busy }, 'Save plan'));

    return h('div', {}, form,
      me.admin ? organizerTools(me) : null,
      h('section', { class: 'account' },
        h('h2', {}, 'This phone'),
        notifyControls(),
        h('a', { class: 'btn glass', href: 'reminder.ics' }, 'Add a 9pm reminder to my calendar'),
        h('p', { class: 'muted' }, isIOS()
          ? 'To put the app on your home screen, open it in Safari, tap Share, then Add to Home Screen.'
          : 'To put the app on your home screen, tap your browser’s menu, then Add to Home screen.'),
        h('button', {
          class: 'btn glass', onclick: () => {
            if (!confirm('Sign out on this phone? You’ll need your PIN to get back in.')) return;
            const { id, key } = state.me;
            turnOffPush(true, { id, key }).finally(() => { if (key) api.signOut(id, key).catch(() => {}); });
            saveMe(null); state.drafts = {}; render();
          },
        }, 'Sign out')));
  }

  function notifyControls() {
    const st = state.push;
    const text = {
      on: 'Notifications are on: a 9pm nudge if you haven’t checked in, and cheers.',
      off: 'Get a 9pm nudge if you haven’t checked in, and a ping when someone cheers you on.',
      blocked: 'Notifications are blocked for this site. Allow them in your phone’s settings, then come back.',
      'needs-install': 'On iPhone, notifications work once 75 Hard is on your home screen. Add it, open it from there, and turn them on.',
      unsupported: 'This browser can’t show notifications. The calendar reminder below works everywhere.',
    }[st] || 'Checking notifications…';
    return h('div', { class: 'notify-controls' },
      h('p', { class: 'muted' }, text),
      st === 'off' ? h('button', { class: 'btn primary', onclick: turnOnPush }, 'Turn on notifications') : null,
      st === 'on' ? h('button', { class: 'btn glass', onclick: () => turnOffPush() }, 'Turn off notifications') : null);
  }

  // ----- organizer -----
  function organizerTools(me) {
    const A = state.admin || (state.admin = { loaded: false, code: null, error: '' });
    if (!A.loaded && !A.loading) {
      A.loading = true;
      api.adminInfo(me.id, state.me.key).then(r => {
        A.loading = false; A.loaded = true;
        if (r.status === 'ok') A.code = r.code; else A.error = statusText(r.status);
        render();
      }).catch(e => { A.loading = false; A.error = e.message; render(); });
    }
    const link = A.code ? `${location.origin}${location.pathname}#code=${encodeURIComponent(A.code)}` : '';
    const invite = A.code ? `Join our 75 Hard check-in 🔥 ${link}\nPick “I’m not on the list yet”, choose a 4-digit PIN, and add your plan by Dec 28.` : '';
    const codeInput = h('input', { id: 'admin-code', type: 'text', autocomplete: 'off', autocapitalize: 'none', maxlength: '40', value: draft('admin-code', A.code || ''), oninput: keep('admin-code') });
    const saveCode = async () => {
      const v = codeInput.value.trim();
      if (await write(() => api.adminSetCode(me.id, state.me.key, v))) {
        A.code = v; delete state.drafts['admin-code'];
        localStorage.setItem(CODE_KEY, v);
        toast('Group code saved. New phones need it now.');
        render();
      }
    };
    const copyInvite = async () => {
      try { await navigator.clipboard.writeText(invite); toast('Invite copied. Paste it in the WhatsApp chat.'); }
      catch { const ta = document.getElementById('invite-text'); if (ta) { ta.hidden = false; ta.select(); } toast('Copy the invite below.'); }
    };
    const resetPin = async p => {
      const pin = prompt(`New 4-digit PIN for ${p.name}:`);
      if (pin == null) return;
      if (!/^\d{4}$/.test(pin.trim())) return toast(statusText('bad_pin_format'));
      if (await write(() => api.adminResetPin(me.id, state.me.key, p.id, pin.trim())))
        toast(p.id === me.id ? 'Your PIN was changed.' : `${p.name}’s PIN is now ${pin.trim()}. Their phones were signed out.`);
    };
    const remove = async p => {
      if (!confirm(`Remove ${p.name} and all their check-ins? This can’t be undone.`)) return;
      if (await write(() => api.adminRemove(me.id, state.me.key, p.id))) { toast(`${p.name} was removed.`); await refresh(); }
    };
    return h('section', { class: 'account organizer' },
      h('h2', {}, 'Organizer tools'),
      h('p', { class: 'muted' }, 'Only you see this.'),
      A.error ? h('p', { class: 'error' }, A.error) : null,
      h('label', { for: 'admin-code' }, 'Group code'),
      h('p', { class: 'hint' }, A.code ? 'New phones need this code to see or join the group. Signed-in phones don’t.' : 'No code yet, so anyone with the link can see the group. Pick one with at least 6 letters or numbers.'),
      h('div', { class: 'extra-add' }, codeInput, h('button', { type: 'button', class: 'btn glass', disabled: state.busy, onclick: saveCode }, 'Save')),
      A.code ? h('button', { type: 'button', class: 'btn primary wide', onclick: copyInvite }, 'Copy invite for WhatsApp') : null,
      A.code ? h('textarea', { id: 'invite-text', rows: '3', readonly: true, hidden: true }, invite) : null,
      h('h3', { class: 'mini-title' }, 'People'),
      h('ul', { class: 'org-people' }, state.people.map(p => h('li', {},
        h('span', { class: 'pname' }, p.name, p.id === me.id ? h('span', { class: 'you' }, ' (you)') : null),
        h('button', { type: 'button', class: 'btn glass small-btn', onclick: () => resetPin(p) }, 'Reset PIN'),
        p.id === me.id ? null : h('button', { type: 'button', class: 'btn glass small-btn danger-text', onclick: () => remove(p) }, 'Remove')))));
  }

  // ----- rules -----
  function rulesView() {
    const rule = (n, title, detail) => h('li', { class: 'rule' },
      h('span', { class: 'rule-n', 'aria-hidden': 'true' }, n),
      h('div', {}, h('strong', {}, title), detail ? h('p', { class: 'muted' }, detail) : null));
    return h('div', { class: 'prose' },
      h('h1', {}, 'The rules'),
      h('p', { class: 'muted' }, `Every day from ${fmtLong(C.HARD_START)} to ${fmtLong(C.HARD_END)}. Dinner together on the last day.`),
      h('blockquote', {}, h('p', {}, 'Physical training has some value, but godliness has value for everything.'), h('cite', {}, '1 Timothy 4:8')),
      h('ol', { class: 'rules' },
        rule(1, 'Follow your diet', 'No cheat meals, no alcohol. Your birthday is a free pass on food.'),
        rule(2, 'Two 45-minute workouts', 'One of them outside. Ladies, with how early it gets dark, both can be inside. One 90-minute session is fine, and a hard physical work day counts.'),
        rule(3, 'Drink a gallon of water', 'About 3.8 L. Get your electrolytes in too.'),
        rule(4, 'Read', 'A chapter of the Bible or 10 pages of a nonfiction book.'),
        rule(5, 'Pray for 10 minutes', null),
        rule(6, 'Take a progress pic', 'Pics stay on your phone. If you share, guys with guys and girls with girls.')),
      h('p', { class: 'muted' }, 'Optional: keep a journal of what you’re learning from your reading, or any thoughts along the way. 📓'),
      h('section', { class: 'card' }, h('h2', {}, 'Check in'),
        h('p', {}, 'Tick off your list on the Today page, then tap Check in and post your ✅ in the chat. Checking in after midnight still counts for the day before, until 3am. Forgot to tap? You can still check in the last two days.')),
      h('section', { class: 'card' }, h('h2', {}, 'Miss a day'),
        h('p', {}, 'Restart at Day 1. Own it in the chat and keep going with the group. We still finish together.')),
      h('section', { class: 'card' }, h('h2', {}, 'Change your plan'),
        h('p', {}, 'You’re free to. Write it in My plan and tell the group, so we can keep you accountable. You can also add your own extra rules there, like no social media.')),
      h('section', { class: 'card' }, h('h2', {}, '75 Soft in December'),
        h('ul', {},
          h('li', {}, 'Eat clean-ish'),
          h('li', {}, 'One 45-minute workout a day, one rest day a week'),
          h('li', {}, '3 L of water'),
          h('li', {}, 'A chapter of the Bible or 10 pages of nonfiction, plus prayer'),
          h('li', {}, 'Christmas Day is a free pass on food'))),
      h('p', { class: 'closing' }, 'At the end of the day, it’s between you and God.'));
  }

  // ---------- start ----------
  const sheetEl = document.getElementById('sheet');
  sheetEl.addEventListener('click', e => { if (e.target === sheetEl) sheetEl.close(); }); // tap outside to close
  window.addEventListener('hashchange', () => { if (takeCodeFromLink()) refresh(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (saveTimer) saveDays(); } // leaving the app: save now, don't wait
    else refresh({ quiet: true }).then(saveDays);
  });
  setInterval(() => { if (!document.hidden && !state.busy) refresh({ quiet: true }); }, 60000);
  render();
  refresh().then(() => { saveDays(); syncPush(); });
})();
