/* Animația paginii de autentificare.
 * Fiecare punct e o încercare care urcă spre nota maximă. Linia aurie e pragul de promovare:
 * nota 70 din 100, deci la 70% din înălțime, numărând de jos. Punctele care trec de ea
 * se aprind în auriu și se leagă între ele. Cursorul le împinge ușor.
 */
'use strict';
window.LoginFx = (function () {
  const GOLD = '246,190,69';
  const BLUE = '92,160,226';
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let canvas = null, ctx = null, W = 0, H = 0, dpr = 1, raf = 0, last = 0, t0 = 0;
  let parts = [];
  const mouse = { x: -1e4, y: -1e4 };

  function thresholdY() { return Math.round(H * 0.30) + 0.5; }

  function spawn(p, initial) {
    p.x = Math.random() * W;
    p.y = initial ? Math.random() * H : H + 10 + Math.random() * 60;
    p.vy = -(0.22 + Math.random() * 0.85);
    p.vx = 0;
    p.r = 0.9 + Math.random() * 1.7;
    p.phase = Math.random() * Math.PI * 2;
    p.sway = 0.3 + Math.random() * 0.7;
    p.passed = p.y < thresholdY();
    p.flash = 0;
    return p;
  }

  function resize() {
    if (!canvas) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const target = Math.max(40, Math.min(180, Math.round(W * H / 6500)));
    while (parts.length < target) parts.push(spawn({}, true));
    parts.length = target;
    parts.forEach(function (p) { p.passed = p.y < thresholdY(); });
    if (reduce) draw(0);
  }

  function update(dt, t) {
    const ty = thresholdY();
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const prevY = p.y;
      const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
      if (d2 < 14400) {
        const d = Math.sqrt(d2) || 1;
        const f = (1 - d / 120);
        p.vx += (dx / d) * f * 0.55;
        p.y += (dy / d) * f * 1.4 * dt;
      }
      p.vx *= 0.93;
      p.x += (Math.sin(t * 0.0011 * p.sway + p.phase) * 0.22 + p.vx) * dt;
      p.y += p.vy * dt;
      if (!p.passed && prevY >= ty && p.y < ty) { p.passed = true; p.flash = 1; }
      else if (p.passed && p.y >= ty) p.passed = false;
      if (p.flash > 0) p.flash = Math.max(0, p.flash - 0.018 * dt);
      if (p.y < -30 || p.x < -30 || p.x > W + 30) spawn(p, false);
    }
  }

  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    const ty = thresholdY();

    // o lumină slabă deasupra pragului
    const band = ctx.createLinearGradient(0, ty - 140, 0, ty);
    band.addColorStop(0, 'rgba(' + GOLD + ',0)');
    band.addColorStop(1, 'rgba(' + GOLD + ',0.07)');
    ctx.fillStyle = band;
    ctx.fillRect(0, ty - 140, W, 140);

    // legăturile dintre încercările promovate
    const gold = parts.filter(function (p) { return p.passed; });
    ctx.lineWidth = 0.7;
    for (let i = 0; i < gold.length; i++) {
      for (let j = i + 1; j < gold.length; j++) {
        const a = gold[i], b = gold[j];
        const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 9000) {
          ctx.strokeStyle = 'rgba(' + GOLD + ',' + (0.22 * (1 - d2 / 9000)).toFixed(3) + ')';
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
    }

    // punctele, fiecare cu o dâră scurtă dedesubt
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const c = p.passed ? GOLD : BLUE;
      const a = p.passed ? 0.9 : 0.5;
      ctx.strokeStyle = 'rgba(' + c + ',' + (a * 0.3).toFixed(3) + ')';
      ctx.lineWidth = p.r * 0.8;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y - p.vy * 12); ctx.stroke();
      ctx.fillStyle = 'rgba(' + c + ',' + a + ')';
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      if (p.flash > 0) {
        ctx.strokeStyle = 'rgba(' + GOLD + ',' + (p.flash * 0.75).toFixed(3) + ')';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r + (1 - p.flash) * 18, 0, Math.PI * 2); ctx.stroke();
      }
    }

    // pragul
    ctx.save();
    ctx.shadowColor = 'rgba(' + GOLD + ',0.8)';
    ctx.shadowBlur = 12;
    ctx.strokeStyle = 'rgba(' + GOLD + ',0.95)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, ty); ctx.lineTo(W, ty); ctx.stroke();
    ctx.restore();
    ctx.fillStyle = 'rgba(' + GOLD + ',1)';
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('70', W - 20, ty - 10);
  }

  function frame(t) {
    if (!t0) t0 = t;
    const dt = last ? Math.min(3, (t - last) / 16.67) : 1;
    last = t;
    update(dt, t);
    draw(t);
    raf = requestAnimationFrame(frame);
  }

  function onMove(e) {
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
  }
  function onLeave() { mouse.x = -1e4; mouse.y = -1e4; }

  function start(el) {
    stop();
    canvas = el;
    ctx = canvas.getContext('2d');
    if (!ctx) { canvas = null; return; }
    parts = [];
    last = 0; t0 = 0;
    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    if (!reduce) raf = requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.removeEventListener('resize', resize);
    window.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerleave', onLeave);
    canvas = null; ctx = null; parts = [];
  }

  // Titlul se „decodează” o singură dată, la încărcare.
  function decode(el, text) {
    el.setAttribute('aria-label', text);
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    el.replaceChildren(span);
    if (reduce) { span.textContent = text; return; }
    const glyphs = 'ABCDEFGHIJKLMNOPRSTUVXZ0123456789';
    const start = performance.now();
    const dur = 1100;
    function step(now) {
      const p = Math.min(1, (now - start) / dur);
      let out = '';
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const at = (i / text.length) * 0.75;
        out += (ch === ' ' || p >= at + 0.25) ? ch : glyphs[(Math.random() * glyphs.length) | 0];
      }
      span.textContent = out;
      if (p < 1) requestAnimationFrame(step); else span.textContent = text;
    }
    requestAnimationFrame(step);
  }

  return { start: start, stop: stop, decode: decode };
})();
