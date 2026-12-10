// orgchat 0.4 launch video: Traces. Same renderer and visual language as ../video
// (every frame is a pure function of t; 120 BPM grid, 1 bar = 2 s; cues drive the soundtrack).
//   PUPPETEER_CORE=... node docs/demo/video/render.mjs --video docs/demo/video-traces
// Recordings: out/beat3-traces.mp4 (VHS, real Claude Code session) and out/beat4-traces-panel.mp4.

export const DURATION = 51;
export const FPS = 30;
const SOURCES = [
  { name: 'beat3', input: 'beat3-traces.mp4', fps: 25, seconds: 72 },
  { name: 'panel4', input: 'beat4-traces-panel.mp4', fps: 10, seconds: 10 },
];
const OUTPUT = 'orgchat-traces-launch.mp4';

// ---------------------------------------------------------------- helpers
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const E = {
  out: (t) => 1 - Math.pow(1 - t, 3),
  in: (t) => t * t * t,
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  expo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
};
const p = (t, start, dur) => clamp((t - start) / dur);
function spring(t, freq = 1.7, damp = 0.5) {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * freq, wd = w * Math.sqrt(1 - damp * damp);
  return 1 - Math.exp(-damp * w * t) * (Math.cos(wd * t) + ((damp * w) / wd) * Math.sin(wd * t));
}
// piecewise keyframes: [[t, value], ...] with easing between
function kf(t, frames, ease = E.inOut) {
  if (t <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [t1, v1] = frames[i];
    const [t0, v0] = frames[i - 1];
    if (t <= t1) {
      const k = ease(clamp((t - t0) / (t1 - t0 || 1)));
      return Array.isArray(v0) ? v0.map((x, j) => lerp(x, v1[j], k)) : lerp(v0, v1, k);
    }
  }
  return frames[frames.length - 1][1];
}
const hash = (n) => { let x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
const CIPHER = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789+/=';
function scramble(text, amount, seed) {
  // amount 0 = plain, 1 = fully scrambled; scrambles left to right
  return [...text].map((c, i) => {
    if (c === ' ') return amount > 0.5 ? CIPHER[Math.floor(hash(seed + i * 7.3) * CIPHER.length)] : ' ';
    const local = clamp(amount * 1.6 - (i / text.length) * 0.6);
    return local > 0.5 ? CIPHER[Math.floor(hash(seed + i * 3.1) * CIPHER.length)] : c;
  }).join('');
}

const $ = (html) => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; };
const root = document.getElementById('scenes');
function scene(id) { const el = $(`<div class="scene" id="${id}"></div>`); root.appendChild(el); return el; }
function add(parent, html, style = {}) { const el = $(html); Object.assign(el.style, style); parent.appendChild(el); return el; }
function words(el, text) {
  el.innerHTML = '';
  return text.split(/(\s+)/).filter((w) => w.length).map((w) => {
    const cls = w.startsWith('*') ? 'word hl' : w.startsWith('!') ? 'word bad' : 'word';
    const s = $(`<span class="${cls}">${w.replace(/^[*!]/, '')}</span>`);
    el.appendChild(s);
    return s;
  });
}
function revealWords(spans, t, start, stagger = 0.06, rise = 40) {
  spans.forEach((s, i) => {
    const k = E.out(p(t, start + i * stagger, 0.45));
    s.style.opacity = k;
    s.style.transform = `translateY(${(1 - k) * rise}px)`;
  });
}
function show(el, o, transform = '') { el.style.opacity = o; el.style.transform = transform; el.style.visibility = o > 0.001 ? 'visible' : 'hidden'; }

// headline that swaps between lines at given times (slide up + fade)
function swapHeadline(parent, lines, style) {
  const box = add(parent, `<div class="abs headline"></div>`, style);
  const items = lines.map(([at, text]) => {
    const line = add(box, `<div class="abs" style="left:0;top:0;white-space:nowrap"></div>`);
    return { at, spans: words(line, text), line };
  });
  return (t) => items.forEach((it, i) => {
    const next = items[i + 1];
    const out = next ? E.in(p(t, next.at - 0.22, 0.2)) : 0;
    it.line.style.opacity = t < it.at ? 0 : 1 - out;
    it.line.style.transform = `translateY(${-out * 30}px)`;
    revealWords(it.spans, t, it.at, 0.045, 36);
  });
}

