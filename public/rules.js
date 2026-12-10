/* Reglas del dominó venezolano (en parejas) compartidas entre el servidor (Node) y el navegador.
   Referencia: reglas de mesa venezolanas (doble seis, 4 jugadores en 2 parejas, sin montón). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('crypto'));
  else root.Rules = factory(null);
})(typeof self !== 'undefined' ? self : this, function (nodeCrypto) {
  'use strict';

  /* ---------------- Azar ----------------
     Entero uniforme en [0, n). Usa el generador criptográfico del sistema y descarta los valores
     que producirían sesgo de módulo (rejection sampling). */
  const webCrypto = typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues ? globalThis.crypto : null;
  function randomInt(n) {
    if (!(Number.isInteger(n) && n > 0)) throw new RangeError('n debe ser entero positivo');
    if (nodeCrypto && nodeCrypto.randomInt) return nodeCrypto.randomInt(n);
    if (webCrypto) {
      const limit = Math.floor(0x100000000 / n) * n, buf = new Uint32Array(1);
      let x;
      do { webCrypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
      return x % n;
    }
    return Math.floor(Math.random() * n);
  }

  /* Fisher–Yates: cada una de las 28! permutaciones es igual de probable. */
  function shuffle(arr, rng = randomInt) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = rng(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /* ---------------- Barajeo verificable ----------------
     El servidor publica la huella (SHA-256) de su semilla secreta ANTES de que los jugadores aporten
     sus semillas. Las fichas salen de HMAC-SHA256(semilla del servidor, semillas de los jugadores):
     nadie, ni el servidor ni un jugador, puede escoger o predecir las manos. Al terminar la mano el
     servidor revela su semilla y cada navegador recalcula el barajeo y comprueba su propia mano. */
  const FAIR_BLOCKS = 8; // 8 bloques HMAC de 32 bytes = 64 números de 32 bits (se usan ~27)
  const fairMessage = (room, handNo, clientMix, block) => `domino-ve|${room}|${handNo}|${clientMix}|${block}`;

  /* Fisher–Yates usando una lista de enteros de 32 bits, sin sesgo (se descartan los que sesgarían). */
  function deckFromWords(words) {
    const a = fullSet();
    let k = 0;
    const next = n => {
      const limit = Math.floor(0x100000000 / n) * n;
      for (;;) {
        if (k >= words.length) throw new Error('No alcanzaron los números para barajar');
        const x = words[k++] >>> 0;
        if (x < limit) return x % n;
      }
    };
    for (let i = a.length - 1; i > 0; i--) {
      const j = next(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /* ---------------- Fichas ---------------- */
  const pips = t => t.a + t.b;
  const isDouble = t => t.a === t.b;
  const teamOf = seat => seat % 2;          // asientos 0 y 2 = pareja 0; 1 y 3 = pareja 1
  const partnerOf = seat => (seat + 2) % 4;
  const nextSeat = seat => (seat + 1) % 4;  // se juega hacia la derecha (antihorario)
  const handPips = h => h.reduce((s, t) => s + pips(t), 0);

  /* Las 28 fichas del doble seis, del doble blanco (0-0) al doble seis (6-6). a >= b. */
  function fullSet() {
    const d = [];
    for (let a = 0; a <= 6; a++) for (let b = 0; b <= a; b++) d.push({ a, b, id: `${a}-${b}` });
    return d;
  }
  const newDeck = (rng = randomInt) => shuffle(fullSet(), rng);

  /* Reparto de las 28 fichas, 7 a cada jugador, sin montón.
     'una'  = una a una, dando vueltas a la mesa empezando por `first`.
     'siete'= cada jugador agarra sus 7 seguidas, empezando por `first`.
     Con una barajeada uniforme ambos repartos son igual de justos. */
  function deal(deck, mode = 'una', first = 0) {
    if (deck.length !== 28) throw new Error('El dominó doble seis tiene 28 fichas');
    const hands = [[], [], [], []];
    for (let i = 0; i < 28; i++) {
      const k = mode === 'siete' ? Math.floor(i / 7) : i % 4;
      hands[(first + k) % 4].push(deck[i]);
    }
    return hands;
  }

  const sortHand = h => h.slice().sort((x, y) => (y.a - x.a) || (y.b - x.b));

  /* ---------------- Sorteo de la salida ----------------
     Cada uno agarra una ficha boca abajo; sale el de más puntos. Entre dos que suman igual gana el
     doble; si aún empatan, solo los empatados sacan otra vez. */
  const lotKey = t => pips(t) * 2 + (isDouble(t) ? 1 : 0);
  function drawLots(rng = randomInt) {
    let contenders = [0, 1, 2, 3];
    const rounds = [];
    for (;;) {
      const deck = newDeck(rng), draw = {};
      contenders.forEach((p, i) => { draw[p] = deck[i]; });
      rounds.push(draw);
      const best = Math.max(...contenders.map(p => lotKey(draw[p])));
      const top = contenders.filter(p => lotKey(draw[p]) === best);
      if (top.length === 1) return { winner: top[0], rounds };
      contenders = top;
    }
  }

  /* ---------------- La línea ---------------- */
  const emptyChain = () => ({ center: null, L: [], R: [] });

  function ends(chain) {
    if (!chain.center) return null;
    return {
      L: chain.L.length ? chain.L[chain.L.length - 1].far : chain.center.l,
      R: chain.R.length ? chain.R[chain.R.length - 1].far : chain.center.r,
    };
  }

  function chainTiles(chain) {
    if (!chain.center) return [];
    return [...chain.L.map(e => e.tile).reverse(), chain.center.tile, ...chain.R.map(e => e.tile)];
  }

  /* Puntas por donde pega una ficha. Si ambas puntas muestran el mismo número el resultado es igual
     por cualquiera, así que se ofrece una sola. */
  function sidesFor(chain, t) {
    const e = ends(chain);
    if (!e) return ['C'];
    const s = [];
    if (t.a === e.L || t.b === e.L) s.push('L');
    if (t.a === e.R || t.b === e.R) s.push('R');
    if (s.length === 2 && e.L === e.R) return [chain.L.length <= chain.R.length ? 'L' : 'R'];
    return s;
  }

  /* Jugadas legales. Si hay alguna, el jugador está obligado a jugar (no se puede pasar con ficha).
     mustSixSix: la salida de la primera mano tiene que ser el doble seis ("la cochina"). */
  function legalMoves(hand, chain, mustSixSix) {
    const out = [];
    for (const t of hand) {
      if (!chain.center) { if (!mustSixSix || t.id === '6-6') out.push({ t, side: 'C' }); continue; }
      for (const side of sidesFor(chain, t)) out.push({ t, side });
    }
    return out;
  }

  function applyPlay(chain, t, side) {
    if (side === 'C') {
      if (chain.center) throw new Error('La salida ya se hizo');
      chain.center = { tile: t, l: t.a, r: t.b };
      return;
    }
    const e = ends(chain);
    if (!e) throw new Error('Falta la salida');
    const v = e[side];
    if (t.a !== v && t.b !== v) throw new Error(`La ficha ${t.id} no pega por esa punta`);
    chain[side].push({ tile: t, near: v, far: t.a === v ? t.b : t.a });
  }

  /* Tranque: nadie puede jugar. Con las 28 fichas repartidas solo ocurre cuando las dos puntas
     muestran el mismo número y las siete fichas de ese número ya están en la mesa. */
  function isBlocked(hands, chain) {
    if (!chain.center) return false;
    return hands.every(h => legalMoves(h, chain, false).length === 0);
  }

  function isCapicua(chain, hand, t) {
    const e = ends(chain);
    return !!e && hand.length === 1 && e.L !== e.R &&
      ((t.a === e.L && t.b === e.R) || (t.a === e.R && t.b === e.L));
  }

  /* ---------------- Conteo ----------------
     Dominó: la pareja del que dominó anota los puntos que les quedan a los DOS RIVALES
             (lo del compañero no cuenta).
     Tranque: cada pareja suma sus puntos; gana la que suma menos y anota los de la otra pareja.
              Si suman igual, nadie anota.
     capicuaBonus (regla de casa, apagada por defecto): puntos extra al dominar con capicúa. */
  function scoreHand(hands, type, seat, opts = {}) {
    const totals = hands.map(handPips);
    const pairTotals = [totals[0] + totals[2], totals[1] + totals[3]];
    let team = null, winner = -1, bonus = 0, pts = 0;
    if (type === 'domino') {
      team = teamOf(seat);
      winner = seat;
      if (opts.capicua && opts.capicuaBonus) bonus = opts.capicuaBonus;
      pts = pairTotals[1 - team] + bonus;
    } else if (pairTotals[0] !== pairTotals[1]) {
      team = pairTotals[0] < pairTotals[1] ? 0 : 1;
      pts = pairTotals[1 - team];
      // el de menos puntos de la pareja ganadora (empate: el primero en jugar después del que trancó)
      const order = [1, 2, 3, 4].map(k => (seat + k) % 4).filter(s => teamOf(s) === team);
      winner = order.reduce((b, s) => (totals[s] < totals[b] ? s : b));
    }
    return { type, team, winner, blocker: type === 'tranque' ? seat : -1, totals, pairTotals, bonus, capicua: !!opts.capicua, pts };
  }

  /* Quién sale en la mano siguiente.
     'turno'  : el de la derecha del que salió la mano anterior, gane quien gane.
     'ganador': el que dominó; en tranque, el de menos puntos de la pareja ganadora;
                tranque empatado: el mismo de antes. */
  function nextMano(prevMano, result, rotacion = 'turno') {
    if (rotacion === 'ganador') return result && result.winner >= 0 ? result.winner : prevMano;
    return nextSeat(prevMano);
  }

  /* ---------------- IA ---------------- */
  function aiChoose(seat, hand, chain, lacks, mustSixSix, rng = randomInt) {
    const moves = legalMoves(hand, chain, mustSixSix), e = ends(chain);
    if (!moves.length) return null;
    const partner = partnerOf(seat), nextOpp = nextSeat(seat), prevOpp = (seat + 3) % 4;
    let best = null, bs = -Infinity;
    for (const m of moves) {
      const t = m.t, rest = hand.filter(x => x !== t);
      let s = rest.length === 0 ? 1000 : 0;
      s += pips(t) * 0.9 + (isDouble(t) ? 7 : 0);
      let nl, nr;
      if (m.side === 'C') { nl = t.a; nr = t.b; }
      else {
        const v = e[m.side], far = t.a === v ? t.b : t.a;
        nl = m.side === 'L' ? far : e.L;
        nr = m.side === 'R' ? far : e.R;
      }
      const has = v => rest.filter(x => x.a === v || x.b === v).length;
      s += rest.filter(x => [nl, nr].includes(x.a) || [nl, nr].includes(x.b)).length * 2.2;
      for (const v of new Set([nl, nr])) {
        if (lacks[nextOpp].has(v)) s += 4;
        if (lacks[prevOpp].has(v)) s += 1.5;
        if (lacks[partner].has(v)) s -= 3;
        s += has(v) * 1.2;
      }
      s += rng(1000) / 1000 * 1.5;
      if (s > bs) { bs = s; best = { t: m.t, side: m.side, nl, nr }; }
    }
    let slam = 0;
    if (hand.length === 1) slam = 1;
    else if (lacks[nextOpp].has(best.nl) && lacks[nextOpp].has(best.nr)) slam = 0.8;
    else if (best.t.id === '6-6') slam = 0.75;
    else if (rng(10) === 0) slam = 0.5 + rng(20) / 100;
    best.slam = slam;
    return best;
  }

  return {
    randomInt, shuffle, fullSet, newDeck, deal, sortHand, drawLots, lotKey,
    FAIR_BLOCKS, fairMessage, deckFromWords,
    pips, isDouble, teamOf, partnerOf, nextSeat, handPips,
    emptyChain, ends, chainTiles, sidesFor, legalMoves, applyPlay, isBlocked, isCapicua,
    scoreHand, nextMano, aiChoose,
  };
});
