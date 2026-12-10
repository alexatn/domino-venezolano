'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/rules');

const tile = (a, b) => ({ a: Math.max(a, b), b: Math.min(a, b), id: `${Math.max(a, b)}-${Math.min(a, b)}` });
const hand = (...pairs) => pairs.map(([a, b]) => tile(a, b));

/* Chi-cuadrado sencillo: devuelve el estadístico para conteos vs. esperado uniforme. */
function chi2(counts, expected) {
  return counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
}

test('el juego tiene las 28 fichas del doble seis, sin repetir', () => {
  const set = R.fullSet();
  assert.equal(set.length, 28);
  assert.equal(new Set(set.map(t => t.id)).size, 28);
  assert.equal(set.filter(R.isDouble).length, 7);
  for (let n = 0; n <= 6; n++) assert.equal(set.filter(t => t.a === n || t.b === n).length, 7, `el ${n} aparece en 7 fichas`);
  assert.equal(set.reduce((s, t) => s + R.pips(t), 0), 168);
  assert.ok(set.some(t => t.id === '6-6') && set.some(t => t.id === '0-0'));
});

test('randomInt es uniforme y está en rango', () => {
  for (const n of [1, 2, 3, 7, 28]) for (let i = 0; i < 500; i++) {
    const x = R.randomInt(n);
    assert.ok(Number.isInteger(x) && x >= 0 && x < n);
  }
  const N = 70000, counts = Array(7).fill(0);
  for (let i = 0; i < N; i++) counts[R.randomInt(7)]++;
  // 6 grados de libertad: p=0.001 => 22.46
  assert.ok(chi2(counts, N / 7) < 22.46, `chi2 ${chi2(counts, N / 7)}`);
  assert.throws(() => R.randomInt(0));
});

test('la barajeada es una permutación y cada ficha cae en cualquier posición con igual probabilidad', () => {
  const N = 28000, pos66 = Array(28).fill(0), pos00 = Array(28).fill(0);
  for (let i = 0; i < N; i++) {
    const d = R.newDeck();
    if (i < 200) {
      assert.equal(d.length, 28);
      assert.equal(new Set(d.map(t => t.id)).size, 28);
    }
    pos66[d.findIndex(t => t.id === '6-6')]++;
    pos00[d.findIndex(t => t.id === '0-0')]++;
  }
  // 27 grados de libertad: p=0.001 => 55.48
  assert.ok(chi2(pos66, N / 28) < 55.48, `6-6 chi2 ${chi2(pos66, N / 28)}`);
  assert.ok(chi2(pos00, N / 28) < 55.48, `0-0 chi2 ${chi2(pos00, N / 28)}`);
});

test('la barajeada no deja la baraja como estaba (no es la identidad) y no se repite', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) seen.add(R.newDeck().map(t => t.id).join(','));
  assert.equal(seen.size, 2000);
});

test('reparto una a una y de 7 en 7: 7 fichas por jugador, todas distintas y sin montón', () => {
  for (const mode of ['una', 'siete']) for (let first = 0; first < 4; first++) {
    const deck = R.newDeck();
    const hands = R.deal(deck, mode, first);
    assert.equal(hands.length, 4);
    hands.forEach(h => assert.equal(h.length, 7));
    const all = hands.flat().map(t => t.id);
    assert.equal(new Set(all).size, 28, 'no sobra ni se repite ninguna');
    if (mode === 'una') for (let i = 0; i < 28; i++) assert.equal(hands[(first + i % 4) % 4][Math.floor(i / 4)], deck[i]);
    else for (let i = 0; i < 28; i++) assert.equal(hands[(first + Math.floor(i / 7)) % 4][i % 7], deck[i]);
  }
  assert.throws(() => R.deal(R.fullSet().slice(1)));
});

test('a cada jugador le puede tocar la cochina (6-6) con la misma probabilidad, en ambos repartos', () => {
  for (const mode of ['una', 'siete']) {
    const N = 20000, counts = [0, 0, 0, 0];
    for (let i = 0; i < N; i++) counts[R.deal(R.newDeck(), mode, 0).findIndex(h => h.some(t => t.id === '6-6'))]++;
    // 3 grados de libertad: p=0.001 => 16.27
    assert.ok(chi2(counts, N / 4) < 16.27, `${mode}: ${counts}`);
  }
});

test('el número de dobles por mano sigue la distribución esperada (hipergeométrica)', () => {
  // P(k dobles en 7 de 28 con 7 dobles). Media = 7*7/28 = 1.75
  const N = 20000;
  let sum = 0;
  for (let i = 0; i < N; i++) sum += R.deal(R.newDeck(), 'una', 0)[0].filter(R.isDouble).length;
  assert.ok(Math.abs(sum / N - 1.75) < 0.04, `media ${sum / N}`);
});