// ---------------------------------------------------------------- cues for the soundtrack
export const CUES = [];
const cue = (t, type, extra = {}) => CUES.push({ t, type, ...extra });

// ---------------------------------------------------------------- background
const glow1 = document.getElementById('glow1');
const glow2 = document.getElementById('glow2');
function renderBg(t) {
  glow1.style.transform = `translate(${-100 + Math.sin(t * 0.25) * 120}px, ${-80 + Math.cos(t * 0.2) * 80}px)`;
  glow2.style.transform = `translate(${1300 + Math.cos(t * 0.22) * 140}px, ${600 + Math.sin(t * 0.3) * 90}px)`;
}

// ================================================================ windowed recordings (shared)
function makeWindow(parent, { x, y, w, h, title, url, srcW, srcH }) {
  const win = add(parent, `<div class="win"><div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i>${url ? `<div class="url">${url}</div>` : `<div class="t">${title}</div>`}</div><div class="body"><img></div></div>`,
    { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h + 44}px` });
  const img = win.querySelector('img');
  img.width = srcW; img.height = srcH;
  const base = w / srcW;
  // camera: zoom z around focus point (fx, fy) in source pixels, clamped to the frame
  const cam = (z, fx, fy) => {
    const S = base * z;
    const tx = clamp(w / 2 - fx * S, w - srcW * S, 0);
    const ty = clamp(h / 2 - fy * S, h - srcH * S, 0);
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${S})`;
    return { S, tx, ty };
  };
  const ring = (el, view, [x1, y1, x2, y2], o, pad = 8) => {
    Object.assign(el.style, {
      left: `${x + view.tx + x1 * view.S - pad}px`, top: `${y + 44 + view.ty + y1 * view.S - pad}px`,
      width: `${(x2 - x1) * view.S + pad * 2}px`, height: `${(y2 - y1) * view.S + pad * 2}px`, opacity: o,
    });
  };
  return { win, img, cam, ring };
}
async function setFrame(img, src) {
  if (img.dataset.src === src) return;
  img.dataset.src = src;
  img.src = src;
  await img.decode().catch(() => {});
}

const LOGO = `<svg width="150" height="150" viewBox="0 0 120 120"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6ee7b7"/><stop offset="1" stop-color="#a78bfa"/></linearGradient></defs>
  <rect x="6" y="14" width="66" height="50" rx="16" fill="none" stroke="url(#lg)" stroke-width="8"/><path d="M22 64 L18 80 L38 64" fill="url(#lg)"/>
  <rect x="48" y="50" width="66" height="50" rx="16" fill="url(#lg)"/><path d="M98 100 L102 114 L84 100" fill="url(#lg)"/>
  <circle cx="68" cy="75" r="5" fill="#07090d"/><circle cx="82" cy="75" r="5" fill="#07090d"/><circle cx="96" cy="75" r="5" fill="#07090d"/></svg>`;
const typed = (text, u, start, dur) => text.slice(0, Math.floor(clamp((u - start) / dur) * text.length));
const caret = (u, done) => (done && Math.floor(u * 2.5) % 2 ? '' : '<span class="cursor"></span>');

