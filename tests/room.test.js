'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/rules');
const Room = require('../server/room');

const fakeSocket = id => ({ id, states: [], emit(ev, d) { if (ev === 'state') this.states.push(d); }, join() {}, leave() {} });

/* Sala con 4 bots y un anfitrión mirando. Graba cada mano para revisar las reglas. */
function botRoom(cfg) {
  const room = new Room('TEST', () => {});
  const host = fakeSocket('h');
  room.join(host, 'host', 'Anfitrión');
  room.sit('host', { seat: -1 });
  for (let s = 0; s < 4; s++) room.addBot('host', { seat: s });
  if (cfg) room.setCfg('host', cfg);
  const log = [];
  const origStart = room.startHand.bind(room);
  room.startHand = () => {
    origStart();
    log.push({ handNo: room.handNo, mano: room.mano, mustSixSix: room.mustSixSix, hands: room.hands.map(h => h.slice()), plays: [], cfg: { ...room.cfg }, action: room.action });
  };
  const origPlay = room.doPlay.bind(room);
  room.doPlay = (p, t, side, slam) => { log[log.length - 1].plays.push({ p, id: t.id, side }); origPlay(p, t, side, slam); };
  const origEnd = room.endHand.bind(room);
  room.endHand = (...a) => { origEnd(...a); log[log.length - 1].result = room.result; };
  return { room, host, log };
}

async function runMatch(t, cfg) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { room, host, log } = botRoom(cfg);
  assert.equal(room.start('host'), undefined);
  for (let i = 0; i < 20000 && room.phase !== 'matchEnd'; i++) t.mock.timers.tick(500);
  assert.equal(room.phase, 'matchEnd', 'la partida terminó');
  room.destroy();
  return { room, host, log };
}

function checkMatch(room, log, cfg) {
  const scores = [0, 0];
  log.forEach((h, i) => {
    // reparto: 4 x 7, las 28 distintas
    assert.equal(h.hands.flat().length, 28);
    assert.equal(new Set(h.hands.flat().map(x => x.id)).size, 28);
    h.hands.forEach(x => assert.equal(x.length, 7));
    // salida
    const firstPlay = h.plays[0];
    assert.equal(firstPlay.p, h.mano, 'sale el que es mano');
    if (h.handNo === 1 && cfg.salida === 'cochina') {
      assert.ok(h.hands[h.mano].some(x => x.id === '6-6'), 'es mano quien tiene la cochina');
      assert.equal(firstPlay.id, '6-6', 'la primera mano se sale con la cochina');
      assert.equal(h.mustSixSix, true);
    }
    if (h.handNo === 1 && cfg.salida === 'sorteo') assert.ok(h.action.sorteo && h.action.sorteo.length >= 1);
    if (i > 0) assert.equal(h.mano, R.nextMano(log[i - 1].mano, log[i - 1].result, cfg.rotacion), 'rotación de la salida');
    // turnos hacia la derecha (ignorando pases, cada jugada viene de un asiento posterior)
    const hands = h.hands.map(x => x.slice());
    const chain = R.emptyChain();
    let mustSixSix = h.mustSixSix;
    for (const pl of h.plays) {
      const tile = hands[pl.p].find(x => x.id === pl.id);
      assert.ok(tile, 'juega una ficha que tiene');
      assert.ok(R.legalMoves(hands[pl.p], chain, mustSixSix).some(m => m.t === tile && m.side === pl.side), 'jugada legal');
      R.applyPlay(chain, tile, pl.side);
      hands[pl.p] = hands[pl.p].filter(x => x !== tile);
      mustSixSix = false;
    }
    // resultado
    const r = h.result;
    const last = h.plays[h.plays.length - 1];
    if (r.type === 'domino') {
      assert.equal(hands[last.p].length, 0);
      assert.equal(r.pts - r.bonus, r.pairTotals[1 - r.team], 'anota solo lo de los rivales');
    } else {
      assert.ok(R.isBlocked(hands, chain), 'tranque real');
      assert.equal(r.blocker, last.p, 'el tranque lo cierra la última ficha jugada');
      if (r.team !== null) assert.equal(r.pts, r.pairTotals[1 - r.team]);
    }
    if (r.team !== null) scores[r.team] += r.pts;
  });
  assert.deepEqual(room.scores, scores, 'el marcador coincide con la suma de manos');
  assert.ok(Math.max(...scores) >= room.cfg.target);
  const w = room.result.matchWinner;
  assert.ok(scores[w] >= room.cfg.target);
  assert.equal(room.result.zapatero, scores[1 - w] === 0);
}

test('partida completa por defecto: cochina, reparto una a una, salida por turno', async t => {
  const cfg = { target: 100, reparto: 'una', salida: 'cochina', rotacion: 'turno', capicua: false };
  const { room, log } = await runMatch(t, cfg);
  assert.deepEqual(room.cfg, cfg);
  checkMatch(room, log, cfg);
  assert.ok(log.length >= 2);
});

