/* Rapoarte Moodle · STEP IT Academy Moldova
 * Pagina vorbește direct cu Moodle prin REST API (serviciul „Rapoarte Step IT”).
 * Pe GitHub stă doar codul: nicio parolă, niciun token și nicio notă nu se salvează aici.
 * Tokenul primit la autentificare stă doar în sessionStorage, cât e deschisă fila.
 */
'use strict';
(function () {

  // ------------------------------------------------------------------ Setări
  const CFG = {
    site: 'https://mditstep.md',
    service: 'step_rapoarte',
    idleMinutes: 30,
    batchSize: 50,
    concurrency: 3,
    defaultPass: 70,
    // praguri diferite de 70 (curs|denumirea testului), vezi acces-teste.md
    passOverrides: { '3|Test Final GMetrix V1': 67.3 },
    courseColors: { 2: '#3346B8', 3: '#1A5FC2', 4: '#0D4C79', 5: '#0A72B0', 6: '#0B6E80' },
    // implicit se văd doar cohortele zonei tale; comutatorul le arată pe toate
    zone: { prefix: 'BACN', label: 'Zona Nord' }
  };

  // ------------------------------------------------------------------ Utilitare
  const $app = document.getElementById('app');
  const $tip = document.getElementById('tooltip');
  const $toasts = document.getElementById('toasts');

  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style') {
          for (const p of Object.keys(v)) {
            if (p.startsWith('--')) el.style.setProperty(p, v[p]);
            else el.style[p] = v[p];
          }
        } else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    const kids = Array.prototype.slice.call(arguments, 2).flat(Infinity);
    for (const kid of kids) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // replaceChildren fără null/false și cu liste aplatizate
  function fill(el) {
    const kids = Array.prototype.slice.call(arguments, 1).flat(Infinity).filter(function (k) { return k != null && k !== false; });
    el.replaceChildren.apply(el, kids);
    return el;
  }

  // Moodle trimite uneori nume cu entități HTML (&amp;). textarea le decodează fără să execute nimic.
  const decoder = document.createElement('textarea');
  function decode(s) {
    if (s == null) return '';
    s = String(s);
    if (s.indexOf('&') === -1) return s;
    decoder.innerHTML = s;
    return decoder.value;
  }

  const nf1 = new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 1 });
  function fmt(n) { return n == null || isNaN(n) ? '—' : nf1.format(Math.round(n * 10) / 10); }
  function fmtDate(ts) {
    if (!ts) return '—';
    return new Date(ts * 1000).toLocaleDateString('ro-RO', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function fmtDateTime(ts) {
    if (!ts) return '—';
    return new Date(ts * 1000).toLocaleString('ro-RO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  // 1 încercare · 2 încercări · 20 de încercări
  function plural(n, one, many) {
    if (n === 1) return '1 ' + one;
    const r = n % 100;
    return n + (n !== 0 && (r === 0 || r >= 20) ? ' de ' : ' ') + many;
  }
  function cmpRo(a, b) { return a.localeCompare(b, 'ro', { numeric: true, sensitivity: 'base' }); }
  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim(); }
  function slug(s) { return norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'; }
  function pct(v, max) { return (max > 0 ? Math.max(0, Math.min(100, v / max * 100)) : 0) + '%'; }
  function courseColor(id) { return CFG.courseColors[id] || '#0D4C79'; }

  const store = {
    get(k) { try { return localStorage.getItem('rapoarte.' + k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('rapoarte.' + k, v); } catch (e) { /* fără stocare */ } },
    del(k) { try { localStorage.removeItem('rapoarte.' + k); } catch (e) { /* fără stocare */ } }
  };

  // ------------------------------------------------------------------ Zona
  function zoneOn() { return store.get('zona') !== 'toate'; }
  function setZoneOn(v) { store.set('zona', v ? 'nord' : 'toate'); }
  function inZone(cohort) { return norm(cohort.name).indexOf(norm(CFG.zone.prefix)) === 0; }

  // Comutator: implicit doar cohortele zonei; oprit, toate cohortele
  function zoneSwitch(onChange) {
    const on = zoneOn();
    const btn = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(on) },
      h('span', { class: 'switch-track', 'aria-hidden': 'true' }, h('span', { class: 'switch-thumb' })),
      h('span', null, 'Doar ' + CFG.zone.label + ' (' + CFG.zone.prefix + '…)'));
    btn.addEventListener('click', function () {
      const v = btn.getAttribute('aria-checked') !== 'true';
      btn.setAttribute('aria-checked', String(v));
      setZoneOn(v);
      onChange(v);
    });
    return btn;
  }

  // ------------------------------------------------------------------ Sesiune
  const SESSION_KEY = 'rapoarte.sesiune';
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { session = null; }
  function saveSession() { try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) { /* doar în memorie */ } }
  function clearSession() { session = null; try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* nimic */ } }

  const LAST_KEY = 'rapoarte.activ';
  let lastActivity = Date.now();
  try { if (session) lastActivity = +sessionStorage.getItem(LAST_KEY) || Date.now(); } catch (e) { /* nimic */ }
  function checkIdle() {
    if (!session) return;
    if (Date.now() - lastActivity > CFG.idleMinutes * 60000) {
      logout('Ai fost deconectat după ' + CFG.idleMinutes + ' de minute fără activitate.');
      return;
    }
    try { sessionStorage.setItem(LAST_KEY, String(lastActivity)); } catch (e) { /* nimic */ }
  }
  document.addEventListener('visibilitychange', checkIdle);
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (ev) {
    window.addEventListener(ev, function () { checkIdle(); lastActivity = Date.now(); }, { passive: true, capture: true });
  });
  setInterval(checkIdle, 30000);

  function logout(msg) {
    clearSession();
    resetCache();
    closeDrawer(true, true);
    while (layers.length) { const l = layers.pop(); l.close(); }
    if (location.hash && location.hash !== '#/') history.replaceState(null, '', location.pathname + location.search);
    renderLogin(msg || 'Te-ai deconectat.', true);
  }

  // ------------------------------------------------------------------ Moodle REST
  class WsError extends Error {
    constructor(message, code) { super(message); this.code = code; }
  }

  function flatten(obj, prefix, out) {
    if (Array.isArray(obj)) obj.forEach(function (v, i) { flatten(v, prefix + '[' + i + ']', out); });
    else if (obj !== null && typeof obj === 'object') {
      Object.keys(obj).forEach(function (k) { flatten(obj[k], prefix ? prefix + '[' + k + ']' : k, out); });
    } else if (typeof obj === 'boolean') out.append(prefix, obj ? '1' : '0');
    else if (obj != null) out.append(prefix, String(obj));
    return out;
  }

  async function ws(fn, args) {
    if (!session || !session.token) throw new WsError('Nu ești autentificat.', 'nosession');
    const body = flatten(args || {}, '', new URLSearchParams());
    body.append('wstoken', session.token);
    body.append('wsfunction', fn);
    body.append('moodlewsrestformat', 'json');
    let res;
    try {
      res = await fetch(CFG.site + '/webservice/rest/server.php', { method: 'POST', body: body, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch (e) {
      throw new WsError('Nu pot ajunge la mditstep.md. Verifică conexiunea la internet.', 'network');
    }
    let data;
    try { data = await res.json(); } catch (e) { throw new WsError('Moodle a trimis un răspuns neașteptat (HTTP ' + res.status + ').', 'badjson'); }
    if (data && data.exception) {
      if (data.errorcode === 'invalidtoken') {
        setTimeout(function () { logout('Sesiunea nu mai este valabilă. Autentifică-te din nou.'); }, 0);
      }
      throw new WsError(decode(data.message || data.errorcode), data.errorcode);
    }
    return data;
  }

  // Multe apeluri într-o singură cerere (tool_mobile_call_external_functions).
  // Moodle se oprește la primul apel cu eroare, așa că restul se retrimite.
  async function wsMany(calls, onProgress) {
    const results = new Array(calls.length);
    const pending = [];
    for (let i = 0; i < calls.length; i += CFG.batchSize) {
      const idx = [];
      for (let j = i; j < Math.min(i + CFG.batchSize, calls.length); j++) idx.push(j);
      pending.push(idx);
    }
    let done = 0;
    const tick = function () { if (onProgress) onProgress(done, calls.length); };
    tick();
    async function worker() {
      while (pending.length) {
        const idx = pending.shift();
        let resp;
        try {
          resp = await ws('tool_mobile_call_external_functions', {
            requests: idx.map(function (i) {
              return { function: calls[i].fn, arguments: JSON.stringify(calls[i].args), settingfileurl: false, settingfilter: false };
            })
          });
        } catch (e) {
          if (e.code === 'invalidtoken' || e.code === 'network') throw e;
          idx.forEach(function (i) { results[i] = { error: e.message, code: e.code }; });
          done += idx.length; tick();
          continue;
        }
        const rs = (resp && resp.responses) || [];
        rs.forEach(function (r, k) {
          const i = idx[k];
          if (r.error) {
            let ex = {};
            try { ex = JSON.parse(r.exception || '{}'); } catch (e) { ex = {}; }
            results[i] = { error: decode(ex.message || ex.errorcode || 'eroare'), code: ex.errorcode };
          } else {
            try { results[i] = { data: JSON.parse(r.data) }; } catch (e) { results[i] = { error: 'răspuns invalid' }; }
          }
        });
        done += rs.length;
        if (rs.length < idx.length) {
          if (rs.length === 0) {
            idx.forEach(function (i) { results[i] = { error: 'Moodle nu a răspuns la această cerere.' }; });
            done += idx.length;
          } else {
            pending.unshift(idx.slice(rs.length));
          }
        }
        tick();
      }
    }
    const workers = [];
    for (let w = 0; w < CFG.concurrency; w++) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  async function login(username, password) {
    let res;
    try {
      res = await fetch(CFG.site + '/login/token.php', {
        method: 'POST', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        body: new URLSearchParams({ username: username, password: password, service: CFG.service })
      });
    } catch (e) {
      throw new Error('Nu pot ajunge la mditstep.md. Verifică conexiunea la internet.');
    }
    let d = {};
    try { d = await res.json(); } catch (e) { d = {}; }
    if (!d.token) {
      const map = {
        invalidlogin: 'Utilizator sau parolă greșită.',
        cannotcreatetoken: 'Contul nu are un token valabil pentru serviciul „Rapoarte Step IT”. În Moodle: Administrare site → Server → Web services → Manage tokens → Create token.',
        servicenotavailable: 'Serviciul „Rapoarte Step IT” nu este activ sau contul tău nu e în lista utilizatorilor autorizați.',
        usernotallowed: 'Contul tău nu e în lista utilizatorilor autorizați pentru serviciul „Rapoarte Step IT”.'
      };
      throw new Error(map[d.errorcode] || decode(d.error) || 'Autentificarea a eșuat.');
    }
    session = { token: d.token };
    const info = await ws('core_webservice_get_site_info');
    session = { token: d.token, userid: info.userid, fullname: decode(info.fullname), release: info.release || '' };
    saveSession();
  }

  // ------------------------------------------------------------------ Date (cu memorie pe durata sesiunii)
  let cache;
  function resetCache() {
    cache = { courses: null, course: new Map(), cohorts: null, attempts: new Map(), enrolIds: new Map(), users: new Map() };
  }
  resetCache();

  async function getCourses(force) {
    if (!cache.courses || force) {
      const list = await ws('core_course_get_courses');
      cache.courses = list
        .filter(function (c) { return c.id !== 1 && c.format !== 'site'; })
        .map(function (c) { return { id: c.id, name: decode(c.fullname), short: decode(c.shortname), visible: c.visible !== 0 }; })
        .sort(function (a, b) { return cmpRo(a.name, b.name); });
    }
    return cache.courses;
  }

  async function getCohorts(force) {
    if (!cache.cohorts || force) {
      const r = await ws('core_cohort_search_cohorts', { query: '', context: { contextid: 1 }, includes: 'all', limitfrom: 0, limitnum: 2000 });
      const cohorts = (r.cohorts || []).map(function (c) {
        return { id: c.id, name: decode(c.name), idnumber: decode(c.idnumber || ''), members: new Set() };
      });
      if (cohorts.length) {
        const m = await ws('core_cohort_get_cohort_members', { cohortids: cohorts.map(function (c) { return c.id; }) });
        const byId = new Map(cohorts.map(function (c) { return [c.id, c]; }));
        (m || []).forEach(function (x) { const c = byId.get(x.cohortid); if (c) c.members = new Set(x.userids || []); });
      }
      cache.cohorts = cohorts.sort(function (a, b) { return cmpRo(a.name, b.name); });
    }
    return cache.cohorts;
  }

  async function getCourse(courseid, force) {
    if (cache.course.has(courseid) && !force) return cache.course.get(courseid);
    const results = await Promise.all([
      ws('core_enrol_get_enrolled_users', { courseid: courseid, options: [{ name: 'userfields', value: 'id,fullname,email,lastaccess,roles,suspended' }] }),
      ws('mod_quiz_get_quizzes_by_courses', { courseids: [courseid] }),
      ws('core_course_get_contents', { courseid: courseid, options: [{ name: 'modname', value: 'quiz' }, { name: 'excludecontents', value: '1' }] }).catch(function () { return []; })
    ]);
    const users = results[0] || [];
    const quizzesRaw = (results[1] && results[1].quizzes) || [];
    const contents = results[2] || [];

    const order = new Map();
    let pos = 0;
    contents.forEach(function (s) {
      (s.modules || []).forEach(function (m) {
        order.set(m.id, { pos: pos++, section: decode(s.name || ''), visible: m.visible !== 0 });
      });
    });
    const quizzes = quizzesRaw
      .filter(function (q) { return order.size === 0 || order.has(q.coursemodule); })
      .map(function (q) {
        const o = order.get(q.coursemodule) || { pos: 100000 + q.id, section: '', visible: true };
        const name = decode(q.name);
        return { id: q.id, cmid: q.coursemodule, name: name, grade: q.grade, sumgrades: q.sumgrades, section: o.section, pos: o.pos, hidden: !o.visible, pass: passFor(courseid, q.id, name) };
      })
      .sort(function (a, b) { return a.pos - b.pos; });

    const hasRoles = users.some(function (u) { return Array.isArray(u.roles) && u.roles.length; });
    const students = users
      .filter(function (u) { return !hasRoles || (u.roles || []).some(function (r) { return r.shortname === 'student'; }); })
      .map(function (u) { return { id: u.id, name: decode(u.fullname), email: u.email || '', lastaccess: u.lastaccess || 0, suspended: !!u.suspended }; })
      .sort(function (a, b) { return cmpRo(a.name, b.name); });

    const data = { id: courseid, quizzes: quizzes, students: students, byId: new Map(students.map(function (s) { return [s.id, s]; })) };
    cache.course.set(courseid, data);
    cache.enrolIds.set(courseid, new Set(users.map(function (u) { return u.id; })));
    return data;
  }

  function passFor(courseid, quizid, name) {
    const saved = store.get('prag.' + quizid);
    if (saved != null && saved !== '' && !isNaN(+saved)) return +saved;
    const o = CFG.passOverrides[courseid + '|' + name];
    return o != null ? o : CFG.defaultPass;
  }

  async function loadAttempts(course, students, onProgress, force) {
    const calls = [];
    const keys = [];
    students.forEach(function (s) {
      course.quizzes.forEach(function (q) {
        const k = q.id + ':' + s.id;
        if (force || !cache.attempts.has(k)) {
          calls.push({ fn: 'mod_quiz_get_user_quiz_attempts', args: { quizid: q.id, userid: s.id, status: 'finished', includepreviews: false } });
          keys.push(k);
        }
      });
    });
    if (!calls.length) { if (onProgress) onProgress(1, 1); return; }
    const res = await wsMany(calls, onProgress);
    res.forEach(function (r, i) {
      cache.attempts.set(keys[i], r && r.data ? { list: r.data.attempts || [] } : { error: (r && r.error) || 'eroare', code: r && r.code });
    });
  }

  // Statistica unui student la un test. Notele sunt în procente din nota maximă (aici 100).
  function stat(q, s, before) {
    const e = cache.attempts.get(q.id + ':' + s.id);
    if (!e) return null;
    if (e.error) return { error: e.error };
    const attempts = e.list
      .filter(function (a) { return a.state === 'finished'; })
      .map(function (a) {
        const g = (a.sumgrades != null && q.sumgrades > 0) ? Math.round((a.sumgrades / q.sumgrades) * 10000) / 100 : null;
        return { t: a.timefinish || a.timemodified || 0, g: g };
      })
      .filter(function (a) { return before == null || a.t < before; })
      .sort(function (a, b) { return a.t - b.t; });
    const grades = attempts.map(function (a) { return a.g; }).filter(function (g) { return g != null; }).sort(function (a, b) { return b - a; });
    const top = grades.slice(0, 3);
    let last = 0;
    attempts.forEach(function (a) { if (a.t > last) last = a.t; });
    return {
      n: attempts.length,
      best: grades.length ? grades[0] : null,
      top: top,
      avg3: top.length ? top.reduce(function (a, b) { return a + b; }, 0) / top.length : null,
      pass: grades.filter(function (g) { return g >= q.pass - 1e-9; }).length,
      below: grades.filter(function (g) { return g < q.pass - 1e-9; }).length,
      last: last,
      attempts: attempts
    };
  }

  // ------------------------------------------------------------------ Elemente comune
  function toast(msg, kind) {
    const el = h('div', { class: 'toast ' + (kind || '') }, msg);
    $toasts.append(el);
    setTimeout(function () { el.remove(); }, kind === 'err' ? 9000 : 5000);
  }

  function showTip(lines, x, y) {
    fill($tip, h('strong', null, lines[0]), lines.slice(1).map(function (l) { return h('div', null, l); }));
    $tip.hidden = false;
    placeTip(x, y);
  }
  function placeTip(x, y) {
    const pad = 14;
    const r = $tip.getBoundingClientRect();
    let left = x + pad;
    let top = y + pad;
    if (left + r.width > window.innerWidth - 8) left = Math.max(8, x - r.width - pad);
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, y - r.height - pad);
    $tip.style.left = left + 'px';
    $tip.style.top = top + 'px';
  }
  function hideTip() { $tip.hidden = true; }
  function bindTip(el, getLines) {
    el.addEventListener('pointerenter', function (e) { showTip(getLines(), e.clientX, e.clientY); });
    el.addEventListener('pointermove', function (e) { if (!$tip.hidden) placeTip(e.clientX, e.clientY); });
    el.addEventListener('pointerleave', hideTip);
    el.addEventListener('focus', function () {
      const r = el.getBoundingClientRect();
      showTip(getLines(), r.left + Math.min(r.width, 120), r.bottom);
    });
    el.addEventListener('blur', hideTip);
  }
  window.addEventListener('scroll', hideTip, true);

  function field(labelText, input) {
    return h('div', { class: 'field' }, h('label', { for: input.id }, labelText), input);
  }

  function loadingBox(text) {
    return h('div', { class: 'loading' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', null, text));
  }

  function progressBox(text) {
    const bar = h('div');
    const label = h('p', null, text);
    const count = h('p', { class: 'small muted' }, '');
    const el = h('div', { class: 'loading' }, label, h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar), count);
    return {
      el: el,
      set: function (d, n) {
        const p = n ? Math.round(d / n * 100) : 100;
        bar.style.width = p + '%';
        bar.parentNode.setAttribute('aria-valuenow', String(p));
        count.textContent = n ? d + ' din ' + n + ' cereri' : '';
      }
    };
  }

  function pageHead(o) {
    return h('div', { class: 'page-head' },
      h('div', { class: 'page-head-text' },
        o.eyebrow && h('p', { class: 'eyebrow' }, o.eyebrow),
        h('h1', { class: 'h1' }, o.title),
        o.sub && h('p', { class: 'sub' }, o.sub)),
      o.actions && h('div', { class: 'actions' }, o.actions));
  }

  function shell(active, crumbs, content, color) {
    hideTip();
    if (window.LoginFx) window.LoginFx.stop();
    const nav = h('nav', { class: 'topnav', 'aria-label': 'Secțiuni' },
      h('a', { href: '#/', class: active === 'curs' ? 'active' : null, 'aria-current': active === 'curs' ? 'page' : null }, 'Cursuri'),
      h('a', { href: '#/cohorte', class: active === 'cohorte' ? 'active' : null, 'aria-current': active === 'cohorte' ? 'page' : null }, 'Cohorte'));
    const header = h('header', { class: 'topbar' },
      h('div', { class: 'topbar-in' },
        h('a', { class: 'brand', href: '#/' }, h('span', { class: 'brand-mark' }, 'Step IT'), h('span', { class: 'brand-sub' }, 'Rapoarte Moodle')),
        nav,
        h('div', { class: 'topuser' },
          h('span', { class: 'who' }, session ? session.fullname : ''),
          h('button', { class: 'btn btn-onblue', type: 'button', onclick: function () { logout(); } }, 'Ieșire'))));
    const crumbNav = crumbs && crumbs.length ? h('nav', { class: 'crumbs', 'aria-label': 'Unde ești' },
      crumbs.map(function (c, i) {
        return [i ? h('span', { class: 'sep', 'aria-hidden': 'true' }, '›') : null, c.href ? h('a', { href: c.href }, c.text) : h('span', { 'aria-current': 'page' }, c.text)];
      })) : null;
    const main = h('main', { class: 'main', id: 'continut', style: color ? { '--c': color } : null }, crumbNav, content);
    fill($app, header, main);
  }

  function showError(t, e, active) {
    if (t !== routeToken) return;
    shell(active, [{ text: 'Cursuri', href: '#/' }],
      h('div', null,
        h('div', { class: 'error-box', role: 'alert' }, h('strong', null, 'Nu am putut încărca datele. '), e && e.message ? e.message : String(e)),
        h('button', { class: 'btn btn-secondary', type: 'button', onclick: function () { route(); } }, 'Încearcă din nou')));
  }

  // ------------------------------------------------------------------ Grafic cu bare orizontale
  function niceScale(maxV) {
    if (!(maxV > 0)) return { max: 1, ticks: [0, 1] };
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    let step = steps[steps.length - 1];
    for (let i = 0; i < steps.length; i++) { if (maxV / steps[i] <= 5) { step = steps[i]; break; } }
    const max = Math.ceil(maxV / step) * step;
    const ticks = [];
    for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
    return { max: max, ticks: ticks };
  }

  function hbarChart(o) {
    const parts = [
      h('p', { class: 'chart-title' }, o.title),
      o.sub ? h('p', { class: 'chart-sub' }, o.sub) : null,
      o.legend ? h('ul', { class: 'legend' }, o.legend.map(function (l) { return h('li', null, h('span', { class: 'sw ' + l.sw, 'aria-hidden': 'true' }), l.text); })) : null
    ];
    if (!o.rows.length) {
      parts.push(h('p', { class: 'empty' }, o.emptyText || 'Nu există date.'));
    } else {
      const max = o.max;
      const grid = h('div', { class: 'chart-grid', 'aria-hidden': 'true' },
        o.ticks.map(function (v) { return h('div', { class: 'gl', style: { left: pct(v, max) } }); }),
        o.threshold != null ? [
          h('div', { class: 'th', style: { left: pct(o.threshold, max) } }),
          h('div', { class: 'th-label', style: { left: pct(o.threshold, max) } }, 'prag ' + fmt(o.threshold))
        ] : null);
      const rows = o.rows.map(function (r) {
        const total = r.segs.reduce(function (a, s) { return a + s.v; }, 0);
        const bar = h('div', { class: 'crow-bar', style: { width: pct(total, max) } },
          r.segs.filter(function (s) { return s.v > 0; }).map(function (s) {
            return h('div', { class: 'crow-seg ' + s.cls, style: { flexGrow: String(s.v), flexBasis: '0' } });
          }));
        const area = h('div', { class: 'crow-area', tabindex: '0', role: 'img', 'aria-label': r.aria || (r.label + ': ' + r.value) },
          bar, h('span', { class: 'crow-val', style: { left: pct(total, max) }, 'aria-hidden': 'true' }, r.value));
        bindTip(area, function () { return r.tip; });
        return h('div', { class: 'crow', role: 'listitem' },
          h('button', { class: 'crow-label', type: 'button', title: r.label + (r.note ? ' · ' + r.note : ''), onclick: r.onClick },
            r.label, r.note ? h('span', { class: 'note' }, ' · ' + r.note) : null),
          area);
      });
      parts.push(h('div', { class: 'chart-rows', role: 'list', 'aria-label': o.title }, grid, rows));
      parts.push(h('div', { class: 'chart-axis', 'aria-hidden': 'true' }, o.ticks.map(function (v) { return h('span', { style: { left: pct(v, max) } }, fmt(v)); })));
    }
    if (o.foot) parts.push(h('p', { class: 'chart-foot' }, o.foot));
    return exportable(h('figure', { class: 'chart' }, parts), function () { return o; });
  }

  // ------------------------------------------------------------------ Graficul ca imagine
  function exportable(fig, getSpec) {
    if (!getSpec().rows.length || !getSpec().context) return fig;
    const b = h('button', { class: 'btn btn-secondary btn-sm chart-save', type: 'button' }, 'Salvează imaginea');
    fig.append(b);
    fig.classList.add('can-save');
    fig.addEventListener('click', function (e) {
      const hit = e.target.closest('button, a, select, input');
      if (hit && hit !== b) return;
      hideTip();
      openExport(getSpec());
    });
    return fig;
  }

  function drawChart(o, withNames) {
    const css = getComputedStyle($app.querySelector('main') || document.documentElement);
    const v = function (n) { return css.getPropertyValue(n).trim(); };
    // --c poate fi o referință la alt token; o citim ca o culoare calculată
    const course = o.color || v('--primary');
    const W = 1080, M = 48, ROW = 46, LW = 300, VW = 130, X0 = M + LW + 18, PW = W - M - VW - X0;
    const F = 'Inter, system-ui, sans-serif';
    const cv = document.createElement('canvas');
    let g = cv.getContext('2d');
    const wrap = function (text, font, width) {
      g.font = font;
      const out = [];
      let line = '';
      String(text).split(/\s+/).forEach(function (w) {
        const t = line ? line + ' ' + w : w;
        if (line && g.measureText(t).width > width) { out.push(line); line = w; } else line = t;
      });
      if (line) out.push(line);
      return out;
    };
    const cut = function (text, width) {
      if (g.measureText(text).width <= width) return text;
      while (text.length > 1 && g.measureText(text + '…').width > width) text = text.slice(0, -1);
      return text.trim() + '…';
    };
    const fTitle = '700 36px ' + F, fSub = '400 23px ' + F, fRow = '500 23px ' + F, fVal = '600 23px ' + F, fAx = '400 20px ' + F;
    const title = wrap(o.title, fTitle, W - 2 * M);
    const sub = wrap(o.context, fSub, W - 2 * M);
    const foot = o.foot && withNames ? wrap(o.foot, fSub, W - 2 * M) : [];
    const legend = [];
    let lx = M, ly = 0;
    g.font = fSub;
    (o.legend || []).forEach(function (l) {
      const w = 34 + g.measureText(l.text).width + 32;
      if (lx > M && lx + w > W - M) { lx = M; ly += 36; }
      legend.push({ x: lx, y: ly, l: l });
      lx += w;
    });
    let y = M;
    const yTitle = y; y += title.length * 44 + 4;
    const ySub = y; y += sub.length * 32 + 18;
    const yLeg = y; if (legend.length) y += ly + 36 + 10;
    y += 34;
    const yRows = y; y += o.rows.length * ROW;
    const yAxis = y; y += 44;
    const yFoot = y; y += foot.length * 32 + (foot.length ? 14 : 0);
    const yBrand = y; y += 30 + M - 14;
    cv.width = W; cv.height = Math.ceil(y);
    g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, cv.height);
    g.textBaseline = 'top';
    const lines = function (arr, font, color, y0, lh) { g.font = font; g.fillStyle = color; arr.forEach(function (t, i) { g.fillText(t, M, y0 + i * lh); }); };
    lines(title, fTitle, v('--ink'), yTitle, 44);
    lines(sub, fSub, v('--muted'), ySub, 32);

    const hatch = function () {
      const p = document.createElement('canvas'); p.width = p.height = 12;
      const c = p.getContext('2d');
      c.fillStyle = '#fff'; c.fillRect(0, 0, 12, 12);
      c.strokeStyle = course; c.lineWidth = 4;
      [-12, 0, 12].forEach(function (d) { c.beginPath(); c.moveTo(d - 2, 14); c.lineTo(d + 14, -2); c.stroke(); });
      return g.createPattern(p, 'repeat');
    };
    const paint = function (cls) {
      if (/pass|gain/.test(cls)) return v('--s-pass');
      if (/below/.test(cls)) return v('--s-below');
      if (/hatch/.test(cls)) return hatch();
      return course;
    };
    const box = function (cls, x, yy, w, hh) {
      g.fillStyle = paint(cls); g.fillRect(x, yy, w, hh);
      if (/hatch/.test(cls)) { g.strokeStyle = course; g.lineWidth = 2; g.strokeRect(x + 1, yy + 1, Math.max(0, w - 2), hh - 2); }
    };
    legend.forEach(function (d) {
      const yy = yLeg + d.y;
      if (d.l.sw === 'sw-th') { g.fillStyle = v('--ink'); g.fillRect(M === d.x ? d.x + 9 : d.x + 9, yy, 4, 26); }
      else box(d.l.sw, d.x, yy + 2, 22, 22);
      g.font = fSub; g.fillStyle = v('--muted'); g.fillText(d.l.text, d.x + 34, yy);
    });

    const X = function (val) { return X0 + Math.max(0, Math.min(1, val / o.max)) * PW; };
    g.font = fAx; g.textAlign = 'center';
    o.ticks.forEach(function (t) {
      g.fillStyle = v('--line'); g.fillRect(X(t) - 1, yRows, 2, yAxis - yRows);
      g.fillStyle = v('--muted'); g.fillText(fmt(t), X(t), yAxis + 8);
    });
    if (o.threshold != null) {
      g.fillStyle = v('--ink'); g.fillRect(X(o.threshold) - 1.5, yRows - 4, 3, yAxis - yRows + 4);
      g.font = '700 20px ' + F; g.fillText('prag ' + fmt(o.threshold), X(o.threshold), yRows - 30);
    }
    g.textBaseline = 'middle';
    o.rows.forEach(function (r, i) {
      const cy = yRows + i * ROW + ROW / 2;
      const note = r.note ? ' · ' + r.note : '';
      g.textAlign = 'right'; g.font = fRow; g.fillStyle = v('--ink');
      const noteW = g.measureText(note).width;
      g.fillText(cut(withNames ? r.label : 'Elev ' + (i + 1), LW - noteW) + note, M + LW, cy);
      let x = X0;
      r.segs.forEach(function (sg) {
        if (!(sg.v > 0)) return;
        const w = Math.max(4, sg.v / o.max * PW);
        box(sg.cls, x, cy - 14, Math.max(3, w - 3), 28);
        x += w;
      });
      g.textAlign = 'left'; g.font = fVal;
      const vw = g.measureText(r.value).width;
      g.fillStyle = '#fff'; g.fillRect(x + 4, cy - 15, vw + 12, 30);
      g.fillStyle = v('--ink'); g.fillText(r.value, x + 10, cy);
    });
    g.textBaseline = 'top'; g.textAlign = 'left';
    lines(foot, fSub, v('--muted'), yFoot + 4, 32);
    g.font = fAx; g.fillStyle = v('--muted');
    g.fillText('Step IT Academy Moldova, ' + fmtDate(Date.now() / 1000), M, yBrand + 6);
    return cv;
  }

  function openExport(o) {
    const prev = document.activeElement;
    let names = false;
    let blob = null, seq = 0;
    const holder = h('div', { class: 'export-preview' });
    const save = h('button', { class: 'btn btn-primary', type: 'button' }, 'Salvează');
    const share = h('button', { class: 'btn btn-secondary', type: 'button', hidden: true }, 'Trimite');
    const cancel = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Închide');
    const fileName = function () { return slug(o.title + ' ' + o.context).slice(0, 80).replace(/-$/, '') + (names ? '' : '_fara-nume') + '.png'; };
    const opt = function (val, text) {
      return h('button', { type: 'button', 'aria-pressed': String(names === val), onclick: function () { names = val; draw(); } }, text);
    };
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Numele studenților' });
    const draw = function () {
      fill(seg, opt(false, 'Fără nume'), opt(true, 'Cu nume'));
      const cv = drawChart(o, names);
      cv.setAttribute('role', 'img');
      cv.setAttribute('aria-label', 'Previzualizare: ' + o.title);
      fill(holder, cv);
      blob = null; save.disabled = share.disabled = true;
      const mine = ++seq;
      cv.toBlob(function (b) {
        if (mine !== seq || !b) return;
        blob = b; save.disabled = share.disabled = false;
        const f = new File([b], fileName(), { type: 'image/png' });
        share.hidden = !(navigator.canShare && navigator.canShare({ files: [f] }));
      }, 'image/png');
    };
    const close = function () {
      dropLayer(layer);
      wrap.remove();
      document.removeEventListener('keydown', onKey, true);
      if (prev && prev.focus && document.contains(prev)) prev.focus({ preventScroll: true });
    };
    const onKey = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const f = Array.prototype.filter.call(wrap.querySelectorAll('button'), function (x) { return !x.disabled && !x.hidden; });
      const a = f[0], z = f[f.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    save.addEventListener('click', function () {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: fileName() });
      document.body.append(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      toast('Imaginea a fost trimisă la Descărcări.', 'ok');
    });
    share.addEventListener('click', async function () {
      if (!blob) return;
      try { await navigator.share({ files: [new File([blob], fileName(), { type: 'image/png' })], title: o.title }); }
      catch (e) { if (e.name !== 'AbortError') toast('Imaginea nu s-a putut trimite. Folosește „Salvează”.', 'err'); }
    });
    cancel.addEventListener('click', close);
    const wrap = h('div', { class: 'modal-wrap' },
      h('div', { class: 'modal export', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'export-titlu' },
        h('h2', { id: 'export-titlu' }, 'Graficul ca imagine'),
        seg, holder,
        h('div', { class: 'actions' }, cancel, share, save)));
    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    document.body.append(wrap);
    const layer = pushLayer(close);
    document.addEventListener('keydown', onKey, true);
    draw();
    seg.querySelector('button').focus();
  }

  // ------------------------------------------------------------------ Butonul „Înapoi” al telefonului
  // Fiecare fereastră deschisă pune o intrare în istoric, ca Înapoi să închidă fereastra, nu pagina.
  const layers = [];
  let skipPops = 0;
  function pushLayer(close) {
    const l = { close: close };
    layers.push(l);
    history.pushState({ strat: layers.length }, '');
    return l;
  }
  function dropLayer(l, keepHistory) {
    const i = layers.indexOf(l);
    if (i < 0) return;
    layers.splice(i, 1);
    if (!keepHistory && history.state && history.state.strat) { skipPops++; history.back(); }
  }
  window.addEventListener('popstate', function () {
    if (skipPops > 0) { skipPops--; return; }
    const l = layers.pop();
    if (l) l.close();
  });

  // ------------------------------------------------------------------ Ferestre de confirmare
  function confirmModal(o) {
    return new Promise(function (resolve) {
      const prev = document.activeElement;
      let input = null;
      const ok = h('button', { class: 'btn ' + (o.danger ? 'btn-danger' : 'btn-primary'), type: 'button', disabled: !!o.typeToConfirm }, o.confirmText);
      const cancel = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Anulează');
      function close(v) {
        dropLayer(layer);
        wrap.remove();
        document.removeEventListener('keydown', onKey, true);
        if (prev && prev.focus && document.contains(prev)) prev.focus();
        resolve(v);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
        if (e.key === 'Tab') {
          const f = Array.prototype.filter.call(wrap.querySelectorAll('button, input'), function (x) { return !x.disabled; });
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
      if (o.typeToConfirm) {
        input = h('input', { class: 'input', id: 'confirma-text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'none' });
        input.addEventListener('input', function () { ok.disabled = norm(input.value) !== norm(o.typeToConfirm); });
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !ok.disabled) close(true); });
      }
      ok.addEventListener('click', function () { close(true); });
      cancel.addEventListener('click', function () { close(false); });
      const wrap = h('div', { class: 'modal-wrap' },
        h('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-titlu' },
          h('h2', { id: 'modal-titlu' }, o.title),
          o.body.map(function (p) { return p instanceof Node ? p : h('p', null, p); }),
          o.typeToConfirm ? field('Ca să confirmi, scrie: ' + o.typeToConfirm, input) : null,
          h('div', { class: 'actions' }, cancel, ok)));
      wrap.addEventListener('click', function (e) { if (e.target === wrap) close(false); });
      document.body.append(wrap);
      const layer = pushLayer(function () { close(false); });
      document.addEventListener('keydown', onKey, true);
      (input || cancel).focus();
    });
  }

  // ------------------------------------------------------------------ Acțiuni de administrare
  function forgetUserEverywhere(userid) {
    if (cache.cohorts) cache.cohorts.forEach(function (c) { c.members.delete(userid); });
    cache.course.forEach(function (c) {
      c.students = c.students.filter(function (s) { return s.id !== userid; });
      c.byId.delete(userid);
    });
    cache.enrolIds.forEach(function (set) { set.delete(userid); });
    cache.users.delete(userid);
    Array.from(cache.attempts.keys()).forEach(function (k) { if (k.endsWith(':' + userid)) cache.attempts.delete(k); });
  }

  async function fetchUsers(ids) {
    const missing = ids.filter(function (id) { return !cache.users.has(id); });
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      const list = await ws('core_user_get_users_by_field', { field: 'id', values: chunk.map(String) });
      (list || []).forEach(function (u) {
        cache.users.set(u.id, { id: u.id, name: decode(u.fullname), email: u.email || '', lastaccess: u.lastaccess || 0, suspended: !!u.suspended });
      });
    }
    return ids.map(function (id) { return cache.users.get(id); }).filter(Boolean);
  }

  function setSuspendedLocally(userid, value) {
    const u = cache.users.get(userid);
    if (u) u.suspended = value;
    cache.course.forEach(function (c) { const s = c.byId.get(userid); if (s) s.suspended = value; });
  }

  async function actSuspend(user, suspend) {
    const ok = await confirmModal({
      title: suspend ? 'Suspendă contul' : 'Reactivează contul',
      body: suspend
        ? [user.name + ' nu se va mai putea autentifica în Moodle.', 'Rezultatele și înscrierile rămân, iar contul se poate reactiva oricând de aici.']
        : [user.name + ' se va putea autentifica din nou în Moodle.'],
      confirmText: suspend ? 'Suspendă' : 'Reactivează'
    });
    if (!ok) return false;
    try {
      const r = await ws('core_user_update_users', { users: [{ id: user.id, suspended: suspend ? 1 : 0 }] });
      if (r && r.warnings && r.warnings.length) throw new Error(decode(r.warnings[0].message));
      setSuspendedLocally(user.id, suspend);
      toast(suspend ? 'Contul lui ' + user.name + ' a fost suspendat.' : 'Contul lui ' + user.name + ' a fost reactivat.', 'ok');
      return true;
    } catch (e) {
      toast('Nu s-a putut ' + (suspend ? 'suspenda' : 'reactiva') + ' contul: ' + e.message, 'err');
      return false;
    }
  }

  async function actRemoveFromCohort(user, cohort) {
    const ok = await confirmModal({
      title: 'Scoate din cohortă',
      body: [
        user.name + ' va fi scos(ă) din cohorta ' + cohort.name + '. Contul rămâne.',
        'Înscrierile manuale la cursuri rămân. Dacă cohorta e legată de un curs prin „Cohort sync”, studentul iese și din acel curs.'
      ],
      confirmText: 'Scoate din cohortă'
    });
    if (!ok) return false;
    try {
      await ws('core_cohort_delete_cohort_members', { members: [{ cohortid: cohort.id, userid: user.id }] });
      cohort.members.delete(user.id);
      toast(user.name + ' a fost scos(ă) din ' + cohort.name + '.', 'ok');
      return true;
    } catch (e) {
      toast('Nu s-a putut scoate din cohortă: ' + e.message, 'err');
      return false;
    }
  }

  async function actDeleteUser(user) {
    const ok = await confirmModal({
      title: 'Șterge contul',
      danger: true,
      body: [
        h('p', { class: 'warn' }, 'Ștergerea nu se poate anula.'),
        'Contul lui ' + user.name + (user.email ? ' (' + user.email + ')' : '') + ' se șterge din Moodle, împreună cu înscrierile și rezultatele lui. Nu va mai apărea în rapoarte.',
        'Dacă vrei doar să-i oprești accesul, folosește „Suspendă cont”.'
      ],
      confirmText: 'Șterge definitiv',
      typeToConfirm: 'ȘTERGE'
    });
    if (!ok) return false;
    try {
      await ws('core_user_delete_users', { userids: [user.id] });
      forgetUserEverywhere(user.id);
      toast('Contul lui ' + user.name + ' a fost șters.', 'ok');
      return true;
    } catch (e) {
      toast('Nu s-a putut șterge contul: ' + e.message, 'err');
      return false;
    }
  }

  async function actDeleteCohort(cohort, coursesText) {
    const ok = await confirmModal({
      title: 'Șterge cohorta',
      danger: true,
      body: [
        h('p', { class: 'warn' }, 'Ștergerea cohortei nu se poate anula.'),
        'Cohorta ' + cohort.name + ' are ' + plural(cohort.members.size, 'membru', 'membri') + '.' + (coursesText ? ' Membrii ei sunt înscriși la: ' + coursesText + '.' : ''),
        'Conturile membrilor rămân. Înscrierile manuale la cursuri rămân; dacă cohorta e legată de un curs prin „Cohort sync”, membrii ei ies din acel curs.'
      ],
      confirmText: 'Șterge cohorta',
      typeToConfirm: cohort.name
    });
    if (!ok) return false;
    try {
      await ws('core_cohort_delete_cohorts', { cohortids: [cohort.id] });
      if (cache.cohorts) cache.cohorts = cache.cohorts.filter(function (c) { return c.id !== cohort.id; });
      toast('Cohorta ' + cohort.name + ' a fost ștearsă.', 'ok');
      return true;
    } catch (e) {
      toast('Nu s-a putut șterge cohorta: ' + e.message, 'err');
      return false;
    }
  }

  // ------------------------------------------------------------------ Aplicația instalabilă
  let installEvent = null;
  const installButtons = new Set();
  function syncInstall() { installButtons.forEach(function (b) { b.hidden = !installEvent; }); }
  function installButton(cls) {
    const b = h('button', { class: cls, type: 'button', hidden: !installEvent }, 'Instalează aplicația');
    b.addEventListener('click', async function () {
      if (!installEvent) return;
      const ev = installEvent;
      installEvent = null;
      syncInstall();
      ev.prompt();
    });
    installButtons.clear();
    installButtons.add(b);
    return b;
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvent = e; syncInstall(); });
  window.addEventListener('appinstalled', function () { installEvent = null; syncInstall(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () { /* site-ul merge și fără */ });

  // ------------------------------------------------------------------ Autentificare
  function renderLogin(msg, isInfo) {
    closeDrawer();
    const user = h('input', { class: 'input', id: 'utilizator', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true });
    const pass = h('input', { class: 'input', id: 'parola', name: 'password', type: 'password', autocomplete: 'current-password', required: true });
    const err = h('div', { class: 'form-error', role: 'alert', hidden: !(msg && !isInfo) }, msg && !isInfo ? msg : '');
    const btn = h('button', { class: 'btn btn-gold', type: 'submit' }, 'Intră');
    const form = h('form', { class: 'login-card', novalidate: true },
      h('h2', null, 'Intră cu contul Moodle'),
      msg && isInfo ? h('div', { class: 'form-info' }, msg) : null,
      err,
      field('Utilizator Moodle', user),
      field('Parolă', pass),
      btn,
      h('p', { class: 'login-note' }, 'Contul de la mditstep.md. Parola merge direct la Moodle, iar site-ul nu o păstrează. După ' + CFG.idleMinutes + ' de minute fără activitate ieși automat.'));
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!user.value.trim() || !pass.value) {
        err.textContent = 'Completează utilizatorul și parola.';
        err.hidden = false;
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Se verifică…';
      err.hidden = true;
      try {
        await login(user.value.trim(), pass.value);
        pass.value = '';
        lastActivity = Date.now();
        route();
      } catch (ex) {
        pass.value = '';
        err.textContent = ex.message;
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = 'Intră';
        pass.focus();
      }
    });
    const canvas = h('canvas', { class: 'login-canvas', 'aria-hidden': 'true' });
    const title = h('h1', { class: 'login-title' }, 'Rapoarte Moodle');
    fill($app, h('div', { class: 'login-page' },
      canvas,
      h('header', { class: 'login-top' }, h('span', { class: 'login-brand' }, 'Step IT Academy Moldova')),
      h('div', { class: 'login-wrap' },
        h('div', { class: 'login-intro' },
          title,
          h('p', { class: 'login-lead' }, 'Încercările și notele elevilor, pe cursuri și grupe.'),
          h('p', { class: 'login-legend' }, h('span', { class: 'login-line', 'aria-hidden': 'true' }), 'Linia aurie din fundal e pragul de promovare: 70 de puncte din 100.'),
          installButton('btn btn-onblue login-install')),
        form)));
    if (window.LoginFx) { window.LoginFx.start(canvas); window.LoginFx.decode(title, 'Rapoarte Moodle'); }
    user.focus();
  }

  // ------------------------------------------------------------------ Cursuri
  async function viewCourses(t) {
    shell('curs', null, loadingBox('Se încarcă cursurile…'));
    try {
      const courses = await getCourses();
      if (t !== routeToken) return;
      shell('curs', null, h('div', null,
        pageHead({ eyebrow: 'Rapoarte', title: 'Alege cursul', sub: 'Apoi alegi grupa (cohorta) și vezi rezultatele fiecărui student la fiecare test.', actions: [installButton('btn btn-secondary')] }),
        h('div', { class: 'grid' }, courses.map(function (c) {
          return h('a', { class: 'course-card', href: '#/curs/' + c.id, style: { '--c': courseColor(c.id) } },
            h('div', { class: 'course-band' }),
            h('div', { class: 'course-body' },
              h('span', { class: 'course-short' }, c.short),
              h('span', { class: 'course-name' }, c.name),
              h('span', { class: 'course-cta' }, 'Alege grupa →')));
        }))));
    } catch (e) { showError(t, e, 'curs'); }
  }

  function groupsForCourse(course, cohorts) {
    const sids = new Set(course.students.map(function (s) { return s.id; }));
    const inAny = new Set();
    cohorts.forEach(function (c) { c.members.forEach(function (id) { inAny.add(id); }); });
    const list = cohorts
      .map(function (c) { let n = 0; c.members.forEach(function (id) { if (sids.has(id)) n++; }); return { cohort: c, n: n }; })
      .filter(function (x) { return x.n > 0; });
    const without = course.students.filter(function (s) { return !inAny.has(s.id); }).length;
    return { list: list, without: without, inAny: inAny };
  }

  async function viewCourse(t, courseid) {
    shell('curs', [{ text: 'Cursuri', href: '#/' }], loadingBox('Se încarcă grupele…'), courseColor(courseid));
    try {
      const r = await Promise.all([getCourses(), getCourse(courseid), getCohorts()]);
      if (t !== routeToken) return;
      const info = r[0].find(function (c) { return c.id === courseid; }) || { id: courseid, name: 'Cursul ' + courseid, short: '' };
      const course = r[1];
      const g = groupsForCourse(course, r[2]);
      const card = function (href, name, meta, special) {
        return h('a', { class: 'cohort-card' + (special ? ' special' : ''), href: href }, h('span', { class: 'name' }, name), h('span', { class: 'meta' }, meta));
      };
      const others = r[2].length - g.list.length;
      const zon = zoneOn();
      const shown = zon ? g.list.filter(function (x) { return inZone(x.cohort); }) : g.list;
      const hiddenHere = g.list.length - shown.length;
      const zoneStudents = new Set();
      g.list.forEach(function (x) { if (inZone(x.cohort)) x.cohort.members.forEach(function (id) { if (course.byId.has(id)) zoneStudents.add(id); }); });
      shell('curs', [{ text: 'Cursuri', href: '#/' }, { text: info.name }], h('div', null,
        pageHead({
          eyebrow: info.short, title: info.name,
          sub: plural(course.students.length, 'student înscris', 'studenți înscriși') + ' · ' + plural(course.quizzes.length, 'test', 'teste') + '. Alege grupa.'
        }),
        h('div', { class: 'zone-bar' },
          zoneSwitch(function () { route(true); }),
          h('span', { class: 'muted small' }, zon
            ? (hiddenHere ? plural(hiddenHere, 'cohortă din alte zone e ascunsă', 'cohorte din alte zone sunt ascunse') + '.' : 'Toate cohortele cursului sunt din ' + CFG.zone.label + '.')
            : 'Se văd cohortele din toate zonele.')),
        shown.length
          ? h('div', { class: 'grid' }, shown.map(function (x) {
            return card('#/curs/' + courseid + '/grupa/' + x.cohort.id, x.cohort.name, plural(x.n, 'student', 'studenți') + ' în acest curs');
          }))
          : h('p', { class: 'empty' }, zon && g.list.length
            ? 'Cursul nu are cohorte din ' + CFG.zone.label + '. Oprește comutatorul ca să le vezi pe celelalte.'
            : 'Niciun student din acest curs nu este într-o cohortă.'),
        h('p', { class: 'section-label' }, 'Alte grupări'),
        h('div', { class: 'grid' },
          zoneStudents.size ? card('#/curs/' + courseid + '/grupa/zona', 'Toată ' + CFG.zone.label, plural(zoneStudents.size, 'student', 'studenți') + ' din cohortele ' + CFG.zone.prefix + '…', true) : null,
          card('#/curs/' + courseid + '/grupa/toti', 'Toți studenții cursului', plural(course.students.length, 'student', 'studenți'), true),
          g.without ? card('#/curs/' + courseid + '/grupa/fara', 'Fără cohortă', plural(g.without, 'student', 'studenți') + ' fără nicio cohortă', true) : null),
        others > 0 ? h('p', { class: 'chart-foot' }, plural(others, 'altă cohortă nu are', 'alte cohorte nu au') + ' studenți în acest curs. Le vezi pe toate în ', h('a', { href: '#/cohorte' }, 'Cohorte'), '.') : null
      ), courseColor(courseid));
    } catch (e) { showError(t, e, 'curs'); }
  }

  // ------------------------------------------------------------------ Raportul grupei
  function resolveGroup(course, cohorts, gid) {
    if (gid === 'toti') return { id: 'toti', name: 'Toți studenții', cohort: null, students: course.students.slice() };
    if (gid === 'zona') {
      const ids = new Set();
      cohorts.forEach(function (c) { if (inZone(c)) c.members.forEach(function (id) { ids.add(id); }); });
      return { id: 'zona', name: 'Toată ' + CFG.zone.label, cohort: null, students: course.students.filter(function (s) { return ids.has(s.id); }) };
    }
    if (gid === 'fara') {
      const g = groupsForCourse(course, cohorts);
      return { id: 'fara', name: 'Fără cohortă', cohort: null, students: course.students.filter(function (s) { return !g.inAny.has(s.id); }) };
    }
    const co = cohorts.find(function (c) { return c.id === +gid; });
    if (!co) return null;
    return { id: co.id, name: co.name, cohort: co, students: course.students.filter(function (s) { return co.members.has(s.id); }) };
  }

  function computeStats(st) {
    st.stats = new Map();
    st.tot = new Map();
    st.students.forEach(function (s) {
      const tot = { n: 0, pass: 0, below: 0, tests: 0, last: 0, errors: 0 };
      st.course.quizzes.forEach(function (q) {
        const x = stat(q, s);
        st.stats.set(q.id + ':' + s.id, x);
        if (!x) return;
        if (x.error) { tot.errors++; return; }
        tot.n += x.n; tot.pass += x.pass; tot.below += x.below;
        if (x.n) tot.tests++;
        if (x.last > tot.last) tot.last = x.last;
      });
      st.tot.set(s.id, tot);
    });
  }

  async function viewDashboard(t, courseid, gid, qid) {
    const color = courseColor(courseid);
    shell('curs', [{ text: 'Cursuri', href: '#/' }], loadingBox('Se încarcă grupa…'), color);
    try {
      const r = await Promise.all([getCourses(), getCourse(courseid), getCohorts()]);
      if (t !== routeToken) return;
      const info = r[0].find(function (c) { return c.id === courseid; }) || { id: courseid, name: 'Cursul ' + courseid, short: '' };
      const course = r[1];
      const group = resolveGroup(course, r[2], gid);
      if (!group) throw new Error('Cohorta nu există sau a fost ștearsă.');
      const crumbs = [{ text: 'Cursuri', href: '#/' }, { text: info.name, href: '#/curs/' + courseid }, { text: group.name }];
      if (group.students.length && course.quizzes.length) {
        const pb = progressBox('Se încarcă încercările: ' + plural(group.students.length, 'student', 'studenți') + ' × ' + plural(course.quizzes.length, 'test', 'teste'));
        shell('curs', crumbs, pb.el, color);
        await loadAttempts(course, group.students, pb.set);
        if (t !== routeToken) return;
      }
      const st = {
        t: t, info: info, course: course, group: group, students: group.students, color: color, crumbs: crumbs,
        metric: store.get('metric') || 'avg3', sort: store.get('sort') || 'nume', qid: qid, els: {}
      };
      computeStats(st);
      if (!st.qid || !course.quizzes.some(function (q) { return q.id === st.qid; })) {
        const withData = course.quizzes.find(function (q) { return st.students.some(function (s) { const x = st.stats.get(q.id + ':' + s.id); return x && x.n; }); });
        st.qid = withData ? withData.id : (course.quizzes[0] && course.quizzes[0].id);
      }
      renderDashboard(st);
      if (qid && st.els.test) st.els.test.scrollIntoView({ block: 'start' });
    } catch (e) { showError(t, e, 'curs'); }
  }

  function renderDashboard(st) {
    const c = st.course;
    const refresh = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Reîmprospătează');
    refresh.addEventListener('click', async function () {
      refresh.disabled = true;
      refresh.textContent = 'Se încarcă…';
      try {
        await getCourse(c.id, true);
        await getCohorts(true);
        st.students.forEach(function (s) { c.quizzes.forEach(function (q) { cache.attempts.delete(q.id + ':' + s.id); }); });
        route(true);
      } catch (e) {
        toast(e.message, 'err');
        refresh.disabled = false;
        refresh.textContent = 'Reîmprospătează';
      }
    });
    const csv = h('button', { class: 'btn btn-secondary', type: 'button', onclick: function () { exportCsv(st); } }, 'Export Excel (CSV)');

    const head = pageHead({
      eyebrow: st.info.name, title: st.group.name,
      sub: plural(st.students.length, 'student', 'studenți') + ' · ' + plural(c.quizzes.length, 'test', 'teste') + ' · nota maximă la fiecare test: 100',
      actions: [refresh, csv]
    });

    if (!st.students.length) {
      shell('curs', st.crumbs, h('div', null, head, h('p', { class: 'empty' }, 'Grupa nu are studenți înscriși la acest curs.')), st.color);
      return;
    }
    if (!c.quizzes.length) {
      shell('curs', st.crumbs, h('div', null, head, h('p', { class: 'empty' }, 'Cursul nu are teste.')), st.color);
      return;
    }

    st.els.kpis = h('div', { class: 'kpis' });
    st.els.heat = h('section', { class: 'panel', 'aria-labelledby': 'titlu-tabel' });
    st.els.overall = h('section', { class: 'panel', 'aria-labelledby': 'titlu-incercari' });
    st.els.evo = h('section', { class: 'panel', 'aria-labelledby': 'titlu-evo' });
    st.els.test = h('section', { class: 'panel', id: 'pe-test', 'aria-labelledby': 'titlu-test' });
    shell('curs', st.crumbs, h('div', null, head, st.els.kpis, st.els.evo, st.els.heat, st.els.test, st.els.overall), st.color);
    renderKpis(st);
    renderEvo(st);
    renderHeat(st);
    renderTest(st);
    renderOverall(st);
  }

  function renderKpis(st) {
    let zero = 0, total = 0, last = 0, lastName = '', errors = 0;
    st.students.forEach(function (s) {
      const t = st.tot.get(s.id);
      if (t.errors) errors++;
      if (!t.n && !t.errors) zero++;
      total += t.n;
      if (t.last > last) { last = t.last; lastName = s.name; }
    });
    const kpi = function (label, value, note) {
      return h('div', { class: 'kpi' }, h('p', { class: 'kpi-label' }, label), h('p', { class: 'kpi-value' }, value), note ? h('p', { class: 'kpi-note' }, note) : null);
    };
    fill(st.els.kpis, 
      kpi('Studenți în grupă', String(st.students.length), errors ? plural(errors, 'student cu date incomplete', 'studenți cu date incomplete') : null),
      kpi('Fără nicio încercare', String(zero), zero ? 'n-au dat niciun test din curs' : 'toți au început'),
      kpi('Încercări în total', nf1.format(total), 'la ' + plural(st.course.quizzes.length, 'test', 'teste')),
      kpi('Ultima încercare', last ? fmtDate(last) : '—', last ? lastName : null));
  }

  function heatClass(v, q) {
    if (v == null) return 'none';
    v = Math.round(v * 10) / 10;
    if (v >= q.pass - 1e-9) return 'ok';
    if (v >= q.pass - 10) return 'near';
    return 'low';
  }
  function countClass(n) {
    if (!n) return 'none';
    if (n <= 2) return 'c1';
    if (n <= 5) return 'c2';
    if (n <= 9) return 'c3';
    return 'c4';
  }

  function metricValue(st, x) {
    if (!x || x.error) return null;
    if (st.metric === 'n') return x.n;
    if (st.metric === 'best') return x.best;
    return x.avg3;
  }

  function sortedStudents(st) {
    const list = st.students.slice();
    if (st.sort === 'incercari') {
      list.sort(function (a, b) { return st.tot.get(b.id).n - st.tot.get(a.id).n || cmpRo(a.name, b.name); });
    } else if (st.sort === 'valoare') {
      const avg = new Map();
      list.forEach(function (s) {
        const vals = st.course.quizzes.map(function (q) { return metricValue(st, st.stats.get(q.id + ':' + s.id)); }).filter(function (v) { return v != null && (st.metric !== 'n' || v > 0); });
        avg.set(s.id, vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : -1);
      });
      list.sort(function (a, b) { return avg.get(b.id) - avg.get(a.id) || cmpRo(a.name, b.name); });
    }
    return list;
  }

  function selectTest(st, qid, scroll) {
    st.qid = qid;
    history.replaceState(null, '', '#/curs/' + st.course.id + '/grupa/' + st.group.id + '/test/' + qid);
    renderTest(st);
    renderHeat(st);
    if (scroll) st.els.test.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderHeat(st) {
    const c = st.course;
    const metrics = [['avg3', 'Media celor mai bune 3'], ['best', 'Cea mai bună notă'], ['n', 'Nr. de încercări']];
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Ce arată tabelul' }, metrics.map(function (m) {
      return h('button', { type: 'button', 'aria-pressed': String(st.metric === m[0]), onclick: function () { st.metric = m[0]; store.set('metric', m[0]); renderHeat(st); } }, m[1]);
    }));
    const sortSel = h('select', { class: 'select', id: 'ordine' },
      [['nume', 'După nume'], ['valoare', st.metric === 'n' ? 'După încercări (medie)' : 'După medie'], ['incercari', 'După total încercări']].map(function (o) {
        return h('option', { value: o[0], selected: st.sort === o[0] }, o[1]);
      }));
    sortSel.addEventListener('change', function () { st.sort = sortSel.value; store.set('sort', st.sort); renderHeat(st); });

    const legend = st.metric === 'n'
      ? [['sw-none', 'nicio încercare'], ['sw-c1', '1–2'], ['sw-c2', '3–5'], ['sw-c3', '6–9'], ['sw-c4', '10 sau mai multe']]
      : [['sw-ok', 'promovat (≥ prag, de obicei 70)'], ['sw-near', 'cu până la 10 puncte sub prag'], ['sw-low', 'mai jos'], ['sw-none', 'fără încercări']];
    const legendEl = h('ul', { class: 'legend' }, legend.map(function (l) {
      return h('li', null, h('span', { class: 'sw ' + l[0], 'aria-hidden': 'true' }), l[1]);
    }), st.metric === 'avg3' ? h('li', null, h('b', null, '2/3'), ' = are mai puțin de 3 încercări; media e din cele existente') : null);

    // antet cu secțiunile cursului
    const groups = [];
    c.quizzes.forEach(function (q) {
      const last = groups[groups.length - 1];
      if (last && last.name === q.section) last.n++; else groups.push({ name: q.section, n: 1 });
    });
    const hasSections = groups.some(function (g) { return g.name; });
    const thead = h('thead', null,
      hasSections ? h('tr', { class: 'groups' },
        h('th', { class: 'namecol', scope: 'col' }, ''),
        groups.map(function (g) { return h('th', { colspan: String(g.n), scope: 'colgroup' }, g.name || ' '); }),
        h('th', { class: 'total' }, '')) : null,
      h('tr', { class: 'tests' },
        h('th', { class: 'namecol', scope: 'col' }, 'Student'),
        c.quizzes.map(function (q) {
          const b = h('button', { class: 'colhead', type: 'button', 'aria-pressed': String(q.id === st.qid), title: 'Vezi graficele pentru ' + q.name },
            h('span', null, q.name),
            q.hidden ? h('span', { class: 'flag' }, 'ascuns elevilor') : null,
            q.pass !== CFG.defaultPass ? h('span', { class: 'flag' }, 'prag ' + fmt(q.pass)) : null);
          b.addEventListener('click', function () { selectTest(st, q.id, true); });
          return h('th', { scope: 'col' }, b);
        }),
        h('th', { class: 'total', scope: 'col' }, 'Total încercări')));
    if (!hasSections) thead.querySelector('tr.tests').querySelectorAll('th').forEach(function (th) { th.style.top = '0'; });

    const tbody = h('tbody', null, sortedStudents(st).map(function (s) {
      const tot = st.tot.get(s.id);
      return h('tr', null,
        h('th', { class: 'namecol', scope: 'row' },
          h('button', { class: 'btn-link', type: 'button', title: s.name, onclick: function () { openStudent(st, s.id); } }, s.name),
          s.suspended ? h('span', { class: 'badge badge-warn' }, 'suspendat') : null),
        c.quizzes.map(function (q) {
          const x = st.stats.get(q.id + ':' + s.id);
          let td;
          if (!x || x.error) {
            td = h('td', { class: 'cell err' }, h('span', { class: 'v' }, '!'));
            bindTip(td, function () { return [s.name + ' · ' + q.name, 'Încercările nu au putut fi citite.', x && x.error ? x.error : '']; });
            return td;
          }
          if (st.metric === 'n') {
            td = h('td', { class: 'cell ' + countClass(x.n) }, h('span', { class: 'v' }, x.n ? String(x.n) : '—'));
          } else {
            const v = st.metric === 'best' ? x.best : x.avg3;
            td = h('td', { class: 'cell ' + heatClass(v, q) },
              h('span', { class: 'v' }, v == null ? '—' : fmt(v)),
              st.metric === 'avg3' && x.top.length > 0 && x.top.length < 3 ? h('span', { class: 'n' }, x.top.length + '/3') : null);
          }
          bindTip(td, function () {
            if (!x.n) return [s.name, q.name, 'Nicio încercare.'];
            return [s.name, q.name,
              plural(x.n, 'încercare', 'încercări') + ' · ' + plural(x.pass, 'promovată', 'promovate') + ' (prag ' + fmt(q.pass) + ')',
              'Media celor mai bune ' + (x.top.length < 3 ? x.top.length + ' (are mai puțin de 3)' : '3') + ': ' + fmt(x.avg3),
              'Notele luate în calcul: ' + x.top.map(fmt).join(', '),
              'Cea mai bună: ' + fmt(x.best) + ' · ultima: ' + fmtDate(x.last)];
          });
          return td;
        }),
        h('td', { class: 'total' }, String(tot.n)));
    }));

    const list = h('div', { class: 'mlist' }, sortedStudents(st).map(function (s) {
      const tot = st.tot.get(s.id);
      let passed = 0;
      const strip = c.quizzes.map(function (q) {
        const x = st.stats.get(q.id + ':' + s.id);
        if (x && x.pass) passed++;
        const cls = !x || x.error ? 'err' : st.metric === 'n' ? countClass(x.n) : heatClass(st.metric === 'best' ? x.best : x.avg3, q);
        return h('span', { class: 'mcell ' + cls });
      });
      return h('button', { class: 'mcard', type: 'button', 'data-nume': norm(s.name), onclick: function () { openStudent(st, s.id); } },
        h('span', { class: 'mname' }, s.name, s.suspended ? [' ', h('span', { class: 'badge badge-warn' }, 'suspendat')] : null),
        h('span', { class: 'mmeta' }, passed + ' din ' + c.quizzes.length + ' promovate, ' + plural(tot.n, 'încercare', 'încercări')),
        h('span', { class: 'mstrip', 'aria-hidden': 'true' }, strip));
    }));
    Array.prototype.forEach.call(tbody.children, function (tr) { tr.setAttribute('data-nume', norm(tr.querySelector('.btn-link').textContent)); });
    const none = h('p', { class: 'empty', hidden: true }, 'Niciun student nu se potrivește.');
    const search = h('input', { class: 'input', id: 'cauta-student', type: 'search', placeholder: 'Caută un student', 'aria-label': 'Caută un student', autocomplete: 'off', value: st.find || '' });
    const applyFind = function () {
      st.find = search.value;
      const f = norm(search.value);
      let n = 0;
      [tbody, list].forEach(function (box) {
        Array.prototype.forEach.call(box.children, function (el) { el.hidden = !!f && el.getAttribute('data-nume').indexOf(f) < 0; if (!el.hidden) n++; });
      });
      none.hidden = n > 0;
    };
    search.addEventListener('input', applyFind);
    applyFind();
    const mode = h('button', { class: 'btn-link mmode', type: 'button' });
    const setMode = function () {
      st.els.heat.classList.toggle('show-table', !!st.fullTable);
      mode.textContent = st.fullTable ? 'Arată lista' : 'Arată tabelul complet';
    };
    mode.addEventListener('click', function () { st.fullTable = !st.fullTable; setMode(); });
    setMode();

    fill(st.els.heat, 
      h('div', { class: 'panel-head' },
        h('div', null,
          h('h2', { class: 'h2', id: 'titlu-tabel' }, 'Rezultate pe teste'),
          h('p', { class: 'sub only-wide' }, 'Un rând e un student, o coloană e un test. Apasă pe un test ca să vezi graficele lui, sau pe un nume pentru fișa studentului.'),
          h('p', { class: 'sub only-phone' }, 'Fiecare pătrățel e un test, în ordinea din curs. Apasă pe un student ca să-i vezi toate notele.')),
        h('div', { class: 'panel-tools' }, seg, h('label', { class: 'tool-label', for: 'ordine' }, 'Ordine', sortSel))),
      h('div', { class: 'find-bar' }, search, mode),
      legendEl, none, list,
      h('div', { class: 'table-scroll' }, h('table', { class: 'heat' }, h('caption', { class: 'sr-only' }, 'Rezultatele grupei ' + st.group.name + ' pe teste'), thead, tbody)));
  }

  function namesList(list, max) {
    const names = list.map(function (s) { return s.name; });
    if (names.length <= max) return names.join(', ');
    return names.slice(0, max).join(', ') + ' și încă ' + (names.length - max);
  }

  function renderTest(st) {
    const c = st.course;
    const q = c.quizzes.find(function (x) { return x.id === st.qid; }) || c.quizzes[0];
    const sel = h('select', { class: 'select', id: 'alege-test' });
    let og = null, lastSection = null;
    c.quizzes.forEach(function (x) {
      const opt = h('option', { value: String(x.id), selected: x.id === q.id }, x.name + (x.hidden ? ' (ascuns)' : ''));
      if (x.section) {
        if (x.section !== lastSection) { og = h('optgroup', { label: x.section }); sel.append(og); lastSection = x.section; }
        og.append(opt);
      } else sel.append(opt);
    });
    sel.addEventListener('change', function () { selectTest(st, +sel.value, false); });

    const prag = h('input', { class: 'input-sm', id: 'prag', type: 'number', min: '0', max: '100', step: '0.1', value: String(q.pass), inputmode: 'decimal' });
    prag.addEventListener('change', function () {
      const v = parseFloat(String(prag.value).replace(',', '.'));
      if (isNaN(v) || v < 0 || v > 100) { prag.value = String(q.pass); return; }
      q.pass = v;
      store.set('prag.' + q.id, String(v));
      computeStats(st);
      renderKpis(st); renderEvo(st); renderHeat(st); renderTest(st); renderOverall(st);
      toast('Pragul pentru „' + q.name + '” este acum ' + fmt(v) + '.', 'ok');
    });

    const withData = [], without = [];
    st.students.forEach(function (s) {
      const x = st.stats.get(q.id + ':' + s.id);
      if (x && !x.error && x.n) withData.push({ s: s, x: x }); else without.push(s);
    });

    const ctx = st.info.name + ', ' + st.group.name + '. Test: ' + q.name + '.';

    // 1. câte încercări
    const byN = withData.slice().sort(function (a, b) { return b.x.n - a.x.n || cmpRo(a.s.name, b.s.name); });
    const nScale = niceScale(byN.length ? byN[0].x.n : 1);
    const chartN = hbarChart({
      title: 'Câte încercări are fiecare student',
      context: ctx, color: st.color,
      sub: 'Împărțite după nota obținută față de prag.',
      legend: [{ sw: 'sw-pass', text: 'promovate (≥ ' + fmt(q.pass) + ')' }, { sw: 'sw-below', text: 'sub prag' }],
      rows: byN.map(function (d) {
        const ungraded = d.x.n - d.x.pass - d.x.below;
        return {
          label: d.s.name, value: String(d.x.n),
          segs: [{ v: d.x.pass, cls: 'seg-pass' }, { v: d.x.below + Math.max(0, ungraded), cls: 'seg-below' }],
          aria: d.s.name + ': ' + plural(d.x.n, 'încercare', 'încercări') + ', ' + plural(d.x.pass, 'promovată', 'promovate'),
          tip: [d.s.name, plural(d.x.n, 'încercare', 'încercări'), 'Promovate: ' + d.x.pass + ' · sub prag: ' + d.x.below, 'Ultima: ' + fmtDateTime(d.x.last)],
          onClick: function () { openStudent(st, d.s.id); }
        };
      }),
      max: nScale.max, ticks: nScale.ticks,
      emptyText: 'Nimeni din grupă nu a dat încă acest test.',
      foot: without.length ? 'Fără încercări la acest test: ' + namesList(without, 12) + '.' : null
    });

    // 2. media celor mai bune 3
    const byAvg = withData.filter(function (d) { return d.x.avg3 != null; }).sort(function (a, b) { return b.x.avg3 - a.x.avg3 || cmpRo(a.s.name, b.s.name); });
    const fewer = byAvg.filter(function (d) { return d.x.top.length < 3; }).length;
    const chartAvg = hbarChart({
      title: 'Media celor mai bune 3 rezultate',
      context: ctx, color: st.color,
      sub: fewer ? plural(fewer, 'student are', 'studenți au') + ' mai puțin de 3 încercări: bara hașurată și nota „2 din 3” arată din câte e făcută media.' : 'Toți studenții de aici au cel puțin 3 încercări.',
      legend: [{ sw: 'sw-bar', text: '3 încercări sau mai multe' }, { sw: 'sw-hatch', text: 'mai puțin de 3' }, { sw: 'sw-th', text: 'pragul de promovare' }],
      rows: byAvg.map(function (d) {
        const few = d.x.top.length < 3;
        return {
          label: d.s.name, note: few ? d.x.top.length + ' din 3' : null, value: fmt(d.x.avg3),
          segs: [{ v: d.x.avg3, cls: few ? 'seg-hatch' : 'seg-main' }],
          aria: d.s.name + ': media ' + fmt(d.x.avg3) + (few ? ', din ' + d.x.top.length + ' încercări' : ''),
          tip: [d.s.name, 'Media celor mai bune ' + (few ? d.x.top.length + ' (are mai puțin de 3)' : '3') + ': ' + fmt(d.x.avg3), 'Notele: ' + d.x.top.map(fmt).join(', '), plural(d.x.n, 'încercare', 'încercări') + ' în total'],
          onClick: function () { openStudent(st, d.s.id); }
        };
      }),
      max: 100, ticks: [0, 25, 50, 75, 100], threshold: q.pass,
      emptyText: 'Nu există încă note la acest test.'
    });

    fill(st.els.test, 
      h('div', { class: 'panel-head' },
        h('div', null,
          h('h2', { class: 'h2', id: 'titlu-test' }, 'Pe test: ' + q.name),
          h('p', { class: 'sub' }, plural(withData.length, 'student a', 'studenți au') + ' dat acest test' + (q.hidden ? ' · testul e ascuns elevilor' : '') + '.')),
        h('div', { class: 'panel-tools' },
          h('label', { class: 'tool-label', for: 'alege-test' }, 'Test', sel),
          h('label', { class: 'tool-label', for: 'prag' }, 'Prag', prag))),
      h('div', { class: 'charts-2' }, chartN, chartAvg));
  }

  function renderOverall(st) {
    const rows = st.students
      .map(function (s) { return { s: s, t: st.tot.get(s.id) }; })
      .filter(function (d) { return d.t.n > 0; })
      .sort(function (a, b) { return b.t.n - a.t.n || cmpRo(a.s.name, b.s.name); });
    const zero = st.students.filter(function (s) { const t = st.tot.get(s.id); return !t.n && !t.errors; });
    const sc = niceScale(rows.length ? rows[0].t.n : 1);
    fill(st.els.overall, 
      h('div', { class: 'panel-head' },
        h('div', null,
          h('h2', { class: 'h2', id: 'titlu-incercari' }, 'Încercări la toate testele'),
          h('p', { class: 'sub' }, 'Totalul pe student, la toate cele ' + plural(st.course.quizzes.length, 'test', 'teste') + ' din curs. Fiecare test are pragul lui.'))),
      hbarChart({
        title: 'Câte teste a dat fiecare student',
        context: st.info.name + ', ' + st.group.name + '. Toate testele.', color: st.color,
        legend: [{ sw: 'sw-pass', text: 'promovate (fiecare test cu pragul lui)' }, { sw: 'sw-below', text: 'sub prag' }],
        rows: rows.map(function (d) {
          const ungraded = d.t.n - d.t.pass - d.t.below;
          return {
            label: d.s.name, value: String(d.t.n),
            segs: [{ v: d.t.pass, cls: 'seg-pass' }, { v: d.t.below + Math.max(0, ungraded), cls: 'seg-below' }],
            aria: d.s.name + ': ' + plural(d.t.n, 'încercare', 'încercări') + ', ' + plural(d.t.pass, 'promovată', 'promovate'),
            tip: [d.s.name, plural(d.t.n, 'încercare', 'încercări') + ' la ' + plural(d.t.tests, 'test', 'teste') + ' din ' + st.course.quizzes.length, 'Promovate: ' + d.t.pass + ' · sub prag: ' + d.t.below, 'Ultima: ' + fmtDateTime(d.t.last)],
            onClick: function () { openStudent(st, d.s.id); }
          };
        }),
        max: sc.max, ticks: sc.ticks,
        emptyText: 'Nimeni din grupă nu a dat încă vreun test.',
        foot: zero.length ? 'Fără nicio încercare: ' + namesList(zero, 15) + '.' : null
      }));
  }

  // ------------------------------------------------------------------ Evoluția pe săptămâni
  // Totul se calculează din datele la care s-au terminat încercările, deci merge și pentru săptămâni trecute.
  function weekStart(off) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - (d.getDay() + 6) % 7 + off * 7);
    return Math.floor(d.getTime() / 1000);
  }
  function weekLabel(off) {
    const f = function (ts) { return fmtDate(ts).slice(0, 5); };
    const range = f(weekStart(off)) + ' – ' + f(weekStart(off + 1) - 43200);
    return off === 0 ? 'Săptămâna aceasta, ' + range : off === -1 ? 'Săptămâna precedentă, ' + range : range;
  }

  function evoValue(st, s, cut) {
    const e = st.evo;
    if (e.metric === 'avg') {
      const q = st.course.quizzes.find(function (x) { return x.id === e.qid; });
      const x = stat(q, s, cut);
      return x && !x.error && x.avg3 != null ? Math.round(x.avg3 * 10) / 10 : 0;
    }
    let v = 0;
    st.course.quizzes.forEach(function (q) {
      const x = stat(q, s, cut);
      if (!x || x.error) return;
      v += e.metric === 'n' ? x.n : (x.pass > 0 ? 1 : 0);
    });
    return v;
  }

  function ranks(list, key) {
    const m = new Map();
    list.slice().sort(function (a, b) { return b[key] - a[key]; }).forEach(function (d, i, arr) {
      m.set(d.s.id, i && arr[i - 1][key] === d[key] ? m.get(arr[i - 1].s.id) : i + 1);
    });
    return m;
  }

  function renderEvo(st) {
    let first = Infinity;
    st.students.forEach(function (s) {
      st.course.quizzes.forEach(function (q) {
        const x = st.stats.get(q.id + ':' + s.id);
        if (x && !x.error && x.n && x.attempts[0].t) first = Math.min(first, x.attempts[0].t);
      });
    });
    if (first === Infinity) { st.els.evo.hidden = true; return; }
    st.els.evo.hidden = false;
    if (st.evoStop) st.evoStop();
    st.evo = st.evo || { off: 0, metric: 'pass', qid: st.qid, all: false };
    const e = st.evo;
    let minOff = 0;
    while (weekStart(minOff) > first && minOff > -260) minOff--;

    const CAP = 20, RH = 36;
    const rowEls = new Map();
    let timer = 0, spec = { rows: [], context: ' ' };

    const prevB = h('button', { class: 'btn btn-secondary btn-sm', type: 'button' }, '‹ Săptămâna precedentă');
    const nextB = h('button', { class: 'btn btn-secondary btn-sm', type: 'button' }, 'Următoarea ›');
    const play = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Redă evoluția');
    const label = h('p', { class: 'evo-week', 'aria-live': 'polite' });
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Ce se compară' });
    const sel = h('select', { class: 'select', id: 'evo-test' }, st.course.quizzes.map(function (q) { return h('option', { value: String(q.id), selected: q.id === e.qid }, q.name); }));
    const selWrap = h('label', { class: 'tool-label', for: 'evo-test' }, 'Test', sel);
    const summary = h('div', { class: 'evo-summary' });
    const plot = h('div', { class: 'evo-plot', role: 'list', 'aria-label': 'Evoluția studenților' });
    const grid = h('div', { class: 'chart-grid', 'aria-hidden': 'true' });
    const axis = h('div', { class: 'chart-axis', 'aria-hidden': 'true' });
    const more = h('button', { class: 'btn-link evo-more', type: 'button', onclick: function () { e.all = !e.all; draw(); } });
    const legend = h('ul', { class: 'legend' },
      h('li', null, h('span', { class: 'sw sw-bar', 'aria-hidden': 'true' }), 'la începutul săptămânii'),
      h('li', null, h('span', { class: 'sw sw-pass', 'aria-hidden': 'true' }), 'câștigat în săptămâna aleasă'),
      h('li', null, h('b', null, '▲2'), ' = a urcat 2 locuri în grupă'));

    const row = function (s) {
      let r = rowEls.get(s.id);
      if (r) return r;
      r = { base: h('div', { class: 'evo-base' }), gain: h('div', { class: 'evo-gain' }), val: h('span', { class: 'crow-val' }), move: h('span', { class: 'evo-move' }), tip: [] };
      const area = h('div', { class: 'crow-area', tabindex: '0', role: 'img' }, r.base, r.gain, r.val);
      bindTip(area, function () { return r.tip; });
      r.area = area;
      r.el = h('div', { class: 'crow evo-row', role: 'listitem' },
        h('div', { class: 'evo-name' }, r.move, h('button', { class: 'crow-label', type: 'button', title: s.name, onclick: function () { openStudent(st, s.id); } }, s.name)), area);
      rowEls.set(s.id, r);
      return r;
    };

    function draw() {
      const cut0 = weekStart(e.off), cut1 = weekStart(e.off + 1);
      const data = st.students.map(function (s) { return { s: s, a: evoValue(st, s, cut0), b: evoValue(st, s, cut1) }; });
      const ra = ranks(data, 'a'), rb = ranks(data, 'b');
      data.forEach(function (d) { d.diff = Math.round((d.b - d.a) * 10) / 10; d.move = ra.get(d.s.id) - rb.get(d.s.id); });
      data.sort(function (x, y) { return y.b - x.b || y.diff - x.diff || cmpRo(x.s.name, y.s.name); });
      const active = data.filter(function (d) { return d.b > 0 || d.a > 0; });
      const shown = e.all ? active : active.slice(0, CAP);
      const up = data.filter(function (d) { return d.diff > 0; }).sort(function (x, y) { return y.diff - x.diff || cmpRo(x.s.name, y.s.name); });

      // scara rămâne aceeași în toate săptămânile, ca barele să se poată compara
      let sc;
      if (e.metric === 'avg') sc = { max: 100, ticks: [0, 25, 50, 75, 100] };
      else if (e.metric === 'pass') { const n = st.course.quizzes.length; sc = niceScale(n); sc.max = Math.max(sc.max, n); }
      else sc = niceScale(Math.max.apply(null, st.students.map(function (s) { return st.tot.get(s.id).n; })));
      const q = st.course.quizzes.find(function (x) { return x.id === e.qid; });
      const thr = e.metric === 'avg' ? q.pass : null;
      fill(grid, sc.ticks.map(function (v) { return h('div', { class: 'gl', style: { left: pct(v, sc.max) } }); }),
        thr != null ? [h('div', { class: 'th', style: { left: pct(thr, sc.max) } }), h('div', { class: 'th-label', style: { left: pct(thr, sc.max) } }, 'prag ' + fmt(thr))] : null);
      fill(axis, sc.ticks.map(function (v) { return h('span', { style: { left: pct(v, sc.max) } }, fmt(v)); }));

      fill(seg, [['pass', 'Teste promovate'], ['avg', 'Media celor mai bune 3'], ['n', 'Încercări']].map(function (m) {
        return h('button', { type: 'button', 'aria-pressed': String(e.metric === m[0]), onclick: function () { e.metric = m[0]; draw(); } }, m[1]);
      }));
      selWrap.hidden = e.metric !== 'avg';
      label.textContent = weekLabel(e.off);
      prevB.disabled = e.off <= minOff;
      nextB.disabled = e.off >= 0;

      const sign = function (d) { return (d > 0 ? '+' : '−') + fmt(Math.abs(d)); };
      const keep = new Set();
      const fresh = [];
      shown.forEach(function (d, i) {
        const isNew = !rowEls.has(d.s.id) || !rowEls.get(d.s.id).el.isConnected;
        const r = row(d.s);
        keep.add(d.s.id);
        if (isNew) { fresh.push(r); r.base.style.width = '0%'; r.gain.style.width = '0%'; r.gain.style.left = '0%'; r.val.style.left = '0%'; r.el.style.transform = 'translateY(' + i * RH + 'px)'; r.el.style.opacity = '0'; plot.append(r.el); }
        r.next = function () {
          const base = Math.min(d.a, d.b);
          r.base.style.width = pct(base, sc.max);
          r.gain.style.left = pct(base, sc.max);
          r.gain.style.width = pct(Math.max(0, d.diff), sc.max);
          r.val.style.left = pct(d.b, sc.max);
          r.el.style.opacity = '1';
          r.el.style.transform = 'translateY(' + i * RH + 'px)';
        };
        fill(r.val, fmt(d.b), d.diff ? h('b', { class: d.diff > 0 ? 'up' : 'down' }, ' ' + sign(d.diff)) : null);
        r.move.textContent = d.move > 0 ? '▲' + d.move : d.move < 0 ? '▼' + -d.move : '';
        r.move.className = 'evo-move ' + (d.move > 0 ? 'up' : d.move < 0 ? 'down' : '');
        r.el.classList.toggle('adv', d.diff > 0);
        r.tip = [d.s.name, 'La început: ' + fmt(d.a) + ' · la sfârșit: ' + fmt(d.b), 'Locul ' + ra.get(d.s.id) + ' → locul ' + rb.get(d.s.id)];
        r.area.setAttribute('aria-label', d.s.name + ': de la ' + fmt(d.a) + ' la ' + fmt(d.b));
      });
      rowEls.forEach(function (r, id) { if (!keep.has(id)) r.el.remove(); });
      if (fresh.length) void plot.offsetHeight;
      shown.forEach(function (d) { rowEls.get(d.s.id).next(); });
      plot.style.height = 24 + shown.length * RH + 'px';
      more.hidden = active.length <= CAP;
      more.textContent = e.all ? 'Arată doar primii ' + CAP : 'Arată toți cei ' + active.length;

      const what = e.metric === 'avg' ? 'Media celor mai bune 3 la ' + q.name : e.metric === 'n' ? 'Încercări la toate testele' : 'Teste promovate din ' + st.course.quizzes.length;
      fill(summary,
        h('p', { class: 'evo-count' }, up.length ? plural(up.length, 'student a avansat', 'studenți au avansat') + ' din ' + st.students.length : 'Nimeni nu a avansat în această săptămână.'),
        up.length ? h('div', { class: 'chips' }, up.slice(0, 8).map(function (d) {
          return h('button', { class: 'chip pass', type: 'button', onclick: function () { openStudent(st, d.s.id); } }, d.s.name + ' ' + sign(d.diff));
        }), up.length > 8 ? h('span', { class: 'chip' }, 'și încă ' + (up.length - 8)) : null) : null);

      spec = {
        title: 'Evoluția: ' + weekLabel(e.off).replace(/^S/, 's'), context: st.info.name + ', ' + st.group.name + '. ' + what + '.', color: st.color,
        legend: [{ sw: 'sw-bar', text: 'la începutul săptămânii' }, { sw: 'sw-pass', text: 'câștigat în această săptămână' }],
        rows: shown.map(function (d) { return { label: d.s.name, value: fmt(d.b) + (d.diff ? ' ' + sign(d.diff) : ''), segs: [{ v: Math.min(d.a, d.b), cls: 'seg-main' }, { v: Math.max(0, d.diff), cls: 'seg-gain' }] }; }),
        max: sc.max, ticks: sc.ticks, threshold: thr
      };
    }

    const stop = function () { clearInterval(timer); timer = 0; play.textContent = 'Redă evoluția'; };
    st.evoStop = stop;
    const go = function (off) { stop(); e.off = Math.max(minOff, Math.min(0, off)); draw(); };
    prevB.addEventListener('click', function () { go(e.off - 1); });
    nextB.addEventListener('click', function () { go(e.off + 1); });
    sel.addEventListener('change', function () { e.qid = +sel.value; draw(); });
    play.addEventListener('click', function () {
      if (timer) { stop(); return; }
      e.off = Math.max(minOff, -11);
      play.textContent = 'Oprește';
      draw();
      timer = setInterval(function () {
        if (!plot.isConnected || e.off >= 0) { stop(); return; }
        e.off++;
        draw();
        if (e.off >= 0) stop();
      }, 1600);
    });

    fill(st.els.evo,
      h('div', { class: 'panel-head' },
        h('div', null,
          h('h2', { class: 'h2', id: 'titlu-evo' }, 'Cine a avansat'),
          h('p', { class: 'sub' }, 'Cum s-au schimbat rezultatele de la o săptămână la alta. „Redă evoluția” trece prin ultimele 12 săptămâni.')),
        h('div', { class: 'panel-tools' }, seg, selWrap)),
      h('div', { class: 'evo-nav' }, prevB, label, nextB, play),
      summary, legend);
    draw();
    const fig = h('figure', { class: 'chart evo' }, h('div', { class: 'evo-body' }, grid, plot), axis, more);
    st.els.evo.append(exportable(fig, function () { return spec; }));
    if (!fig.classList.contains('can-save')) { fig.classList.add('can-save'); }
  }

  function exportCsv(st) {
    const qs = st.course.quizzes;
    const esc = function (v) { const s = v == null ? '' : String(v); return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const num = function (v) { return v == null ? '' : String(Math.round(v * 10) / 10).replace('.', ','); };
    const header = ['Student', 'Email'];
    qs.forEach(function (q) { header.push(q.name + ' - media celor mai bune 3', q.name + ' - cea mai bună', q.name + ' - încercări'); });
    header.push('Total încercări');
    const lines = [header.map(esc).join(';')];
    st.students.forEach(function (s) {
      const row = [s.name, s.email];
      qs.forEach(function (q) {
        const x = st.stats.get(q.id + ':' + s.id);
        if (!x || x.error) row.push('', '', '');
        else row.push(num(x.avg3), num(x.best), String(x.n));
      });
      row.push(String(st.tot.get(s.id).n));
      lines.push(row.map(esc).join(';'));
    });
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: 'rapoarte_' + slug(st.info.short || st.info.name) + '_' + slug(st.group.name) + '_' + new Date().toISOString().slice(0, 10) + '.csv' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  // ------------------------------------------------------------------ Fișa studentului
  let drawerEls = null;
  function closeDrawer(silent, keepHistory) {
    if (!drawerEls) return;
    dropLayer(drawerEls.layer, keepHistory);
    drawerEls.backdrop.remove();
    drawerEls.drawer.remove();
    document.removeEventListener('keydown', drawerEls.onKey, true);
    const prev = drawerEls.prev;
    drawerEls = null;
    if (!silent && prev && prev.focus && document.contains(prev)) prev.focus();
  }

  function openStudent(st, sid) {
    closeDrawer(true);
    const s = st.students.find(function (x) { return x.id === sid; });
    if (!s) return;
    const body = h('div', { class: 'drawer-body' }, loadingBox('Se încarcă…'));
    const closeBtn = h('button', { class: 'btn btn-secondary btn-sm drawer-close', type: 'button', onclick: function () { closeDrawer(); } }, 'Închide');
    const title = h('h2', { class: 'h2', id: 'fisa-titlu' }, s.name);
    const facts = h('p', { class: 'facts' });
    const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'fisa-titlu' },
      h('div', { class: 'drawer-head' }, h('div', null, h('p', { class: 'eyebrow', style: { color: 'var(--c)' } }, 'Fișa studentului'), title, facts), closeBtn),
      body);
    drawer.style.setProperty('--c', st.color);
    const backdrop = h('div', { class: 'backdrop', onclick: function () { closeDrawer(); } });
    const onKey = function (e) { if (e.key === 'Escape' && !document.querySelector('.modal-wrap')) { e.preventDefault(); closeDrawer(); } };
    drawerEls = { drawer: drawer, backdrop: backdrop, onKey: onKey, prev: document.activeElement };
    document.body.append(backdrop, drawer);
    drawerEls.layer = pushLayer(function () { closeDrawer(); });
    document.addEventListener('keydown', onKey, true);
    closeBtn.focus();

    fetchUsers([s.id]).catch(function () { return []; }).then(function (list) {
      if (!drawerEls || drawerEls.drawer !== drawer) return;
      const u = list[0] || { id: s.id, name: s.name, email: s.email, lastaccess: s.lastaccess, suspended: s.suspended };
      s.suspended = u.suspended;
      const tot = st.tot.get(s.id);
      fill(facts, 
        u.email ? h('span', null, u.email) : null,
        h('span', null, 'Ultima accesare: ', h('b', null, u.lastaccess ? fmtDateTime(u.lastaccess) : 'niciodată')),
        h('span', null, 'Încercări: ', h('b', null, String(tot.n))),
        u.suspended ? h('span', { class: 'badge badge-warn' }, 'cont suspendat') : null);

      const rows = st.course.quizzes.map(function (q) {
        const x = st.stats.get(q.id + ':' + s.id);
        if (!x || x.error) return h('tr', null, h('td', null, q.name), h('td', { colspan: '4', class: 'small' }, 'Nu s-au putut citi încercările.'));
        return h('tr', null,
          h('td', null, q.name, q.hidden ? h('span', { class: 'small muted' }, ' (ascuns)') : null),
          h('td', { class: 'num' }, String(x.n)),
          h('td', { class: 'num' }, fmt(x.best)),
          h('td', { class: 'num' }, fmt(x.avg3), x.top.length && x.top.length < 3 ? h('span', { class: 'small muted' }, ' (' + x.top.length + '/3)') : null),
          h('td', null, x.attempts.length ? h('div', { class: 'chips' }, x.attempts.map(function (a) {
            return h('span', { class: 'chip ' + (a.g == null ? '' : a.g >= q.pass - 1e-9 ? 'pass' : 'below'), title: fmtDateTime(a.t) }, (a.g == null ? 'nenotat' : fmt(a.g)) + ' · ' + fmtDate(a.t).slice(0, 5));
          })) : h('span', { class: 'muted small' }, '—')));
      });

      const actions = [];
      const after = function (changed) { if (changed) { closeDrawer(true); rerender(); } };
      actions.push(h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: async function () { after(await actSuspend(u, !u.suspended)); } }, u.suspended ? 'Reactivează contul' : 'Suspendă contul'));
      if (st.group.cohort) {
        actions.push(h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: async function () { after(await actRemoveFromCohort(u, st.group.cohort)); } }, 'Scoate din ' + st.group.cohort.name));
      }
      actions.push(h('button', { class: 'btn btn-danger-outline btn-sm', type: 'button', onclick: async function () { after(await actDeleteUser(u)); } }, 'Șterge contul'));

      fill(body, 
        h('table', { class: 'list list-fisa' },
          h('thead', null, h('tr', null, h('th', null, 'Test'), h('th', { class: 'num' }, 'Încercări'), h('th', { class: 'num' }, 'Cea mai bună'), h('th', { class: 'num' }, 'Media top 3'), h('th', null, 'Toate notele (zi.lună)'))),
          h('tbody', null, rows)),
        h('div', { class: 'danger-zone', style: { marginTop: '1.5rem' } },
          h('p', { class: 'h3' }, 'Administrare'),
          h('p', null, 'Suspendarea se poate anula. Ștergerea contului este definitivă.'),
          h('div', { class: 'actions' }, actions)));
    });
  }

  // ------------------------------------------------------------------ Cohorte (administrare)
  async function getAllEnrolments(courses) {
    const missing = courses.filter(function (c) { return !cache.enrolIds.has(c.id); });
    await Promise.all(missing.map(function (c) {
      return ws('core_enrol_get_enrolled_users', { courseid: c.id, options: [{ name: 'userfields', value: 'id' }] })
        .then(function (users) { cache.enrolIds.set(c.id, new Set((users || []).map(function (u) { return u.id; }))); })
        .catch(function () { cache.enrolIds.set(c.id, new Set()); });
    }));
  }

  function cohortCourses(cohort, courses) {
    return courses.map(function (c) {
      const set = cache.enrolIds.get(c.id) || new Set();
      let n = 0;
      cohort.members.forEach(function (id) { if (set.has(id)) n++; });
      return { c: c, n: n };
    }).filter(function (x) { return x.n > 0; });
  }

  async function viewAdmin(t) {
    shell('cohorte', [{ text: 'Cursuri', href: '#/' }, { text: 'Cohorte' }], loadingBox('Se încarcă cohortele…'));
    try {
      const r = await Promise.all([getCohorts(), getCourses()]);
      await getAllEnrolments(r[1]);
      if (t !== routeToken) return;
      const cohorts = r[0], courses = r[1];
      const search = h('input', { class: 'input', id: 'cauta-cohorta', type: 'search', placeholder: 'Caută după nume sau cod', autocomplete: 'off' });
      const tbody = h('tbody');
      const open = new Set();

      const count = h('span', { class: 'muted small' });
      const draw = function () {
        const q = norm(search.value);
        const zon = zoneOn();
        const inScope = cohorts.filter(function (c) { return !zon || inZone(c); });
        count.textContent = zon ? inScope.length + ' din ' + plural(cohorts.length, 'cohortă', 'cohorte') : plural(cohorts.length, 'cohortă', 'cohorte') + ', toate zonele';
        fill(tbody);
        inScope.filter(function (c) { return !q || norm(c.name).includes(q) || norm(c.idnumber).includes(q); }).forEach(function (co) {
          const inCourses = cohortCourses(co, courses);
          const coursesText = inCourses.map(function (x) { return x.c.name + ' (' + x.n + ')'; }).join(', ');
          const toggle = h('button', { class: 'btn btn-secondary btn-sm', type: 'button', 'aria-expanded': String(open.has(co.id)) }, open.has(co.id) ? 'Ascunde membrii' : 'Membrii');
          const del = h('button', { class: 'btn btn-danger-outline btn-sm', type: 'button' }, 'Șterge cohorta');
          toggle.addEventListener('click', function () { if (open.has(co.id)) open.delete(co.id); else open.add(co.id); draw(); });
          del.addEventListener('click', async function () {
            if (await actDeleteCohort(co, coursesText)) { const i = cohorts.indexOf(co); if (i >= 0) cohorts.splice(i, 1); open.delete(co.id); draw(); }
          });
          tbody.append(h('tr', { class: 'cohort-row' },
            h('td', null, h('b', null, co.name), co.idnumber && co.idnumber !== co.name ? h('div', { class: 'small muted' }, co.idnumber) : null),
            h('td', { class: 'num' }, String(co.members.size)),
            h('td', { class: 'small' }, inCourses.length ? inCourses.map(function (x) { return h('div', null, x.c.name + ' · ' + x.n); }) : h('span', { class: 'muted' }, 'în niciun curs')),
            h('td', null, h('div', { class: 'row-actions' }, toggle, del))));
          if (open.has(co.id)) {
            const box = h('div', { class: 'members-box' }, loadingBox('Se încarcă membrii…'));
            tbody.append(h('tr', { class: 'members-row' }, h('td', { colspan: '4' }, box)));
            fetchUsers(Array.from(co.members)).then(function (users) {
              users.sort(function (a, b) { return cmpRo(a.name, b.name); });
              if (!users.length) { fill(box, h('p', { class: 'empty' }, 'Cohorta nu are membri.')); return; }
              fill(box, h('table', { class: 'list' },
                h('thead', null, h('tr', null, h('th', null, 'Nume'), h('th', null, 'Email'), h('th', null, 'Ultima accesare'), h('th', null, ''))),
                h('tbody', null, users.map(function (u) {
                  const redraw = function (changed) { if (changed) draw(); };
                  return h('tr', null,
                    h('td', null, u.name, u.suspended ? [' ', h('span', { class: 'badge badge-warn' }, 'suspendat')] : null),
                    h('td', { class: 'small' }, u.email),
                    h('td', { class: 'small' }, u.lastaccess ? fmtDate(u.lastaccess) : 'niciodată'),
                    h('td', null, h('div', { class: 'row-actions' },
                      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: async function () { redraw(await actSuspend(u, !u.suspended)); } }, u.suspended ? 'Reactivează' : 'Suspendă'),
                      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: async function () { redraw(await actRemoveFromCohort(u, co)); } }, 'Scoate'),
                      h('button', { class: 'btn btn-danger-outline btn-sm', type: 'button', onclick: async function () { redraw(await actDeleteUser(u)); } }, 'Șterge contul'))));
                }))));
            }).catch(function (e) { fill(box, h('div', { class: 'error-box' }, e.message)); });
          }
        });
        if (!tbody.children.length) tbody.append(h('tr', null, h('td', { colspan: '4', class: 'empty' }, 'Nicio cohortă nu se potrivește.')));
      };
      search.addEventListener('input', draw);

      shell('cohorte', [{ text: 'Cursuri', href: '#/' }, { text: 'Cohorte' }], h('div', null,
        pageHead({ eyebrow: 'Administrare', title: 'Cohorte', sub: 'Toate cohortele din Moodle, inclusiv cele adăugate de alte filiale. Coloana „Cursuri” arată câți membri ai cohortei sunt înscriși la fiecare curs.' }),
        h('div', { class: 'admin-tools' }, h('label', { class: 'sr-only', for: 'cauta-cohorta' }, 'Caută cohorta'), search, zoneSwitch(function () { draw(); }), count),
        h('div', { class: 'panel', style: { padding: '0', overflow: 'auto' } },
          h('table', { class: 'list list-cohorte' },
            h('thead', null, h('tr', null, h('th', null, 'Cohortă'), h('th', { class: 'num' }, 'Membri'), h('th', null, 'Cursuri'), h('th', null, h('span', { class: 'sr-only' }, 'Acțiuni')))),
            tbody))));
      draw();
    } catch (e) { showError(t, e, 'cohorte'); }
  }

  // ------------------------------------------------------------------ Navigare
  let routeToken = 0;
  async function route(keepScroll) {
    hideTip();
    closeDrawer(true);
    if (!session) { renderLogin(); return; }
    const y = window.scrollY;
    const t = ++routeToken;
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(function (p) { try { return decodeURIComponent(p); } catch (e) { return p; } });
    if (parts[0] === 'cohorte') await viewAdmin(t);
    else if (parts[0] === 'curs' && parts[1] && !isNaN(+parts[1])) {
      const cid = +parts[1];
      if (parts[2] === 'grupa' && parts[3]) await viewDashboard(t, cid, parts[3], parts[4] === 'test' && parts[5] ? +parts[5] : null);
      else await viewCourse(t, cid);
    } else await viewCourses(t);
    if (keepScroll === true && t === routeToken) window.scrollTo(0, y);
  }
  function rerender() { route(true); }

  window.addEventListener('hashchange', function () { window.scrollTo(0, 0); route(false); });
  route();
})();