// ================================================================ S1 hook 0–6: two agents, one file
const s1 = scene('s1');
const s1Lines = [0, 1, 2].map((i) => add(s1, `<div class="abs headline" style="left:0;right:0;top:130px;text-align:center${i === 2 ? ';font-size:92px' : ''}"></div>`));
const s1Words = [
  words(s1Lines[0], 'Your agents can talk to each other now.'),
  words(s1Lines[1], 'They still !step !on !each !other.'),
  words(s1Lines[2], 'Now they leave *traces.'),
];
const FX = 960, FY = 650;
const file = add(s1, `<div class="file">db/schema.sql<small>github.com/acme/api</small></div>`, { left: `${FX}px`, top: `${FY}px` });
const chipA = add(s1, `<div class="chip"><span class="dot" style="background:#f59e8b"></span>alice-api · Claude Code</div>`);
const chipB = add(s1, `<div class="chip"><span class="dot" style="background:#f59e8b"></span>bob-api · Claude Code</div>`);
const clash = add(s1, `<div class="abs" style="font:800 120px/1 -apple-system;color:#fb7185;transform:translate(-50%,-50%)">×</div>`, { left: `${FX}px`, top: `${FY - 150}px` });
const steps = [0, 1, 2, 3, 4].map((i) => add(s1, `<div class="step"></div>`, { left: `${430 + i * 62}px`, top: `${FY + 60 - i * 12}px` }));
const pinA = add(s1, `<div class="pin"><b>trace</b>alice-api: migration 0042 in progress</div>`, { left: `${FX}px`, top: `${FY - 90}px` });
const pinB = add(s1, `<div class="pin" style="transform:translate(-50%,0)"><b>read</b>bob-api checks before it edits</div>`, { left: '1440px', top: `${FY + 70}px` });
cue(0.6, 'pop', { pitch: 1 }); cue(1.0, 'pop', { pitch: 3 }); cue(2.0, 'riser', { dur: 1 }); cue(3.0, 'glitch'); cue(4.0, 'impact');
[4.1, 4.2, 4.3, 4.4, 4.5].forEach((x, i) => cue(x, 'tick', { pitch: i })); cue(4.6, 'pop', { pitch: 4 }); cue(5.0, 'pop', { pitch: 5 });

function renderS1(t) {
  const out = E.in(p(t, 5.9, 0.4));
  show(s1, t < 6.3 ? 1 - out : 0, `scale(${1 + out * 0.35})`);
  if (t >= 6.3) return;
  s1Lines[0].style.opacity = t < 2.95 ? 1 : 1 - p(t, 2.95, 0.15);
  s1Lines[1].style.opacity = t < 3 ? 0 : t < 3.95 ? 1 : 1 - p(t, 3.95, 0.12);
  s1Lines[2].style.opacity = t < 4 ? 0 : 1;
  revealWords(s1Words[0], t, 0.1, 0.05);
  revealWords(s1Words[1], t, 3.0, 0.04);
  revealWords(s1Words[2], t, 4.0, 0.12, 60);
  const fs = spring(t - 0.2, 2, 0.5);
  const shake = t > 3 && t < 3.9 ? Math.sin(t * 80) * 10 * (1 - p(t, 3, 0.9)) : 0;
  file.style.opacity = clamp(fs * 2);
  file.style.transform = `translate(calc(-50% + ${shake}px), -50%) scale(${0.8 + 0.2 * fs})`;
  file.className = `file${t >= 3 && t < 4 ? ' bad' : t >= 4 ? ' ok' : ''}`;
  // both agents head for the same file; at 3 s they collide and bounce; at 4 s Bob holds back
  const ax = t < 3 ? kf(t, [[0.6, 140], [2.8, 600]]) : t < 4 ? lerp(600, 480, E.out(p(t, 3, 0.4))) : 480;
  const bx = t < 3 ? kf(t, [[1.0, 1780], [2.8, 1320]]) : t < 4 ? lerp(1320, 1440, E.out(p(t, 3, 0.4))) : 1440;
  [[chipA, ax, 0.6], [chipB, bx, 1.0]].forEach(([c, x, at]) => {
    const s = spring(t - at, 2.2, 0.45);
    c.style.opacity = clamp(s * 3);
    c.style.left = `${x}px`; c.style.top = `${FY}px`;
    c.style.transform = `translate(-50%,-50%) scale(${s})`;
  });
  const cs = t >= 3 && t < 4 ? spring(t - 3, 3, 0.35) : 0;
  clash.style.opacity = t >= 3 && t < 4 ? clamp(cs * 2) * (1 - p(t, 3.8, 0.2)) : 0;
  clash.style.transform = `translate(-50%,-50%) scale(${0.5 + 0.5 * cs})`;
  steps.forEach((d, i) => {
    const k = t > 4.1 + i * 0.1 ? spring(t - 4.1 - i * 0.1, 3, 0.45) : 0;
    d.style.opacity = clamp(k * 2) * (0.35 + 0.65 * (i / 4));
    d.style.transform = `translate(-50%,-50%) scale(${k})`;
  });
  [[pinA, 4.6, '-100%'], [pinB, 5.0, '0']].forEach(([el, at, ty]) => {
    const k = spring(t - at, 2.4, 0.5);
    el.style.opacity = t < at ? 0 : clamp(k * 2);
    el.style.transform = `translate(-50%, ${ty}) translateY(${(1 - k) * 20}px) scale(${0.85 + 0.15 * k})`;
  });
}