test('primera mano: con la cochina solo se puede salir con el doble seis', () => {
  const h = hand([6, 6], [5, 4], [0, 0], [3, 1]);
  const m = R.legalMoves(h, R.emptyChain(), true);
  assert.equal(m.length, 1);
  assert.equal(m[0].t.id, '6-6');
  assert.equal(m[0].side, 'C');
  // sin la regla (manos siguientes) se sale con cualquiera
  assert.equal(R.legalMoves(h, R.emptyChain(), false).length, 4);
});

test('se juega por las puntas: solo pegan fichas con el número de una punta, y no se puede pasar con ficha', () => {
  const c = R.emptyChain();
  R.applyPlay(c, tile(6, 6), 'C');
  assert.deepEqual(R.ends(c), { L: 6, R: 6 });
  R.applyPlay(c, tile(6, 3), 'R');
  assert.deepEqual(R.ends(c), { L: 6, R: 3 });
  const h = hand([3, 1], [6, 2], [5, 4]);
  const ids = R.legalMoves(h, c, false).map(m => `${m.t.id}${m.side}`).sort();
  assert.deepEqual(ids, ['3-1R', '6-2L']);
  assert.equal(R.legalMoves(hand([5, 4], [2, 1]), c, false).length, 0, 'sin ficha que case: pasa');
  assert.throws(() => R.applyPlay(c, tile(5, 4), 'L'), /no pega/);
  assert.throws(() => R.applyPlay(c, tile(6, 1), 'C'), /salida/);
});

test('una ficha que pega por las dos puntas se puede jugar por cualquiera', () => {
  const c = R.emptyChain();
  R.applyPlay(c, tile(5, 2), 'C');
  assert.deepEqual(R.sidesFor(c, tile(5, 2)).sort(), ['L', 'R']);
  assert.deepEqual(R.sidesFor(c, tile(2, 2)), ['R']);
  // con las dos puntas iguales, da lo mismo: se ofrece una
  const c2 = R.emptyChain();
  R.applyPlay(c2, tile(4, 4), 'C');
  assert.equal(R.sidesFor(c2, tile(4, 1)).length, 1);
});

test('la línea siempre queda bien pegada', () => {
  const c = R.emptyChain();
  R.applyPlay(c, tile(6, 6), 'C');
  R.applyPlay(c, tile(6, 4), 'L');
  R.applyPlay(c, tile(4, 1), 'L');
  R.applyPlay(c, tile(6, 2), 'R');
  R.applyPlay(c, tile(2, 2), 'R');
  assert.deepEqual(R.ends(c), { L: 1, R: 2 });
  assert.deepEqual(R.chainTiles(c).map(t => t.id), ['4-1', '6-4', '6-6', '6-2', '2-2']);
});

test('dominó: la pareja anota solo los puntos de los dos rivales (lo del compañero no cuenta)', () => {
  // Asiento 0 domina. Compañero (2) tiene 13; rival derecha (1) 9; rival izquierda (3) 14 => 23
  const hands = [[], hand([5, 4]), hand([6, 6], [1, 0]), hand([6, 5], [3, 0])];
  const r = R.scoreHand(hands, 'domino', 0);
  assert.deepEqual(r.totals, [0, 9, 13, 14]);
  assert.equal(r.team, 0);
  assert.equal(r.pts, 23);
  assert.equal(r.winner, 0);
  // capicúa es regla de casa: solo suma si se activa
  assert.equal(R.scoreHand(hands, 'domino', 0, { capicua: true }).pts, 23);
  assert.equal(R.scoreHand(hands, 'domino', 0, { capicua: true, capicuaBonus: 25 }).pts, 48);
  // asiento 3 domina => pareja 1, anota lo de 0 y 2
  assert.equal(R.scoreHand([hand([1, 1]), hand([2, 0]), hand([3, 3]), []], 'domino', 3).pts, 8);
});

test('tranque: se suma por pareja, gana la que suma menos y anota los puntos de la otra', () => {
  // tú 12 y tu compañero 9 = 21; los de enfrente 15 y 14 = 29 => ustedes ganan y anotan 29
  const hands = [hand([6, 6]), hand([6, 5], [4, 0]), hand([5, 4]), hand([6, 4], [4, 0])];
  const r = R.scoreHand(hands, 'tranque', 1);
  assert.deepEqual(r.pairTotals, [21, 29]);
  assert.equal(r.team, 0);
  assert.equal(r.pts, 29);
  assert.equal(r.winner, 2, 'el de menos puntos de la pareja ganadora');
  assert.equal(r.blocker, 1);
});

