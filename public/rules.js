/* Reglas del dominó venezolano compartidas entre el servidor (Node) y el navegador. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Rules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pips = t => t.a + t.b;
  const isDouble = t => t.a === t.b;
  const teamOf = seat => seat % 2;

  function newDeck() {
    const d = [];
    for (let a = 0; a <= 6; a++) for (let b = 0; b <= a; b++) d.push({ a, b, id: `${a}-${b}` });
    for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
    return d;
  }

  const emptyChain = () => ({ center: null, L: [], R: [] });

  function ends(chain) {
    if (!chain.center) return null;
    return {
      L: chain.L.length ? chain.L[chain.L.length - 1].far : chain.center.l,
      R: chain.R.length ? chain.R[chain.R.length - 1].far : chain.center.r,
    };
  }

  function sidesFor(chain, t) {
    const e = ends(chain);
    if (!e) return ['C'];
    const s = [];
    if (t.a === e.L || t.b === e.L) s.push('L');
    if (t.a === e.R || t.b === e.R) s.push('R');
    if (s.length === 2 && e.L === e.R) return [chain.L.length <= chain.R.length ? 'L' : 'R'];
    return s;
  }

  function legalMoves(hand, chain, mustSixSix) {
    const out = [];
    for (const t of hand) {
      if (!chain.center) { if (!mustSixSix || t.id === '6-6') out.push({ t, side: 'C' }); continue; }
      for (const side of sidesFor(chain, t)) out.push({ t, side });
    }
    return out;
  }

  function applyPlay(chain, t, side) {
    if (side === 'C') { chain.center = { tile: t, l: t.a, r: t.b }; return; }
    const v = ends(chain)[side];
    chain[side].push({ tile: t, near: v, far: t.a === v ? t.b : t.a });
  }

  function isCapicua(chain, hand, t) {
    const e = ends(chain);
    return !!e && hand.length === 1 && e.L !== e.R &&
      ((t.a === e.L && t.b === e.R) || (t.a === e.R && t.b === e.L));
  }

  /* IA: elige jugada y si la tira duro. lacks = Set por asiento de números que no lleva. */
  function aiChoose(seat, hand, chain, lacks, mustSixSix) {
    const moves = legalMoves(hand, chain, mustSixSix), e = ends(chain);
    if (!moves.length) return null;
    const partner = (seat + 2) % 4, nextOpp = (seat + 1) % 4, prevOpp = (seat + 3) % 4;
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
      s += Math.random() * 1.5;
      if (s > bs) { bs = s; best = { t: m.t, side: m.side, nl, nr }; }
    }
    let slam = 0;
    if (hand.length === 1) slam = 1;
    else if (lacks[nextOpp].has(best.nl) && lacks[nextOpp].has(best.nr)) slam = 0.8;
    else if (best.t.id === '6-6') slam = 0.75;
    else if (Math.random() < 0.1) slam = 0.5 + Math.random() * 0.2;
    best.slam = slam;
    return best;
  }

  /* Resultado de la mano. type: 'domino' | 'tranque' */
  function scoreHand(hands, type, seat, capicua, capicuaOn) {
    const totals = hands.map(h => h.reduce((s, t) => s + pips(t), 0));
    const all = totals.reduce((a, b) => a + b, 0);
    let team = null, bonus = 0, winner = seat;
    if (type === 'domino') {
      team = teamOf(seat);
      if (capicua && capicuaOn) bonus = 25;
    } else {
      const min = Math.min(...totals);
      const ws = [0, 1, 2, 3].filter(i => totals[i] === min);
      const teams = new Set(ws.map(teamOf));
      if (teams.size === 1) { team = teamOf(ws[0]); winner = ws[0]; } else winner = -1;
    }
    return { type, team, winner, totals, bonus, capicua: !!capicua, pts: team === null ? 0 : all + bonus };
  }

  return { pips, isDouble, teamOf, newDeck, emptyChain, ends, sidesFor, legalMoves, applyPlay, isCapicua, aiChoose, scoreHand };
});