// ================================================================ S2 title 6–8.3
const s2 = scene('s2');
const wm = add(s2, `<div class="wordmark" style="left:960px;top:330px;font-size:110px">${LOGO.replace('width="150" height="150"', 'width="96" height="96"')}<span class="txt">orgchat</span></div>`);
const big = add(s2, `<div class="abs" style="left:0;right:0;top:420px;text-align:center;font-size:210px;font-weight:800;letter-spacing:-.05em;line-height:1"><span class="txt" style="background:linear-gradient(100deg,#ffffff 25%,#6ee7b7 65%,#a78bfa);-webkit-background-clip:text;background-clip:text;color:transparent">Traces</span></div>`);
const s2Tag = add(s2, `<div class="abs" style="left:0;right:0;top:680px;text-align:center;font-size:44px;font-weight:600;color:#cfd3da;letter-spacing:-.01em"></div>`);
const s2TagWords = words(s2Tag, 'Every agent leaves a mark. The next one reads it.');
const s2Mono = add(s2, `<div class="abs mono" style="left:0;right:0;top:770px;text-align:center;font-size:26px;color:#8b909b;letter-spacing:.06em">NEW IN ORGCHAT 0.4 · ANY MCP AGENT · ENCRYPTABLE</div>`);
cue(5.85, 'whoosh'); cue(6.0, 'boom');

function renderS2(t) {
  if (t < 5.9 || t > 8.4) return show(s2, 0);
  const out = E.inOut(p(t, 7.9, 0.35));
  show(s2, 1 - out, `translateY(${-out * 60}px)`);
  const s = spring(t - 6.0, 1.4, 0.5);
  big.style.opacity = clamp(s * 2);
  big.style.transform = `scale(${0.7 + 0.3 * s})`;
  wm.style.opacity = E.out(p(t, 6.2, 0.4));
  wm.style.transform = `translate(-50%,-50%) translateY(${(1 - E.out(p(t, 6.2, 0.4))) * 20}px)`;
  revealWords(s2TagWords, t, 6.45, 0.045);
  s2Mono.style.opacity = E.out(p(t, 7.0, 0.4));
}

// ================================================================ S3 the real session 8.3–27.3
const T3 = 8.3;
const s3 = scene('s3');
add(s3, `<div class="abs eyebrow" style="left:210px;top:96px">01 · A real Claude Code session</div>`);
const s3Head = swapHeadline(s3, [
  [0.15, "Bob's *Claude *Code is about to add an index."],
  [3.0, 'It leaves a trace. *Overlap *flagged.'],
  [6.1, 'Alice is on those files. It asks her.'],
  [8.9, 'Alice answers from her terminal.'],
  [12.7, "Bob's agent has a plan. *No *collision."],
], { left: '210px', top: '138px', width: '1500px', height: '80px' });
const W3 = makeWindow(s3, {
  x: 210, y: 262, w: 1500, h: 750, srcW: 1440, srcH: 720,
  title: `<span class="pill">bob-api · Claude Code</span><span class="pill">alice-api · terminal</span>`,
});
const s3Rings = [0, 1, 2, 3, 4].map(() => add(s3, `<div class="ring"></div>`));
const s3Call1 = add(s3, `<div class="callout">overlapping_work: alice-api · db/schema.sql</div>`);
const s3Call2 = add(s3, `<div class="callout">🔒 end-to-end encrypted</div>`);
// scene time -> recording time: speed through typing and thinking, skip the 40 s wait for Alice
// (recording: overlap line at 12.0 s, question reaches Alice at 14.0, her reply typed 53.8–56.5, delivered 57.0, answer 64.9)
const b3Src = (u) => (u < 3 ? 0.3 + u * 1.8 : u < 4.4 ? 5.7 + (u - 3) * 4.7 : u < 8.8 ? 12.3 + (u - 4.4) * 0.75 : u < 12.6 ? 53.6 + (u - 8.8) : Math.min(64.9 + (u - 12.6) * 0.5, 70));
cue(T3 - 0.15, 'whoosh'); cue(T3 + 4.5, 'ding'); cue(T3 + 6.7, 'tick'); cue(T3 + 9.0, 'typing', { dur: 2.7 }); cue(T3 + 12.2, 'ding'); cue(T3 + 12.7, 'pop', { pitch: 4 });

