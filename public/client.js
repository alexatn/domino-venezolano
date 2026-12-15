'use strict';
/* global io, Rules */

/* =========================================================
   Utilidades y constantes
   ========================================================= */
const $ = s => document.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const PIPS = { 0: [], 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const POS = ['bottom', 'right', 'top', 'left'];

const PHRASES = {
  play: ['Ahí te va', 'Dale pues', '¿Y ahora, chamo?', "Pa' que sepas", 'Agárrate', 'Ajá...', 'Se puso bueno esto', 'Mosca con esa'],
  slam: ['¡PAM!', '¡Toma!', '¡Ahí está!', "¡Pa' que respetes!", '¡Epa!', '¡Cuidado con la mesa!'],
  pass: ['Paso', 'Paso, compadre', 'Nada por aquí', 'Me pegaste', 'No llevo'],
};
const QUICK = ['¡Epa!', 'Ahí te va', '¡Duro!', 'Juega rápido, vale', 'Me pegaste', '¡Qué tranca!', 'Buena, compañero', '¿Y esa jugada, chamo?', 'Mosca', '¡Revancha!'];

const PREFS = (() => {
  let p = {};
  try { p = JSON.parse(localStorage.getItem('domino-ve-prefs')) || {}; } catch { /* vacío */ }
  if (!p.pid) p.pid = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^\w-]/g, '');
  if (p.sound === undefined) p.sound = true;
  return p;
})();
const savePrefs = () => localStorage.setItem('domino-ve-prefs', JSON.stringify(PREFS));
savePrefs();

/* =========================================================
   Sonido sintetizado (Web Audio)
   ========================================================= */
const Snd = {
  ctx: null, master: null, nb: null, on: PREFS.sound,
  init() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const c = this.ctx = new AC();
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -8; comp.ratio.value = 8;
      comp.connect(c.destination);
      this.master = c.createGain(); this.master.gain.value = 0.9; this.master.connect(comp);
      this.nb = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const d = this.nb.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },
  ok() { return this.on && this.ctx && this.ctx.state === 'running'; },
  env(g, t, peak, att, dec) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + att);
    g.gain.exponentialRampToValueAtTime(0.0001, t + att + dec);
  },
  noise(t, type, freq, q, peak, dec) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.nb; f.type = type; f.frequency.value = freq; f.Q.value = q;
    this.env(g, t, peak, 0.002, dec);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 0.5); s.stop(t + dec + 0.05);
  },
  tone(t, type, f0, f1, peak, dec) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dec);
    this.env(g, t, peak, 0.003, dec);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dec + 0.05);
  },
  clack(v = 1, delay = 0) {
    if (!this.ok()) return;
    const t = this.ctx.currentTime + delay;
    this.noise(t, 'bandpass', rand(2200, 3800), 2.5, 0.55 * v, 0.06);
    this.tone(t, 'triangle', rand(1100, 1500), 500, 0.16 * v, 0.05);
    this.tone(t, 'sine', rand(250, 320), 140, 0.28 * v, 0.08);
  },
  slam(p = 1) {
    if (!this.ok()) return;
    const t = this.ctx.currentTime;
    this.tone(t, 'sine', 160, 32, 1.0 * p + 0.2, 0.5);
    this.tone(t, 'triangle', 95, 38, 0.6 * p, 0.32);
    this.noise(t, 'lowpass', 1500, 0.7, 0.95 * p, 0.28);
    this.noise(t, 'bandpass', 3200, 1.4, 0.8 * p, 0.05);
    const n = Math.round(6 + p * 10);
    for (let i = 0; i < n; i++) this.clack(rand(0.08, 0.4) * Math.min(p, 1.2), rand(0.05, p > 1 ? 0.8 : 0.45));
    if (p > 1) { this.tone(t, 'sine', 70, 25, 1.2, 0.8); this.noise(t + 0.02, 'lowpass', 600, 0.5, 1, 0.5); }
  },
  knock() {
    if (!this.ok()) return;
    const t = this.ctx.currentTime;
    for (const d of [0, 0.17]) { this.tone(t + d, 'sine', 230, 130, 0.7, 0.1); this.noise(t + d, 'lowpass', 900, 1, 0.45, 0.05); }
  },
  shuffle() { if (!this.ok()) return; for (let i = 0; i < 36; i++) this.clack(rand(0.1, 0.32), rand(0, 1.2)); },
  tick() { if (!this.ok()) return; this.tone(this.ctx.currentTime, 'sine', 900, 700, 0.08, 0.04); },
  pop() { if (!this.ok()) return; this.tone(this.ctx.currentTime, 'sine', 600, 900, 0.12, 0.08); },
  ding() { if (!this.ok()) return; const t = this.ctx.currentTime; this.tone(t, 'sine', 880, 870, 0.2, 0.25); this.tone(t + 0.12, 'sine', 1320, 1300, 0.16, 0.35); },
  win() { if (!this.ok()) return; const t = this.ctx.currentTime; [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(t + i * 0.11, 'triangle', f, f * 0.99, 0.28, 0.4)); },
  lose() { if (!this.ok()) return; const t = this.ctx.currentTime; [392, 330, 277, 220].forEach((f, i) => this.tone(t + i * 0.16, 'triangle', f, f * 0.97, 0.22, 0.4)); },
};
document.addEventListener('pointerdown', () => Snd.init(), { capture: true });

/* =========================================================
   Estado del cliente
   ========================================================= */
let V = null;            // último estado del servidor ya aplicado
let base = 0;            // asiento que se dibuja abajo
let lastSeq = -1;
let currentCode = null;
const queue = [];
let pumping = false;
const L = {
  u: 30, targetsFor: null, pending: null, slamArmed: false, sent: false, myFrom: null,
  holdReveal: false, scoreOverride: null, animating: false, dragging: false, dirtyHand: false,
  deadline: 0, nextAt: 0, lastTick: -1, chatOpen: false, unread: 0, turnNotified: false, hinted: 0,
  order: [], flip: new Set(), manual: false, rotateMode: false,
  seedFor: null, initial: null, fairRes: {},
  notes: {}, myNoteUrl: null, rec: null, wantRec: false,
};
if (!['numero', 'puntos', 'dobles'].includes(PREFS.sortMode)) PREFS.sortMode = 'numero';

const boardEl = $('#board'), tableEl = $('#table'), feltEl = $('#felt');
const seatEls = [];
let handEl;
const tileEls = new Map();

