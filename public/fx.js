// Visual effects shared by the pages: serif headings, film grain, softer glass, pill buttons,
// blur-up reveals, scrambling labels, tilt with glare, magnetic buttons, a glowing cursor and
// circle reveals for panels. Everything that moves is skipped with "reduce motion" turned on,
// and the pointer effects only run with a mouse or trackpad.
(() => {
  const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FINE = matchMedia('(pointer: fine)').matches;
  const EASE = 'cubic-bezier(.22,1,.36,1)';

  const noise = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .9 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>";
  const css = `
  @font-face { font-family: "Instrument Serif"; src: url(/fonts/instrument-serif.woff2) format("woff2"); font-weight: 400; font-style: normal; font-display: swap; }
  @font-face { font-family: "Instrument Serif"; src: url(/fonts/instrument-serif-italic.woff2) format("woff2"); font-weight: 400; font-style: italic; font-display: swap; }
  :root { --serif: "Instrument Serif", "Iowan Old Style", Georgia, serif; --ease: ${EASE}; }

  /* big serif headings, with a gradient italic accent */
  .brand h1, .stagehead h2, .cardhead h2, .sheethead h2, .dbox h2, .serif { font-family: var(--serif) !important; font-weight: 400 !important; letter-spacing: -.01em; }
  .brand h1 { font-size: 26px !important; line-height: 1 !important; }
  .stagehead h2 { font-size: 34px !important; line-height: 1 !important; }
  .cardhead h2 { font-size: 28px !important; }
  .sheethead h2 { font-size: 28px !important; }
  .dbox h2 { font-size: 30px !important; line-height: 1.05; }
  .dbox h2 .muted, .cardhead h2 .muted { font-family: var(--sans); }
  h1 em, h2 em { font-style: italic; background: linear-gradient(100deg, var(--p1), var(--p2) 60%, var(--p3)); -webkit-background-clip: text; background-clip: text; color: transparent; padding-right: .06em; }
  .label { letter-spacing: .22em !important; font-weight: 600; }

  /* glass: stronger blur, a fine top highlight and a long soft shadow */
  .glass { background: rgba(16,13,34,.6) !important; -webkit-backdrop-filter: blur(22px) saturate(1.35) !important; backdrop-filter: blur(22px) saturate(1.35) !important; border-radius: 24px !important;
    box-shadow: 0 1px 0 rgba(255,255,255,.09) inset, 0 30px 60px -30px rgba(0,0,0,.75), 0 12px 30px -16px rgba(0,0,0,.5) !important; }
  .card, .dbox, .agentcard, .panel, .rj { box-shadow: 0 1px 0 rgba(255,255,255,.07) inset, 0 30px 60px -32px rgba(0,0,0,.7); }
  .dbox { -webkit-backdrop-filter: blur(24px) saturate(1.3); backdrop-filter: blur(24px) saturate(1.3); background: rgba(18,15,38,.86) !important; }
  header { box-shadow: 0 1px 0 rgba(255,255,255,.05) inset; }

  /* pill buttons that drift toward the pointer */
  .btn { border-radius: 999px !important; transition: translate .55s var(--ease), background .25s, border-color .25s, filter .25s; }
  .btn.primary { box-shadow: 0 10px 30px -12px rgba(244,114,182,.6), 0 1px 0 rgba(255,255,255,.25) inset; }

  /* film grain over everything */
  .fx-grain { position: fixed; inset: -50%; width: 200%; height: 200%; z-index: 60; pointer-events: none; opacity: .055; mix-blend-mode: overlay;
    background-image: url("${noise}"); animation: fx-grain 1.2s steps(6) infinite; }
  @keyframes fx-grain { 0% { transform: translate(0,0); } 20% { transform: translate(-3%,2%); } 40% { transform: translate(2%,-3%); } 60% { transform: translate(-2%,-1%); } 80% { transform: translate(3%,3%); } 100% { transform: translate(0,0); } }

  /* glowing cursor */
  .fx-blob { position: fixed; left: 0; top: 0; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; z-index: 70; pointer-events: none; opacity: 0;
    background: radial-gradient(circle at 35% 35%, rgba(255,255,255,.9), rgba(167,139,250,.55) 55%, rgba(244,114,182,.12)); mix-blend-mode: screen;
    transition: opacity .3s, width .45s var(--ease), height .45s var(--ease), margin .45s var(--ease); }
  .fx-blob.on { opacity: .75; } .fx-blob.big { width: 62px; height: 62px; margin: -31px 0 0 -31px; opacity: .3; }

  /* tilt with a glare that follows the pointer */
  .tilt { position: relative; transition: transform .7s var(--ease), border-color .2s; will-change: transform; }
  .tilt::after { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; opacity: 0; transition: opacity .4s;
    background: radial-gradient(circle at var(--gx, 50%) var(--gy, 50%), rgba(255,255,255,.14), transparent 55%); }
  .tilt:hover::after { opacity: 1; }
  @media (prefers-reduced-motion: reduce) { .fx-grain, .fx-blob { display: none; } }`;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));

  const ready = (fn) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn) : fn());
  ready(() => document.body.append(Object.assign(document.createElement('div'), { className: 'fx-grain', ariaHidden: 'true' })));

  // ---- blur-up reveal: slides up from blurred to sharp. Uses translate/scale, so it never fights an element's own transform. ----
  function reveal(el, delay = 0) {
    if (REDUCE || !el || !el.animate) return;
    el.animate([{ opacity: 0, translate: '0 36px', scale: '.97', filter: 'blur(14px)' }, { opacity: 1, translate: '0 0', scale: '1', filter: 'blur(0)' }],
      { duration: 1100, delay, easing: EASE, fill: 'backwards' });
  }
  const revealAll = (els, step = 70, start = 0) => [...els].forEach((el, i) => reveal(el, start + i * step));

  // ---- scramble: letters shuffle into place ----
  const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+/<>';
  const running = new WeakMap();
  function scramble(el, ms = 650) {
    if (REDUCE || !el) return;
    const final = running.get(el) || el.textContent;
    if (!final.trim()) return;
    running.set(el, final);
    if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', final);
    const t0 = performance.now();
    const frame = (t) => {
      if (running.get(el) !== final) return;
      const p = Math.min(1, (t - t0) / ms), keep = Math.floor(p * final.length);
      el.textContent = [...final].map((c, i) => (i < keep || c === ' ' ? c : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join('');
      if (p < 1) requestAnimationFrame(frame); else { el.textContent = final; running.delete(el); }
    };
    requestAnimationFrame(frame);
  }

  // ---- circle reveal: a panel opens as a circle growing from where you clicked ----
  let lastPoint = null;
  addEventListener('pointerdown', (e) => { lastPoint = { x: e.clientX, y: e.clientY }; }, true);
  addEventListener('keydown', () => { lastPoint = null; }, true);
  function circle(el) {
    if (REDUCE || !el || !el.animate) return;
    const r = el.getBoundingClientRect();
    const src = lastPoint || (() => { const a = document.activeElement?.getBoundingClientRect(); return a ? { x: a.left + a.width / 2, y: a.top + a.height / 2 } : { x: r.right, y: r.top }; })();
    const x = Math.round(src.x - r.left), y = Math.round(src.y - r.top);
    el.animate([{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${Math.hypot(r.width, r.height) * 1.1}px at ${x}px ${y}px)` }], { duration: 800, easing: EASE });
  }
  // A side sheet: shown straight away (no slide), then revealed as a circle, its contents rising in.
  function openSheet(el) {
    if (REDUCE || !el) return;
    el.style.transition = 'none';
    requestAnimationFrame(() => { circle(el); setTimeout(() => { el.style.transition = ''; }, 820); });
    revealAll(el.querySelectorAll('.sheetbody > *, .gitem:nth-child(-n+14)'), 45, 120);
  }
  function openDialog(el) {
    const box = el && el.querySelector('.dbox');
    if (REDUCE || !box) return;
    circle(box);
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
  }

  // ---- pointer effects: glowing cursor, magnetic buttons, tilt with glare ----
  if (FINE && !REDUCE) {
    const blob = Object.assign(document.createElement('div'), { className: 'fx-blob', ariaHidden: 'true' });
    ready(() => document.body.append(blob));
    let bx = innerWidth / 2, by = innerHeight / 2, tx = bx, ty = by, mag = null, tilted = null;
    const HOT = 'a, button, input, select, textarea, summary, label, [role="switch"]';
    addEventListener('pointermove', (e) => {
      tx = e.clientX; ty = e.clientY; blob.classList.add('on');
      blob.classList.toggle('big', !!e.target.closest?.(HOT));
      const b = e.target.closest?.('.btn:not(:disabled)');
      if (mag && mag !== b) { mag.style.translate = ''; mag = null; }
      if (b) { const r = b.getBoundingClientRect(); b.style.translate = `${((e.clientX - r.left - r.width / 2) * 0.22).toFixed(1)}px ${((e.clientY - r.top - r.height / 2) * 0.32).toFixed(1)}px`; mag = b; }
      const t = e.target.closest?.('.tilt');
      if (tilted && tilted !== t) { tilted.style.transform = ''; tilted = null; }
      if (t) {
        const r = t.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        t.style.transform = `perspective(900px) rotateX(${((0.5 - y) * 7).toFixed(2)}deg) rotateY(${((x - 0.5) * 9).toFixed(2)}deg)`;
        t.style.setProperty('--gx', `${(x * 100).toFixed(1)}%`); t.style.setProperty('--gy', `${(y * 100).toFixed(1)}%`);
        tilted = t;
      }
    }, { passive: true });
    document.addEventListener('pointerleave', () => { blob.classList.remove('on'); }, true);
    (function loop() {
      bx += (tx - bx) * 0.18; by += (ty - by) * 0.18;
      blob.style.transform = `translate3d(${bx.toFixed(1)}px, ${by.toFixed(1)}px, 0)`;
      requestAnimationFrame(loop);
    })();
  }

  window.fx = { reveal, revealAll, scramble, openSheet, openDialog, REDUCE };
})();
