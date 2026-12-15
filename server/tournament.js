'use strict';
/* Torneo de dominó por parejas: LIGA (todos contra todos) + GRAN FINAL.
   - Fase 1, liga: cada pareja juega contra todas las demás, organizadas en jornadas (cada pareja
     juega una partida por jornada). Cada partida es a 100 tantos y da puntos de tabla:
       gana 3 · gana con zapato (rival en 0) 5 · pierde llegando a 50 o más 1 · pierde 0 · W.O. 3/0.
   - Fase 2: gran final 1º vs 2º (a 200) y tercer lugar 3º vs 4º (a 100).
   Todo el estado vive en un documento JSON que se guarda en el almacenamiento persistente. */
const crypto = require('crypto');
const Rules = require('../public/rules');

const MAX_PAIRS = 12;
const SESSION_DAYS = 30;
const DEFAULT_CFG = {
  leagueTarget: 100, finalTarget: 200, thirdTarget: 100, thirdPlace: true,
  points: { win: 3, zapato: 5, close: 1, closeMin: 50, wo: 3 },
};

const clean = (s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const norm = s => clean(s, 60).toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const now = () => new Date().toISOString();
const uid = () => crypto.randomBytes(6).toString('hex');

class TError extends Error {}
const fail = msg => { throw new TError(msg); };

/* ---------------- clave del administrador ---------------- */
function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pw), salt, 64).toString('hex') };
}
function checkPassword(t, pw) {
  if (!t.admin) return false;
  const h = Buffer.from(hashPassword(pw, t.admin.salt).hash, 'hex');
  const ref = Buffer.from(t.admin.hash, 'hex');
  return h.length === ref.length && crypto.timingSafeEqual(h, ref);
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function newSession(t) {
  const token = crypto.randomBytes(24).toString('hex');
  const nowMs = Date.now();
  t.sessions = (t.sessions || []).filter(s => s.exp > nowMs).slice(-20);
  t.sessions.push({ h: sha(token), exp: nowMs + SESSION_DAYS * 864e5 });
  return token;
}
function isAdmin(t, token) {
  if (!t || !token) return false;
  const h = sha(String(token)), nowMs = Date.now();
  return (t.sessions || []).some(s => s.h === h && s.exp > nowMs);
}

/* ---------------- creación ---------------- */
function create({ name, password }) {
  if (!clean(name, 60)) fail('Ponle nombre al torneo');
  if (String(password || '').length < 6) fail('La clave de administrador debe tener al menos 6 caracteres');
  const t = {
    v: 2, id: uid(), name: clean(name, 60), createdAt: now(), updatedAt: now(),
    status: 'inscripcion',           // inscripcion → liga → final → finalizado
    registrationOpen: true,
    cfg: { ...JSON.parse(JSON.stringify(DEFAULT_CFG)), plan: defaultPlan() },
    admin: hashPassword(password), sessions: [],
    pairs: [], league: null, final: null, third: null, champion: null, log: [],
  };
  addLog(t, `Se creó el torneo "${t.name}"`);
  return t;
}

function addLog(t, text) {
  t.log.push({ at: now(), text });
  if (t.log.length > 300) t.log.splice(0, t.log.length - 300);
  t.updatedAt = now();
}

/* ---------------- inscripciones ---------------- */
function validatePair(t, data, exceptId) {
  const p = { name: clean(data.name, 40), p1: clean(data.p1, 30), p2: clean(data.p2, 30), contact: clean(data.contact, 80) };
  if (!p.name) fail('Escribe el nombre de la pareja');
  if (!p.p1 || !p.p2) fail('Escribe el nombre de los dos jugadores');
  if (norm(p.p1) === norm(p.p2)) fail('Los dos jugadores no pueden ser la misma persona');
  for (const o of t.pairs) {
    if (o.id === exceptId) continue;
    if (norm(o.name) === norm(p.name)) fail(`Ya hay una pareja que se llama "${o.name}"`);
    for (const pl of [p.p1, p.p2]) if ([o.p1, o.p2].some(x => norm(x) === norm(pl))) fail(`${pl} ya está inscrito en la pareja "${o.name}"`);
  }
  return p;
}

function register(t, data, { admin = false } = {}) {
  if (t.league) fail('La liga ya empezó: las inscripciones están cerradas');
  if (!admin && !t.registrationOpen) fail('Las inscripciones están cerradas');
  if (t.pairs.length >= MAX_PAIRS) fail(`El torneo admite hasta ${MAX_PAIRS} parejas`);
  const p = { id: uid(), ...validatePair(t, data), createdAt: now() };
  t.pairs.push(p);
  addLog(t, `Se inscribió la pareja "${p.name}" (${p.p1} y ${p.p2})${admin ? ' [admin]' : ''}`);
  return p;
}

function editPair(t, id, data) {
  const p = t.pairs.find(x => x.id === id) || fail('No existe esa pareja');
  Object.assign(p, validatePair(t, { ...p, ...data }, id));
  addLog(t, `Se editó la pareja "${p.name}"`);
  return p;
}

function removePair(t, id) {
  if (t.league) fail('No se puede borrar una pareja con la liga en marcha (puedes editar sus jugadores)');
  const i = t.pairs.findIndex(x => x.id === id);
  if (i < 0) fail('No existe esa pareja');
  const [p] = t.pairs.splice(i, 1);
  addLog(t, `Se borró la pareja "${p.name}"`);
}

/* ---------------- liga (todos contra todos) ---------------- */
const newMatch = (id, a = null, b = null) => ({ id, a, b, result: null, date: '', place: '', room: null });

/* Método del círculo: n-1 jornadas (n par), cada pareja juega una vez por jornada.
   Si son impares, en cada jornada una pareja descansa. */
function roundRobin(ids) {
  let list = ids.slice();
  if (list.length % 2) list.push(null);
  const n = list.length, rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const games = [];
    let rest = null;
    for (let i = 0; i < n / 2; i++) {
      const a = list[i], b = list[n - 1 - i];
      if (a && b) games.push(r % 2 && i === 0 ? [b, a] : [a, b]); else rest = a || b;
    }
    rounds.push({ games, rest });
    list = [list[0], list[n - 1], ...list.slice(1, n - 1)];
  }
  return rounds;
}