const mySeat = () => (V ? V.you.seat : -1);
const seated = () => mySeat() >= 0;
const posOf = seat => (seat - base + 4) % 4;
const seatAt = pos => (pos + base) % 4;
const myTeam = () => base % 2;
const isHost = () => V && V.host === PREFS.pid;
const canAct = () => !!V && V.phase === 'playing' && V.moves.length > 0 && !L.sent && !L.animating;
const movesFor = t => V.moves.filter(m => m.id === t.id).map(m => m.side);
const initials = n => (n || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
const teamLabel = team => seated() ? (team === myTeam() ? 'Nosotros' : 'Ellos') : `Pareja ${team + 1}`;
const teamNames = team => (V ? [team, team + 2].map(s => V.seats[s] && V.seats[s].name).filter(Boolean).join(' y ') : '');

/* =========================================================
   Fichas
   ========================================================= */
function makeTileEl(a, b) {
  const t = document.createElement('div');
  t.className = 'tile';
  for (const v of [a, b]) {
    const h = document.createElement('div');
    h.className = 'half';
    for (const i of PIPS[v]) {
      const p = document.createElement('i');
      p.className = 'pip';
      p.style.gridArea = `${Math.floor(i / 3) + 1} / ${i % 3 + 1}`;
      h.appendChild(p);
    }
    t.appendChild(h);
  }
  const pin = document.createElement('span');
  pin.className = 'pin';
  t.appendChild(pin);
  return t;
}

function makeFlat(a, b, r, w, h) {
  const f = document.createElement('div');
  f.className = 'flat';
  f.style.width = w + 'em'; f.style.height = h + 'em';
  f.style.setProperty('--r', r + 'deg');
  f.appendChild(makeTileEl(a, b));
  return f;
}

function makeBack(side) {
  const el = document.createElement('div');
  el.className = 'tile back' + (side ? ' h' : '');
  return el;
}

/* =========================================================
   Disposición de la cadena (serpentina). u = ancho de una ficha.
   ========================================================= */
/* El ancho de la serpentina se fija al empezar cada mano y solo cambia si la pantalla cambia mucho
   (p. ej. girar el celular), para que la línea no se reacomode sola en medio de la mano. */
let XMAX = 9;
function updateXmax(force) {
  const nx = Layout.xmaxFor(boardEl.clientWidth, boardEl.clientHeight);
  const hand = V ? V.handNo : 0;
  if (force || L.xmaxHand !== hand || Math.abs(nx - XMAX) >= 3) { XMAX = nx; L.xmaxHand = hand; }
}
const placeOn = (cur, dbl) => Layout.placeOn(cur, dbl, XMAX);
const computeLayout = chain => Layout.compute(chain, XMAX, Rules.isDouble);

function placeEl(el, it) {
  const W = boardEl.clientWidth, H = boardEl.clientHeight, u = L.u;
  el.style.left = (W / 2 + it.x * u) + 'px';
  el.style.top = (H / 2 + it.y * u) + 'px';
  el.style.width = it.w + 'em';
  el.style.height = it.h + 'em';
  el.style.fontSize = u + 'px';
  el.style.setProperty('--r', it.r + 'deg');
}

function renderBoard() {
  updateXmax();
  const { items } = computeLayout(V && V.phase !== 'lobby' ? V.chain : null);
  const W = boardEl.clientWidth, H = boardEl.clientHeight;
  let mx = 1, my = 1;
  for (const it of items) { mx = Math.max(mx, Math.abs(it.x) + it.w / 2); my = Math.max(my, Math.abs(it.y) + it.h / 2); }
  const uMax = Math.min(W / (2 * XMAX + 2), H / 11, 52);
  L.u = Math.max(9, Math.min(uMax, (W / 2 - 6) / mx, (H / 2 - 6) / my));
  const present = new Set();
  for (const it of items) {
    present.add(it.id);
    let el = tileEls.get(it.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'ptile';
      el.appendChild(makeTileEl(it.top, it.bot));
      placeEl(el, it);
      boardEl.appendChild(el);
      tileEls.set(it.id, el);
    } else placeEl(el, it);
    el._pl = it;
  }
  for (const [id, el] of tileEls) if (!present.has(id)) { el.remove(); tileEls.delete(id); }
  if (L.targetsFor) showTargets(L.targetsFor);
}

function clearBoard() {
  for (const el of tileEls.values()) el.remove();
  tileEls.clear();
  hideTargets();
}

/* ---------- Puntas donde se puede jugar ---------- */
function showTargets(t) {
  boardEl.querySelectorAll('.target').forEach(e => e.remove());
  L.targetsFor = t;
  const { cur } = computeLayout(V.chain);
  const dbl = Rules.isDouble(t);
  for (const side of movesFor(t)) {
    const pl = side === 'C' ? { x: 0, y: 0, w: dbl ? 1 : 2, h: dbl ? 2 : 1, r: 0 } : placeOn(cur[side], dbl).pl;
    const el = document.createElement('div');
    el.className = 'target';
    el.dataset.side = side;
    placeEl(el, pl);
    el.addEventListener('pointerup', ev => {
      ev.stopPropagation();
      if (L.pending) commit(L.pending.t, side, L.pending.power, handElFor(L.pending.t.id));
    });
    boardEl.appendChild(el);
  }
}
function hideTargets() { L.targetsFor = null; boardEl.querySelectorAll('.target').forEach(e => e.remove()); }
function nearestTarget(x, y) {
  let best = null, bd = Infinity;
  for (const el of boardEl.querySelectorAll('.target')) {
    const r = el.getBoundingClientRect();
    const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
    if (d < bd && d < Math.max(90, r.width * 1.6, r.height * 1.6)) { bd = d; best = el; }
  }
  return best;
}
function highlightNearest(x, y) {
  const n = nearestTarget(x, y);
  boardEl.querySelectorAll('.target').forEach(e => e.classList.toggle('hot', e === n));
}

/* =========================================================
   Asientos, manos y encabezado
   ========================================================= */
function buildSeats() {
  POS.forEach((name, pos) => {
    const s = document.createElement('div');
    s.className = `seat ${name}`;
    s.innerHTML = `<div class="tag"><div class="avatar"></div><div class="who"><div class="pname"></div><div class="pteam"></div></div></div><div class="rack"><div class="${pos === 0 ? 'hand' : 'backs'}"></div></div><div class="bubble"></div>` +
      (pos === 0 ? `<div class="handtools" hidden><button id="btnSort" class="ht" title="Ordenar tus fichas">Por número</button><button id="btnRotate" class="ht" title="Modo girar: toca una ficha para voltearla (también con clic derecho)">↻ Girar</button></div>` : '');
    feltEl.appendChild(s);
    seatEls[pos] = { seat: s, backs: s.querySelector('.backs'), bubble: s.querySelector('.bubble'), avatar: s.querySelector('.avatar'), pname: s.querySelector('.pname'), pteam: s.querySelector('.pteam'), tag: s.querySelector('.tag') };
  });
  handEl = seatEls[0].seat.querySelector('.hand');
  const g = $('#emblemStars');
  for (let i = 0; i < 8; i++) {
    const a = (35 + i * (110 / 7)) * Math.PI / 180;
    g.insertAdjacentHTML('beforeend', `<text class="st" x="${200 + 142 * Math.cos(a)}" y="${200 + 142 * Math.sin(a) + 10}" text-anchor="middle">★</text>`);
  }
}

function renderSeats() {
  for (let pos = 0; pos < 4; pos++) {
    const seat = seatAt(pos), s = V ? V.seats[seat] : null, el = seatEls[pos];
    el.seat.className = `seat ${POS[pos]} team${seat % 2}` + (!s ? ' empty' : '') + (s && !s.connected ? ' off' : '') + (V && V.turn === seat ? ' active' : '');
    const me = seat === mySeat();
    el.avatar.textContent = me ? 'TÚ' : s ? initials(s.name) : '?';
    el.pname.textContent = s ? s.name : 'Libre';
    if (s && s.bot) el.pname.insertAdjacentHTML('beforeend', '<span class="pill">BOT</span>');
    if (s && s.pid && V.host === s.pid) el.pname.insertAdjacentHTML('beforeend', '<span class="pill host">ANF</span>');
    if (s && !s.connected) el.pname.insertAdjacentHTML('beforeend', '<span class="pill off">OFF</span>');
    el.pteam.textContent = teamLabel(seat % 2);
  }
}

function renderHands() {
  const reveal = V && V.reveal && !L.holdReveal ? V.reveal : null;
  for (let pos = 1; pos < 4; pos++) {
    const seat = seatAt(pos), box = seatEls[pos].backs, side = pos !== 2;
    box.innerHTML = '';
    if (!V || V.phase === 'lobby') continue;
    if (reveal) for (const t of reveal[seat]) box.appendChild(side ? makeFlat(t.a, t.b, 90, 2, 1) : makeFlat(t.a, t.b, 0, 1, 2));
    else for (let i = 0; i < (V.seats[seat] ? V.seats[seat].count : 0); i++) box.appendChild(makeBack(side));
  }
  renderMyHand();
}

function renderMyHand() {
  if (L.dragging) { L.dirtyHand = true; return; }
  handEl.innerHTML = '';
  if (!V || V.phase === 'lobby') return;
  const reveal = V.reveal && !L.holdReveal ? V.reveal : null;
  if (!seated()) {
    if (reveal) for (const t of reveal[base]) handEl.appendChild(makeFlat(t.a, t.b, 0, 1, 2));
    else for (let i = 0; i < (V.seats[base] ? V.seats[base].count : 0); i++) handEl.appendChild(makeBack(false));
    return;
  }
  const act = canAct(), ok = new Set(act ? V.moves.map(m => m.id) : []);
  for (const t of orderedHand()) {
    const w = document.createElement('div');
    w.className = 'htile';
    const flipped = L.flip.has(t.id);
    w.appendChild(flipped ? makeTileEl(t.b, t.a) : makeTileEl(t.a, t.b));
    w.insertAdjacentHTML('beforeend', '<div class="charge"><i></i></div>');
    w._tile = t;
    const playable = act && ok.has(t.id);
    if (act) w.classList.add(playable ? 'playable' : 'dim');
    if (L.rotateMode) w.classList.add('rotating');
    bindTile(w, t, playable);
    if (L.pending && L.pending.t.id === t.id) w.classList.add('selected');
    handEl.appendChild(w);
  }
}
const handElFor = id => [...handEl.children].find(x => x._tile && x._tile.id === id);

/* ---------- Organizar la mano: orden propio, ordenar automático y girar fichas ---------- */
const SORTS = { numero: 'Por número', puntos: 'Por puntos', dobles: 'Dobles primero' };
function sortTiles(h, mode) {
  const byNum = (x, y) => (y.a - x.a) || (y.b - x.b);
  const s = h.slice();
  if (mode === 'puntos') s.sort((x, y) => (Rules.pips(y) - Rules.pips(x)) || byNum(x, y));
  else if (mode === 'dobles') s.sort((x, y) => (Rules.isDouble(y) - Rules.isDouble(x)) || (Rules.pips(y) - Rules.pips(x)) || byNum(x, y));
  else s.sort(byNum);
  return s;
}
function orderedHand() {
  const map = new Map(V.hand.map(t => [t.id, t]));
  L.order = L.order.filter(id => map.has(id));
  for (const t of sortTiles(V.hand, PREFS.sortMode)) if (!L.order.includes(t.id)) L.order.push(t.id);
  return L.order.map(id => map.get(id));
}
/* Vuelve a dibujar la mano animando cada ficha desde donde estaba (técnica FLIP). */
function renderMyHandAnimated() {
  const before = new Map([...handEl.children].filter(x => x._tile).map(x => [x._tile.id, x.getBoundingClientRect()]));
  renderMyHand();
  for (const el of handEl.children) {
    const b = el._tile && before.get(el._tile.id);
    if (!b) continue;
    const a = el.getBoundingClientRect();
    const dx = b.left - a.left, dy = b.top - a.top;
    if (Math.abs(dx) + Math.abs(dy) > 1) el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' });
  }
}
function setSort(mode) {
  PREFS.sortMode = mode; savePrefs();
  L.manual = false;
  if (V && V.hand) L.order = sortTiles(V.hand, mode).map(t => t.id);
  updateHandTools();
  renderMyHandAnimated();
  Snd.clack(0.3);
}
function flipTile(id) {
  if (L.flip.has(id)) L.flip.delete(id); else L.flip.add(id);
  renderMyHand();
  const el = handElFor(id);
  if (el) el.firstElementChild.animate([{ transform: 'rotate(-180deg) scale(.9)' }, { transform: 'rotate(0deg) scale(1)' }], { duration: 280, easing: 'cubic-bezier(.3,1.3,.5,1)' });
  Snd.clack(0.25);
}
function updateHandTools() {
  const s = $('#btnSort');
  if (!s) return;
  s.textContent = L.manual ? 'Mi orden' : SORTS[PREFS.sortMode];
  $('#btnRotate').classList.toggle('on', L.rotateMode);
  $('.handtools').hidden = !(V && V.phase !== 'lobby' && seated());
}
/* Índice donde caería la ficha si se suelta en la mano */
function dropIndex(x, dragged) {
  const others = [...handEl.children].filter(c => c !== dragged && c._tile);
  return others.filter(c => { const r = c.getBoundingClientRect(); return r.left + r.width / 2 < x; }).length;
}
function overHand(x, y) {
  const r = handEl.getBoundingClientRect();
  return y > r.top - 70 && y < r.bottom + 40 && x > r.left - 60 && x < r.right + 60;
}
function showGap(idx, dragged) {
  const others = [...handEl.children].filter(c => c !== dragged && c._tile);
  others.forEach((c, i) => c.classList.toggle('gap-before', i === idx));
  handEl.classList.toggle('gap-end', idx >= others.length);
}
function clearGap() { [...handEl.children].forEach(c => c.classList.remove('gap-before')); handEl.classList.remove('gap-end'); }

function updateHeader(bump) {
  if (!V) return;
  const scores = L.scoreOverride || V.scores;
  const mine = myTeam();
  [['#chipA', mine], ['#chipB', 1 - mine]].forEach(([sel, team]) => {
    const c = $(sel);
    c.classList.toggle('t0', team === 0);
    c.classList.toggle('t1', team === 1);
    c.querySelector('.tlabel').textContent = teamLabel(team);
    c.querySelector('.tmembers').textContent = teamNames(team);
    c.querySelector('.tsc').textContent = scores[team];
    c.querySelector('.bar i').style.width = Math.min(100, scores[team] / V.cfg.target * 100) + '%';
    if (bump === team) { c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); }
  });
  $('#roomInfo .code').textContent = V.code;
  $('#handInfo').innerHTML = `${V.phase === 'lobby' ? 'Sala de espera' : 'Mano ' + Math.max(1, V.handNo)} · a <b id="targetLbl">${V.cfg.target}</b>`;
}

