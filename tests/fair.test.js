'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/rules');
const Fair = require('../server/fair');
const Room = require('../server/room');

function chi2(counts, expected) { return counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0); }

test('deckFromWords da siempre las 28 fichas y es determinista', () => {
  const w = Fair.words('a'.repeat(64), 'ABCD', 1, 'x.y.bot.bot');
  const d1 = R.deckFromWords(w), d2 = R.deckFromWords(w);
  assert.deepEqual(d1, d2);
  assert.equal(new Set(d1.map(t => t.id)).size, 28);
  assert.throws(() => R.deckFromWords([]));
});

test('el barajeo por semillas es uniforme: cada ficha cae en cualquier posición por igual', () => {
  const N = 28000, pos = Array(28).fill(0), owner = [0, 0, 0, 0];
  for (let i = 0; i < N; i++) {
    const d = Fair.deck(Fair.newSeed(), 'ABCD', 1, 'p.q.r.s');
    pos[d.findIndex(t => t.id === '6-6')]++;
    owner[R.deal(d, 'una', 0).findIndex(h => h.some(t => t.id === '6-6'))]++;
  }
  assert.ok(chi2(pos, N / 28) < 55.48, `posición chi2 ${chi2(pos, N / 28)}`);
  assert.ok(chi2(owner, N / 4) < 16.27, `cochina por jugador ${owner}`);
});

test('cualquier cambio en una semilla cambia por completo la repartida', () => {
  const seed = Fair.newSeed();
  const base = Fair.deck(seed, 'ABCD', 3, 'aa.bb.cc.dd').map(t => t.id).join();
  assert.notEqual(Fair.deck(seed, 'ABCD', 3, 'aa.bb.cc.de').map(t => t.id).join(), base, 'semilla de un jugador');
  assert.notEqual(Fair.deck(seed, 'ABCD', 4, 'aa.bb.cc.dd').map(t => t.id).join(), base, 'número de mano');
  assert.notEqual(Fair.deck(Fair.newSeed(), 'ABCD', 3, 'aa.bb.cc.dd').map(t => t.id).join(), base, 'semilla del servidor');
});

test('el navegador (Web Crypto) calcula exactamente los mismos números que el servidor', async () => {
  const seed = Fair.newSeed(), mix = '0123456789abcdef.bot.fedcba9876543210.bot';
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(seed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const words = [];
  for (let b = 0; b < R.FAIR_BLOCKS; b++) {
    const d = new DataView(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(R.fairMessage('WXYZ', 7, mix, b))));
    for (let i = 0; i < 32; i += 4) words.push(d.getUint32(i));
  }
  assert.deepEqual(words, Fair.words(seed, 'WXYZ', 7, mix));
});

test('sala: la huella se publica antes, la semilla se revela al final y la repartida se puede comprobar', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const socks = ['a', 'b', 'c', 'd'].map(id => ({ id, last: null, emit(ev, d) { if (ev === 'state') this.last = d; }, join() {}, leave() {} }));
  const room = new Room('FAIR', () => {});
  socks.forEach(s => room.join(s, s.id, s.id.toUpperCase()));
  const published = socks[0].last.fair.nextCommit;
  socks.forEach((s, i) => room.seed(s.id, { seed: `${i}`.repeat(32) }));
  room.seed('a', { seed: 'no-es-hex' }); // se ignora
  room.start('a');
  const v = socks[1].last;
  assert.equal(v.fair.hand.commit, published, 'la mano usa la semilla cuya huella se publicó antes');
  assert.equal(v.fair.hand.seed, null, 'la semilla no se revela durante la mano');
  assert.notEqual(v.fair.nextCommit, published, 'ya hay huella nueva para la próxima mano');
  assert.equal(v.fair.hand.mix, ['0', '1', '2', '3'].map(c => c.repeat(32)).join('.'));
  for (let i = 0; i < 4000 && room.phase === 'playing'; i++) t.mock.timers.tick(500);
  assert.ok(['handEnd', 'matchEnd'].includes(room.phase));
  const end = socks[1].last.fair.hand;
  assert.equal(Fair.sha256(end.seed), published, 'la semilla revelada corresponde a la huella');
  const hands = R.deal(Fair.deck(end.seed, end.room, end.handNo, end.mix), end.mode, end.first);
  // la mano inicial de B (asiento 1) coincide con lo que salió de las semillas
  assert.deepEqual(new Set(hands[1].map(x => x.id)), new Set(v.hand.map(x => x.id)));
  room.destroy();
});