function generateLeague(t, rng = Rules.randomInt) {
  if (t.league) fail('La liga ya está armada');
  const n = t.pairs.length;
  if (n < 3) fail('Hacen falta al menos 3 parejas');
  // sorteo justo del calendario y de un orden de desempate final (por si todo queda igual)
  const order = Rules.shuffle(t.pairs.map(p => p.id), rng);
  const rounds = roundRobin(order);
  t.league = {
    jornadas: rounds.map((r, j) => ({
      n: j + 1, rest: r.rest,
      matches: r.games.map(([a, b], k) => newMatch(`J${j + 1}P${k + 1}`, a, b)),
    })),
    drawOrder: Rules.shuffle(t.pairs.map(p => p.id), rng),
  };
  t.final = newMatch('FINAL');
  t.third = t.cfg.thirdPlace && n >= 4 ? newMatch('P3') : null;
  t.registrationOpen = false;
  rebuild(t);
  const total = t.league.jornadas.reduce((s, j) => s + j.matches.length, 0);
  addLog(t, `Se sorteó el calendario: ${n} parejas, ${t.league.jornadas.length} jornadas, ${total} partidas de liga`);
  // horario automático (si la fecha de inicio ya pasó, arranca el próximo día hábil)
  const plan = { ...defaultPlan(), ...(t.cfg.plan || {}) };
  if (plan.start < todayVE()) plan.start = defaultPlan().start;
  scheduleAll(t, plan);
}

function resetLeague(t) {
  t.league = null; t.final = null; t.third = null; t.champion = null;
  t.status = 'inscripcion';
  addLog(t, 'Se deshizo el calendario (vuelve a inscripciones)');
}