test('partida con sorteo de la salida, reparto de 7 en 7 y sale el que ganó', async t => {
  const cfg = { target: 150, reparto: 'siete', salida: 'sorteo', rotacion: 'ganador', capicua: true };
  const { room, log } = await runMatch(t, cfg);
  checkMatch(room, log, cfg);
});

test('varias partidas seguidas sin errores', async t => {
  for (let i = 0; i < 15; i++) {
    const cfg = { target: 50, reparto: i % 2 ? 'una' : 'siete', salida: 'cochina', rotacion: i % 3 ? 'turno' : 'ganador', capicua: false };
    t.mock.timers.reset();
    const { room, log } = await runMatch(t, cfg);
    checkMatch(room, log, cfg);
  }
});

test('las opciones de la mesa se validan y solo las cambia el anfitrión', () => {
  const room = new Room('CFG', () => {});
  room.join(fakeSocket('a'), 'a', 'A');
  room.join(fakeSocket('b'), 'b', 'B');
  assert.match(room.setCfg('b', { target: 200 }), /anfitrión/);
  room.setCfg('a', { target: 999, reparto: 'raro', salida: 'sorteo', rotacion: 'ganador', capicua: 'si' });
  assert.deepEqual(room.cfg, { target: 100, reparto: 'una', salida: 'sorteo', rotacion: 'ganador', capicua: false });
  room.destroy();
});

test('nadie ve las fichas de los demás mientras se juega', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const room = new Room('VIEW', () => {});
  const socks = ['a', 'b', 'c', 'd'].map(fakeSocket);
  socks.forEach((s, i) => room.join(s, s.id, s.id.toUpperCase()));
  room.start('a');
  for (let i = 0; i < 4; i++) {
    const v = room.view(socks[i].id);
    assert.equal(v.hand.length, 7);
    assert.deepEqual(v.hand, room.hands[i]);
    assert.equal(v.reveal, null);
    assert.ok(!JSON.stringify(v).includes('"hands"'));
    v.seats.forEach(s => assert.equal(s.count, 7));
  }
  room.destroy();
});

test('partida del torneo: si un jugador se desconecta o tarda, la partida espera (nunca gana nadie por default)', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const room = new Room('TORN', () => {});
  const pA = { name: 'Los A', p1: 'Ana', p2: 'Luis' }, pB = { name: 'Los B', p1: 'Juan', p2: 'Rosa' };
  room.match = { id: 'J1P1', a: 'A', b: 'B', title: 'Jornada 1', pairA: pA, pairB: pB };
  let saved = 0;
  room.onMatchEnd = () => { saved++; };
  const socks = ['Ana', 'Juan', 'Luis', 'Rosa'].map(n => fakeSocket(n));
  socks.forEach(s => room.join(s, s.id, s.id));
  assert.deepEqual(room.seats.map(s => room.members.get(s.pid).name), ['Ana', 'Juan', 'Luis', 'Rosa'], 'cada uno en su puesto');
  assert.match(room.addBot('Ana', { seat: 0 }), /bots/);
  assert.equal(room.start('Ana'), undefined);
  t.mock.timers.tick(4000); // reparto
  const turn = room.turn, who = room.seats[turn].pid;
  const handBefore = room.hands[turn].length;
  // el jugador de turno no hace nada durante 10 minutos: nadie juega por él
  for (let i = 0; i < 60; i++) t.mock.timers.tick(10000);
  assert.equal(room.turn, turn);
  assert.equal(room.hands[turn].length, handBefore, 'la máquina no jugó por él');
  // se desconecta y se va: su puesto lo espera, la partida en pausa
  room.disconnect(who, who);
  room.leave(who);
  for (let i = 0; i < 60; i++) t.mock.timers.tick(10000);
  assert.equal(room.hands[turn].length, handBefore);
  assert.ok(room.seats[turn] && !room.seats[turn].bot, 'no lo reemplaza un bot');
  assert.equal(room.phase, 'playing');
  // vuelve y juega: la partida sigue
  room.join(fakeSocket(who + '2'), who, who);
  const m = room.legal(turn)[0];
  assert.equal(room.play(who, { id: m.t.id, side: m.side }), undefined);
  assert.equal(room.hands[turn].length, handBefore - 1);
  assert.equal(saved, 0);
  room.destroy();
});

test('partida del torneo que empezó en la mesa: la sala arranca con ese marcador', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const room = new Room('CARR', () => {});
  room.match = { id: 'FINAL', a: 'A', b: 'B', title: 'Gran final', pairA: { name: 'Todas Mientes', p1: 'Antonio', p2: 'Edder' }, pairB: { name: 'Team Las Malas', p1: 'Lorena', p2: 'Yuri' }, carry: { a: 118, b: 86 } };
  room.cfg.target = 200;
  ['Antonio', 'Lorena', 'Edder', 'Yuri'].forEach(n => room.join(fakeSocket(n), n, n));
  assert.equal(room.view('Antonio').match.carry.a, 118);
  assert.equal(room.start('Antonio'), undefined);
  assert.deepEqual(room.scores, [118, 86]);
  room.destroy();
});