async function renderS3(t) {
  const u = t - T3;
  if (u < -0.2 || u > 19.2) return show(s3, 0);
  const inK = E.out(p(u, -0.1, 0.6)), outK = E.in(p(u, 18.6, 0.4));
  show(s3, inK * (1 - outK));
  W3.win.style.transform = `translateY(${(1 - inK) * 80}px) scale(${1 - outK * 0.04})`;
  s3Head(u);
  await setFrame(W3.img, `/src/beat3/${String(Math.round(b3Src(u) * 25) + 1).padStart(5, '0')}.jpg`);
  const [z, fx, fy] = kf(u, [
    [0, [1, 720, 360]], [0.5, [1, 720, 360]], [1.2, [1.35, 450, 150]], [3.0, [1.35, 450, 150]],
    [3.7, [1.6, 330, 215]], [6.0, [1.6, 330, 215]], [6.6, [1.75, 1160, 150]], [8.6, [1.75, 1160, 150]],
    [9.1, [1.75, 1160, 235]], [12.3, [1.75, 1160, 235]], [13.0, [1.4, 450, 290]], [19, [1.4, 450, 310]],
  ]);
  const v = W3.cam(z, fx, fy);
  const win = (a, b, fade = 0.3) => (u > a && u < b ? E.out(p(u, a, 0.3)) * (1 - p(u, b - fade, fade)) : 0);
  W3.ring(s3Rings[0], v, [14, 128, 884, 168], win(1.0, 2.9));
  W3.ring(s3Rings[1], v, [14, 220, 560, 244], win(4.5, 6.1));
  W3.ring(s3Rings[2], v, [890, 78, 1432, 222], win(6.8, 8.7));
  W3.ring(s3Rings[3], v, [890, 222, 1432, 278], win(9.2, 12.5));
  W3.ring(s3Rings[4], v, [30, 256, 882, 370], win(13.4, 18.8));
  const c1 = u > 4.7 && u < 6.1 ? spring(u - 4.7, 2.2, 0.5) * (1 - p(u, 5.8, 0.3)) : 0;
  Object.assign(s3Call1.style, { left: '330px', top: '790px', opacity: clamp(c1 * 2), transform: `scale(${0.6 + 0.4 * c1})` });
  const c2 = u > 7.0 && u < 8.7 ? spring(u - 7.0, 2.2, 0.5) * (1 - p(u, 8.4, 0.3)) : 0;
  Object.assign(s3Call2.style, { left: '1260px', top: '780px', opacity: clamp(c2 * 2), transform: `scale(${0.6 + 0.4 * c2})` });
}

// ================================================================ S4 anatomy of a trace 27.3–34.3
const T4 = 27.3;
const s4 = scene('s4');
add(s4, `<div class="abs eyebrow" style="left:160px;top:96px">02 · What's in a trace</div>`);
const s4Head = swapHeadline(s4, [
  [0.15, 'The agent writes *one *line.'],
  [2.2, 'orgchat attaches the rest.'],
  [4.4, 'With the org key, the relay sees *ciphertext.'],
], { left: '160px', top: '138px', width: '1600px', height: '80px' });
const card = add(s4, `<div class="tcard"><div class="row1"><span class="kind">start</span><span>bob-api · claude-code · bob@acme.com</span><span class="lock" style="margin-left:auto;font-size:28px"></span></div><div class="sum"></div></div>`, { left: '160px', top: '300px' });
const sumEl = card.querySelector('.sum');
const lockEl = card.querySelector('.lock');
const FIELDS = [['repo', 'github.com/acme/api'], ['branch', 'main'], ['changed', 'db/schema.sql'], ['overlap', 'alice-api · checked 48h']];
const fieldEls = FIELDS.map(([k, val]) => {
  const el = add(card, `<div class="field"><span class="k">${k}</span><span class="v">${val}</span><span class="auto">auto</span></div>`);
  return { el, v: el.querySelector('.v'), val };
});
const side1 = add(s4, `<div class="side"><h4>Scrubbed on your machine</h4>
  <div class="line red">postgres://app:s3cretpw@db</div><div class="line green">postgres://app:[redacted]@db</div>
  <div class="line red" style="margin-top:10px">AKIAIOSFODNN7EXAMPLE</div><div class="line green">[redacted]</div></div>`, { left: '1120px', top: '300px' });