const leagueMatches = t => (t.league ? t.league.jornadas.flatMap(j => j.matches) : []);
function allMatches(t) { return [...leagueMatches(t), ...(t.final ? [t.final] : []), ...(t.third ? [t.third] : [])]; }
function findMatch(t, id) { return allMatches(t).find(m => m.id === id) || fail('No existe esa partida'); }
const winnerOf = m => (m && m.result ? m[m.result.winner] : null);
const pairName = (t, id) => (t.pairs.find(p => p.id === id) || {}).name || '¿?';

function matchTitle(t, id) {
  if (id === 'FINAL') return 'Gran final';
  if (id === 'P3') return 'Tercer lugar';
  const [, j, k] = id.match(/^J(\d+)P(\d+)$/) || [];
  return j ? `Jornada ${j} · Partida ${k}` : id;
}
function targetFor(t, id) {
  if (id === 'FINAL') return t.cfg.finalTarget;
  if (id === 'P3') return t.cfg.thirdTarget;
  return t.cfg.leagueTarget;
}

/* Puntos de tabla que da una partida a cada lado. */
function matchPoints(t, m) {
  const P = t.cfg.points, r = m.result;
  if (!r) return { a: 0, b: 0 };
  const w = r.winner, l = w === 'a' ? 'b' : 'a';
  const out = { a: 0, b: 0 };
  if (r.wo) { out[w] = P.wo; return out; }
  const sw = w === 'a' ? r.scoreA : r.scoreB, sl = w === 'a' ? r.scoreB : r.scoreA;
  out[w] = sl === 0 ? P.zapato : P.win;
  out[l] = sl >= P.closeMin ? P.close : 0;
  void sw;
  return out;
}

/* Tabla de posiciones con desempates:
   puntos → partidas ganadas → zapatos dados → enfrentamiento directo (mini-liga entre empatados)
   → diferencia de tantos → tantos a favor → sorteo. */
function standings(t) {
  const rows = new Map(t.pairs.map(p => [p.id, { id: p.id, name: p.name, pj: 0, pg: 0, pp: 0, zg: 0, zr: 0, wo: 0, tf: 0, tc: 0, dif: 0, pts: 0 }]));
  const games = leagueMatches(t).filter(m => m.result);
  for (const m of games) {
    const pts = matchPoints(t, m), r = m.result;
    for (const side of ['a', 'b']) {
      const row = rows.get(m[side]);
      if (!row) continue;
      const won = r.winner === side;
      row.pj++; row.pts += pts[side];
      if (won) row.pg++; else row.pp++;
      if (r.wo) { if (!won) row.wo++; continue; }
      const mine = side === 'a' ? r.scoreA : r.scoreB, theirs = side === 'a' ? r.scoreB : r.scoreA;
      row.tf += mine; row.tc += theirs;
      if (won && theirs === 0) row.zg++;
      if (!won && mine === 0) row.zr++;
    }
  }
  for (const r of rows.values()) r.dif = r.tf - r.tc;
  const draw = new Map(((t.league && t.league.drawOrder) || []).map((id, i) => [id, i]));
  const list = [...rows.values()];
  const h2h = group => {
    const ids = new Set(group.map(r => r.id)), mini = new Map(group.map(r => [r.id, 0]));
    for (const m of games) if (ids.has(m.a) && ids.has(m.b)) { const p = matchPoints(t, m); mini.set(m.a, mini.get(m.a) + p.a); mini.set(m.b, mini.get(m.b) + p.b); }
    return mini;
  };
  list.sort((x, y) => (y.pts - x.pts) || (y.pg - x.pg) || (y.zg - x.zg));
  // desempate por enfrentamiento directo dentro de cada grupo empatado
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i + 1;
    while (j < list.length && list[j].pts === list[i].pts && list[j].pg === list[i].pg && list[j].zg === list[i].zg) j++;
    const group = list.slice(i, j);
    if (group.length > 1) {
      const mini = h2h(group);
      group.forEach(r => { r.h2h = mini.get(r.id); });
      group.sort((x, y) => (y.h2h - x.h2h) || (y.dif - x.dif) || (y.tf - x.tf) || ((draw.get(x.id) ?? 0) - (draw.get(y.id) ?? 0)));
    }
    out.push(...group);
    i = j;
  }
  out.forEach((r, i) => { r.pos = i + 1; });
  return out;
}