test('tranque: aunque un rival tenga la mano más baja, cuenta la suma de la pareja', () => {
  // el rival 1 tiene 2 (la mano más baja de todas), pero su pareja suma 2 + 21 = 23 > 10 + 10 = 20
  const hands = [hand([5, 5]), hand([1, 1]), hand([6, 4]), hand([6, 6], [6, 3])];
  const r = R.scoreHand(hands, 'tranque', 0);
  assert.deepEqual(r.pairTotals, [20, 23]);
  assert.equal(r.team, 0);
  assert.equal(r.pts, 23);
});

test('tranque empatado entre parejas: nadie anota', () => {
  const hands = [hand([5, 0]), hand([3, 2]), hand([4, 1]), hand([4, 1])];
  const r = R.scoreHand(hands, 'tranque', 0);
  assert.deepEqual(r.pairTotals, [10, 10]);
  assert.equal(r.team, null);
  assert.equal(r.pts, 0);
  assert.equal(r.winner, -1);
});

test('se detecta el tranque en cuanto se juega la ficha que lo cierra', () => {
  // Línea: 5|0 0|4 4|5 5|1 1|6 6|5 [5|5] 5|2 2|3 ... falta el 3|5 para cerrar con los siete cincos
  const c = R.emptyChain();
  R.applyPlay(c, tile(5, 5), 'C');
  for (const t of [tile(6, 5), tile(6, 1), tile(5, 1), tile(5, 4), tile(4, 0), tile(5, 0)]) R.applyPlay(c, t, 'L');
  R.applyPlay(c, tile(5, 2), 'R');
  R.applyPlay(c, tile(3, 2), 'R');
  assert.deepEqual(R.ends(c), { L: 5, R: 3 });
  const hands = [hand([5, 3], [6, 6]), hand([1, 0]), hand([4, 4]), hand([3, 3])];
  assert.equal(R.isBlocked(hands, c), false, 'todavía se puede jugar');
  R.applyPlay(c, tile(5, 3), 'R');
  hands[0] = hand([6, 6]);
  assert.deepEqual(R.ends(c), { L: 5, R: 5 });
  assert.equal(R.chainTiles(c).filter(t => t.a === 5 || t.b === 5).length, 7);
  assert.equal(R.isBlocked(hands, c), true, 'la ficha 3|5 trancó la mano');
  const tr = R.emptyChain();
  tr.center = { tile: tile(6, 6), l: 6, r: 6 };
  assert.equal(R.isBlocked([hand([1, 0])], tr), true, 'nadie tiene un seis => trancado');
  assert.equal(R.isBlocked([hand([6, 0])], tr), false);
  assert.equal(R.isBlocked([hand([1, 0])], R.emptyChain()), false, 'sin salida no hay tranque');
});

test('sorteo de la salida: sale el de más puntos; entre iguales gana el doble; los empatados repiten', () => {
  const N = 8000, counts = [0, 0, 0, 0];
  for (let i = 0; i < N; i++) {
    const s = R.drawLots();
    counts[s.winner]++;
    const last = s.rounds[s.rounds.length - 1];
    const keys = Object.entries(last).map(([p, t]) => [+p, R.lotKey(t)]);
    const best = Math.max(...keys.map(k => k[1]));
    assert.equal(keys.filter(k => k[1] === best).length, 1);
    assert.equal(keys.find(k => k[1] === best)[0], s.winner);
    for (let r = 1; r < s.rounds.length; r++) {
      assert.ok(Object.keys(s.rounds[r]).length < 4 || Object.keys(s.rounds[r - 1]).length === 4, 'solo los empatados vuelven a sacar');
    }
  }
  assert.ok(chi2(counts, N / 4) < 16.27, `sorteo justo: ${counts}`);
  assert.ok(R.lotKey(tile(4, 4)) > R.lotKey(tile(5, 3)), 'a igual suma gana el doble');
  assert.ok(R.lotKey(tile(6, 3)) > R.lotKey(tile(4, 4)));
});

test('salida de las manos siguientes: por turno a la derecha, o la sale el que ganó', () => {
  assert.equal(R.nextMano(0, null, 'turno'), 1);
  assert.equal(R.nextMano(3, { winner: 1 }, 'turno'), 0, 'gane quien gane');
  assert.equal(R.nextMano(3, { winner: 1 }, 'ganador'), 1);
  assert.equal(R.nextMano(2, { winner: -1 }, 'ganador'), 2, 'tranque empatado: sale el mismo');
});