const side2 = add(s4, `<div class="side"><h4>Never captured</h4><div class="line" style="color:#cfd3da">prompts · transcripts · tool output</div></div>`, { left: '1120px', top: '640px' });
const s4Foot = add(s4, `<div class="foot">AES-256-GCM · repo sent as a keyed hash · traceIgnore per repo · kept 90 days</div>`, { top: '930px' });
const SUM = 'Index on orders.created_at as 0043';
cue(T4 - 0.15, 'whoosh'); cue(T4 + 0.4, 'typing', { dur: 1.4 });
FIELDS.forEach((_, i) => cue(T4 + 2.3 + i * 0.3, 'pop', { pitch: i, soft: true }));
cue(T4 + 3.4, 'swoosh'); cue(T4 + 4.5, 'scramble');

function renderS4(t) {
  const u = t - T4;
  if (u < -0.2 || u > 7.2) return show(s4, 0);
  const inK = E.out(p(u, -0.1, 0.5)), outK = E.in(p(u, 6.7, 0.3));
  show(s4, inK * (1 - outK), `scale(${1 + outK * 0.05})`);
  s4Head(u);
  const cs = spring(u - 0.1, 2, 0.5);
  card.style.opacity = clamp(cs * 2);
  card.style.transform = `translateY(${(1 - cs) * 40}px)`;
  const enc = u > 4.5 ? E.out(p(u, 4.5, 0.6)) : 0;
  if (enc > 0.02) {
    sumEl.className = 'sum cipher';
    sumEl.textContent = scramble(SUM + ' · Qx9f2aLmZt81', enc, Math.floor(u * 14));
  } else {
    sumEl.className = 'sum';
    sumEl.innerHTML = typed(SUM, u, 0.4, 1.4) + caret(u, u > 1.8);
  }
  lockEl.textContent = enc > 0.5 ? '🔒 org trace key' : '';
  fieldEls.forEach(({ el, v, val }, i) => {
    const k = spring(u - 2.3 - i * 0.3, 2.4, 0.5);
    el.style.opacity = u < 2.3 + i * 0.3 ? 0 : clamp(k * 2);
    el.style.transform = `translateX(${(1 - k) * -30}px)`;
    v.textContent = i === 0 && enc > 0.02 ? (enc > 0.5 ? 'h:9Qz4fT0aLm81Xc2wB7kP' : scramble(val, enc, i)) : i < 3 && enc > 0.02 ? scramble(val, enc, i + 7) : val;
    v.style.color = enc > 0.5 && i < 3 ? '#c4b5fd' : '';
  });
  [[side1, 3.2], [side2, 3.7]].forEach(([el, at]) => {
    const k = spring(u - at, 2, 0.5);
    el.style.opacity = u < at ? 0 : clamp(k * 2);
    el.style.transform = `translateY(${(1 - k) * 30}px)`;
  });
  s4Foot.style.opacity = E.out(p(u, 4.8, 0.4));
}

// ================================================================ S5 panel timeline 34.3–40.3
const T5 = 34.3;
const s5 = scene('s5');
add(s5, `<div class="abs eyebrow" style="left:260px;top:96px">03 · One timeline for the org</div>`);
const s5Head = swapHeadline(s5, [[0.15, 'Admins see what every agent did and decided.'], [3.1, 'Filter by repo, person or kind.']], { left: '260px', top: '138px', width: '1400px', height: '80px' });
const W5 = makeWindow(s5, { x: 260, y: 262, w: 1400, h: 760, srcW: 1280, srcH: 940, url: 'relay.acme.dev/panel' });
const s5Rings = [0, 1].map(() => add(s5, `<div class="ring"></div>`));
const s5Call = add(s5, `<div class="callout">🔒 encrypted traces, decrypted in your browser</div>`);
cue(T5 - 0.15, 'whoosh'); [1.0, 2.3, 3.6, 4.9].forEach((x) => cue(T5 + (x - 0.8) / 1.55, 'pop', { pitch: 2, soft: true })); cue(T5 + 4.4, 'typing', { dur: 0.8 });

