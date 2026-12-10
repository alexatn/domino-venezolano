'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/rules');
const Layout = require('../public/layout');

const rect = it => ({ l: it.x - it.w / 2, r: it.x + it.w / 2, t: it.y - it.h / 2, b: it.y + it.h / 2 });
const gaps = (a, b) => {
  const A = rect(a), B = rect(b);
  return { gx: Math.max(A.l, B.l) - Math.min(A.r, B.r), gy: Math.max(A.t, B.t) - Math.min(A.b, B.b) };
};
const EPS = 1e-9;

/* Juega manos completas con la IA y devuelve la línea final y todas las intermedias. */
function* boards(n) {
  for (let g = 0; g < n; g++) {
    const hands = R.deal(R.newDeck(), 'una', 0);
    const chain = R.emptyChain(), lacks = [0, 1, 2, 3].map(() => new Set());
    let turn = hands.findIndex(h => h.some(t => t.id === '6-6')), must = true, passes = 0;
    while (passes < 4) {
      const m = R.aiChoose(turn, hands[turn], chain, lacks, must);
      if (!m) { passes++; turn = R.nextSeat(turn); continue; }
      passes = 0; must = false;
      R.applyPlay(chain, m.t, m.side);
      hands[turn] = hands[turn].filter(x => x !== m.t);
      yield chain;
      if (!hands[turn].length || R.isBlocked(hands, chain)) break;
      turn = R.nextSeat(turn);
    }
  }
}

function check(chain, xmax) {
  const { items } = Layout.compute(chain, xmax, R.isDouble);
  const idx = new Map(items.map((it, i) => [it.id, i]));
  // vecinos legítimos: la salida con la primera de cada brazo, y consecutivas en cada brazo
  const neighbors = new Set();
  const link = (a, b) => { neighbors.add(`${a}|${b}`); neighbors.add(`${b}|${a}`); };
  for (const side of ['L', 'R']) {
    let prev = chain.center.tile.id;
    for (const e of chain[side]) { link(prev, e.tile.id); prev = e.tile.id; }
  }
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j], { gx, gy } = gaps(a, b);
    if (neighbors.has(`${a.id}|${b.id}`)) {
      // se tocan por un lado (no se montan, no quedan separadas, no solo por una esquina)
      assert.ok(gx < EPS && gy < EPS, `${a.id} y ${b.id} deberían tocarse (xmax ${xmax})`);
      assert.ok((Math.abs(gx) < EPS && gy < -EPS) || (Math.abs(gy) < EPS && gx < -EPS), `${a.id} y ${b.id} se montan o solo se tocan en la esquina (xmax ${xmax}) gx=${gx} gy=${gy}`);
    } else {
      // las que no son vecinas quedan separadas al menos media ficha
      assert.ok(Math.max(gx, gy) >= 0.5 - EPS, `${a.id} y ${b.id} quedan pegadas o montadas sin ser vecinas (xmax ${xmax}) gx=${gx} gy=${gy}`);
    }
  }
  // cada ficha cabe dentro del ancho de la mesa (si un doble cae en el borde, un doble o la curva pueden salir hasta 2u)
  for (const it of items) assert.ok(Math.abs(it.x) + it.w / 2 <= xmax + 2 + EPS);
  // REGLA DEL DOBLE: todo doble va atravesado a la línea y centrado: cada vecina se pega justo en su mitad
  const tilesById = new Map(R.chainTiles(chain).map(t => [t.id, t]));
  const byId = new Map(items.map(it => [it.id, it]));
  for (const it of items) {
    if (it.kind === 'line') assert.ok(it.w === 2 && it.h === 1, 'las fichas en fila van acostadas');
    if (!R.isDouble(tilesById.get(it.id))) continue;
    assert.equal(it.kind, 'cross', `el doble ${it.id} debe ir atravesado (xmax ${xmax})`);
    const vertical = it.h > it.w;
    for (const other of items) {
      if (!neighbors.has(`${it.id}|${other.id}`)) continue;
      // de la vecina se mide la mitad que pega con el doble (la más cercana a su centro)
      const o = byId.get(other.id);
      const halves = o.h > o.w
        ? [{ x: o.x, y: o.y - 0.5, w: 1, h: 1 }, { x: o.x, y: o.y + 0.5, w: 1, h: 1 }]
        : o.w > o.h ? [{ x: o.x - 0.5, y: o.y, w: 1, h: 1 }, { x: o.x + 0.5, y: o.y, w: 1, h: 1 }] : [o];
      const half = halves.reduce((b, h) => (Math.hypot(h.x - it.x, h.y - it.y) < Math.hypot(b.x - it.x, b.y - it.y) ? h : b));
      const A = rect(it), B = rect(half);
      const [lo, hi] = vertical ? [Math.max(A.t, B.t), Math.min(A.b, B.b)] : [Math.max(A.l, B.l), Math.min(A.r, B.r)];
      // la vecina toca el lado largo del doble (no su punta) y en el centro
      assert.ok(hi - lo > 0.5 - EPS, `${other.id} debe pegar al lado largo del doble ${it.id}`);
      assert.ok(Math.abs((lo + hi) / 2 - (vertical ? it.y : it.x)) < EPS, `${other.id} no está centrada en el doble ${it.id} (xmax ${xmax})`);
    }
  }
  assert.equal(idx.size, items.length);
  return items;
}

test('las fichas en la mesa nunca se montan ni se pegan de más, en cualquier ancho de mesa', () => {
  let n = 0;
  for (const chain of boards(400)) for (let xmax = 4; xmax <= 10; xmax++) { check(chain, xmax); n++; }
  assert.ok(n > 10000);
});

test('agregar una ficha nunca mueve las que ya estaban (la línea no se reacomoda sola)', () => {
  for (let xmax = 4; xmax <= 10; xmax++) {
    let prev = null;
    for (const chain of boards(60)) {
      const items = Layout.compute(chain, xmax, R.isDouble).items;
      const map = new Map(items.map(it => [it.id, it]));
      if (prev && map.size === prev.size + 1) {
        for (const [id, it] of prev) assert.deepEqual(map.get(id), it, `la ficha ${id} se movió`);
      }
      prev = map;
    }
  }
});

test('las puntas de las fichas vecinas coinciden en número', () => {
  for (const chain of boards(200)) {
    const e = R.ends(chain);
    const tiles = R.chainTiles(chain);
    assert.equal(tiles.length, 1 + chain.L.length + chain.R.length);
    for (const side of ['L', 'R']) {
      let open = side === 'L' ? chain.center.l : chain.center.r;
      for (const x of chain[side]) { assert.equal(x.near, open); open = x.far; }
      assert.equal(open, e[side]);
    }
  }
});