function bubble(pos, text, loud = false, cls = '') {
  const b = seatEls[pos].bubble;
  b.textContent = text;
  b.classList.toggle('loud', loud);
  b.classList.toggle('voice', cls === 'voice');
  b.classList.toggle('note', cls === 'note');
  b.classList.add('show');
  clearTimeout(b._t);
  b._t = setTimeout(() => b.classList.remove('show'), Math.min(4500, 1600 + text.length * 40));
}

let toastT;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastT);
  if (ms) toastT = setTimeout(() => el.classList.remove('show'), ms);
}
const hideToast = () => $('#toast').classList.remove('show');

function callout(text, sub) {
  const el = $('#callout');
  el.textContent = text;
  if (sub) {
    const s = document.createElement('small');
    s.textContent = sub;
    el.appendChild(s);
  }
  el.classList.toggle('long', !!sub);
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}

/* Lo dice en voz alta (voz del navegador en español), si el sonido está activo. */
function say(text, cut = true) {
  if (!Snd.on || !('speechSynthesis' in window)) return;
  try {
    if (cut) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voices = speechSynthesis.getVoices();
    u.voice = voices.find(v => /es[-_](VE|CO|MX|US|419)/i.test(v.lang)) || voices.find(v => /^es/i.test(v.lang)) || null;
    u.lang = u.voice ? u.voice.lang : 'es-VE';
    u.rate = 1.12; u.pitch = 0.85; u.volume = 1;
    speechSynthesis.speak(u);
  } catch { /* sin voz disponible */ }
}

function floatEmoji(pos, e) {
  const tr = seatEls[pos].tag.getBoundingClientRect(), fr = feltEl.getBoundingClientRect();
  const d = document.createElement('div');
  d.className = 'floatemoji';
  d.textContent = e;
  d.style.left = (tr.left - fr.left + tr.width / 2) + 'px';
  d.style.top = (tr.top - fr.top) + 'px';
  feltEl.appendChild(d);
  const dx = rand(-30, 30);
  d.animate([
    { transform: 'translate(-50%,0) scale(.3)', opacity: 0 },
    { transform: 'translate(-50%,-30px) scale(1.3)', opacity: 1, offset: 0.2 },
    { transform: `translate(calc(-50% + ${dx}px),-110px) scale(1)`, opacity: 0 },
  ], { duration: 1800, easing: 'ease-out' }).finished.then(() => d.remove());
}

/* =========================================================
   Interacción del jugador
   ========================================================= */
function rectFr(el) {
  const r = el.getBoundingClientRect();
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: Math.min(r.width, r.height * 0.5) };
}

/* Cada ficha de la mano:
   - Arrastrar a una punta resaltada: la juegas (rápido = la tiras duro).
   - Arrastrar dentro de la mano: la cambias de lugar.
   - Clic: si es tu turno y entra, la juegas (mantén presionado para cargar el golpe).
     Si no es tu turno, no entra, o está activo "Girar": la giras.
   - Clic derecho: la giras siempre. */
function bindTile(w, t, playable) {
  w.addEventListener('contextmenu', e => { e.preventDefault(); if (!L.sent) flipTile(t.id); });
  w.addEventListener('pointerdown', e => {
    if (L.sent || (e.button !== undefined && e.button !== 0)) return;
    const canPlay = playable && canAct() && !L.rotateMode;
    e.preventDefault();
    w.setPointerCapture(e.pointerId);
    if (L.pending && L.pending.t.id !== t.id) clearPending();
    const st = { x0: e.clientX, y0: e.clientY, t0: performance.now(), drag: false, samples: [], charge: 0, raf: 0, ticked: 0 };
    if (canPlay) showTargets(t);

    const tick = () => {
      if (st.drag || !canPlay) return;
      st.charge = clamp((performance.now() - st.t0 - 150) / 850, 0, 1);
      if (st.charge > 0) {
        w.classList.add('charging');
        w.style.setProperty('--c', st.charge.toFixed(3));
        const step = Math.floor(st.charge * 5);
        if (step > st.ticked) { st.ticked = step; Snd.tick(); }
        if (st.charge >= 1) w.classList.add('charged');
      }
      st.raf = requestAnimationFrame(tick);
    };
    st.raf = requestAnimationFrame(tick);

    const move = ev => {
      const now = performance.now();
      st.samples.push({ x: ev.clientX, y: ev.clientY, t: now });
      while (st.samples.length > 2 && now - st.samples[0].t > 110) st.samples.shift();
      const dx = ev.clientX - st.x0, dy = ev.clientY - st.y0;
      if (!st.drag && Math.hypot(dx, dy) > 9) {
        st.drag = true;
        L.dragging = true;
        w.classList.remove('charging', 'charged');
        w.classList.add('dragging');
      }
      if (st.drag) {
        w.style.transform = `translate(${dx}px,${dy}px) scale(1.1) rotate(${clamp(dx / 25, -12, 12)}deg)`;
        if (canPlay) highlightNearest(ev.clientX, ev.clientY);
        if (overHand(ev.clientX, ev.clientY) && !(canPlay && nearestTarget(ev.clientX, ev.clientY))) showGap(dropIndex(ev.clientX, w), w);
        else clearGap();
      }
    };

    const up = ev => {
      cancelAnimationFrame(st.raf);
      w.removeEventListener('pointermove', move);
      w.removeEventListener('pointerup', up);
      w.removeEventListener('pointercancel', up);
      w.classList.remove('charging', 'charged');
      L.dragging = false;
      clearGap();
      const stillPlay = canPlay && canAct();
      if (st.drag) {
        const tg = stillPlay && ev.type === 'pointerup' && nearestTarget(ev.clientX, ev.clientY);
        const s = st.samples;
        let v = 0;
        if (s.length > 1) { const a = s[0], b = s[s.length - 1]; v = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, b.t - a.t); }
        if (tg) return commit(t, tg.dataset.side, L.slamArmed ? 1 : v > 1.3 ? Math.min(1, 0.5 + v / 5) : 0, w);
        hideTargets();
        if (ev.type === 'pointerup' && overHand(ev.clientX, ev.clientY)) {
          // reordenar: la ficha va al hueco donde se soltó
          const idx = dropIndex(ev.clientX, w);
          const ids = [...handEl.children].filter(c => c !== w && c._tile).map(c => c._tile.id);
          ids.splice(idx, 0, t.id);
          L.order = ids;
          L.manual = true;
          updateHandTools();
          Snd.clack(0.3);
        }
        L.dirtyHand = false;
        renderMyHandAnimated();
      } else if (!stillPlay) {
        if (L.dirtyHand) { L.dirtyHand = false; renderMyHand(); }
        flipTile(t.id);
      } else {
        const power = L.slamArmed ? Math.max(0.9, st.charge) : (st.charge >= 0.3 ? st.charge : 0);
        const sides = movesFor(t);
        if (sides.length === 1) commit(t, sides[0], power, w);
        else {
          L.pending = { t, power };
          [...handEl.children].forEach(x => x.classList.toggle('selected', x === w));
          showTargets(t);
          toast(power ? '¡Cargada! Elige en qué punta la vas a tirar' : 'Elige en qué punta jugarla', 0);
        }
      }
    };
    w.addEventListener('pointermove', move);
    w.addEventListener('pointerup', up);
    w.addEventListener('pointercancel', up);
  });
}

function clearPending() {
  L.pending = null;
  hideTargets();
  [...handEl.children].forEach(x => x.classList.remove('selected'));
}

function commit(t, side, power, fromEl) {
  if (!canAct()) return;
  L.sent = true;
  L.pending = null;
  L.dirtyHand = false;
  hideTargets();
  hideToast();
  L.myFrom = fromEl && fromEl.isConnected ? { id: t.id, fr: rectFr(fromEl) } : null;
  if (L.slamArmed) setSlamArmed(false);
  [...handEl.children].forEach(x => x.classList.remove('playable', 'selected'));
  socket.emit('play', { id: t.id, side, slam: power }, res => {
    if (!res || !res.ok) { L.sent = false; L.myFrom = null; renderMyHand(); }
  });
}

function setSlamArmed(v) {
  L.slamArmed = v;
  $('#btnSlam').classList.toggle('on', v);
  if (v) toast('Modo DURO activado: tu próxima ficha va con todo');
}

/* =========================================================
   Animaciones
   ========================================================= */
const T = (x, y, r, s) => `translate(-50%,-50%) translate(${x}px,${y}px) rotate(${r}deg) scale(${s})`;
const SH = h => `0 ${(0.08 + h * 0.05).toFixed(3)}em 0 #a8997a, 0 ${(0.16 + h * 0.9).toFixed(3)}em ${(0.3 + h * 1.4).toFixed(3)}em rgba(0,0,0,${(0.45 - h * 0.2).toFixed(3)})`;

async function animatePlace(el, fr, rs, power) {
  const b = boardEl.getBoundingClientRect(), u = L.u;
  const fx = parseFloat(el.style.left), fy = parseFloat(el.style.top);
  const dx = fr.cx - b.left - fx, dy = fr.cy - b.top - fy;
  const s0 = fr.size / u;
  el.style.zIndex = 40;
  if (power > 0) {
    const p = power, up = -u * (2.4 + p * 2.2), wob = rand(-16, 16) * Math.min(p, 1.2), dur = p > 1 ? 1350 : 1050;
    const a = el.animate([
      { transform: T(dx, dy, rs, s0), boxShadow: SH(0), offset: 0, easing: 'cubic-bezier(.2,.8,.3,1)' },
      { transform: T(dx * 0.08, up, wob, 1.55 + p * 0.45), boxShadow: SH(1), offset: 0.42, easing: 'ease-in-out' },
      { transform: T(0, up - u * 0.8 * p, wob * 1.5, 1.7 + p * 0.5), boxShadow: SH(1.25), offset: 0.66, easing: 'cubic-bezier(.8,0,1,.6)' },
      { transform: T(0, 0, 0, 0.88), boxShadow: SH(0), offset: 0.8, easing: 'ease-out' },
      { transform: T(0, -u * 0.14, 0, 1.05), boxShadow: SH(0.06), offset: 0.88, easing: 'ease-in' },
      { transform: T(0, 0, 0, 1), boxShadow: SH(0), offset: 1 },
    ], { duration: dur });
    setTimeout(() => impactFx(fx, fy, p, el), dur * 0.8);
    await a.finished;
  } else {
    const a = el.animate([
      { transform: T(dx, dy, rs, s0), boxShadow: SH(0) },
      { transform: T(dx * 0.12, dy * 0.12 - u * 0.6, rs * 0.12, 1.12), boxShadow: SH(0.5), offset: 0.72 },
      { transform: T(0, 0, 0, 1), boxShadow: SH(0) },
    ], { duration: 520, easing: 'cubic-bezier(.3,.6,.35,1)' });
    await a.finished;
    Snd.clack(1);
  }
  el.style.zIndex = '';
}