/* Recalcula fases. Cuando se completan todas las partidas de la liga, la final (1º vs 2º) y el
   tercer lugar (3º vs 4º) se arman solos. Si una corrección cambia los clasificados, se anula
   el resultado de la final o del tercer lugar que dependía de ellos. */
function rebuild(t) {
  const reset = (m, a, b) => {
    if (!m || (m.a === a && m.b === b)) return;
    if (m.result) addLog(t, `Se anuló el resultado de ${matchTitle(t, m.id)} porque cambiaron los clasificados`);
    m.a = a; m.b = b; m.result = null; m.room = null;
  };
  if (!t.league) { t.status = 'inscripcion'; t.champion = null; return; }
  const done = leagueMatches(t).every(m => m.result);
  const st = done ? standings(t) : null;
  reset(t.final, st ? st[0].id : null, st ? st[1].id : null);
  if (t.third) reset(t.third, st && st[3] ? st[2].id : null, st && st[3] ? st[3].id : null);
  t.champion = winnerOf(t.final);
  const finished = t.final.result && (!t.third || t.third.result);
  t.status = finished ? 'finalizado' : done ? 'final' : 'liga';
}

/* Resultado: por tantos (gana el que tenga más; zapato si el otro quedó en 0) o W.O. */
function setResult(t, id, { winner, scoreA, scoreB, wo }, by = 'admin') {
  const m = findMatch(t, id);
  if (!m.a || !m.b) fail('Todavía no se sabe quiénes juegan esa partida');
  const res = { at: now(), by };
  if (wo) {
    if (!['a', 'b'].includes(winner)) fail('Indica qué pareja gana por W.O.');
    Object.assign(res, { winner, wo: true });
  } else {
    const a = Number(scoreA), b = Number(scoreB);
    if (![a, b].every(x => Number.isInteger(x) && x >= 0 && x <= 999)) fail('Los tantos deben ser números entre 0 y 999');
    if (a === b) fail('No puede haber empate: una pareja tiene que tener más tantos');
    Object.assign(res, { winner: a > b ? 'a' : 'b', scoreA: a, scoreB: b, zapato: Math.min(a, b) === 0 });
    if (winner && winner !== res.winner) fail('El ganador no coincide con los tantos');
  }
  m.result = res;
  const pts = matchPoints(t, m);
  const W = res.winner, L = W === 'a' ? 'b' : 'a';
  const isLeague = /^J/.test(id);
  addLog(t, `${matchTitle(t, id)}: ganó "${pairName(t, m[W])}"` +
    (res.wo ? ' por W.O.' : ` ${W === 'a' ? res.scoreA : res.scoreB} a ${W === 'a' ? res.scoreB : res.scoreA}${res.zapato ? ' ¡con zapato!' : ''}`) +
    (isLeague ? ` (+${pts[W]} / +${pts[L]})` : '') + (by === 'sala' ? ' (jugada en línea)' : ''));
  const before = t.status;
  rebuild(t);
  if (before === 'liga' && t.status === 'final') {
    const st = standings(t);
    addLog(t, `Terminó la liga. Gran final: "${st[0].name}" vs "${st[1].name}"${t.third ? `. Tercer lugar: "${st[2].name}" vs "${st[3].name}"` : ''}`);
  }
  if (t.status === 'finalizado' && before !== 'finalizado') addLog(t, `¡"${pairName(t, t.champion)}" es campeón del torneo!`);
  return m;
}