test('el turno va hacia la derecha y los compañeros están enfrente', () => {
  assert.deepEqual([0, 1, 2, 3].map(R.nextSeat), [1, 2, 3, 0]);
  assert.deepEqual([0, 1, 2, 3].map(R.partnerOf), [2, 3, 0, 1]);
  assert.deepEqual([0, 1, 2, 3].map(R.teamOf), [0, 1, 0, 1]);
});

/* Simula manos completas con la IA verificando todas las reglas en cada jugada. */
function simulateHand(handNo, mano, cfg) {
  const hands = R.deal(R.newDeck(), cfg.reparto, Math.max(0, mano)).map(R.sortHand);
  let mustSixSix = false;
  if (handNo === 1 && cfg.salida === 'cochina') { mano = hands.findIndex(h => h.some(t => t.id === '6-6')); mustSixSix = true; }
  const chain = R.emptyChain(), lacks = [0, 1, 2, 3].map(() => new Set());
  let turn = mano, passes = 0, first = true;
  for (let step = 0; step < 200; step++) {
    const moves = R.legalMoves(hands[turn], chain, mustSixSix);
    if (!moves.length) {
      assert.ok(chain.center, 'nadie pasa en la salida');
      const e = R.ends(chain);
      lacks[turn].add(e.L); lacks[turn].add(e.R);
      passes++;
      assert.ok(passes < 4, 'el tranque se detecta antes de que pasen los 4');
      turn = R.nextSeat(turn);
      continue;
    }
    const m = R.aiChoose(turn, hands[turn], chain, lacks, mustSixSix);
    assert.ok(moves.some(x => x.t === m.t && x.side === m.side), 'la IA solo hace jugadas legales');
    if (first) {
      assert.equal(turn, mano, 'sale el que es mano');
      if (mustSixSix) assert.equal(m.t.id, '6-6', 'la primera mano se sale con la cochina');
      first = false;
    }
    const capicua = R.isCapicua(chain, hands[turn], m.t);
    R.applyPlay(chain, m.t, m.side);
    hands[turn] = hands[turn].filter(x => x !== m.t);
    mustSixSix = false;
    passes = 0;
    const onBoard = R.chainTiles(chain);
    assert.equal(onBoard.length + hands.flat().length, 28, 'las 28 fichas siempre están');
    assert.equal(new Set([...onBoard, ...hands.flat()].map(t => t.id)).size, 28);
    if (!hands[turn].length) return { result: R.scoreHand(hands, 'domino', turn, { capicua }), mano, chain, hands };
    if (R.isBlocked(hands, chain)) {
      const e = R.ends(chain);
      assert.equal(e.L, e.R, 'un tranque con todas las fichas repartidas tiene las puntas iguales');
      assert.equal(onBoard.filter(t => t.a === e.L || t.b === e.L).length, 7, 'y los 7 de ese número en la mesa');
      return { result: R.scoreHand(hands, 'tranque', turn), mano, chain, hands };
    }
    turn = R.nextSeat(turn);
  }
  throw new Error('la mano no terminó');
}

test('3000 partidas simuladas: todas las reglas se cumplen en cada jugada', () => {
  let tranques = 0, manos = 0;
  for (const cfg of [{ reparto: 'una', salida: 'cochina', rotacion: 'turno' }, { reparto: 'siete', salida: 'sorteo', rotacion: 'ganador' }]) {
    for (let g = 0; g < 1500; g++) {
      const scores = [0, 0];
      let mano = cfg.salida === 'sorteo' ? R.drawLots().winner : -1, last = null;
      for (let handNo = 1; handNo < 60 && Math.max(...scores) < 100; handNo++) {
        if (handNo > 1) {
          const expected = R.nextMano(mano, last, cfg.rotacion);
          mano = expected;
        }
        const { result, mano: m2 } = simulateHand(handNo, mano, cfg);
        mano = m2;
        last = result;
        manos++;
        if (result.type === 'tranque') tranques++;
        // puntaje consistente con las reglas
        if (result.type === 'domino') assert.equal(result.pts, result.pairTotals[1 - result.team]);
        else if (result.team !== null) {
          assert.ok(result.pairTotals[result.team] < result.pairTotals[1 - result.team]);
          assert.equal(result.pts, result.pairTotals[1 - result.team]);
        }
        if (result.team !== null) scores[result.team] += result.pts;
      }
      assert.ok(Math.max(...scores) >= 100, 'la partida termina al llegar a la meta');
    }
  }
  const rate = tranques / manos;
  assert.ok(rate > 0.02 && rate < 0.6, `porcentaje de tranques razonable: ${(rate * 100).toFixed(1)}%`);
});
