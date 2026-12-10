/* Disposición de la línea de fichas en la mesa (serpentina). Compartido entre navegador y pruebas.
   Unidades: u = ancho de una ficha (una ficha mide 1u x 2u). El centro de la salida es (0,0).
   El brazo izquierdo crece hacia la izquierda y dobla hacia arriba; el derecho, hacia la derecha y abajo.

   Cómo se colocan, como en una mesa de verdad:
   - En las filas, las fichas van acostadas y los DOBLES SIEMPRE ATRAVESADOS Y CENTRADOS: las fichas
     de al lado se pegan justo en la mitad del doble.
   - Al llegar al borde la línea da vuelta en "U": dos fichas de pie, una tras otra, y la fila
     siguiente regresa pegada al lado de la segunda. Si en la curva cae un doble, va acostado
     (atravesado a la columna) y centrado entre las dos fichas de pie.
   - Las filas quedan a 3u (o 4u si hubo un doble en la curva), así un doble atravesado nunca toca
     a la fila de al lado: siempre queda al menos media ficha de aire. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Layout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ROW = 3;

  /* cur (fila):  { mode:'h', x, y, dx, vd }        x = borde abierto, y = línea de la fila
     cur (curva): { mode:'v', x, y, dx, vd, ey, k }  ey = borde abierto de la columna, k = fichas de pie puestas
     Regla del doble: SIEMPRE atravesado y CENTRADO, con las fichas vecinas pegadas a la mitad de su lado. */
  function placeOn(cur, dbl, xmax) {
    const { x, y, dx, vd } = cur;
    const vr = vd > 0 ? 0 : 180; // ficha de pie: la punta que pega queda hacia la fila
    if (cur.mode === 'v') {
      const cx = x + dx * 0.5;
      if (dbl) {
        // doble en la curva: acostado (atravesado a la columna), centrado en ella
        return { pl: { x: cx, y: cur.ey + vd * 0.5, w: 2, h: 1, r: 90, kind: 'cross' }, next: { ...cur, ey: cur.ey + vd } };
      }
      const far = cur.ey + vd * 2;
      const pl = { x: cx, y: cur.ey + vd, w: 1, h: 2, r: vr, kind: 'turn' };
      // con la segunda ficha de pie se cierra la "U": la fila nueva sale del lado de su mitad lejana
      if (cur.k >= 1) return { pl, next: { mode: 'h', x, y: far - vd * 0.5, dx: -dx, vd } };
      return { pl, next: { ...cur, ey: far, k: cur.k + 1 } };
    }
    // doble en la fila: de pie, cruzando la línea, centrado (cabe aunque esté pegado al borde)
    if (dbl) return { pl: { x: x + dx * 0.5, y, w: 1, h: 2, r: 0, kind: 'cross' }, next: { mode: 'h', x: x + dx, y, dx, vd } };
    if (Math.abs(x + dx * 2) > xmax) {
      // primera ficha de pie de la curva, pegada a la punta de la fila (si la punta es un doble,
      // su mitad que pega queda justo en el centro del doble)
      return {
        pl: { x: x + dx * 0.5, y: y + vd * 0.5, w: 1, h: 2, r: vr, kind: 'turn' },
        next: { mode: 'v', x, y, dx, vd, ey: y + vd * 1.5, k: 1 },
      };
    }
    return { pl: { x: x + dx, y, w: 2, h: 1, r: dx > 0 ? -90 : 90, kind: 'line' }, next: { mode: 'h', x: x + dx * 2, y, dx, vd } };
  }

  /* chain: { center: {tile,l,r}, L: [{tile,near,far}], R: [...] }  isDouble: fn(tile) */
  function compute(chain, xmax, isDouble) {
    const items = [];
    if (!chain || !chain.center) return { items, cur: null };
    const ct = chain.center.tile, d = isDouble(ct), half = d ? 0.5 : 1;
    items.push({ id: ct.id, x: 0, y: 0, w: d ? 1 : 2, h: d ? 2 : 1, r: d ? 0 : -90, kind: d ? 'cross' : 'line', top: chain.center.l, bot: chain.center.r });
    const cur = { L: { mode: 'h', x: -half, y: 0, dx: -1, vd: -1 }, R: { mode: 'h', x: half, y: 0, dx: 1, vd: 1 } };
    for (const side of ['L', 'R']) {
      for (const e of chain[side]) {
        const { pl, next } = placeOn(cur[side], isDouble(e.tile), xmax);
        cur[side] = next;
        items.push({ id: e.tile.id, side, ...pl, top: e.near, bot: e.far });
      }
    }
    return { items, cur };
  }

  /* Ancho de la serpentina según la forma de la mesa (más angosta en el celular en vertical). */
  const xmaxFor = (w, h) => Math.max(4, Math.min(10, Math.floor(w / Math.max(1, h) * 5)));

  return { ROW, placeOn, compute, xmaxFor };
});