/* Marcador con el que arranca una partida que empezó en la mesa física y se termina en línea. */
function setCarry(t, id, { a, b }) {
  const m = findMatch(t, id);
  if (!m.a || !m.b) fail('Todavía no se sabe quiénes juegan esa partida');
  if (m.result) fail('Esa partida ya tiene resultado (reábrela primero)');
  const A = Number(a), B = Number(b), target = targetFor(t, id);
  if (![A, B].every(x => Number.isInteger(x) && x >= 0 && x < target)) fail(`Los tantos deben ser números entre 0 y ${target - 1}`);
  m.carry = A || B ? { a: A, b: B } : null;
  m.room = null; // la próxima sala arranca con este marcador
  addLog(t, m.carry ? `${matchTitle(t, id)}: se jugó en parte en la mesa; va "${pairName(t, m.a)}" ${A} – ${B} "${pairName(t, m.b)}" y continúa en línea` : `${matchTitle(t, id)}: se quitó el marcador presencial`);
  return m;
}

function clearResult(t, id) {
  const m = findMatch(t, id);
  if (!m.result) return m;
  m.result = null;
  addLog(t, `Se reabrió ${matchTitle(t, id)}`);
  rebuild(t);
  return m;
}

function schedule(t, id, { date, place }) {
  const m = findMatch(t, id);
  m.date = clean(date, 40);
  m.place = clean(place, 60);
  addLog(t, `${matchTitle(t, id)}: programada ${m.date || '(sin fecha)'}${m.place ? ` en ${m.place}` : ''}`);
  return m;
}

/* Programar una jornada completa de una vez (las 3 partidas del día). */
function scheduleRound(t, n, { date, place }) {
  const j = t.league && t.league.jornadas.find(x => x.n === +n);
  if (!j) fail('No existe esa jornada');
  for (const m of j.matches) { m.date = clean(date, 40); m.place = clean(place, 60); }
  addLog(t, `Jornada ${j.n}: programada ${clean(date, 40) || '(sin fecha)'}${place ? ` en ${clean(place, 60)}` : ''}`);
}

/* ---------------- calendario automático ----------------
   Jornadas de lunes a viernes dentro del horario laboral (8:00–12:30 y 2:10–5:00), las 3 partidas
   de cada jornada a la vez: una jornada en la mañana y otra en la tarde. La final y el tercer lugar
   van en el siguiente turno libre. Horas en hora de Venezuela. */