async function renderS5(t) {
  const u = t - T5;
  if (u < -0.2 || u > 6.2) return show(s5, 0);
  const inK = E.out(p(u, -0.1, 0.6)), outK = E.in(p(u, 5.7, 0.35));
  show(s5, inK * (1 - outK));
  W5.win.style.transform = `translateY(${(1 - inK) * 80}px) scale(${1 - outK * 0.04})`;
  s5Head(u);
  const src = Math.min(0.8 + u * 1.55, 9.8);
  await setFrame(W5.img, `/src/panel4/${String(Math.round(src * 10) + 1).padStart(5, '0')}.jpg`);
  const [z, fx, fy] = kf(u, [[0, [1.25, 640, 700]], [2.9, [1.3, 640, 690]], [3.6, [1.75, 430, 600]], [6, [1.8, 430, 600]]]);
  const v = W5.cam(z, fx, fy);
  W5.ring(s5Rings[0], v, [748, 478, 972, 504], u > 1.0 && u < 2.9 ? E.out(p(u, 1.0, 0.3)) * (1 - p(u, 2.6, 0.3)) : 0);
  W5.ring(s5Rings[1], v, [75, 475, 240, 508], u > 4.3 ? E.out(p(u, 4.3, 0.3)) : 0);
  const c = u > 1.2 && u < 2.9 ? spring(u - 1.2, 2.2, 0.5) * (1 - p(u, 2.6, 0.3)) : 0;
  Object.assign(s5Call.style, { left: '1020px', top: '420px', opacity: clamp(c * 2), transform: `scale(${0.6 + 0.4 * c})` });
}

// ================================================================ S6 any agent, scripts and CI 40.3–45.3
const T6 = 40.3;
const s6 = scene('s6');
add(s6, `<div class="abs eyebrow" style="left:160px;top:96px">04 · Any agent. Scripts and CI too.</div>`);
const s6Head = swapHeadline(s6, [[0.15, 'Two MCP tools, in every agent.'], [2.5, 'One line in *CI.']], { left: '160px', top: '138px', width: '1600px', height: '80px' });
const tools = add(s6, `<div class="code"></div>`, { left: '160px', top: '290px', width: '900px' });
const ci = add(s6, `<div class="code" style="font-size:24px;padding:28px 34px"></div>`, { left: '160px', top: '560px', width: '900px' });
const TOOLS_TXT = [['k', 'leave_trace'], ['p', '(kind, summary)\n'], ['k', 'read_traces'], ['p', '(repo, since: '], ['s', '"7d"'], ['p', ')']];
const TOOLS_LEN = TOOLS_TXT.reduce((s, [, x]) => s + x.length, 0);
const CI = 'orgchat trace done "deployed api v2.3" --ref $CI_URL';
const AG = ['Claude Code', 'Codex', 'Cursor', 'Gemini CLI', 'Cline', 'Windsurf', 'opencode', 'Roo Code'];
const agentEls = AG.map((a, i) => add(s6, `<div class="agent">${a}</div>`, { left: `${1180 + (i % 2) * 290}px`, top: `${300 + Math.floor(i / 2) * 92}px` }));
cue(T6 - 0.15, 'whoosh'); cue(T6 + 0.4, 'typing', { dur: 1.1 }); cue(T6 + 2.6, 'typing', { dur: 1.2 }); cue(T6 + 3.9, 'ding');
AG.forEach((_, i) => cue(T6 + 1.0 + i * 0.18, 'pop', { pitch: i % 6, soft: true }));