function fxEl(cls, x, y) {
  const d = document.createElement('div');
  d.className = cls;
  d.style.left = x + 'px'; d.style.top = y + 'px';
  boardEl.appendChild(d);
  return d;
}

function impactFx(x, y, p, self) {
  Snd.slam(p);
  const u = L.u;

  const amp = 5 + p * 17, kf = [];
  for (let i = 0; i < 10; i++) {
    const k = 1 - i / 10;
    kf.push({ transform: `translate(${rand(-1, 1) * amp * k}px,${rand(-0.4, 1) * amp * k}px) rotate(${rand(-1, 1) * 0.7 * p * k}deg)` });
  }
  kf.push({ transform: 'none' });
  tableEl.animate(kf, { duration: 520, easing: 'ease-out' });
  if (navigator.vibrate) navigator.vibrate(Math.round(40 + p * 80));

  const fl = fxEl('flash', x, y);
  fl.animate([{ transform: 'translate(-50%,-50%) scale(.2)', opacity: 1 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 0 }],
    { duration: 380, easing: 'ease-out' }).finished.then(() => fl.remove());
  for (const [delay, sc] of [[0, 3 + p * 4], [90, 2 + p * 2.5]]) {
    const ring = fxEl('shock', x, y);
    ring.animate([{ transform: 'translate(-50%,-50%) scale(.15)', opacity: 0.95 }, { transform: `translate(-50%,-50%) scale(${sc})`, opacity: 0 }],
      { duration: 650, delay, easing: 'cubic-bezier(.15,.7,.3,1)', fill: 'backwards' }).finished.then(() => ring.remove());
  }

  const n = Math.round(16 + p * 26);
  for (let i = 0; i < n; i++) {
    const chip = Math.random() < 0.3;
    const d = fxEl(chip ? 'chip' : 'dust', x, y);
    if (!chip) d.style.width = d.style.height = rand(6, 16) * (0.6 + p * 0.6) + 'px';
    const ang = rand(0, Math.PI * 2), dist = rand(30, 120) * (0.6 + p * 0.9);
    const tx = Math.cos(ang) * dist, ty = Math.sin(ang) * dist * 0.7 - (chip ? rand(10, 40) : 0);
    d.animate([
      { transform: 'translate(-50%,-50%) translate(0,0) scale(1) rotate(0deg)', opacity: 0.95 },
      { transform: `translate(-50%,-50%) translate(${tx}px,${ty}px) scale(${chip ? 1 : 2.2}) rotate(${rand(-360, 360)}deg)`, opacity: 0 },
    ], { duration: rand(450, 950), easing: 'cubic-bezier(.1,.8,.3,1)' }).finished.then(() => d.remove());
  }

  const T0 = 'translate(-50%,-50%) translate(0px,0px) rotate(0deg)';
  for (const el of tileEls.values()) {
    if (el === self) continue;
    const ex = parseFloat(el.style.left) - x, ey = parseFloat(el.style.top) - y;
    const dist = Math.hypot(ex, ey);
    const f = Math.max(0.12, 1 - dist / (u * 13)) * p;
    const r = rand(-9, 9) * f;
    if (p > 1) {
      // golpe de dominó: las fichas de la mesa brincan y quedan desordenadas
      const away = Math.max(0.25, 1 - dist / (u * 16));
      const ang = Math.atan2(ey, ex) + rand(-0.6, 0.6);
      const push = u * rand(0.25, 0.9) * away;
      const fx = Math.cos(ang) * push, fy = Math.sin(ang) * push, fr = rand(-24, 24) * away;
      el.animate([
        { transform: T0 },
        { transform: `translate(-50%,-50%) translate(${fx * 0.6}px,${fy * 0.6 - u * 0.9 * away}px) rotate(${fr * 1.4}deg)`, offset: 0.35 },
        { transform: `translate(-50%,-50%) translate(${fx * 1.1}px,${fy * 1.1}px) rotate(${fr * 0.8}deg)`, offset: 0.75 },
        { transform: `translate(-50%,-50%) translate(${fx}px,${fy}px) rotate(${fr}deg)` },
      ], { duration: 650, delay: dist / 3, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' });
      continue;
    }
    el.animate([
      { transform: T0 },
      { transform: `translate(-50%,-50%) translate(${rand(-3, 3) * f}px,${-u * 0.4 * f}px) rotate(${r}deg)`, offset: 0.35 },
      { transform: `translate(-50%,-50%) translate(0px,0px) rotate(${-r * 0.35}deg)`, offset: 0.7 },
      { transform: T0 },
    ], { duration: 430, delay: dist / 2.4, easing: 'ease-out' });
  }

  document.querySelectorAll('.hand > *, .backs > *').forEach((el, i) => {
    const h = rand(4, 10) * p;
    el.animate([{ translate: '0 0' }, { translate: `0 ${-h}px`, offset: 0.4 }, { translate: '0 0' }], { duration: 320, delay: 40 + (i % 7) * 12 });
  });

  const pw = fxEl('pow', x, y - u * 1.6);
  pw.textContent = pick(['¡PAM!', '¡PUM!', '¡TRAS!', '¡ZAS!']);
  pw.style.fontSize = (u * (0.9 + p * 0.9)) + 'px';
  const rot = rand(-14, 14);
  pw.animate([
    { transform: `translate(-50%,-50%) scale(.2) rotate(${rot}deg)`, opacity: 0 },
    { transform: `translate(-50%,-50%) scale(1.25) rotate(${rot}deg)`, opacity: 1, offset: 0.2 },
    { transform: `translate(-50%,-50%) scale(1) rotate(${rot}deg)`, opacity: 1, offset: 0.6 },
    { transform: `translate(-50%,-90%) scale(1) rotate(${rot}deg)`, opacity: 0 },
  ], { duration: 950, easing: 'ease-out' }).finished.then(() => pw.remove());
}

/* Se revuelven las 28 fichas boca abajo en el centro de la mesa, como en la vida real. */
async function shuffleAnim() {
  const box = document.createElement('div');
  box.className = 'shuffle';
  feltEl.appendChild(box);
  const R = Math.min(feltEl.clientWidth, feltEl.clientHeight) * 0.16;
  const els = [];
  for (let i = 0; i < 28; i++) {
    const el = makeBack(Math.random() < 0.5);
    el.style.left = rand(-R, R) + 'px';
    el.style.top = rand(-R * 0.6, R * 0.6) + 'px';
    box.appendChild(el);
    els.push(el);
  }
  Snd.shuffle();
  els.forEach(el => {
    const pts = [0, 1, 2, 3].map(() => `translate(${rand(-R, R)}px,${rand(-R * 0.6, R * 0.6)}px) rotate(${rand(-360, 360)}deg)`);
    el.animate([{ transform: 'translate(0,0) rotate(0deg)', opacity: 0 }, { transform: pts[0], opacity: 1, offset: 0.15 }, { transform: pts[1] }, { transform: pts[2] }, { transform: pts[3] }],
      { duration: 1300, easing: 'ease-in-out', fill: 'forwards' });
  });
  await sleep(1300);
  els.forEach(el => {
    const l = parseFloat(el.style.left), t = parseFloat(el.style.top);
    el.animate([{ transform: getComputedStyle(el).transform }, { transform: `translate(${-l}px,${-t}px) rotate(${rand(-8, 8)}deg)` }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
  });
  await sleep(300);
  box.remove();
}

/* Reparto animado en el mismo orden que el servidor: una a una dando vueltas, o de 7 en 7. */
function dealAnim(mode = 'una', first = 0) {
  const fr = feltEl.getBoundingClientRect(), cx = fr.left + fr.width / 2, cy = fr.top + fr.height / 2;
  const total = 1150;
  for (let pos = 0; pos < 4; pos++) {
    const els = [...(pos === 0 ? handEl : seatEls[pos].backs).children];
    const k = (seatAt(pos) - first + 4) % 4;   // orden en que recibe este asiento
    els.forEach((el, i) => {
      const order = mode === 'siete' ? k * 7 + i : i * 4 + k;
      const delay = order * (total / 28) + (mode === 'siete' ? k * 90 : 0);
      const r = el.getBoundingClientRect();
      el.animate([
        { transform: `translate(${cx - r.left - r.width / 2}px,${cy - r.top - r.height / 2}px) rotate(${rand(-200, 200)}deg) scale(.5)`, opacity: 0 },
        { opacity: 1, offset: 0.25 },
        { transform: 'translate(0px,0px) rotate(0deg) scale(1)', opacity: 1 },
      ], { duration: 480, delay, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' });
      setTimeout(() => Snd.clack(0.18), delay + 380);
    });
  }
}

/* Sorteo de la salida: se muestran las fichas que sacó cada uno, ronda por ronda. */
async function showLots(rounds) {
  const body = $('#lotsBody'), sub = $('#lotsSub');
  openModal('#lotsModal');
  for (let ri = 0; ri < rounds.length; ri++) {
    const draws = rounds[ri];
    sub.textContent = ri === 0 ? 'Cada uno saca una ficha boca abajo: sale el de más puntos (a igual suma gana el doble).' : '¡Empate! Los empatados vuelven a sacar.';
    body.innerHTML = '';
    const best = Math.max(...draws.map(d => Rules.lotKey(d.tile)));
    const top = draws.filter(d => Rules.lotKey(d.tile) === best);
    const els = draws.map(d => {
      const el = document.createElement('div');
      el.className = 'lot hidden';
      el.appendChild(makeTileEl(d.tile.a, d.tile.b));
      const n = document.createElement('div');
      n.textContent = `${d.seat === mySeat() ? 'Tú' : V.seats[d.seat] ? V.seats[d.seat].name : '—'} · ${Rules.pips(d.tile)}`;
      el.appendChild(n);
      body.appendChild(el);
      return el;
    });
    for (const el of els) { await sleep(320); el.classList.remove('hidden'); Snd.clack(0.6); }
    await sleep(350);
    draws.forEach((d, i) => els[i].classList.add(top.includes(d) ? (top.length === 1 ? 'win' : 'tie') : 'out'));
    if (top.length === 1) sub.textContent = `Sale ${top[0].seat === mySeat() ? 'tú' : V.seats[top[0].seat].name}, con la ficha que quiera.`;
    await sleep(top.length === 1 ? 1100 : 800);
  }
  closeModal('#lotsModal');
}

function confetti() {
  const colors = ['#ffcc00', '#0a3d91', '#cf142b', '#ffffff'];
  for (let i = 0; i < 160; i++) {
    const c = document.createElement('div');
    c.className = 'conf';
    c.style.left = rand(0, 100) + 'vw';
    c.style.background = pick(colors);
    c.style.width = rand(6, 12) + 'px'; c.style.height = rand(10, 18) + 'px';
    document.body.appendChild(c);
    c.animate([
      { transform: 'translate(0,0) rotate(0deg)' },
      { transform: `translate(${rand(-120, 120)}px,${innerHeight + 60}px) rotate(${rand(-900, 900)}deg)` },
    ], { duration: rand(2400, 4600), delay: rand(0, 900), easing: 'cubic-bezier(.3,.2,.6,1)', fill: 'backwards' }).finished.then(() => c.remove());
  }
}

/* =========================================================
   Aplicar estados del servidor (en orden, con animaciones)
   ========================================================= */
async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const st = queue.shift();
    try { await applyState(st, queue.length > 2 || document.hidden); } catch (e) { console.error(e); }
  }
  pumping = false;
}

async function animatePlay(act) {
  const t = act.tile, pos = posOf(act.seat), mine = act.seat === mySeat();
  let fr = null;
  if (mine && L.myFrom && L.myFrom.id === t.id) fr = L.myFrom.fr;
  else if (mine) { const el = handElFor(t.id); if (el) fr = rectFr(el); }
  if (!fr) {
    const box = pos === 0 ? handEl : seatEls[pos].backs;
    const src = box.lastElementChild || box, r = src.getBoundingClientRect();
    const sideways = pos === 1 || pos === 3;
    fr = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: (sideways ? r.height : r.width) || 16, sideways };
  }
  L.myFrom = null;
  renderHands();
  renderBoard();
  const el = tileEls.get(t.id);
  if (!el) return;
  const pl = el._pl;
  const topInHand = mine && L.flip.has(t.id) ? t.b : t.a;
  let rs = -pl.r + (pl.top !== topInHand ? 180 : 0) + (fr.sideways ? 90 : 0);
  rs = ((rs + 180) % 360 + 360) % 360 - 180;
  const s = V.seats[act.seat];
  if (!mine && act.slam > 0) bubble(pos, pick(PHRASES.slam), true);
  else if (s && s.bot && Math.random() < 0.18) bubble(pos, pick(PHRASES.play));
  // la ficha que gana la mano (dominó) siempre se tira con todo
  const winner = act.end && act.end.type === 'domino';
  if (winner) bubble(pos, '¡VAMOS COÑO, ASÍ SE JUEGA!', true);
  await animatePlace(el, fr, rs, winner ? 1.6 : act.slam);
}

function passFx(seat) {
  const pos = posOf(seat), s = seatEls[pos].seat;
  Snd.knock();
  s.classList.remove('passed'); void s.offsetWidth; s.classList.add('passed');
  bubble(pos, pick(PHRASES.pass));
  if (seat === mySeat()) toast('No llevas ficha para ninguna punta: ¡pasas!');
}

async function showEnd(st, r) {
  if (r.type === 'domino') {
    callout('¡VAMOS COÑO!', r.bonus ? '¡CAPICÚA! ASÍ SE JUEGA' : '¡ASÍ SE JUEGA!');
    say('¡Vamos coño! ¡Así se juega!');
  } else { callout('¡TRANCA!'); Snd.knock(); }
  await sleep(1000);
  L.holdReveal = false;
  renderHands();
  await sleep(1500);
  L.scoreOverride = null;
  updateHeader(r.team);
  if (r.team !== null) (seated() && r.team !== myTeam() ? Snd.lose() : Snd.win());
  showResult(st);
}

async function applyState(st, fast) {
  const prev = V, act = st.action;
  const isNew = !!act && act.seq !== lastSeq;
  if (act) lastSeq = act.seq;
  const first = !prev || prev.code !== st.code;
  V = st;
  base = st.you.seat >= 0 ? st.you.seat : 0;
  L.deadline = st._deadline;
  L.nextAt = st._next;
  if (isNew || !st.moves.length) L.sent = false;
  if (!st.moves.length) { L.pending = null; if (L.targetsFor) hideTargets(); }

  document.body.classList.remove('home');
  $('#btnVoice').hidden = false;
  contributeSeed(st);
  // guardar mi mano completa recién repartida para verificar el barajeo al final
  const fh = st.fair && st.fair.hand;
  if (fh && st.phase === 'playing' && st.you.seat >= 0 && st.hand.length === 7 && !st.chain.center && st.handNo === fh.handNo) {
    L.initial = { key: `${st.code}-${fh.handNo}`, seat: st.you.seat, ids: st.hand.map(t => t.id) };
  }
  closeModal('#homeModal');

  if (st.phase === 'lobby') {
    clearBoard();
    L.holdReveal = false; L.scoreOverride = null;
    closeModal('#resultModal');
    updateHeader(); renderSeats(); renderHands(); renderBoard();
    renderLobby();
    if (!$('#lobbyModal').classList.contains('show')) openModal('#lobbyModal');
    return;
  }
  closeModal('#lobbyModal');

  const animate = isNew && !first && !fast;
  L.holdReveal = !!(animate && act.end);
  L.scoreOverride = animate && act.end && prev ? prev.scores : null;
  updateHeader();
  renderSeats();

  if (isNew && act.type === 'deal') {
    closeModal('#resultModal'); clearBoard(); L.turnNotified = false;
    L.order = []; L.flip.clear(); L.manual = false;
  }
  updateHandTools();

  if (animate && act.type === 'deal') {
    L.animating = true;
    if (act.sorteo) { renderHands(); handEl.innerHTML = ''; seatEls.forEach(s => s.backs && (s.backs.innerHTML = '')); await showLots(act.sorteo); }
    toast('Revolviendo las fichas…', 1500);
    await shuffleAnim();
    renderHands(); renderBoard();
    dealAnim(act.mode, act.first);
    await sleep(1650);
    L.animating = false;
    const m = V.mano, who = m === mySeat() ? 'Sales tú' : `Sale ${V.seats[m].name}`;
    toast(V.mustSixSix ? `${who} con la cochina (doble seis)` : `${who} · ${act.mode === 'siete' ? 'reparto de 7 en 7' : 'reparto una a una'}`);
  } else if (animate && act.type === 'play') {
    L.animating = true;
    try { await animatePlay(act); } finally { L.animating = false; }
  } else if (animate && act.type === 'pass') {
    renderHands(); renderBoard(); passFx(act.seat);
  } else {
    renderHands(); renderBoard();
  }

  if (animate && act.end) await showEnd(st, act.end);
  else if (st.result && (first || (isNew && act.end))) { renderHands(); updateHeader(); showResult(st); }
  else if (st.result && $('#resultModal').classList.contains('show')) showResult(st);

  renderMyHand();
  if (canAct()) notifyTurn();
  else L.turnNotified = false;
}

/* ---------- Barajeo verificable (lado del jugador) ---------- */
const enc = s => new TextEncoder().encode(s);
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/* Aporta una semilla aleatoria propia después de ver la huella del servidor para la próxima mano. */
function contributeSeed(st) {
  if (!st.fair || st.fair.nextCommit === L.seedFor) return;
  L.seedFor = st.fair.nextCommit;
  socket.emit('seed', { seed: toHex(crypto.getRandomValues(new Uint8Array(16))) });
}

async function fairWords(seed, room, handNo, mix) {
  const key = await crypto.subtle.importKey('raw', enc(seed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const out = [];
  for (let b = 0; b < Rules.FAIR_BLOCKS; b++) {
    const d = new DataView(await crypto.subtle.sign('HMAC', key, enc(Rules.fairMessage(room, handNo, mix, b))));
    for (let i = 0; i < 32; i += 4) out.push(d.getUint32(i));
  }
  return out;
}

/* Recalcula el barajeo con la semilla revelada y comprueba que todo cuadre. */
async function verifyFair(st) {
  const f = st.fair && st.fair.hand;
  if (!f || !f.seed || !(window.crypto && crypto.subtle)) return null;
  const key = `${st.code}-${f.handNo}`;
  if (L.fairRes[key]) return L.fairRes[key];
  const commitOk = toHex(await crypto.subtle.digest('SHA-256', enc(f.seed))) === f.commit;
  const deck = Rules.deckFromWords(await fairWords(f.seed, f.room, f.handNo, f.mix));
  const hands = Rules.deal(deck, f.mode, f.first).map(h => new Set(h.map(t => t.id)));
  const handsOk = !st.reveal || st.reveal.every((h, s) => h.every(t => hands[s].has(t.id)));
  let mineOk = null;
  if (L.initial && L.initial.key === key) mineOk = L.initial.ids.length === 7 && L.initial.ids.every(id => hands[L.initial.seat].has(id));
  const res = { ok: commitOk && handsOk && mineOk !== false, commitOk, handsOk, mineOk, commit: f.commit, seed: f.seed };
  L.fairRes[key] = res;
  return res;
}

function renderFairLine(el, res) {
  if (!el) return;
  if (!res) { el.className = 'fairline'; el.textContent = 'Verificando el barajeo…'; return; }
  el.className = 'fairline ' + (res.ok ? 'ok' : 'bad');
  el.textContent = res.ok
    ? `✓ Barajeo verificado: la semilla revelada coincide con la huella publicada antes de repartir${res.mineOk ? ' y tu mano salió exactamente de ahí' : ''}. Nadie pudo trucar la repartida.`
    : '✗ ¡Ojo! El barajeo no coincide con la huella publicada.';
  el.title = `Huella publicada: ${res.commit}\nSemilla revelada: ${res.seed}`;
}

function notifyTurn() {
  if (L.turnNotified) return;
  L.turnNotified = true;
  Snd.ding();
  const msg = V.chain.center === null && V.mustSixSix ? 'Sales tú: tienes que salir con la cochina (doble seis)'
    : V.chain.center === null ? 'Sales tú: puedes salir con la ficha que quieras'
    : L.hinted++ < 3 ? 'Tu turno · mantén presionada la ficha para tirarla DURO' : 'Tu turno';
  toast(msg);
  if (document.hidden) document.title = '(!) ¡Te toca jugar! · Dominó';
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = 'Dominó Venezolano · Multijugador'; });

/* Temporizador visual del turno */
function timerLoop() {
  requestAnimationFrame(timerLoop);
  const active = V && V.phase === 'playing' && V.turn >= 0 && L.deadline ? posOf(V.turn) : -1;
  const left = active >= 0 ? L.deadline - performance.now() : 0;
  seatEls.forEach((s, pos) => {
    const on = pos === active;
    s.seat.classList.toggle('timed', on);
    s.seat.classList.toggle('hurry', on && left < 8000);
    if (on) s.seat.style.setProperty('--t', clamp(left / V.turnTotal, 0, 1).toFixed(3));
  });
  if (active === 0 && canAct() && left < 8000 && left > 0) {
    const sec = Math.ceil(left / 1000);
    if (sec !== L.lastTick) { L.lastTick = sec; Snd.tick(); if (sec === 7) toast('¡Apúrate! Se acaba el tiempo'); }
  }
  if (L.nextAt && $('#resultModal').classList.contains('show') && V && V.phase === 'handEnd') {
    const s = Math.max(0, Math.ceil((L.nextAt - performance.now()) / 1000));
    $('#nextInfo').textContent = `Siguiente mano en ${s}s`;
  }
}

/* =========================================================
   Modales: resultado, anotador, sala de espera, invitación
   ========================================================= */
function openModal(id) { $(id).classList.add('show'); }
function closeModal(id) { $(id).classList.remove('show'); }
function closeModals() { document.querySelectorAll('.modal').forEach(m => m.classList.remove('show')); }

function mkBtn(text, cls, fn) {
  const b = document.createElement('button');
  b.className = cls; b.textContent = text;
  b.addEventListener('click', fn);
  return b;
}

function showResult(st) {
  const r = st.result;
  if (!r) return;
  const body = $('#resultBody'), btns = $('#resultBtns');
  const name = s => (s === mySeat() ? 'Tú' : st.seats[s] ? st.seats[s].name : '—');
  let title, sub;
  if (r.team === null) { title = 'Tranca sin ganador'; sub = 'Empate en puntos entre las dos parejas. Nadie anota.'; }
  else {
    title = seated() ? (r.team === myTeam() ? '¡Ganamos la mano!' : 'Ellos ganaron la mano') : `Ganó ${teamNames(r.team)}`;
    sub = r.type === 'domino'
      ? `${r.winner === mySeat() ? 'Dominaste tú' : name(r.winner) + ' dominó'}${r.bonus ? ' ¡con capicúa!' : ''}`
      : `Tranque: su pareja sumó ${r.pairTotals[r.team]} contra ${r.pairTotals[1 - r.team]}`;
  }
  const tcls = r.team === null ? 'none' : 't' + (seated() ? (r.team === myTeam() ? 0 : 1) : r.team);
  body.innerHTML = `<h2></h2><p class="rsub"></p>
    <div class="pts ${tcls}">${r.team === null ? 'Sin puntos' : '+' + r.pts}</div>
    <div class="rule-line"></div>
    <div class="tcards"></div>
    <div class="scoreline"><span class="t0"></span><span>·</span><span class="t1"></span></div>`;
  body.querySelector('h2').textContent = title;
  body.querySelector('.rsub').textContent = sub;
  const mt = myTeam();
  body.querySelector('.scoreline .t0').textContent = `${teamLabel(mt)} ${st.scores[mt]}`;
  body.querySelector('.scoreline .t1').textContent = `${teamLabel(1 - mt)} ${st.scores[1 - mt]}`;
  body.querySelector('.rule-line').textContent = r.type === 'domino'
    ? 'Dominó: la pareja ganadora se anota lo que suman las fichas de la pareja rival. Lo que le quede al compañero del que dominó no cuenta.'
    : `Tranque${r.blocker >= 0 ? ` (lo cerró ${name(r.blocker)})` : ''}: cada pareja suma sus fichas. La que suma menos gana y se anota lo de la otra.${r.team === null ? ' Sumaron igual: nadie anota.' : ''}`;

  // Una tarjeta por pareja (primero la mía), con sus dos jugadores y el subtotal de la pareja
  const cards = body.querySelector('.tcards');
  for (const team of [mt, 1 - mt]) {
    const won = r.team === team, scored = r.team !== null && r.team !== team;
    const card = document.createElement('div');
    card.className = `tcard t${team === mt ? 0 : 1}` + (won ? ' won' : '') + (scored ? ' scored' : '');
    const badge = won ? (r.type === 'domino' ? 'GANÓ · no se cuenta' : 'GANÓ · sumó menos') : scored ? `SE ANOTA → +${r.pairTotals[team]}` : '';
    card.innerHTML = `<div class="th"><b></b><span class="badge2"></span></div><div class="trows"></div>
      <div class="tsum"><span>Suma de la pareja</span><b></b></div>`;
    card.querySelector('.th b').textContent = `${teamLabel(team)} · ${teamNames(team)}`;
    card.querySelector('.badge2').textContent = badge;
    card.querySelector('.tsum b').textContent = `${r.totals[team]} + ${r.totals[team + 2]} = ${r.pairTotals[team]}`;
    for (const s of [team, team + 2]) {
      const row = document.createElement('div');
      row.className = 'prow' + (s === r.winner ? ' win' : '');
      row.innerHTML = `<div class="avatar"></div><div class="nm"></div><div class="tiles"></div><div class="sum">${r.totals[s]}</div>`;
      row.querySelector('.avatar').textContent = s === mySeat() ? 'TÚ' : initials(st.seats[s] && st.seats[s].name);
      row.querySelector('.nm').textContent = name(s) + (r.type === 'domino' && s === r.winner ? ' (dominó)' : r.type === 'tranque' && s === r.blocker ? ' (trancó)' : '');
      const tl = row.querySelector('.tiles');
      const hand = st.reveal ? st.reveal[s] : [];
      if (!hand.length) tl.innerHTML = '<i style="opacity:.6">sin fichas</i>';
      for (const t of hand) tl.appendChild(makeTileEl(t.a, t.b));
      row.classList.add(`team${s % 2}`);
      card.querySelector('.trows').appendChild(row);
    }
    cards.appendChild(card);
  }
  if (r.bonus) body.querySelector('.rule-line').insertAdjacentText('beforeend', ` Más ${r.bonus} de capicúa (regla de casa).`);
  const fkey = st.fair && st.fair.hand && st.fair.hand.seed ? `${st.code}-${st.fair.hand.handNo}` : null;
  if (fkey) {
    const fl = document.createElement('div');
    body.appendChild(fl);
    renderFairLine(fl, L.fairRes[fkey]);
    if (!L.fairRes[fkey]) verifyFair(st).then(res => (res ? renderFairLine(fl, res) : fl.remove())).catch(() => fl.remove());
  }

  btns.innerHTML = '';
  $('#nextInfo').textContent = '';
  if (r.matchOver) {
    const iWon = seated() ? r.matchWinner === myTeam() : true;
    const mw = document.createElement('div');
    mw.className = 'matchwin';
    mw.innerHTML = `${seated() ? (iWon ? '¡GANAMOS LA PARTIDA!' : 'Perdimos la partida') : `¡Ganó ${teamNames(r.matchWinner)}!`}${r.zapatero ? '<br>¡ZAPATERO!' : ''}` +
      (st.match ? `<div style="font-family:Nunito;font-size:14px;margin-top:6px">${r.tournamentSaved ? '✔ Resultado guardado en el torneo.' : 'El organizador debe cargar el resultado.'} <a href="/torneo#calendario">Ver torneo</a></div>` : '');
    // guarda en este navegador la copia firmada del torneo con este resultado (por si el servidor se reinicia)
    if (st.match && r.tournamentSaved) {
      setTimeout(() => fetch('/api/torneo').then(x => x.json()).then(d => {
        if (!d.snap) return;
        const old = JSON.parse(localStorage.getItem('torneo-snap') || 'null');
        if (!old || d.snap.rev >= old.rev) localStorage.setItem('torneo-snap', JSON.stringify(d.snap));
      }).catch(() => {}), 1500);
    }
    body.appendChild(mw);
    if (!$('#resultModal').classList.contains('show')) {
      setTimeout(() => { callout(r.zapatero ? '¡ZAPATERO!' : iWon ? '¡GANAMOS!' : 'PERDIMOS'); if (iWon) confetti(); }, 300);
    }
    if (isHost()) btns.append(mkBtn('Volver a la sala', 'btn ghost', () => socket.emit('toLobby')), mkBtn('¡Revancha!', 'btn primary', () => socket.emit('start')));
    else $('#nextInfo').textContent = 'Esperando a que el anfitrión pida la revancha…';
  } else {
    btns.append(mkBtn('Ver anotador', 'btn ghost', () => showScoreSheet()));
    if (isHost()) btns.append(mkBtn('Siguiente mano ya', 'btn primary', () => socket.emit('next')));
  }
  openModal('#resultModal');
}

function showScoreSheet() {
  const h = V ? V.history : [];
  const mt = myTeam();
  const det = x => x.team === null ? `tranque empatado (${x.pairTotals.join(' a ')})`
    : (x.type === 'domino' ? `${x.winnerName} dominó` : `tranque ${x.pairTotals[x.team]} a ${x.pairTotals[1 - x.team]}`) + (x.bonus ? ' + capicúa' : '');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  $('#scoreBody').innerHTML = h.length ? `<table>
    <thead><tr><th>Mano</th><th>${teamLabel(mt)}</th><th>${teamLabel(1 - mt)}</th><th style="text-align:left">Detalle</th></tr></thead>
    <tbody>${h.map(x => `<tr><td>${x.n}</td><td class="t0">${x.team === mt ? x.pts : ''}</td><td class="t1">${x.team === 1 - mt ? x.pts : ''}</td><td class="det">${esc(det(x))}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Total</td><td class="t0">${V.scores[mt]}</td><td class="t1">${V.scores[1 - mt]}</td><td class="det">a ${V.cfg.target}</td></tr></tfoot></table>`
    : '<p class="empty">Todavía no se ha anotado ninguna mano.</p>';
  openModal('#scoreModal');
}

function inviteLink() { return `${location.origin}/sala/${V ? V.code : currentCode}`; }

function renderInvite(box) {
  const link = inviteLink();
  const text = `¡Vente a echar un dominó! Sala ${V.code}: ${link}`;
  box.innerHTML = `<div class="link"><input readonly><button class="btn copy sm">Copiar link</button></div>
    <div class="row"><a class="btn wa sm" target="_blank" rel="noopener">WhatsApp</a>${navigator.share ? '<button class="btn dark sm share">Compartir…</button>' : ''}</div>`;
  box.querySelector('input').value = link;
  box.querySelector('.wa').href = 'https://wa.me/?text=' + encodeURIComponent(text);
  box.querySelector('.copy').onclick = async e => {
    try { await navigator.clipboard.writeText(link); } catch { const i = box.querySelector('input'); i.select(); document.execCommand('copy'); }
    e.target.textContent = '¡Copiado!';
    setTimeout(() => { e.target.textContent = 'Copiar link'; }, 1500);
  };
  const sh = box.querySelector('.share');
  if (sh) sh.onclick = () => navigator.share({ title: 'Dominó venezolano', text, url: link }).catch(() => {});
}

function renderLobby() {
  $('#lobbyCode').textContent = V.code;
  // partida del torneo: quién va de cada lado
  const mb = $('#matchBanner');
  mb.hidden = !V.match;
  if (V.match) {
    const e = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const A = V.match.pairA || {}, B = V.match.pairB || {};
    mb.innerHTML = `<div class="mb-title">🏆 ${e(V.match.title)} · a ${V.cfg.target} tantos</div>
      <span class="t0"><b>${e(A.name)}</b> (${e(A.p1)} y ${e(A.p2)})</span> vs <span class="t1"><b>${e(B.name)}</b> (${e(B.p1)} y ${e(B.p2)})</span>
      ${V.match.carry ? `<div class="who-title">Continúa la partida de la mesa: va ${e(A.name)} <b>${V.match.carry.a}</b> – <b>${V.match.carry.b}</b> ${e(B.name)}</div>` : ''}
      <div class="who-title">¿Quién eres? Toca tu nombre</div>
      <div class="who-list">${V.match.players.map(p => `<button class="who ${p.key[0] === 'a' ? 't0' : 't1'} ${p.mine ? 'mine' : p.taken ? 'taken' : ''}" data-claim="${p.key}" ${p.taken && !p.mine && p.online ? 'disabled' : ''}>
        ${p.mine ? '✓ ' : ''}${e(p.name)}<small>${p.mine ? 'eres tú' : p.taken ? (p.online ? 'ya entró' : 'desconectado') : e(p.pair)}</small></button>`).join('')}</div>
      <div class="muted" style="color:#ddd;margin-top:6px">${V.match.ready ? '¡Están los 4! El anfitrión puede empezar.' : 'Cada uno entra desde su computadora y toca su nombre. Sin bots. Al terminar, el resultado se guarda solo en el torneo.'}</div>`;
  }
  const inv = $('#lobbyInvite');
  if (inv.dataset.code !== V.code) { renderInvite(inv); inv.dataset.code = V.code; }
  const mt = $('#miniTable');
  mt.querySelectorAll('.lseat').forEach(e => e.remove());
  const host = isHost();
  for (let seat = 0; seat < 4; seat++) {
    const s = V.seats[seat], me = seat === mySeat();
    const d = document.createElement('div');
    d.className = `lseat t${seat % 2}` + (me ? ' me' : '');
    d.dataset.pos = seat;
    const ln = document.createElement('div');
    ln.className = 'ln';
    if (s) {
      ln.textContent = me ? `${s.name} (tú)` : s.name;
      if (s.bot) ln.insertAdjacentHTML('beforeend', '<span class="pill">BOT</span>');
      if (s.pid && s.pid === V.host) ln.insertAdjacentHTML('beforeend', '<span class="pill host">ANF</span>');
      if (!s.connected) ln.insertAdjacentHTML('beforeend', '<span class="pill off">OFF</span>');
    } else ln.innerHTML = '<span class="free">Puesto libre</span>';
    d.appendChild(ln);
    const mp = V.match && (seat % 2 ? V.match.pairB : V.match.pairA);
    const lbl = document.createElement('div');
    lbl.className = 'muted';
    lbl.textContent = mp ? mp.name : `Pareja ${seat % 2 + 1}`;
    d.appendChild(lbl);
    const b = document.createElement('div');
    b.className = 'lbtns';
    if (!s && V.match) {
      // partida del torneo: el puesto es de un jugador inscrito concreto
      const pl = V.match.players.find(p => p.seat === seat);
      ln.innerHTML = '';
      ln.appendChild(Object.assign(document.createElement('span'), { className: 'free', textContent: `Esperando a ${pl ? pl.name : '…'}` }));
    } else if (!s) {
      b.insertAdjacentHTML('beforeend', `<button class="btn go" data-act="sit" data-seat="${seat}">Sentarme</button>`);
      if (host && !V.match) b.insertAdjacentHTML('beforeend', `<button class="btn" data-act="bot" data-seat="${seat}">+ Bot</button>`);
    } else if (host && !me) b.insertAdjacentHTML('beforeend', `<button class="btn" data-act="kick" data-seat="${seat}">Quitar</button>`);
    d.appendChild(b);
    mt.appendChild(d);
  }

  const sp = $('#spect');
  sp.innerHTML = '';
  if (V.spectators.length) {
    const names = V.spectators.map(x => x.name + (x.pid === PREFS.pid ? ' (tú)' : '')).join(', ');
    sp.textContent = `Mirando: ${names} `;
  }
  if (seated()) sp.insertAdjacentHTML('beforeend', '<button class="btn" data-act="stand">Levantarme</button>');

  syncSegs();
  $('#lobbyOpts').classList.toggle('locked', !host);
  const missing = V.seats.filter(s => !s).length;
  const hostName = V.seats.find(s => s && s.pid === V.host)?.name || V.spectators.find(x => x.pid === V.host)?.name || 'el anfitrión';
  $('#lobbyMsg').textContent = host
    ? (missing ? `Faltan ${missing} jugador${missing > 1 ? 'es' : ''}: invita a tus panas o agrega bots` : '¡Listos! Dale a empezar')
    : `Esperando a que ${hostName} empiece la partida…`;
  const sb = $('#btnStartGame');
  sb.hidden = !host;
  sb.disabled = missing > 0;
}

function syncSegs() {
  if (!V) return;
  document.querySelectorAll('.seg').forEach(seg => {
    const k = seg.dataset.opt, cur = String(V.cfg[k]);
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === cur));
  });
}

/* =========================================================
   Chat
   ========================================================= */
function setChat(open) {
  L.chatOpen = open;
  $('#chat').classList.toggle('open', open);
  if (open) {
    L.unread = 0;
    updateBadge();
    setTimeout(() => $('#chatInput').focus(), 250);
    const list = $('#chatList');
    list.scrollTop = list.scrollHeight;
  }
}
function updateBadge() {
  const b = $('#btnChat .badge');
  b.hidden = !L.unread;
  b.textContent = L.unread > 9 ? '9+' : L.unread;
}

function addChat(m, live) {
  const list = $('#chatList');
  const d = document.createElement('div');
  d.className = `cmsg ${m.kind}` + (m.seat >= 0 ? ` t${m.seat % 2}` : '') + (m.pid === PREFS.pid ? ' mine' : '');
  if (m.kind === 'sys') d.textContent = m.text;
  else {
    const b = document.createElement('b');
    b.textContent = m.name;
    if (m.voice || m.kind === 'voicenote') b.insertAdjacentHTML('beforeend', `<span class="vtag">${m.kind === 'voicenote' ? '🎤 nota de voz' : '🔊 con voz'}</span>`);
    d.append(b, document.createTextNode(m.kind === 'voicenote' ? '' : m.text));
    // nota de voz: botón para volver a oírla (solo si llegó mientras estabas en la sala)
    const url = m.kind === 'voicenote' && (m.pid === PREFS.pid ? L.myNoteUrl : L.notes[m.pid]);
    if (url) {
      const p = document.createElement('button');
      p.className = 'play'; p.type = 'button'; p.textContent = '▶ Escuchar';
      p.onclick = () => new Audio(url).play().catch(() => {});
      d.appendChild(p);
    } else if (m.kind === 'voicenote') d.appendChild(document.createTextNode('mandó una nota de voz'));
  }
  list.appendChild(d);
  while (list.children.length > 80) list.firstChild.remove();
  list.scrollTop = list.scrollHeight;
  if (!live || m.kind === 'sys') return;
  if (m.voice) say(m.text, false); // la escuchan todos, incluido quien la mandó
  if (V && V.phase !== 'lobby' && m.seat >= 0) {
    const pos = posOf(m.seat);
    if (m.kind === 'react') floatEmoji(pos, m.text);
    else if (m.kind === 'voicenote') bubble(pos, 'Nota de voz…', true, 'note');
    else bubble(pos, m.text, !!m.voice, m.voice ? 'voice' : '');
  }
  if (m.pid !== PREFS.pid) {
    Snd.pop();
    if (!L.chatOpen) { L.unread++; updateBadge(); }
  }
}

function buildChat() {
  const react = $('#chatReact');
  ['👏', '😂', '😡', '🔥', '👀', '🙏', '😎', '💀'].forEach(e => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = e;
    b.onclick = () => socket.emit('react', { emoji: e });
    react.appendChild(b);
  });
  const q = $('#chatQuick');
  QUICK.forEach(t => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = t;
    b.onclick = () => socket.emit('chat', { text: t });
    q.appendChild(b);
  });
  $('#chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const i = $('#chatInput'), text = i.value.trim();
    if (!text) return;
    socket.emit('chat', { text });
    i.value = '';
  });
}

/* =========================================================
   Frases con voz y notas de voz (las oyen todos en la sala)
   ========================================================= */
const VOICE_PHRASES = [
  '¡Vamos coño, así se juega!', '¡Pégate esa!', '¡Tranca esa vaina!', '¡Ahí te va!', '¡Epa, epa, epa!',
  '¡Juega rápido, vale!', '¡Esa no la viste venir!', '¡Paso, compadre!', '¡Capicúa, papá!', '¡Mosca con esa!',
  '¡Qué mano tan mala, chamo!', '¡Zapatero, zapatero!', '¡Buena, compañero!', '¡Se puso bueno esto!', '¡No me jodas!',
];

function setVoicePop(open) {
  $('#voicePop').hidden = !open;
  $('#btnVoice').classList.toggle('on', open);
}

function sayToAll(text) {
  text = String(text || '').trim();
  if (!text) return;
  socket.emit('chat', { text, voice: true });
}

async function startRec() {
  if (L.rec) return;
  L.wantRec = true;
  if (!navigator.mediaDevices || !window.MediaRecorder) return toast('Tu navegador no permite grabar audio');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { return toast('No se pudo usar el micrófono: permite el acceso en el navegador', 3500); }
  if (!L.wantRec) { stream.getTracks().forEach(t => t.stop()); return; } // soltó antes de que arrancara
  const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
  const chunks = [];
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    const dur = Date.now() - L.rec.t0;
    L.rec = null;
    updateMic();
    if (dur < 500) return toast('Muy cortica: mantén presionado mientras hablas', 2200);
    const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
    if (blob.size > 190000) return toast('La nota quedó muy pesada, intenta más corta');
    if (L.myNoteUrl) URL.revokeObjectURL(L.myNoteUrl);
    L.myNoteUrl = URL.createObjectURL(blob);
    socket.emit('voiceNote', { mime: blob.type, data: await blob.arrayBuffer() }, res => {
      toast(res && res.ok ? 'Nota de voz enviada a la mesa' : (res && res.error) || 'No se pudo enviar', 2000);
    });
  };
  L.rec = { mr, t0: Date.now(), timer: setTimeout(stopRec, 6000) };
  mr.start();
  updateMic();
  Snd.tick();
}

function stopRec() {
  L.wantRec = false;
  if (!L.rec) return;
  clearTimeout(L.rec.timer);
  if (L.rec.mr.state !== 'inactive') L.rec.mr.stop();
}

function updateMic() {
  const b = $('#btnMic');
  b.classList.toggle('rec', !!L.rec);
  b.querySelector('span').textContent = L.rec ? 'Grabando… suelta para enviar' : 'Mantén presionado para grabar una nota de voz (máx. 6 s)';
}

function buildVoice() {
  const box = $('#voicePhrases');
  VOICE_PHRASES.forEach(t => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = t;
    b.onclick = () => sayToAll(t);
    box.appendChild(b);
  });
  $('#voiceForm').addEventListener('submit', e => {
    e.preventDefault();
    sayToAll($('#voiceInput').value);
    $('#voiceInput').value = '';
  });
  $('#btnVoice').addEventListener('click', () => setVoicePop($('#voicePop').hidden));
  $('#voiceClose').addEventListener('click', () => setVoicePop(false));
  const mic = $('#btnMic');
  mic.addEventListener('pointerdown', e => { e.preventDefault(); mic.setPointerCapture(e.pointerId); startRec(); });
  for (const ev of ['pointerup', 'pointercancel']) mic.addEventListener(ev, stopRec);
  mic.addEventListener('contextmenu', e => e.preventDefault());
}

/* =========================================================
   Conexión y salas
   ========================================================= */
const socket = io({ transports: ['websocket', 'polling'] });

socket.on('connect', () => {
  $('#net').hidden = true;
  if (currentCode) joinRoom(currentCode);
});
socket.on('disconnect', () => { if (currentCode) $('#net').hidden = false; });
socket.on('state', st => {
  const now = performance.now();
  st._deadline = st.turnEndsIn ? now + st.turnEndsIn : 0;
  st._next = st.nextHandIn ? now + st.nextHandIn : 0;
  queue.push(st);
  pump();
});
socket.on('toast', msg => toast(msg));
/* Si se publicó una versión nueva del juego, recargar (se vuelve a la misma sala y puesto). */
socket.on('hello', ({ version }) => {
  const mine = document.documentElement.dataset.v;
  if (!version || !mine || mine === '__V__' || version === mine) { sessionStorage.removeItem('domino-reload'); return; }
  if (sessionStorage.getItem('domino-reload') === version) return; // evita recargar en bucle
  sessionStorage.setItem('domino-reload', version);
  toast('Hay una versión nueva del juego: actualizando…', 0);
  setTimeout(() => location.reload(), 800);
});
socket.on('chatHistory', list => { $('#chatList').innerHTML = ''; list.forEach(m => addChat(m, false)); });
socket.on('chat', m => addChat(m, true));
socket.on('voiceNote', n => {
  const blob = new Blob([n.data], { type: n.mime });
  if (L.notes[n.pid]) URL.revokeObjectURL(L.notes[n.pid]);
  L.notes[n.pid] = URL.createObjectURL(blob);
  if (!Snd.on) return toast(`${n.name} mandó una nota de voz (tienes el sonido apagado)`, 2500);
  const a = new Audio(L.notes[n.pid]);
  a.volume = 1;
  a.play().catch(() => toast(`${n.name} mandó una nota de voz: tócala en el chat para oírla`, 3000));
});
socket.on('replaced', () => {
  currentCode = null;
  resetClient();
  showHome('Abriste esta sala en otra pestaña o dispositivo.');
});

function resetClient() {
  V = null; lastSeq = -1; queue.length = 0;
  clearBoard();
  closeModals();
  setChat(false);
  setVoicePop(false);
  $('#btnVoice').hidden = true;
  renderSeats(); renderHands();
}

function enteredRoom(code) {
  currentCode = code;
  history.replaceState(null, '', `/sala/${code}`);
}

function joinRoom(code) {
  socket.emit('join', { code, pid: PREFS.pid, name: PREFS.name }, res => {
    if (!res || !res.ok) {
      currentCode = null;
      history.replaceState(null, '', '/');
      resetClient();
      showHome(res ? res.error : 'No se pudo entrar');
      return;
    }
    enteredRoom(res.code);
  });
}

function showHome(err) {
  document.body.classList.add('home');
  closeModals();
  openModal('#homeModal');
  $('#homeErr').textContent = err || '';
  $('#nameInput').value = PREFS.name || '';
}

function requireName() {
  const n = $('#nameInput').value.trim().slice(0, 16);
  if (!n) { $('#homeErr').textContent = 'Escribe tu nombre primero'; $('#nameInput').focus(); return false; }
  PREFS.name = n; savePrefs();
  return true;
}

function urlCode() {
  const m = location.pathname.match(/\/sala\/([A-Za-z]{4})/) || location.search.match(/[?&]sala=([A-Za-z]{4})/);
  return m ? m[1].toUpperCase() : null;
}

function leaveRoom() {
  if (V && V.phase === 'playing' && seated() && !confirm(V.match
    ? '¿Salir? La partida del torneo queda en pausa esperándote: vuelve a entrar desde el calendario para seguir.'
    : '¿Seguro que quieres salir? Un bot tomará tu puesto.')) return;
  socket.emit('leave');
  currentCode = null;
  history.replaceState(null, '', '/');
  resetClient();
  showHome();
}

/* =========================================================
   Eventos de la interfaz
   ========================================================= */
$('#btnCreate').addEventListener('click', () => {
  if (!requireName()) return;
  resetClient();
  socket.emit('create', { pid: PREFS.pid, name: PREFS.name }, res => res && res.ok ? enteredRoom(res.code) : showHome(res && res.error));
});
$('#btnSolo').addEventListener('click', () => {
  if (!requireName()) return;
  resetClient();
  socket.emit('create', { pid: PREFS.pid, name: PREFS.name, solo: true }, res => res && res.ok ? enteredRoom(res.code) : showHome(res && res.error));
});
$('#btnJoin').addEventListener('click', () => {
  if (!requireName()) return;
  const c = $('#codeInput').value.trim().toUpperCase();
  if (c.length !== 4) { $('#homeErr').textContent = 'El código tiene 4 letras'; return; }
  if (c !== currentCode) resetClient();
  joinRoom(c);
});
$('#btnOwnRoom').addEventListener('click', () => { $('.card.home').classList.remove('invited'); $('#joinHint').hidden = true; });
$('#codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btnJoin').click(); });
$('#nameInput').addEventListener('keydown', e => { if (e.key === 'Enter') ($('#codeInput').value.trim().length === 4 ? $('#btnJoin') : $('#btnCreate')).click(); });

$('#miniTable').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const seat = +b.dataset.seat;
  if (b.dataset.act === 'sit') socket.emit('sit', { seat });
  if (b.dataset.act === 'bot') socket.emit('addBot', { seat });
  if (b.dataset.act === 'kick') socket.emit('removeSeat', { seat });
});
$('#matchBanner').addEventListener('click', e => {
  const b = e.target.closest('[data-claim]');
  if (b && !b.disabled) socket.emit('claim', { key: b.dataset.claim });
});
$('#spect').addEventListener('click', e => { if (e.target.closest('[data-act="stand"]')) socket.emit('sit', { seat: -1 }); });
document.querySelectorAll('.seg').forEach(seg => seg.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !isHost()) return;
  const k = seg.dataset.opt, v = b.dataset.v;
  socket.emit('setCfg', { [k]: k === 'target' ? +v : k === 'capicua' ? v === 'true' : v });
}));
$('#btnStartGame').addEventListener('click', () => socket.emit('start'));
$('#btnLobbyLeave').addEventListener('click', leaveRoom);
$('#btnLobbyChat').addEventListener('click', () => setChat(true));

$('#btnLeave').addEventListener('click', leaveRoom);
$('#btnInvite').addEventListener('click', () => { if (!V) return; renderInvite($('#inviteBox')); openModal('#inviteModal'); });
$('#btnChat').addEventListener('click', () => setChat(!L.chatOpen));
$('#chatClose').addEventListener('click', () => setChat(false));
$('#btnRules').addEventListener('click', () => openModal('#rulesModal'));
$('#btnScore').addEventListener('click', showScoreSheet);
$('#btnSlam').addEventListener('click', () => setSlamArmed(!L.slamArmed));
const THEMES = { verde: 'Paño verde', vinotinto: 'Paño vinotinto', azul: 'Paño azul', madera: 'Mesa de madera' };
function applyTheme() {
  if (!THEMES[PREFS.theme]) PREFS.theme = 'verde';
  document.body.dataset.theme = PREFS.theme;
}
$('#btnTheme').addEventListener('click', () => {
  const k = Object.keys(THEMES);
  PREFS.theme = k[(k.indexOf(PREFS.theme) + 1) % k.length];
  savePrefs(); applyTheme();
  toast(`Mesa: ${THEMES[PREFS.theme]}`, 1500);
});
applyTheme();
feltEl.addEventListener('click', e => {
  if (e.target.closest('#btnSort')) {
    const modes = Object.keys(SORTS);
    setSort(L.manual ? PREFS.sortMode : modes[(modes.indexOf(PREFS.sortMode) + 1) % modes.length]);
    toast(`Fichas ordenadas: ${SORTS[PREFS.sortMode].toLowerCase()}. También puedes arrastrarlas a tu gusto.`, 2200);
  } else if (e.target.closest('#btnRotate')) {
    L.rotateMode = !L.rotateMode;
    updateHandTools();
    clearPending();
    renderMyHand();
    toast(L.rotateMode ? 'Modo girar: toca una ficha para voltearla. Tócalo otra vez para volver a jugar.' : 'Listo, ya puedes jugar', 2400);
  }
});
$('#btnSound').addEventListener('click', () => {
  Snd.on = PREFS.sound = !PREFS.sound; savePrefs();
  $('#btnSound').classList.toggle('muted', !Snd.on);
});
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', e => e.target.closest('.modal').classList.remove('show')));
boardEl.addEventListener('pointerup', e => { if (L.pending && !e.target.closest('.target')) { clearPending(); toast('Selección cancelada', 1200); } });
document.addEventListener('keydown', e => {
  const typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName);
  if (e.key === 'Escape') { if (L.chatOpen) setChat(false); else if (L.pending) clearPending(); return; }
  if (typing || e.repeat) return;
  if (e.key === 'd' || e.key === 'D') setSlamArmed(!L.slamArmed);
  if (e.key === 'Enter' && currentCode) { e.preventDefault(); setChat(true); }
});
let rz = 0;
window.addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(renderBoard); });

/* =========================================================
   Arranque
   ========================================================= */
buildSeats();
buildChat();
buildVoice();
$('#btnSound').classList.toggle('muted', !Snd.on);
requestAnimationFrame(timerLoop);
{
  const code = urlCode();
  if (code && PREFS.name) { document.body.classList.add('home'); currentCode = code; if (socket.connected) joinRoom(code); }
  else {
    showHome();
    if (code) {
      $('.card.home').classList.add('invited');
      $('#codeInput').value = code;
      const h = $('#joinHint');
      h.hidden = false;
      h.textContent = `Te invitaron a la sala ${code}. Escribe tu nombre y dale a "Entrar".`;
    }
  }
}
