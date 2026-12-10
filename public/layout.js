/* Disposición de la línea de fichas en la mesa (serpentina). Compartido entre navegador y pruebas.
   Unidades: u = ancho de una ficha (una ficha mide 1u x 2u). El centro de la salida es (0,0).
   El brazo izquierdo crece hacia la izquierda y dobla hacia arriba; el derecho, hacia la derecha y abajo.
   Reglas para que nunca se monten:
   - Cada fila está a 2u de la anterior; al doblar, la ficha de la esquina va de pie.
   - Los dobles van atravesados en la fila de la salida (menos justo antes de una curva). En las
     filas que regresan van acostados en línea, para no quedar pegados a la fila vecina. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Layout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ROW = 2;

  function placeOn(cur, dbl, xmax) {
    const { x, y, dx, vd, n } = cur;
    if (Math.abs(x + dx * 2) > xmax) {
      // esquina: ficha de pie pegada a la punta, la fila siguiente sale de su otro extremo
      return {
        pl: { x: x + dx * 0.5, y: y + vd * 0.5, w: 1, h: 2, r: vd > 0 ? 0 : 180 },
        next: { x: x + dx, y: y + vd * ROW, dx: -dx, vd, n: 0 },
      };
    }
    // atravesado solo en la fila de la salida y lejos de la curva; en las filas que regresan, el doble
    // atravesado quedaría pegado a otro de la fila vecina, así que va acostado en línea
    const crossed = dbl && y === 0 && n > 0 && Math.abs(x + dx * 3) <= xmax;
    if (crossed) return { pl: { x: x + dx * 0.5, y, w: 1, h: 2, r: 0 }, next: { x: x + dx, y, dx, vd, n: n + 1 } };
    return { pl: { x: x + dx, y, w: 2, h: 1, r: dx > 0 ? -90 : 90 }, next: { x: x + dx * 2, y, dx, vd, n: n + 1 } };
  }

  /* chain: { center: {tile,l,r}, L: [{tile,near,far}], R: [...] }  isDouble: fn(tile) */
  function compute(chain, xmax, isDouble) {
    const items = [];
    if (!chain || !chain.center) return { items, cur: null };
    const ct = chain.center.tile, d = isDouble(ct), half = d ? 0.5 : 1;
    items.push({ id: ct.id, x: 0, y: 0, w: d ? 1 : 2, h: d ? 2 : 1, r: d ? 0 : -90, top: chain.center.l, bot: chain.center.r });
    const cur = { L: { x: -half, y: 0, dx: -1, vd: -1, n: 99 }, R: { x: half, y: 0, dx: 1, vd: 1, n: 99 } };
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
  const xmaxFor = (w, h) => Math.max(4, Math.min(9, Math.floor(w / Math.max(1, h) * 6.5)));

  return { ROW, placeOn, compute, xmaxFor };
});