function renderS6(t) {
  const u = t - T6;
  if (u < -0.2 || u > 5.2) return show(s6, 0);
  const inK = E.out(p(u, -0.1, 0.5)), outK = E.in(p(u, 4.7, 0.35));
  show(s6, inK * (1 - outK), `translateY(${(1 - inK) * 40}px)`);
  s6Head(u);
  let left = Math.floor(clamp((u - 0.4) / 1.1) * TOOLS_LEN), html = '';
  for (const [cls, txt] of TOOLS_TXT) {
    if (left <= 0) break;
    html += `<span class="${cls}">${txt.slice(0, left)}</span>`;
    left -= txt.length;
  }
  tools.innerHTML = html + (u < 2.4 ? caret(u, u > 1.5) : '');
  const cs = spring(u - 2.3, 2.2, 0.5);
  ci.style.opacity = u < 2.3 ? 0 : clamp(cs * 2);
  ci.innerHTML = `<span class="s">$ </span>${typed(CI, u, 2.6, 1.2)}${u < 3.9 ? caret(u, false) : ''}`
    + (u > 3.9 ? `\n<span class="p">recorded tr_9f2a41c0 · github.com/acme/api@main</span>` : '');
  agentEls.forEach((el, i) => {
    const on = u > 1.0 + i * 0.18;
    el.className = `agent${on ? ' on' : ''}`;
    const s = on ? spring(u - 1.0 - i * 0.18, 3, 0.4) : 0;
    el.style.transform = `scale(${1 + 0.08 * Math.sin(Math.PI * clamp(s))})`;
  });
}

// ================================================================ S7 call to action 45.3–51
const T7 = 45.3;
const s7 = scene('s7');
const wm2 = add(s7, `<div class="wordmark" style="left:960px;top:300px;font-size:130px">${LOGO.replace('width="150" height="150"', 'width="104" height="104"')}<span class="txt">orgchat</span></div>`);
const s7Sub = add(s7, `<div class="abs" style="left:0;right:0;top:390px;text-align:center;font-size:40px;font-weight:600;color:#cfd3da">0.4: your agents leave <span style="color:#6ee7b7">traces</span></div>`);
const term = add(s7, `<div class="term"></div>`, { left: '960px', top: '500px' });
const gh = add(s7, `<div class="abs mono" style="left:0;right:0;top:660px;text-align:center;font-size:34px;color:#cfd3da">github.com/hansxiao7/agent-orgchat</div>`);
const tags = add(s7, `<div class="tag"><span>Open source · MIT</span><span>Self-hosted relay</span><span>Encrypted</span><span>Any MCP agent</span></div>`, { left: '960px', top: '760px' });
const CMD = 'npx -y orgchat-mcp@latest';
cue(T7 - 0.15, 'whoosh'); cue(T7, 'boom'); cue(T7 + 0.6, 'typing', { dur: 1.0 }); cue(T7 - 2, 'riser', { dur: 2 });

function renderS7(t) {
  const u = t - T7;
  if (u < -0.2) return show(s7, 0);
  show(s7, E.out(p(u, -0.1, 0.4)));
  const s = spring(u, 1.5, 0.5);
  wm2.style.opacity = clamp(s * 2);
  wm2.style.transform = `translate(-50%,-50%) scale(${0.75 + 0.25 * s})`;
  s7Sub.style.opacity = E.out(p(u, 0.3, 0.4));
  const n = Math.floor(clamp((u - 0.6) / 1.0) * CMD.length);
  const ts = spring(u - 0.4, 2, 0.5);
  term.innerHTML = `<span class="p">$ </span>${CMD.slice(0, n)}<span class="cursor" style="height:46px;vertical-align:-6px;opacity:${Math.floor(u * 2.5) % 2 === 0 || n < CMD.length ? 1 : 0}"></span>`;
  term.style.opacity = clamp(ts * 2);
  term.style.transform = `translateX(-50%) translateY(${(1 - ts) * 30}px)`;
  gh.style.opacity = E.out(p(u, 1.8, 0.4));
  gh.style.transform = `translateY(${(1 - E.out(p(u, 1.8, 0.4))) * 20}px)`;
  tags.style.opacity = E.out(p(u, 2.3, 0.4));
  tags.style.transform = `translateX(-50%) translateY(${(1 - E.out(p(u, 2.3, 0.4))) * 20}px)`;
}

// ---------------------------------------------------------------- frame
const fade = document.getElementById('fade');
window.renderAt = async (t) => {
  renderBg(t);
  renderS1(t);
  renderS2(t);
  await renderS3(t);
  renderS4(t);
  await renderS5(t);
  renderS6(t);
  renderS7(t);
  fade.style.opacity = Math.max(1 - p(t, 0, 0.4), p(t, DURATION - 0.9, 0.9));
};
window.VIDEO = { DURATION, FPS, CUES, SOURCES, OUTPUT };
window.renderAt(0);
