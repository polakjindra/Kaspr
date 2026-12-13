// The overlay on the page: pointer tracking, drawing, and the pill.
(() => {
  if (window.__kaspr) return;
  window.__kaspr = true;

  const send = (cmd, data = {}) => chrome.runtime.sendMessage({ to: 'background', cmd, ...data }).catch(() => null);
  // 'thinking' too: a stroke finished just before Send must still arrive.
  const emit = (event) => (state === 'listening' || state === 'thinking') && send('events', { events: [event] });

  let state = 'idle';
  let startedAt = 0;
  let marks = 0;
  let shots = 0;
  let toolToggle = null; // 'point' | 'draw' | null (use the page normally)
  let shiftHeld = false;
  let altHeld = false;
  let overDock = false;
  let readyTimer = null;
  let stroke = null;
  let strokes = [];
  let pointer = null;
  let hovered = null;
  let heardAt = 0;
  let micLost = false;
  const cleanups = [];
  let marker = '#ff3b30';
  const isLight = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return (n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 150;
  };
  let keys = { point: 'v', draw: 'p', record: 'r' };

  // ---------------------------------------------------------------- UI

  const RANGES = {
    latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
    'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  };
  for (const [subset, unicodeRange] of Object.entries(RANGES)) {
    send('font', { subset }).then(async (data) => {
      if (!data) return;
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const font = new FontFace('Kaspr Geist', bytes, { weight: '100 900', unicodeRange });
      document.fonts.add(await font.load());
    }).catch(() => {});
  }

  // A copy left behind by a reloaded extension would sit on top of this one.
  document.querySelectorAll('div[data-kaspr]').forEach((old) => old.remove());

  const host = document.createElement('div');
  host.setAttribute('data-kaspr', '');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; font-family: "Kaspr Geist", "Segoe UI", system-ui, sans-serif; }
      canvas { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; }
      canvas.drawing { pointer-events: auto; cursor: crosshair; touch-action: none; }
      canvas.pointing { pointer-events: auto; cursor: pointer; }
      .dock { position: fixed; right: 24px; bottom: 24px; display: flex; user-select: none; }
      .pill { position: relative; display: flex; align-items: center; gap: 4px; padding: 8px; color: #fff; border-radius: 999px; pointer-events: auto; isolation: isolate; }
      .pill::before, .pill::after { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; }
      .pill::after { z-index: -2; box-shadow: 0 14px 36px rgb(0 0 0 / .2), 0 3px 8px rgb(0 0 0 / .14); transition: box-shadow .3s; }
      /* The fill is a layer too, so the close button can slide out from behind it. */
      .pill::before { z-index: -1; background: #1c1c1f; }
      svg { display: block; flex: none; fill: currentColor; shape-rendering: crispEdges; }
      .avatar { position: relative; display: grid; place-items: center; width: 48px; height: 40px; }
      .avatar svg { shape-rendering: geometricPrecision; }
      .thinking .avatar svg { animation: hop .6s steps(2) infinite; }
      @keyframes hop { 50% { transform: translateY(-3px); } }
      .time { position: relative; margin-right: 5px; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .pill > :not(.jelly) { flex: none; white-space: nowrap; }
      .msg { position: relative; overflow: hidden; text-overflow: ellipsis; padding: 0 12px 0 4px; font-size: 14px; max-width: 320px; }
      /* Spaced by what you see, not by the boxes: the icons sit well inside their
         40px buttons, the cat nearly fills its slot. */
      .divider { width: 1px; height: 24px; margin: 0 -2px 0 6px; background: #3a3a40; }
      .msg:not([hidden]) + .divider { margin-left: -2px; }
      button { position: relative; z-index: 1; display: flex; align-items: center; justify-content: center; gap: 8px; height: 40px; min-width: 40px; border: 0; border-radius: 999px; background: transparent; color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; transition: transform .12s, color .2s, background-color .3s; }
      button:active { transform: scale(.92); }
      .jelly { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; fill: #2f6bff; shape-rendering: geometricPrecision; pointer-events: none; }
      button[aria-pressed="true"] { background: #2f6bff; }
      /* Record and Send rest on a grey seat drawn under the jelly, so the one blue
         highlight can travel from the tools onto them. */
      .seat { position: absolute; height: 40px; border-radius: 999px; background: #2c2c30; pointer-events: none; }
      button.main { padding: 0 18px 0 14px; }
      button.send { padding: 0 18px; }
      .label { display: flex; align-items: center; justify-content: center; gap: 8px; }
      .rec { transition: background-color .25s; }
      .main.lit .rec { background: #fff; }
      /* Close is its own circle, as tall as the pill, that slides out beside the pill while you are
         on it. Visibility lingers, so the pointer has time to get across the gap. */
      button.close { position: absolute; z-index: -3; right: -62px; top: 0; width: 56px; height: 56px; min-width: 0; background: #1c1c1f; color: #fff; box-shadow: 0 14px 36px rgb(0 0 0 / .2), 0 3px 8px rgb(0 0 0 / .14); visibility: hidden; opacity: 0; transform: translateX(-52px) scale(.6); transition: transform .3s cubic-bezier(.5, 0, .6, 1) .2s, opacity .18s .24s, visibility 0s .45s, background-color .2s; }
      .pill:hover .close, .pill:focus-within .close { visibility: visible; opacity: 1; transform: none; transition: transform .42s cubic-bezier(.34, 1.56, .64, 1), opacity .15s, visibility 0s, background-color .2s; }
      /* Bridges the gap to the pill, and gives a little more to aim at. */
      button.close::after { content: ""; position: absolute; inset: -8px; border-radius: 50%; }
      .pill:hover .close, button.close:focus-visible { opacity: 1; transform: none; }
      /* While the pill is changing shape it clips its contents. Keep the badge out,
         and the highlight until there is a button for it to sit on. */
      .pill[style*="overflow"] .close, .pill[style*="overflow"] .jelly { opacity: 0; }
      .jelly { transition: opacity .2s; }
      .close svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; shape-rendering: geometricPrecision; }
      /* The red highlight is the pill's jelly in red: it swells in from the pill's side on a spring
         and stays inside the circle. It sits above the circle's fill and below the ×. */
      button.close::before { content: ""; position: absolute; inset: 0; border-radius: 50%; background: #ff3b30; opacity: 0; transform: translateX(-12px) scale(.55); transition: transform .35s cubic-bezier(.5, 0, .6, 1), opacity .25s; pointer-events: none; }
      button.close:hover::before, button.close:focus-visible::before { opacity: 1; transform: none; transition: transform .8s cubic-bezier(.34, 1.3, .64, 1), opacity .3s; }
      button.close:active::before { transform: scale(.92); }
      .close svg { position: relative; }
      button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
      .rec { width: 10px; height: 10px; background: #ff3b30; }
      .pill.greeting .msg { font-size: 15px; font-weight: 600; }
      .pill { cursor: grab; touch-action: none; }
      .pill.carried { cursor: grabbing; padding: 8px 4px; }
      .pill.carried::after { box-shadow: 0 22px 44px rgb(0 0 0 / .28), 0 6px 14px rgb(0 0 0 / .18); }
      .pill.carried > :not(.avatar) { display: none !important; }
      .pill.settling > button { pointer-events: none; }
      [hidden] { display: none !important; }
      .deaf .avatar { color: #ff3b30; }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
    </style>
    <canvas></canvas>
    <div class="dock">
      <div class="pill">
        <span class="seat" aria-hidden="true"></span>
        <svg class="jelly" aria-hidden="true"><path/></svg>
        <div class="avatar"><svg viewBox="0 0 13 9" width="39" height="27" aria-hidden="true"><path fill-rule="evenodd"/></svg></div>
        <span class="time">0:00</span>
        <span class="msg" role="status"></span>
        <span class="divider"></span>
        <button class="point" aria-pressed="false" aria-label="Point" title="Point: click things to mark them (or hold Alt)"><svg viewBox="0 0 7 9" width="14" height="18" aria-hidden="true"><path d="M0 0h1v1h-1zM0 1h2v1h-2zM0 2h3v1h-3zM0 3h4v1h-4zM0 4h5v1h-5zM0 5h6v1h-6zM0 6h3v1h-3zM0 7h1v1h-1zM2 7h2v1h-2zM3 8h2v1h-2z"/></svg></button>
        <button class="draw" aria-pressed="false" aria-label="Draw" title="Draw around things (or hold Shift)"><svg viewBox="0 0 8 8" width="16" height="16" aria-hidden="true"><path d="M5 0h2v1h-2zM4 1h4v1h-4zM3 2h4v1h-4zM2 3h4v1h-4zM1 4h4v1h-4zM0 5h4v1h-4zM0 6h3v1h-3zM0 7h2v1h-2z"/></svg></button>
        <button class="main start"><span class="label"><span class="rec"></span>Record</span></button>
        <button class="main send" title="Send (Alt+Shift+R)"><span class="label">Send</span></button>
        <button class="close"><svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><path d="M3 3l12 12M15 3l-12 12"/></svg></button>
      </div>
    </div>`;

  const $ = (selector) => root.querySelector(selector);
  const canvas = $('canvas');
  const context = canvas.getContext('2d');
  const pill = $('.pill');
  const pixels = $('.avatar path');
  const messageEl = $('.msg');
  const levels = new Array(7).fill(0);

  // ---- The cat that splits into a waveform, on a 13×9 pixel grid.
  const HEAD = [
    '.##.......##.', '.###.....###.', '.###########.', '#############', '#############',
    '#############', '#############', '#############', '.###########.',
  ];
  // The same head as one outline, so no seams show when it is drawn smoothly.
  const OUTLINE = 'M1 0H3V1H4V2H9V1H10V0H12V3H13V8H12V9H1V8H0V3H1Z';
  // Each eye is three columns of [top, height], so it can bend into a happy arch
  // without jumping. dx shifts both eyes.
  const POSES = {
    idle: { dx: 0, cols: [[4, 0], [4, 2], [4, 0]] },
    blink: { dx: 0, cols: [[5, 0], [5, 0.7], [5, 0]] },
    pointing: { dx: 0.7, cols: [[4, 0], [4, 2], [4, 0]] },
    drawing: { dx: 1, cols: [[3, 0], [3, 3], [3, 0]] },
    curious: { dx: 1, cols: [[3, 0], [3, 2], [3, 0]] },
    happy: { dx: 0, cols: [[5, 1], [4, 1], [5, 1]] },
    thinkingLeft: { dx: -1, cols: [[3, 0], [3, 2], [3, 0]] },
    thinkingRight: { dx: 1, cols: [[3, 0], [3, 2], [3, 0]] },
    asleep: { dx: 0, cols: [[5, 1], [5, 1], [5, 1]] },
  };
  // Crossed eyes cannot be made from one block per column.
  const CROSSES = 'M2 3h1v1h-1zM4 3h1v1h-1zM3 4h1v1h-1zM2 5h1v1h-1zM4 5h1v1h-1zM8 3h1v1h-1zM10 3h1v1h-1zM9 4h1v1h-1zM8 5h1v1h-1zM10 5h1v1h-1z';
  // Open eyes watch the pointer.
  const FOLLOWS = new Set(['idle', 'pointing', 'drawing', 'curious']);

  let expression = 'idle';
  let hoverLook = null; // what the cat is watching on the pill
  let morph = 0; // 0 is the cat, 1 is the wave
  let spokeAt = 0;
  let animation = null;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v));
  const ease = (v) => v * v * (3 - 2 * v);
  const mix = (a, b, t) => Math.round(a + (b - a) * t);

  function face(name) {
    expression = name;
    render();
  }

  let rig = null;
  function eyes() {
    if (rig) return rig;
    const cols = POSES.idle.cols.map(([top, height]) => {
      const c = { y: spring(15, 0.9), h: spring(15, 0.9) };
      c.y.jump(top);
      c.h.jump(height);
      return c;
    });
    rig = { dx: spring(15, 0.9), dy: spring(15, 0.9), cols };
    return rig;
  }

  const blinking = () => expression === 'idle' && Date.now() % 4200 < 140;

  /** Eases the eyes toward where the pose and the pointer want them. */
  function moveEyes(dt) {
    const e = eyes();
    const pose = POSES[blinking() ? 'blink' : expression] ?? POSES.idle;
    let dx = pose.dx;
    let dy = 0;
    if (pointer && FOLLOWS.has(expression)) {
      const rect = pixels.ownerSVGElement.getBoundingClientRect();
      // Flattened off, so something far away does not pull them further.
      dx = Math.tanh((pointer.x - rect.left - rect.width / 2) / 140) * 1.4;
      dy = Math.tanh((pointer.y - rect.top - rect.height / 2) / 90) * 0.9;
    }
    e.dx.target = dx;
    e.dy.target = dy;
    pose.cols.forEach(([top, height], i) => {
      e.cols[i].y.target = top;
      e.cols[i].h.target = height;
    });
    const all = [e.dx, e.dy, ...e.cols.flatMap((c) => [c.y, c.h])];
    // Lids close and open faster than the eyes travel.
    const pace = blinking() ? 3 : 1;
    for (const part of all) {
      if (calm.matches) part.jump(part.target);
      else for (let i = 0; i < 4; i++) part.step((dt / 4) * pace);
    }
  }

  function render() {
    let d = '';
    const f = (n) => n.toFixed(2);
    const block = (x, y, width, height) => {
      if (height > 0.05) d += `M${f(x)} ${f(y)}h${f(width)}v${f(height)}h${f(-width)}z`;
    };
    if (morph < 0.3) {
      d = OUTLINE;
      // Eyes close first, then fill in as the cat starts to split.
      const lids = 1 - clamp(morph / 0.2);
      if (expression === 'deaf') d += CROSSES;
      else if (lids > 0) {
        const e = eyes();
        for (const centre of [3, 9]) {
          e.cols.forEach((c, i) => {
            const height = Math.max(0, c.h.value) * lids;
            block(centre + i - 1 + e.dx.value, c.y.value + e.dy.value + (c.h.value - height) / 2, 1, height);
          });
        }
      }
    } else {
      // Gaps open between the slices, and each remaining slice becomes a bar.
      const gaps = ease(clamp((morph - 0.3) / 0.3));
      const settle = ease(clamp((morph - 0.55) / 0.45));
      const column = (x, top, bottom) => block(x, top, 1, bottom - top + 1);
      for (let x = 0; x < 13; x++) {
        const rows = HEAD.map((row, y) => (row[x] === '#' ? y : null)).filter((y) => y !== null);
        const top = rows[0];
        const bottom = rows.at(-1);
        if (x % 2) {
          const keep = Math.round(((bottom - top) / 2) * (1 - gaps));
          if (gaps < 1) column(x, mix(top, bottom, 0.5) - keep, mix(top, bottom, 0.5) + keep);
          continue;
        }
        const half = Math.round(clamp(levels[x / 2] * 4) * 4);
        column(x, mix(top, 4 - half, settle), mix(bottom, 4 + half, settle));
      }
    }
    pixels.setAttribute('d', d);
  }

  let drawnAt = 0;
  function animate(now) {
    animation = requestAnimationFrame(animate);
    const dt = Math.min(0.04, (now - drawnAt) / 1000);
    drawnAt = now;
    // Short pauses between words keep the wave; a real silence brings the cat back.
    const talking = state === 'listening' && expression === 'idle' && Date.now() - spokeAt < 900;
    const target = talking ? 1 : 0;
    const step = calm.matches ? 1 : dt / 0.47;
    morph = target > morph ? Math.min(target, morph + step) : Math.max(target, morph - step);
    // Anything but talking (tools, errors) shows its face straight away.
    if (expression !== 'idle') morph = 0;
    moveEyes(dt);
    render();
    placeSeat();
  }

  function expressionNow(current, deaf) {
    if (state === 'thinking') return Math.floor(Date.now() / 450) % 2 ? 'thinkingLeft' : 'thinkingRight';
    if (state === 'sent' || greeting) return 'happy';
    if (deaf) return 'deaf';
    // While you are talking the wave wins over the other faces.
    if (state === 'listening' && Date.now() - spokeAt < 900) return 'idle';
    if (hoverLook) return hoverLook;
    if (current === 'draw') return 'drawing';
    if (current === 'point') return 'pointing';
    return state === 'ready' || state === 'listening' ? 'idle' : 'asleep';
  }

  /** The pill has little room: a few words, with anything longer on hover. */
  function say(text, detail = text) {
    messageEl.textContent = text;
    messageEl.title = detail;
    messageEl.hidden = !text;
  }

  let project = '';
  const open = () => host.isConnected && state !== 'thinking';
  const tool = () => (!open() ? null : shiftHeld ? 'draw' : altHeld ? 'point' : toolToggle);

  function refresh() {
    const current = tool();
    canvas.classList.toggle('drawing', current === 'draw');
    canvas.classList.toggle('pointing', current === 'point');
    $('.draw').setAttribute('aria-pressed', String(current === 'draw'));
    $('.point').setAttribute('aria-pressed', String(current === 'point'));
    const deaf = state === 'listening' && (micLost || Date.now() - heardAt > 6000);
    face(expressionNow(current, deaf));
    if (state !== 'listening') return;
    pill.classList.toggle('deaf', deaf);
    const [warning, detail] = micLost ? ['Mic lost', 'The microphone was disconnected']
      : deaf ? ['No sound', 'Nothing is coming from the microphone. Check which one is selected and that it is not muted'] : [''];
    if (warning !== messageEl.textContent) reshape(() => say(warning, detail));
  }

  function placeSeat() {
    const seat = $('.seat');
    const main = [$('.start'), $('.send')].find((button) => !button.hidden);
    seat.hidden = !main;
    if (!main) return;
    seat.style.left = `${main.offsetLeft}px`;
    seat.style.top = `${main.offsetTop}px`;
    seat.style.width = `${main.offsetWidth}px`;
  }

  /** Which parts of the pill are showing. */
  function show({ recording = false, busy = false } = {}) {
    resetHover();
    $('.time').hidden = !recording;
    $('.send').hidden = !recording;
    $('.start').hidden = recording || busy;
    for (const name of ['point', 'draw', 'close', 'divider']) $(`.${name}`).hidden = busy;
    const label = recording ? 'Discard this recording' : 'Close Kaspr';
    $('.close').title = label;
    $('.close').setAttribute('aria-label', label);
    placeSeat();
  }

  function ready() {
    state = 'ready';
    face('idle');
    show();
    say('');
    labelKeys();
  }

  // ---- The pill stretches from one shape to the next instead of jumping.
  const EASE = 'cubic-bezier(.65, 0, .35, 1)';
  const SPRING_MS = 820;
  /** A spring's path from 0 to 1 as a CSS easing; lower damping overshoots more. */
  const springEasing = (damping, stiffness = 10) => {
    const wd = stiffness * Math.sqrt(1 - damping * damping);
    const points = Array.from({ length: 41 }, (_, i) => {
      const t = (i / 40) * (SPRING_MS / 1000);
      const value = 1 - Math.exp(-damping * stiffness * t) * (Math.cos(wd * t) + (damping * stiffness / wd) * Math.sin(wd * t));
      return i === 40 ? 1 : value.toFixed(4);
    });
    return `linear(${points.join(',')})`;
  };
  const GROW = springEasing(0.62);
  // Shrinking overshoots less, so the contents are not clipped as it bounces.
  const SHRINK = springEasing(0.8);
  let reshaping = 0;
  let stretching = null;
  let leaving = null;

  function reshape(change) {
    // Only the outermost change animates, and not while the pill is off screen
    // or being carried.
    if (reshaping || !host.isConnected || calm.matches || drag?.moved) return change();
    const before = pill.offsetWidth;
    stretching?.cancel();
    pill.style.minWidth = '';
    reshaping++;
    try {
      change();
    } finally {
      reshaping--;
    }
    const after = pill.offsetWidth;
    if (Math.abs(after - before) < 2) return;

    pill.style.overflow = 'hidden';
    // The bounce must never make the pill narrower than what is in it.
    pill.style.minWidth = after < before ? `${after}px` : '';
    stretching = pill.animate([{ width: `${before}px` }, { width: `${after}px` }], { duration: SPRING_MS, easing: after > before ? GROW : SHRINK });
    const running = stretching;
    running.finished.then(() => {
      if (stretching !== running) return;
      pill.style.overflow = pill.style.minWidth = '';
    }).catch(() => {});
    // What is new fades in as the room for it opens up.
    for (const item of pill.querySelectorAll(':scope > :not(.jelly):not(.avatar):not(.close):not([hidden])')) {
      item.animate([{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }],
        { duration: 440, delay: after > before ? 280 : 120, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' });
    }
  }

  // ---- Where the pill sits. It is anchored to the nearest corner, so that when it
  // changes width it always grows toward the middle of the screen.
  const dock = $('.dock');
  const HOME = { h: 'right', v: 'bottom', x: 70, y: 24 };
  let place = { ...HOME };
  let drag = null;
  const offEdge = () => (place.v === 'top' ? -1 : 1) * (Math.min(place.y, 24) + 76);

  function applyPlace() {
    // A smaller window must not leave it out of reach.
    const x = Math.max(place.h === 'right' ? 70 : 8, Math.min(place.x, innerWidth - 90));
    const y = Math.max(8, Math.min(place.y, innerHeight - 70));
    dock.style.left = dock.style.right = dock.style.top = dock.style.bottom = 'auto';
    dock.style[place.h] = `${x}px`;
    dock.style[place.v] = `${y}px`;
  }
  const usePlace = (stored) => {
    place = { ...HOME, ...stored };
    applyPlace();
  };
  chrome.storage.local.get('place').then((stored) => usePlace(stored.place));
  window.addEventListener('resize', applyPlace);

  // Drag by the cat or any empty part of the pill; double-click there to send it home.
  const onButton = (e) => e.target.closest('button');
  pill.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || onButton(e)) return;
    e.preventDefault();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    pill.setPointerCapture(e.pointerId);
  });
  /** Gathers the pill into the cat, under the pointer. */
  function pickUp(e) {
    const from = pill.getBoundingClientRect();
    drag.moved = true;
    stretching?.cancel();
    pill.style.overflow = pill.style.minWidth = '';
    resetHover();
    pill.classList.add('carried');
    drag.size = pill.offsetWidth;
    carry(e);
    if (calm.matches) return;
    pill.style.overflow = 'hidden';
    stretching = pill.animate([
      { width: `${from.width}px`, transform: `translate(${from.left - drag.left}px, ${from.top - drag.top}px)` },
      { width: `${drag.size}px`, transform: 'none' },
    ], { duration: 460, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  }

  function carry(e) {
    const inside = (value, room) => Math.max(8, Math.min(value, room - drag.size - 8));
    drag.left = inside(e.clientX - drag.size / 2, innerWidth);
    drag.top = inside(e.clientY - drag.size / 2, innerHeight);
    dock.style.right = dock.style.bottom = 'auto';
    dock.style.left = `${drag.left}px`;
    dock.style.top = `${drag.top}px`;
  }

  pill.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.moved) carry(e);
    else if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) >= 4) pickUp(e);
  });
  // Letting go can leave the pointer on a button that has just appeared under it.
  // The buttons stay asleep until it moves, so nothing lights up or gets closed.
  function settle(at) {
    pill.classList.add('settling');
    const watch = (e) => {
      if (Math.hypot(e.clientX - at.x, e.clientY - at.y) < 10) return;
      pill.classList.remove('settling');
      window.removeEventListener('pointermove', watch, true);
    };
    window.addEventListener('pointermove', watch, true);
  }

  const drop = (event) => {
    if (!drag) return;
    const { moved, left, top, size } = drag;
    drag = null;
    if (!moved) return;
    const h = left + size / 2 < innerWidth / 2 ? 'left' : 'right';
    const v = top + size / 2 < innerHeight / 2 ? 'top' : 'bottom';
    place = {
      h,
      v,
      x: Math.round(h === 'left' ? left : innerWidth - left - size),
      y: Math.round(v === 'top' ? top : innerHeight - top - size),
    };
    // It opens back out of the cat, toward the middle of the screen.
    settle({ x: event.clientX, y: event.clientY });
    reshape(() => {
      pill.classList.remove('carried');
      applyPlace();
    });
    chrome.storage.local.set({ place });
  };
  pill.addEventListener('pointerup', drop);
  pill.addEventListener('pointercancel', drop);
  pill.addEventListener('dblclick', (e) => {
    if (onButton(e)) return;
    usePlace(HOME);
    chrome.storage.local.set({ place: HOME });
  });

  // ---- Opening: the cat peeks up from the edge, says hi, then brings the bar.
  const catOnly = () => $('.avatar').offsetWidth + 16;
  let greeting = false;
  let hiTimer = null;

  function sayHi() {
    greeting = true;
    pill.classList.add('greeting');
    show({ busy: true });
    say('Hi!');
    face('happy');
    hiTimer = setTimeout(() => {
      stopHi();
      reshape(ready);
    }, 1250);
  }

  function stopHi() {
    clearTimeout(hiTimer);
    greeting = false;
    pill.classList.remove('greeting');
  }

  /** A click or a shortcut jumps straight to the tools. */
  function skipOpening() {
    if (!greeting) return;
    pill.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
    stopHi();
    reshape(ready);
  }

  function appear() {
    if (calm.matches) return;
    const full = pill.offsetWidth;
    pill.animate([{ transform: `translateY(${offEdge()}px)` }, { transform: 'none' }], { duration: SPRING_MS, easing: springEasing(0.55, 13) });
    if (place.y > 40) pill.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240 });
    pill.style.overflow = 'hidden';
    stretching = pill.animate([{ width: `${catOnly()}px` }, { width: `${full}px` }],
      { duration: SPRING_MS, delay: 320, easing: GROW, fill: 'backwards' });
    const running = stretching;
    running.finished.then(() => {
      if (stretching === running) pill.style.overflow = '';
    }).catch(() => {});
    for (const item of pill.querySelectorAll(':scope > :not(.jelly):not(.avatar):not(.close):not([hidden])')) {
      item.animate([{ opacity: 0, transform: 'translateX(12px)' }, { opacity: 1, transform: 'none' }],
        { duration: 440, delay: 520, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' });
    }
  }

  /** Leaving: roll back up into the cat, which ducks below the edge. */
  function dismiss() {
    stopHi();
    stretching?.cancel();
    pill.style.overflow = 'hidden';
    const quick = calm.matches;
    leaving = [
      pill.animate([{ width: `${pill.offsetWidth}px` }, { width: `${catOnly()}px` }], { duration: quick ? 1 : 260, easing: EASE, fill: 'forwards' }),
      pill.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${offEdge()}px)`, opacity: place.y > 40 ? 0 : 1 }],
        { duration: quick ? 1 : 240, delay: quick ? 0 : 220, easing: 'cubic-bezier(.5, -0.4, .8, .6)', fill: 'forwards' }),
    ];
    leaving[1].finished.then(() => state === 'idle' && host.remove()).catch(() => {});
  }

  function setState(message) {
    // Opening again, perhaps while it was still on its way out.
    if (!host.isConnected || state === 'idle') {
      leaving?.forEach((animation) => animation.cancel());
      stretching?.cancel();
      pill.style.overflow = pill.style.minWidth = '';
      applyState(message);
      if (message.greet && state === 'ready') sayHi();
      appear();
      return;
    }
    reshape(() => applyState(message));
  }

  function applyState(message) {
    clearTimeout(readyTimer);
    // Anything that happens next ends the hello.
    stopHi();
    const was = state;
    state = message.state;
    if (message.project) project = message.project;
    if (!host.isConnected) document.documentElement.append(host);
    animation ??= requestAnimationFrame(animate);
    pill.classList.toggle('thinking', state === 'thinking');
    pill.classList.remove('deaf');
    if (state === 'listening') {
      // Practice marks are not part of the recording.
      if (was !== 'listening') strokes = [];
      startedAt = message.startedAt;
      marks = message.marks ?? 0;
      micLost = false;
      heardAt = Date.now();
      levels.fill(0);
      spokeAt = 0;
      show({ recording: true });
      track();
      refresh();
      paint();
      return;
    }
    if (state === 'thinking') {
      show({ busy: true });
      say('Writing notes…');
      refresh();
      return;
    }
    // Not recording: the tools stay usable for trying them out.
    marks = 0;
    shots = 0;
    strokes = [];
    track();
    refresh();
    paint();
    if (state === 'ready') ready();
    else if (state === 'sent') {
      show({ busy: true });
      face('happy');
      say(`Sent ${message.remarks} note${message.remarks === 1 ? '' : 's'}`);
      readyTimer = setTimeout(() => reshape(ready), 1300);
    } else {
      show();
      if (state === 'nohelper') say('Run /kaspr first', 'Type /kaspr in your coding agent, then try again');
      else say(message.text, message.detail);
      refresh();
    }
  }

  // ---------------------------------------------------------------- Elements

  function describe(el) {
    if (!el || el === host || el.nodeType !== 1) return null;
    const tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body') return { tag, selector: tag };

    // Never read what someone typed into a field.
    const field = tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
    const text = (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('placeholder')
      || (field ? el.getAttribute('name') : el.innerText || el.textContent) || '')
      .replace(/\s+/g, ' ').trim().slice(0, 80);

    el.dispatchEvent(new CustomEvent('kaspr:probe', { bubbles: true, composed: true }));
    let info = {};
    try {
      info = JSON.parse(document.documentElement.getAttribute('data-kaspr-info') || '{}');
    } catch { /* ignore */ }
    document.documentElement.removeAttribute('data-kaspr-info');

    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const styles = [
      `${Math.round(rect.width)}×${Math.round(rect.height)}`,
      text && `font ${style.fontSize}/${style.fontWeight} ${style.color}`,
      style.backgroundColor !== 'rgba(0, 0, 0, 0)' && `bg ${style.backgroundColor}`,
      style.padding !== '0px' && `padding ${style.padding}`,
      style.margin !== '0px' && `margin ${style.margin}`,
      style.borderRadius !== '0px' && `radius ${style.borderRadius}`,
      /flex|grid/.test(style.display) && `${style.display}${style.flexDirection === 'column' ? ' column' : ''}${style.gap !== 'normal' ? ` gap ${style.gap}` : ''}`,
    ].filter(Boolean).join('; ');

    return {
      tag,
      selector: selectorFor(el),
      text,
      classes: (el.getAttribute('class') || '').trim().slice(0, 160),
      styles,
      component: info.component || undefined,
      source: info.source || undefined,
    };
  }

  function selectorFor(el) {
    const unique = (s) => {
      try { return document.querySelectorAll(s).length === 1; } catch { return false; }
    };
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== document.body && parts.length < 5; node = node.parentElement) {
      const testId = node.getAttribute('data-testid');
      if (testId) parts.unshift(`[data-testid="${CSS.escape(testId)}"]`);
      else if (node.id && !/\d{3,}|^:|^radix/.test(node.id)) parts.unshift(`#${CSS.escape(node.id)}`);
      else {
        let part = node.tagName.toLowerCase();
        const classes = [...node.classList].filter((c) => c.length < 30 && !/[:[\]/]|\d{3,}|__[a-zA-Z0-9]{5}$|^css-/.test(c)).slice(0, 2);
        part += classes.map((c) => `.${CSS.escape(c)}`).join('');
        const siblings = node.parentElement ? [...node.parentElement.children].filter((s) => s.tagName === node.tagName) : [];
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        parts.unshift(part);
      }
      if (unique(parts.join(' > '))) break;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  /** The page element at a point, looking through our own overlay. */
  function elementAt(x, y) {
    const previous = canvas.style.pointerEvents;
    canvas.style.pointerEvents = 'none';
    let el = document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    canvas.style.pointerEvents = previous;
    return el === host ? null : el;
  }

  // ---------------------------------------------------------------- Pointer

  let settleTimer = null;
  let dwellTimer = null;
  let lastShotAt = 0;

  function look() {
    if (!pointer || (state !== 'listening' && tool() !== 'point') || tool() === 'draw' || stroke) return;
    const el = elementAt(pointer.x, pointer.y);
    if (el === hovered) return;
    hovered = el;
    clearTimeout(settleTimer);
    clearTimeout(dwellTimer);
    const since = Date.now();
    // Skip elements the pointer only sweeps across.
    settleTimer = setTimeout(() => emit({ type: 'point', t: since, el: describe(el) }), 90);
    dwellTimer = setTimeout(() => shoot(el), 700);
  }

  /** A small picture of what the pointer rests on, in case the words are about looks. */
  async function shoot(el) {
    if (state !== 'listening' || !el?.isConnected || shots >= 25 || Date.now() - lastShotAt < 1500 || el === document.body) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8 || rect.width > innerWidth * 0.9 && rect.height > innerHeight * 0.7) return;
    lastShotAt = Date.now();
    const name = `look-${Date.now()}.jpg`;
    if (await picture(rect, 24, name)) {
      shots++;
      emit({ type: 'shot', t: lastShotAt, image: name });
    }
  }

  async function picture(rect, margin, name) {
    const dataUrl = await send('capture');
    if (!dataUrl) return false;
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const scale = image.width / innerWidth;
    const x = Math.max(0, rect.left - margin);
    const y = Math.max(0, rect.top - margin);
    const w = Math.min(innerWidth, rect.left + rect.width + margin) - x;
    const h = Math.min(innerHeight, rect.top + rect.height + margin) - y;
    if (w <= 0 || h <= 0) return false;
    // Capped so an image never costs the agent more than it needs to.
    const shrink = Math.min(1, 800 / Math.max(w, h));
    const out = document.createElement('canvas');
    out.width = Math.round(w * shrink);
    out.height = Math.round(h * shrink);
    out.getContext('2d').drawImage(image, x * scale, y * scale, w * scale, h * scale, 0, 0, out.width, out.height);
    await send('image', { name, dataUrl: out.toDataURL('image/jpeg', 0.85) });
    return true;
  }

  // ---------------------------------------------------------------- Drawing

  function paint() {
    const ratio = devicePixelRatio;
    if (canvas.width !== Math.round(innerWidth * ratio) || canvas.height !== Math.round(innerHeight * ratio)) {
      canvas.width = Math.round(innerWidth * ratio);
      canvas.height = Math.round(innerHeight * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, innerWidth, innerHeight);
    context.lineCap = context.lineJoin = 'round';
    const now = Date.now();
    strokes = strokes.filter((s) => !s.done || now - s.done < 9000);
    if (tool() === 'point' && hovered?.isConnected && !overDock) outline(hovered.getBoundingClientRect(), true);
    for (const s of stroke ? [...strokes, stroke] : strokes) {
      context.globalAlpha = s.done ? Math.max(0, Math.min(1, (9000 - (now - s.done)) / 1000)) : 1;
      if (s.target?.isConnected) outline(s.target.getBoundingClientRect(), false);
      if (!s.target) {
        context.strokeStyle = marker;
        context.lineWidth = 4;
        context.beginPath();
        s.points.forEach((p, i) => context[i ? 'lineTo' : 'moveTo'](p.x - scrollX, p.y - scrollY));
        if (s.points.length === 1) context.lineTo(s.points[0].x - scrollX + 0.1, s.points[0].y - scrollY);
        context.stroke();
      }
      const first = s.points[0];
      context.fillStyle = marker;
      context.fillRect(first.x - scrollX - 24, first.y - scrollY - 24, 20, 20);
      context.fillStyle = isLight(marker) ? '#000000' : '#FFFFFF';
      context.font = '700 13px "Kaspr Geist", "Segoe UI", system-ui';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(String(s.n), first.x - scrollX - 14, first.y - scrollY - 13);
    }
    context.globalAlpha = 1;
  }

  function outline(rect, dashed) {
    context.save();
    context.setLineDash(dashed ? [8, 6] : []);
    context.strokeStyle = marker;
    context.lineWidth = 2.5;
    context.beginPath();
    context.roundRect(rect.left - 3, rect.top - 3, rect.width + 6, rect.height + 6, 6);
    context.stroke();
    context.restore();
  }

  /** A click in point mode: "this one", without triggering what is underneath. */
  async function pin(x, y) {
    const target = elementAt(x, y);
    if (!target) return;
    marks++;
    send('count', { marks });
    const s = { n: marks, t: Date.now(), done: Date.now(), target, points: [{ x: x + scrollX, y: y + scrollY }] };
    strokes.push(s);
    if (state !== 'listening') return paint();
    const event = { type: 'pin', t: s.t, n: s.n, el: describe(target) };
    const rect = target.getBoundingClientRect();
    paint();
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
    const name = `mark-${s.n}.jpg`;
    if (await picture(rect, 24, name)) event.image = name;
    emit(event);
  }

  function elementsInside(box) {
    const found = new Set();
    for (let i = 1; i <= 5; i++) {
      for (let j = 1; j <= 5; j++) {
        const el = elementAt(box.x + (box.w * i) / 6, box.y + (box.h * j) / 6);
        for (let node = el; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
          const r = node.getBoundingClientRect();
          const overlapW = Math.max(0, Math.min(r.right, box.x + box.w) - Math.max(r.left, box.x));
          const overlapH = Math.max(0, Math.min(r.bottom, box.y + box.h) - Math.max(r.top, box.y));
          if (r.width * r.height && (overlapW * overlapH) / (r.width * r.height) > 0.75) found.add(node);
        }
      }
    }
    // Keep the outermost circled elements, not every child inside them.
    const outer = [...found].filter((el) => ![...found].some((o) => o !== el && o.contains(el)));
    if (!outer.length) {
      const center = elementAt(box.x + box.w / 2, box.y + box.h / 2);
      return center ? [center] : [];
    }
    return outer.sort((a, b) => {
      const A = a.getBoundingClientRect();
      const B = b.getBoundingClientRect();
      return B.width * B.height - A.width * A.height;
    }).slice(0, 4);
  }

  async function finishStroke() {
    const s = stroke;
    stroke = null;
    s.done = Date.now();
    strokes.push(s);
    if (state !== 'listening') return paint();
    const view = s.points.map((p) => ({ x: p.x - scrollX, y: p.y - scrollY }));
    const xs = view.map((p) => p.x);
    const ys = view.map((p) => p.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys) };
    box.w = Math.max(...xs) - box.x;
    box.h = Math.max(...ys) - box.y;
    const diagonal = Math.hypot(box.w, box.h);
    const first = view[0];
    const last = view.at(-1);
    const shape = diagonal < 14 ? 'dot' : Math.hypot(last.x - first.x, last.y - first.y) < diagonal * 0.4 ? 'circle' : 'line';

    const event = { type: 'draw', t: s.t, n: s.n, shape };
    // Where on screen, as fractions: the only clue when the drawing is on empty space.
    event.area = {
      x: (box.x + box.w / 2) / innerWidth,
      y: (box.y + box.h / 2) / innerHeight,
      w: Math.round(box.w),
      h: Math.round(box.h),
    };
    if (shape === 'circle') event.targets = elementsInside(box).map(describe);
    else if (shape === 'dot') event.targets = [describe(elementAt(first.x, first.y))].filter(Boolean);
    else {
      event.from = describe(elementAt(first.x, first.y));
      event.to = describe(elementAt(last.x, last.y));
    }
    paint();
    // Wait a frame so the stroke is on screen when captured.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
    const name = `mark-${s.n}.jpg`;
    if (await picture({ left: box.x, top: box.y, width: box.w, height: box.h }, 70, name)) event.image = name;
    emit(event);
  }

  // ---------------------------------------------------------------- Listeners

  const ours = (e) => e.composedPath().includes(host);

  function on(target, type, handler, options = true) {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  function track() {
    untrack();
    on(window, 'pointermove', (e) => {
      if (!e.isTrusted) return;
      pointer = { x: e.clientX, y: e.clientY };
      if (stroke) {
        stroke.points.push({ x: e.clientX + scrollX, y: e.clientY + scrollY });
        paint();
      } else if (!overDock) {
        look();
        if (tool() === 'point') paint();
      }
    });
    on(document.documentElement, 'pointerleave', () => {
      hovered = null;
      pointer = null;
      emit({ type: 'point', t: Date.now(), el: null });
    }, false);
    on(window, 'scroll', () => {
      paint();
      look();
    });
    on(window, 'click', (e) => {
      if (e.isTrusted && !ours(e)) emit({ type: 'click', t: Date.now(), el: describe(e.composedPath()[0]) });
    });
    on(window, 'keydown', (e) => {
      if (shortcut(e)) {
        // The page must not react to the same key.
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.key === 'Shift') shiftHeld = true;
      if (e.key === 'Alt') altHeld = true;
      if (e.key === 'Escape') toolToggle = null;
      refresh();
      paint();
    });
    on(window, 'keyup', (e) => {
      if (e.key === 'Shift') shiftHeld = false;
      if (e.key === 'Alt') {
        altHeld = false;
        e.preventDefault(); // Otherwise Windows moves focus to the browser menu.
      }
      refresh();
      paint();
    });
    on(window, 'blur', () => {
      shiftHeld = altHeld = false;
      refresh();
    }, false);

    let url = location.href;
    const ticker = setInterval(() => {
      if (!chrome.runtime?.id) return untrack();
      const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      $('.time').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      if (location.href !== url) {
        url = location.href;
        hovered = null;
        emit({ type: 'page', t: Date.now(), url });
      }
      if (strokes.length) paint();
      refresh();
    }, 150);
    cleanups.push(() => clearInterval(ticker));
  }

  function untrack() {
    clearTimeout(settleTimer);
    clearTimeout(dwellTimer);
    cleanups.splice(0).forEach((remove) => remove());
    toolToggle = null;
    shiftHeld = altHeld = false;
    stroke = null;
    hovered = null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    e.preventDefault();
    if (tool() === 'point') return pin(e.clientX, e.clientY);
    canvas.setPointerCapture(e.pointerId);
    marks++;
    send('count', { marks });
    clearTimeout(dwellTimer);
    stroke = { n: marks, t: Date.now(), points: [{ x: e.clientX + scrollX, y: e.clientY + scrollY }] };
    paint();
  });
  canvas.addEventListener('pointerup', () => stroke && finishStroke());
  canvas.addEventListener('pointercancel', () => stroke && finishStroke());

  function toggleTool(name) {
    toolToggle = toolToggle === name ? null : name;
    refresh();
    paint();
  }

  function labelKeys() {
    const k = (name) => keys[name].toUpperCase();
    $('.point').title = `Point: click things to mark them (${k('point')}, or hold Alt)`;
    $('.draw').title = `Draw around things (${k('draw')}, or hold Shift)`;
    $('.send').title = `Send (${k('record')})`;
    $('.start').title = `Record and send to ${project} (${k('record')}). Point and Draw work now without sending.`;
  }
  const useKeys = (stored) => {
    keys = { ...keys, ...stored };
    labelKeys();
  };
  chrome.storage.local.get('keys').then((stored) => useKeys(stored.keys));
  chrome.storage.onChanged.addListener((changes) => changes.keys && useKeys(changes.keys.newValue));

  /** True when the key press was one of ours. */
  function shortcut(e) {
    if (!e.isTrusted || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || state === 'thinking') return false;
    const target = e.composedPath()[0];
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)) return false;
    const key = e.key.toLowerCase();
    if (Object.values(keys).includes(key)) skipOpening();
    if (key === keys.point) toggleTool('point');
    else if (key === keys.draw) toggleTool('draw');
    else if (key === keys.record) send(state === 'listening' ? 'finish' : 'start');
    else return false;
    return true;
  }

  // The marker colour is chosen on the settings page.
  const useColor = (color) => {
    marker = color;
    if (host.isConnected) paint();
  };
  chrome.storage.local.get('marker').then((stored) => stored.marker && useColor(stored.marker));
  chrome.storage.onChanged.addListener((changes) => changes.marker && useColor(changes.marker.newValue));

  // A spring: stiffness is how soon it arrives, damping 1 never overshoots.
  function spring(stiffness, damping = 1) {
    const s = { value: 0, speed: 0, target: 0 };
    s.step = (dt) => {
      s.speed += (stiffness * stiffness * (s.target - s.value) - 2 * damping * stiffness * s.speed) * dt;
      s.value += s.speed * dt;
    };
    s.jump = (to) => {
      s.value = s.target = to;
      s.speed = 0;
    };
    return s;
  }

  const jelly = {
    x: spring(10, 0.85),
    width: spring(10, 0.75),
    stretch: spring(17, 0.5), // extra length while moving; its swing is the wobble
    presence: spring(9),
    press: spring(30, 0.6),
    centre: 28,
    frame: 0,
  };
  const jellyPath = $('.jelly path');

  // A capsule with a fuller end on the side it is heading.
  function capsule(x, width, height, lean, cy) {
    const r = height / 2;
    const left = x - width / 2;
    const a = left + r;
    const b = Math.max(left + height, x + width / 2) - r;
    const rl = r * (1 - Math.max(0, lean));
    const rr = r * (1 + Math.min(0, lean));
    const f = (n) => n.toFixed(2);
    return `M${f(a)} ${f(cy - rl)}L${f(b)} ${f(cy - rr)}A${f(rr)} ${f(rr)} 0 0 1 ${f(b)} ${f(cy + rr)}`
      + `L${f(a)} ${f(cy + rl)}A${f(rl)} ${f(rl)} 0 0 1 ${f(a)} ${f(cy - rl)}Z`;
  }

  function drawHover() {
    const { x, width, stretch, presence, press } = jelly;
    const here = clamp(presence.value);
    const long = clamp(stretch.value, -9, 34);
    const height = (40 - long * 0.34 - press.value * 5) * (0.4 + 0.6 * here);
    const lean = clamp(x.speed * 0.00035, -0.18, 0.18);
    jellyPath.setAttribute('d', here < 0.02 ? 'M0 0Z' : capsule(x.value, (width.value + long) * (0.5 + 0.5 * here), height, lean, jelly.centre));
    jellyPath.style.opacity = String(Math.min(1, here * 1.6));
  }

  let movedAt = 0;
  function moveHover(now) {
    const dt = Math.min(0.032, (now - movedAt) / 1000) / 4;
    movedAt = now;
    const { x, width, stretch, presence, press } = jelly;
    for (let i = 0; i < 4; i++) {
      x.step(dt);
      width.step(dt);
      stretch.target = Math.min(34, Math.abs(x.speed) * 0.11);
      stretch.step(dt);
      presence.step(dt);
      press.step(dt);
    }
    if (calm.matches) {
      for (const s of [x, width, presence]) s.jump(s.target);
      stretch.jump(0);
    }
    drawHover();
    // Stop drawing once everything has come to rest.
    const moving = [x, width, stretch, presence, press]
      .some((s) => Math.abs(s.target - s.value) > 0.004 || Math.abs(s.speed) > 0.05);
    jelly.frame = moving ? requestAnimationFrame(moveHover) : 0;
  }

  function wake() {
    if (jelly.frame) return;
    movedAt = performance.now();
    jelly.frame = requestAnimationFrame(moveHover);
  }

  function resetHover() {
    hoverLook = null;
    jelly.presence.jump(0);
    jelly.press.jump(0);
    light(null);
    drawHover();
  }

  const LOOKS = { point: 'pointing', draw: 'drawing', start: 'happy', send: 'happy', close: 'asleep' };
  const light = (lit) => {
    for (const button of root.querySelectorAll('button.main')) button.classList.toggle('lit', button === lit);
  };

  for (const button of root.querySelectorAll('.pill button')) {
    const enter = (event) => {
      hoverLook = LOOKS[Object.keys(LOOKS).find((name) => button.classList.contains(name))];
      light(button);
      if (button.classList.contains('close')) {
        // The badge sits off the bar and has its own hover.
        jelly.presence.target = 0;
      } else {
        const middle = button.offsetLeft + button.offsetWidth / 2;
        jelly.centre = button.offsetTop + button.offsetHeight / 2;
        if (jelly.presence.value < 0.05) {
          const from = event?.clientX && event.clientX < button.getBoundingClientRect().left + button.offsetWidth / 2 ? -1 : 1;
          jelly.x.jump(middle + (event?.clientX ? from * 18 : 0));
          jelly.width.jump(button.offsetWidth * 0.55);
          jelly.stretch.jump(0);
        }
        jelly.x.target = middle;
        jelly.width.target = button.offsetWidth;
        jelly.presence.target = 1;
      }
      refresh();
      wake();
    };
    const leave = () => {
      jelly.press.target = 0;
      wake();
    };
    button.addEventListener('pointerenter', enter);
    button.addEventListener('focus', () => button.matches(':focus-visible') && enter());
    button.addEventListener('pointerleave', leave);
    button.addEventListener('blur', leave);
    button.addEventListener('pointerdown', () => {
      jelly.press.target = 1;
      wake();
    });
    button.addEventListener('pointerup', () => {
      jelly.press.target = 0;
      wake();
    });
  }
  pill.addEventListener('pointerleave', () => {
    jelly.presence.target = 0;
    hoverLook = null;
    light(null);
    refresh();
    wake();
  });

  for (const name of ['point', 'draw']) {
    $(`.${name}`).addEventListener('click', () => toggleTool(name));
  }
  $('.dock').addEventListener('pointerenter', () => {
    overDock = true;
    paint();
  });
  $('.dock').addEventListener('pointerleave', () => (overDock = false));
  pill.addEventListener('click', skipOpening);
  $('.start').addEventListener('click', () => send('start'));
  $('.send').addEventListener('click', () => send('finish'));
  $('.close').addEventListener('click', () => send(state === 'listening' ? 'cancel' : 'closeDock'));

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.to !== 'content') return;
    if (message.cmd === 'ping') reply(host.isConnected && state !== 'idle');
    if (message.cmd === 'state') setState(message);
    if (message.cmd === 'level') {
      if (message.level > 0.012) heardAt = Date.now();
      levels.push(message.level);
      levels.shift();
      if (message.level > 0.015) spokeAt = Date.now();
      if (state === 'listening') refresh();
    }
    if (message.cmd === 'miclost') micLost = true;
    if (message.cmd === 'close') {
      untrack();
      clearTimeout(readyTimer);
      cancelAnimationFrame(animation);
      animation = null;
      state = 'idle';
      strokes = [];
      paint();
      dismiss();
    }
  });
})();