const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const pad = n => String(n).padStart(2, '0');
const hm = min => { const h = Math.floor(min / 60), m = min % 60, h12 = ((h + 11) % 12) + 1; return `${h12}:${pad(m)}`; };
const toMin = s => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0); };
const todayVE = () => new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
function nextWeekday(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}
function defaultPlan() {
  const d = new Date(`${todayVE()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return { start: nextWeekday(d.toISOString().slice(0, 10)).toISOString().slice(0, 10), slots: ['10:00', '15:00'], leagueMin: 45, finalMin: 75, place: 'En línea (cada uno desde su PC) o en la mesa' };
}

function scheduleAll(t, plan = {}) {
  if (!t.league) fail('Primero hay que sortear el calendario');
  const p = { ...defaultPlan(), ...(t.cfg.plan || {}), ...plan };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.start)) fail('Fecha de inicio inválida (usa AAAA-MM-DD)');
  const slots = (Array.isArray(p.slots) ? p.slots : String(p.slots).split(',')).map(s => s.trim()).filter(s => /^\d{1,2}:\d{2}$/.test(s)).sort((a, b) => toMin(a) - toMin(b));
  if (!slots.length) fail('Indica al menos una hora (ej: 10:00, 15:00)');
  t.cfg.plan = { ...p, slots };
  const day = nextWeekday(p.start);
  let si = 0;
  const next = dur => {
    if (si >= slots.length) { si = 0; day.setUTCDate(day.getUTCDate() + 1); while ([0, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() + 1); }
    const s = toMin(slots[si++]);
    return `${DAYS[day.getUTCDay()]} ${pad(day.getUTCDate())}/${pad(day.getUTCMonth() + 1)} · ${hm(s)} a ${hm(s + dur)}`;
  };
  for (const j of t.league.jornadas) {
    const label = next(+p.leagueMin || 45);
    for (const m of j.matches) { m.date = label; m.place = clean(p.place, 60); }
  }
  const fl = next(+p.finalMin || 75);
  t.final.date = fl; t.final.place = clean(p.place, 60);
  if (t.third) { t.third.date = fl; t.third.place = clean(p.place, 60); }
  addLog(t, `Se programaron todas las partidas desde el ${DAYS[nextWeekday(p.start).getUTCDay()].toLowerCase()} ${p.start.slice(8, 10)}/${p.start.slice(5, 7)} (horas: ${slots.join(', ')})`);
}

function configure(t, { name, registrationOpen, finalTarget, thirdPlace, plan }) {
  if (plan && typeof plan === 'object') {
    const p = { ...(t.cfg.plan || defaultPlan()) };
    if (/^\d{4}-\d{2}-\d{2}$/.test(plan.start)) p.start = plan.start;
    const slots = (Array.isArray(plan.slots) ? plan.slots : []).map(s => String(s).trim()).filter(s => /^\d{1,2}:\d{2}$/.test(s));
    if (slots.length) p.slots = slots;
    if (plan.leagueMin >= 20 && plan.leagueMin <= 120) p.leagueMin = +plan.leagueMin;
    if (plan.finalMin >= 30 && plan.finalMin <= 180) p.finalMin = +plan.finalMin;
    if (plan.place !== undefined) p.place = clean(plan.place, 60);
    t.cfg.plan = p;
  }
  if (name !== undefined) { if (!clean(name, 60)) fail('El nombre no puede quedar vacío'); t.name = clean(name, 60); }
  if (registrationOpen !== undefined) {
    if (t.league && registrationOpen) fail('La liga ya empezó');
    t.registrationOpen = !!registrationOpen;
    addLog(t, t.registrationOpen ? 'Se abrieron las inscripciones' : 'Se cerraron las inscripciones');
  }
  if (finalTarget !== undefined && [100, 150, 200, 250, 300].includes(+finalTarget)) t.cfg.finalTarget = +finalTarget;
  if (thirdPlace !== undefined) {
    if (t.league) fail('El tercer lugar se decide antes de sortear el calendario');
    t.cfg.thirdPlace = !!thirdPlace;
  }
  t.updatedAt = now();
}

/* Vista pública (sin clave ni sesiones; contactos solo para el admin), con la tabla calculada. */
function view(t, admin) {
  if (!t) return null;
  const { admin: _a, sessions: _s, ...rest } = t;
  const out = JSON.parse(JSON.stringify(rest));
  if (!admin) out.pairs.forEach(p => { delete p.contact; });
  out.isAdmin = !!admin;
  const deco = m => {
    if (!m) return;
    m.title = matchTitle(t, m.id);
    m.target = targetFor(t, m.id);
    if (/^J/.test(m.id) && m.result) m.points = matchPoints(t, findMatch(t, m.id));
  };
  if (out.league) out.league.jornadas.forEach(j => j.matches.forEach(deco));
  deco(out.final); deco(out.third);
  out.standings = t.league ? standings(t) : [];
  out.leagueDone = !!t.league && leagueMatches(t).every(m => m.result);
  return out;
}

module.exports = {
  TError, MAX_PAIRS, DEFAULT_CFG, create, checkPassword, newSession, isAdmin, hashPassword,
  register, editPair, removePair, generateLeague, resetLeague, rebuild, setResult, clearResult, setCarry,
  schedule, scheduleRound, scheduleAll, defaultPlan, configure, view, standings, matchPoints, roundRobin,
  findMatch, matchTitle, targetFor, pairName, allMatches, leagueMatches, winnerOf,
};
