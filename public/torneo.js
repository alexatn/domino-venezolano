'use strict';
/* Página del torneo: inscripción, tabla, calendario, gran final y panel de administración. */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { inscripcion: 'Inscripciones', liga: 'Liga en juego', final: 'Gran final', finalizado: 'Finalizado' };

let T = null;          // torneo (vista pública o de admin)
let storage = '';
let tab = location.hash.slice(1) || 'inscripcion';
let token = localStorage.getItem('torneo-token') || '';
let editing = null;    // partida o pareja que se está editando (no refrescar encima)

/* ---------------- API ---------------- */
async function api(path, body) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
  if (!data.ok) throw new Error(data.error || 'Error');
  if (data.token) { token = data.token; localStorage.setItem('torneo-token', token); }
  if ('torneo' in data) { T = data.torneo; storage = data.storage; }
  keepSnap(data.snap);
  return data;
}

/* Copia firmada del torneo guardada en este navegador. Si el servidor se reinicia y pierde datos,
   la devolvemos y se recupera todo (calendario, resultados y la clave del admin). */
const SNAP_KEYS = { true: 'torneo-snap-admin', false: 'torneo-snap' };
const readSnap = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
function keepSnap(s) {
  if (!s) return;
  const k = SNAP_KEYS[!!s.admin], old = readSnap(k);
  if (!old || s.rev >= old.rev) { try { localStorage.setItem(k, JSON.stringify(s)); } catch { /* sin espacio */ } }
}
async function tryRecover() {
  for (const k of [SNAP_KEYS.true, SNAP_KEYS.false]) {
    const s = readSnap(k);
    const cur = (T && T.rev) || 0;
    if (!s || s.rev < cur || (s.rev === cur && !(s.admin && T && !T.isAdmin))) continue;
    try {
      const r = await api('/api/torneo/recuperar', { snap: s });
      if (r.recovered) flash('El servidor se había reiniciado: se recuperó el torneo con la copia guardada en este navegador.');
    } catch { /* copia de otro servidor o inválida */ }
  }
}

/* ¿Se juega ahora? (según la fecha "Viernes 11/12 · 10:00 a 10:45", hora de la oficina) */
function liveState(m) {
  const x = /(\d{1,2})\/(\d{1,2}) · (\d{1,2}):(\d{2}) a (\d{1,2}):(\d{2})/.exec(m.date || '');
  if (!x || m.result) return '';
  const h = v => (+v < 7 ? +v + 12 : +v); // 1:00–6:59 son de la tarde
  const now = new Date(), y = now.getFullYear();
  const start = new Date(y, +x[2] - 1, +x[1], h(x[3]), +x[4]), end = new Date(y, +x[2] - 1, +x[1], h(x[5]), +x[6]);
  if (now >= new Date(start - 15 * 60e3) && now <= new Date(+end + 45 * 60e3)) return 'now';
  if (now.toDateString() === start.toDateString() && now < start) return 'today';
  if (now > end) return 'late'; // no se jugó en su hora: sigue pendiente, se juega cuando puedan
  return '';
}

function flash(text, ok = true) {
  const m = $('#msg');
  m.hidden = false;
  m.className = 't-msg ' + (ok ? 'ok' : 'err');
  m.textContent = text;
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { m.hidden = true; }, ok ? 3500 : 6000);
  m.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function act(path, body, okText) {
  try { await api(path, body); if (okText) flash(okText); editing = null; render(); return true; }
  catch (e) { flash(e.message, false); return false; }
}

async function refresh() {
  try { await api('/api/torneo'); await tryRecover(); } catch (e) { flash(e.message, false); }
  render();
}

/* ---------------- utilidades de vista ---------------- */
const pair = id => (T && T.pairs.find(p => p.id === id)) || null;
const pName = id => (pair(id) ? pair(id).name : 'Por definir');
const pPlayers = id => (pair(id) ? `${pair(id).p1} y ${pair(id).p2}` : '');
const admin = () => T && T.isAdmin;
const fdate = iso => { try { return new Date(iso).toLocaleString('es-VE', { dateStyle: 'short', timeStyle: 'short' }); } catch { return iso; } };

function header() {
  $('#tName').textContent = T ? T.name : 'Torneo de dominó';
  const st = $('#tStatus');
  st.textContent = T ? STATUS[T.status] : '';
  st.className = 't-status ' + (T ? T.status : '');
  $('#tStorage').textContent = storage === 'postgres' ? 'Datos guardados en la base de datos' : storage === 'archivo' ? 'Datos guardados en archivo' : '';
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}

function render() {
  header();
  const v = $('#view');
  if (!T) { v.innerHTML = createView(); bindCreate(); return; }
  const views = { inscripcion: inscripcionView, tabla: tablaView, calendario: calendarioView, final: finalView, admin: adminView };
  v.innerHTML = (views[tab] || inscripcionView)();
  bind();
}

/* ---------------- crear torneo ---------------- */
function createView() {
  return `<div class="panel">
    <h2>Crear el torneo</h2>
    <p>Todavía no hay torneo. Quien lo crea queda como <b>administrador</b> con la clave que ponga aquí (guárdala bien: con ella se cargan los resultados).</p>
    <form class="tform" id="fCreate">
      <label class="full">Nombre del torneo<input name="name" maxlength="60" placeholder="Ej: Copa Dominó HKA 2026" required></label>
      <label>Clave de administrador<input name="password" type="password" minlength="6" required></label>
      <label>Repite la clave<input name="password2" type="password" minlength="6" required></label>
      <div class="actions2"><button class="btn primary">Crear torneo</button></div>
    </form>
  </div>`;
}
function bindCreate() {
  $('#fCreate').addEventListener('submit', async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (f.password !== f.password2) return flash('Las claves no coinciden', false);
    if (await act('/api/torneo/crear', { name: f.name, password: f.password }, '¡Torneo creado! Ya eres el administrador.')) setTab('inscripcion');
  });
}

/* ---------------- inscripción ---------------- */
function rulesBox() {
  const P = T.cfg.points;
  return `<div class="panel">
    <h2>Cómo se juega</h2>
    <div class="grid2">
      <div><h3>Fase 1 · Liga</h3>
        <p>Todos contra todos: cada pareja juega contra todas las demás, una partida por jornada. Cada partida es <b>a ${T.cfg.leagueTarget} tantos</b>.</p>
        <div class="legend"><span>Gana: <b>${P.win}</b> pts</span><span>Gana con zapato: <b>${P.zapato}</b> pts</span><span>Pierde con ${P.closeMin}+ tantos: <b>${P.close}</b> pt</span><span>Pierde: <b>0</b></span><span>W.O.: <b>${P.wo}</b> / 0</span></div>
        <p class="muted2">Desempate: puntos → partidas ganadas → zapatos → enfrentamiento directo → diferencia de tantos → tantos a favor → sorteo.</p>
      </div>
      <div><h3>Fase 2 · Gran final</h3>
        <p><b>1º vs 2º</b> de la tabla, a <b>${T.cfg.finalTarget} tantos</b>.</p>
        ${T.third ? `<p><b>3º vs 4º</b> por el tercer lugar, a ${T.cfg.thirdTarget} tantos.</p>` : ''}
        <p class="muted2">Las partidas se pueden jugar en la mesa física o en línea desde aquí; el resultado queda guardado.</p>
      </div>
    </div>
  </div>`;
}

function inscripcionView() {
  const open = T.registrationOpen && !T.league;
  return `<div class="panel">
      <h2>Inscripción por pareja</h2>
      ${open ? `<form class="tform" id="fReg" autocomplete="off">
        <label class="full">Nombre de la pareja<input name="name" maxlength="40" placeholder="Ej: Los Cochinos" required></label>
        <label>Jugador 1<input name="p1" maxlength="30" placeholder="Nombre y apellido" required></label>
        <label>Jugador 2<input name="p2" maxlength="30" placeholder="Nombre y apellido" required></label>
        <label class="full">Contacto (opcional: correo, teléfono o extensión; solo lo ve el organizador)<input name="contact" maxlength="80"></label>
        <div class="actions2"><button class="btn primary">Inscribir pareja</button><span class="muted2">Usen el mismo nombre al entrar a jugar en línea, así el juego los sienta del lado de su pareja.</span></div>
      </form>` : `<p class="warn">${T.league ? 'La liga ya empezó: las inscripciones están cerradas.' : 'Las inscripciones están cerradas por ahora.'}</p>`}
      <h3>Parejas inscritas (${T.pairs.length})</h3>
      ${T.pairs.length ? `<div class="pairs">${T.pairs.map(p => `<div class="pcard"><b>${esc(p.name)}</b><small>${esc(p.p1)} y ${esc(p.p2)}</small></div>`).join('')}</div>` : '<p class="muted2">Todavía no hay parejas. ¡Sé la primera!</p>'}
    </div>${rulesBox()}`;
}

/* ---------------- tabla ---------------- */
function tablaView() {
  if (!T.league) return `<div class="panel"><h2>Tabla de posiciones</h2><p>La tabla aparece cuando el organizador sortee el calendario.</p></div>${rulesBox()}`;
  const rows = T.standings.map(r => `<tr class="${r.pos <= 2 ? 'q1' : r.pos <= 4 && T.third ? 'q2' : ''}">
    <td><b>${r.pos}</b></td>
    <td class="pn"><b>${esc(r.name)}</b><small>${esc(pPlayers(r.id))}</small></td>
    <td>${r.pj}</td><td>${r.pg}</td><td>${r.pp}</td><td>${r.zg}</td><td>${r.tf}</td><td>${r.tc}</td><td>${r.dif > 0 ? '+' : ''}${r.dif}</td>
    <td class="pts">${r.pts}</td></tr>`).join('');
  const played = T.league.jornadas.flatMap(j => j.matches).filter(m => m.result).length;
  const total = T.league.jornadas.flatMap(j => j.matches).length;
  return `<div class="panel">
    <h2>Tabla de posiciones</h2>
    <p class="muted2">${played} de ${total} partidas jugadas. ${T.leagueDone ? 'La liga terminó.' : 'Los 2 primeros van a la gran final' + (T.third ? '; 3º y 4º juegan por el tercer lugar.' : '.')}</p>
    <div class="scroll-x"><table class="stand">
      <thead><tr><th>#</th><th style="text-align:left">Pareja</th><th title="Partidas jugadas">PJ</th><th title="Ganadas">PG</th><th title="Perdidas">PP</th><th title="Zapatos dados">Zap</th><th title="Tantos a favor">TF</th><th title="Tantos en contra">TC</th><th title="Diferencia">Dif</th><th>Pts</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="legend"><span style="box-shadow:inset 4px 0 0 #f0a400">1º y 2º: gran final</span>${T.third ? '<span style="box-shadow:inset 4px 0 0 #3d8bff">3º y 4º: tercer lugar</span>' : ''}</div>
  </div>${rulesBox()}`;
}

/* ---------------- partidas ---------------- */
function matchCard(m) {
  const r = m.result, ready = m.a && m.b;
  const side = (s, cls) => {
    const won = r && r.winner === s;
    const pts = m.points ? m.points[s] : null;
    return `<div class="side ${cls} ${won ? 'win' : ''}"><b>${esc(pName(m[s]))}</b><small>${esc(pPlayers(m[s]))}</small>${pts != null ? `<span class="pts-earned">+${pts} pts</span>` : ''}</div>`;
  };
  const score = r ? (r.wo ? `W.O.<small>gana ${esc(pName(m[r.winner]))}</small>` : `${r.scoreA} - ${r.scoreB}<small>a ${m.target}</small>`)
    : m.carry ? `${m.carry.a} - ${m.carry.b}<small>va así (mesa) · a ${m.target}</small>` : `vs<small>a ${m.target} tantos</small>`;
  const badges = [r && r.zapato ? '<span class="badge-z">¡ZAPATO!</span>' : '', r && r.wo ? '<span class="badge-wo">W.O.</span>' : '', r && r.by === 'sala' ? '<span class="badge-live">jugada en línea</span>' : ''].join('');
  const live = liveState(m);
  const when = (live === 'now' ? '<span class="badge-now">🟢 ¡Se juega ahora!</span> ' : live === 'today' ? '<span class="badge-today">Hoy</span> '
    : live === 'late' ? '<span class="badge-late">⏳ Pendiente: jugarla cuando puedan</span> ' : '') +
    (m.date || m.place ? `📅 ${esc(m.date || 'sin fecha')}${m.place ? ` · 📍 ${esc(m.place)}` : ''}` : '<span class="muted2">Sin programar</span>');
  const btns = [];
  if (ready && !r) btns.push(`<button class="btn xs ${live === 'now' || live === 'late' ? 'primary' : 'ok'}" data-play="${m.id}">${live === 'now' || live === 'late' ? 'Entrar a la sala' : 'Jugar en línea'}</button>`);
  if (admin() && ready) btns.push(`<button class="btn xs lt" data-edit="${m.id}">${r ? 'Corregir' : 'Cargar resultado'}</button>`);
  if (admin() && ready && !r) btns.push(`<button class="btn xs lt" data-carry="${m.id}">${m.carry ? 'Cambiar marcador de la mesa' : 'Empezó en la mesa'}</button>`);
  if (admin()) btns.push(`<button class="btn xs lt" data-sched="${m.id}">Programar</button>`);
  if (admin() && r) btns.push(`<button class="btn xs lt" data-reopen="${m.id}">Reabrir</button>`);
  let form = '';
  if (editing === `r:${m.id}`) {
    form = `<form class="mini-form" data-result="${m.id}">
      <span>Tantos</span><input name="scoreA" type="number" min="0" max="999" placeholder="${esc(pName(m.a))}" value="${r && !r.wo ? r.scoreA : ''}">
      <span>-</span><input name="scoreB" type="number" min="0" max="999" placeholder="${esc(pName(m.b))}" value="${r && !r.wo ? r.scoreB : ''}">
      <button class="btn xs primary">Guardar</button>
      <button type="button" class="btn xs lt" data-wo="a">W.O. gana ${esc(pName(m.a))}</button>
      <button type="button" class="btn xs lt" data-wo="b">W.O. gana ${esc(pName(m.b))}</button>
      <button type="button" class="btn xs lt" data-cancel>Cancelar</button></form>`;
  } else if (editing === `c:${m.id}`) {
    form = `<form class="mini-form" data-carryform="${m.id}">
      <span>Va en la mesa:</span><input name="a" type="number" min="0" max="${m.target - 1}" placeholder="${esc(pName(m.a))}" value="${m.carry ? m.carry.a : ''}">
      <span>-</span><input name="b" type="number" min="0" max="${m.target - 1}" placeholder="${esc(pName(m.b))}" value="${m.carry ? m.carry.b : ''}">
      <button class="btn xs primary">Guardar y continuar en línea</button><button type="button" class="btn xs lt" data-cancel>Cancelar</button>
      <span class="muted2">Al entrar a la sala, la partida arranca con este marcador.</span></form>`;
  } else if (editing === `s:${m.id}`) {
    form = `<form class="mini-form" data-schedform="${m.id}">
      <input class="wide" name="date" maxlength="40" placeholder="Fecha y hora (ej: martes 15/12 12:30)" value="${esc(m.date)}">
      <input class="wide" name="place" maxlength="60" placeholder="Lugar (ej: comedor)" value="${esc(m.place)}">
      <button class="btn xs primary">Guardar</button><button type="button" class="btn xs lt" data-cancel>Cancelar</button></form>`;
  }
  return `<div class="match">${side('a', '')}<div class="score">${score}</div>${side('b', 'r')}
    <div class="meta">${when} ${badges} <span style="flex:1"></span>${btns.join('')}</div>${form}</div>`;
}

function calendarioView() {
  if (!T.league) return `<div class="panel"><h2>Calendario</h2><p>El calendario se arma cuando el organizador cierre las inscripciones y haga el sorteo.</p></div>`;
  return `<div class="panel"><h2>Calendario de la liga</h2>
    <p class="muted2">Cada pareja juega una partida por jornada. La hora es la prevista pero no obligatoria: si una partida no se juega a su hora, queda <b>pendiente</b> (nunca se gana por default) y se juega cuando las parejas puedan. Entren con "Jugar en línea": los 4 caen en la misma sala y el resultado se guarda solo al terminar.</p>
    ${T.league.jornadas.map(j => {
      const done = j.matches.every(m => m.result);
      return `<div class="jornada"><div class="jh"><b>Jornada ${j.n}</b>${done ? '<span class="badge-live">completa</span>' : ''}
        ${j.rest ? `<span class="muted2">Descansa: ${esc(pName(j.rest))}</span>` : ''}
        ${admin() ? `<span style="flex:1"></span><button class="btn xs lt" data-schedround="${j.n}">Programar jornada</button>` : ''}</div>
        ${editing === `j:${j.n}` ? `<form class="mini-form" data-roundform="${j.n}"><input class="wide" name="date" maxlength="40" placeholder="Fecha y hora de la jornada"><input class="wide" name="place" maxlength="60" placeholder="Lugar"><button class="btn xs primary">Guardar</button><button type="button" class="btn xs lt" data-cancel>Cancelar</button></form>` : ''}
        ${j.matches.map(matchCard).join('')}</div>`;
    }).join('')}</div>`;
}

function finalView() {
  if (!T.league) return `<div class="panel"><h2>Gran final</h2><p>Primero se juega la liga.</p></div>`;
  const champ = T.champion ? `<div class="champion">🏆 ¡${esc(pName(T.champion))} campeón! 🏆</div><p style="text-align:center">${esc(pPlayers(T.champion))}</p>` : '';
  const card = (m, title) => {
    const fp = s => `<div class="fp ${m.result && m.result.winner === s ? 'win' : ''}"><b>${esc(pName(m[s]))}</b><small>${esc(pPlayers(m[s]))}</small></div>`;
    return `<div class="panel final-card"><h2>${title}</h2>
      ${m.a ? `<div class="vs">${fp('a')}<div class="vsx">VS</div>${fp('b')}</div>` : `<p>Se define al terminar la liga (${T.standings.length ? `hoy irían ${esc(T.standings[title === 'Gran final' ? 0 : 2]?.name || '')} y ${esc(T.standings[title === 'Gran final' ? 1 : 3]?.name || '')}` : ''}).</p>`}
      ${matchCard(m)}</div>`;
  };
  return champ + card(T.final, 'Gran final') + (T.third ? card(T.third, 'Tercer lugar') : '');
}

/* ---------------- admin ---------------- */
function adminView() {
  if (!admin()) {
    return `<div class="panel"><h2>Administración</h2>
      <form class="tform" id="fLogin"><label class="full">Clave de administrador<input name="password" type="password" required></label>
      <div class="actions2"><button class="btn primary">Entrar</button></div></form></div>`;
  }
  const n = T.pairs.length;
  return `<div class="panel"><h2>Administración</h2>
    ${storage !== 'postgres' ? '<p class="warn">⚠ Los datos se están guardando en archivo. En el servidor en línea deben guardarse en la base de datos; descarga respaldos seguido.</p>' : '<p class="muted2">✔ Todo se guarda en la base de datos al instante (y una copia por día).</p>'}
    <div class="grid2">
      <div>
        <h3>Torneo</h3>
        <form class="mini-form" id="fName"><input class="wide" name="name" value="${esc(T.name)}" maxlength="60"><button class="btn xs primary">Renombrar</button></form>
        ${!T.league ? `<p><button class="btn xs ${T.registrationOpen ? 'danger' : 'ok'}" id="bReg">${T.registrationOpen ? 'Cerrar inscripciones' : 'Abrir inscripciones'}</button></p>` : ''}
        <form class="mini-form" id="fFinal"><span>Gran final a</span><select name="finalTarget">${[100, 150, 200, 250, 300].map(x => `<option ${x === T.cfg.finalTarget ? 'selected' : ''}>${x}</option>`).join('')}</select><span>tantos</span><button class="btn xs primary">Guardar</button></form>
      </div>
      <div>
        <h3>Calendario</h3>
        ${!T.league ? `<p>${n} parejas inscritas → ${n >= 3 ? `${n % 2 ? n : n - 1} jornadas, ${n * (n - 1) / 2} partidas.` : 'hacen falta al menos 3.'}</p>
          <button class="btn primary" id="bLeague" ${n < 3 ? 'disabled' : ''}>Sortear calendario y empezar la liga</button>`
          : `<p>Liga sorteada. Si hay que empezar de nuevo (se pierden los resultados):</p><button class="btn xs danger" id="bUndo">Deshacer calendario</button>`}
      </div>
    </div>
    <h3>Horario de todas las partidas</h3>
    <p class="muted2">De lunes a viernes, dentro del horario de trabajo (8:00–12:30 y 2:10–5:00). Las 3 partidas de cada jornada se juegan a la vez; una jornada por cada hora indicada. ${T.league ? 'Al guardar se reprograman todas las partidas.' : 'Se aplica solo al sortear el calendario.'}</p>
    <form class="mini-form" id="fPlan">
      <span>Desde</span><input class="wide" name="start" type="date" value="${esc((T.cfg.plan || {}).start || '')}">
      <span>Horas (24 h)</span><input class="wide" name="slots" value="${esc(((T.cfg.plan || {}).slots || ['10:00', '15:00']).join(', '))}" placeholder="10:00, 15:00">
      <span>Duración liga</span><input name="leagueMin" type="number" min="20" max="120" value="${(T.cfg.plan || {}).leagueMin || 45}"><span>min</span>
      <span>Final</span><input name="finalMin" type="number" min="30" max="180" value="${(T.cfg.plan || {}).finalMin || 75}"><span>min</span>
      <input class="wide" name="place" maxlength="60" placeholder="Lugar" value="${esc((T.cfg.plan || {}).place || '')}">
      <button class="btn xs primary">${T.league ? 'Reprogramar todo' : 'Guardar horario'}</button>
    </form>
    <h3>Parejas (${n})</h3>
    ${!T.league ? `<form class="tform" id="fAdd" autocomplete="off">
      <label>Nombre de la pareja<input name="name" maxlength="40" required></label><label>Contacto<input name="contact" maxlength="80"></label>
      <label>Jugador 1<input name="p1" maxlength="30" required></label><label>Jugador 2<input name="p2" maxlength="30" required></label>
      <div class="actions2"><button class="btn xs primary">Agregar pareja</button></div></form>` : ''}
    <div class="pairs">${T.pairs.map(p => editing === `p:${p.id}` ? `<form class="pcard tform" data-pairform="${p.id}" style="grid-template-columns:1fr">
        <label>Pareja<input name="name" value="${esc(p.name)}" maxlength="40"></label><label>Jugador 1<input name="p1" value="${esc(p.p1)}" maxlength="30"></label>
        <label>Jugador 2<input name="p2" value="${esc(p.p2)}" maxlength="30"></label><label>Contacto<input name="contact" value="${esc(p.contact || '')}" maxlength="80"></label>
        <div class="actions2"><button class="btn xs primary">Guardar</button><button type="button" class="btn xs lt" data-cancel>Cancelar</button></div></form>`
      : `<div class="pcard"><b>${esc(p.name)}</b><small>${esc(p.p1)} y ${esc(p.p2)}</small>${p.contact ? `<br><small>📇 ${esc(p.contact)}</small>` : ''}
        <div class="pc-actions"><button class="btn xs lt" data-editpair="${p.id}">Editar</button>${!T.league ? `<button class="btn xs danger" data-delpair="${p.id}">Borrar</button>` : ''}</div></div>`).join('')}</div>
    <h3>Respaldo</h3>
    <p><button class="btn xs lt" id="bBackup">Descargar respaldo (.json)</button>
      <label class="btn xs lt" style="cursor:pointer">Restaurar respaldo<input type="file" id="iRestore" accept="application/json" hidden></label></p>
    <h3>Cambiar clave</h3>
    <form class="mini-form" id="fPass"><input class="wide" name="password" type="password" minlength="6" placeholder="Nueva clave (mín. 6)"><button class="btn xs primary">Cambiar</button></form>
    <h3>Registro de actividad</h3>
    <div class="log">${T.log.slice().reverse().map(l => `<div><time>${esc(fdate(l.at))}</time>${esc(l.text)}</div>`).join('')}</div>
    <p style="margin-top:12px"><button class="btn xs lt" id="bLogout">Salir del modo administrador</button></p>
  </div>`;
}

/* ---------------- eventos ---------------- */
function on(sel, ev, fn) { const el = $(sel); if (el) el.addEventListener(ev, fn); }
const formData = f => Object.fromEntries(new FormData(f));

function bind() {
  on('#fReg', 'submit', async e => {
    e.preventDefault();
    const f = formData(e.target);
    if (await act('/api/torneo/inscribir', f, `¡Listo! La pareja "${f.name}" quedó inscrita.`)) e.target.reset?.();
  });
  on('#fLogin', 'submit', e => { e.preventDefault(); act('/api/torneo/entrar', formData(e.target), 'Entraste como administrador'); });
  on('#fName', 'submit', e => { e.preventDefault(); act('/api/torneo/admin/config', formData(e.target), 'Nombre actualizado'); });
  on('#fFinal', 'submit', e => { e.preventDefault(); act('/api/torneo/admin/config', { finalTarget: +formData(e.target).finalTarget }, 'Meta de la final actualizada'); });
  on('#bReg', 'click', () => act('/api/torneo/admin/config', { registrationOpen: !T.registrationOpen }, T.registrationOpen ? 'Inscripciones cerradas' : 'Inscripciones abiertas'));
  on('#bLeague', 'click', async () => {
    if (!confirm(`¿Sortear el calendario con ${T.pairs.length} parejas? Se cierran las inscripciones.`)) return;
    if (await act('/api/torneo/admin/liga', {}, '¡Calendario sorteado! Que empiece la liga.')) setTab('calendario');
  });
  on('#bUndo', 'click', () => {
    const c = prompt('Esto borra el calendario y TODOS los resultados. Escribe DESHACER para confirmar:');
    if (c) act('/api/torneo/admin/liga/deshacer', { confirm: c }, 'Calendario deshecho');
  });
  on('#fPlan', 'submit', e => {
    e.preventDefault();
    const f = formData(e.target);
    const plan = { start: f.start, slots: f.slots.split(','), leagueMin: +f.leagueMin, finalMin: +f.finalMin, place: f.place };
    if (T.league) { if (confirm('¿Reprogramar las fechas de TODAS las partidas?')) act('/api/torneo/admin/horario', plan, 'Horario actualizado'); }
    else act('/api/torneo/admin/config', { plan }, 'Horario guardado: se aplicará al sortear');
  });
  on('#fAdd', 'submit', e => { e.preventDefault(); act('/api/torneo/admin/pareja', formData(e.target), 'Pareja agregada'); });
  on('#fPass', 'submit', e => { e.preventDefault(); act('/api/torneo/admin/clave', formData(e.target), 'Clave cambiada: vuelve a entrar').then(ok => ok && logout(false)); });
  on('#bLogout', 'click', () => logout(true));
  on('#bBackup', 'click', async () => {
    const r = await fetch('/api/torneo/respaldo', { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return flash('No se pudo descargar', false);
    const url = URL.createObjectURL(await r.blob());
    Object.assign(document.createElement('a'), { href: url, download: `torneo-${new Date().toISOString().slice(0, 10)}.json` }).click();
    URL.revokeObjectURL(url);
  });
  on('#iRestore', 'change', async e => {
    const file = e.target.files[0];
    if (!file || !confirm('¿Reemplazar el torneo actual por este respaldo?')) return;
    try { await act('/api/torneo/admin/restaurar', { doc: JSON.parse(await file.text()) }, 'Respaldo restaurado. Entra con la clave de ese respaldo.'); }
    catch { flash('Ese archivo no es válido', false); }
  });

  const view = $('#view');
  view.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.cancel !== undefined) { editing = null; return render(); }
    if (d.edit) { editing = `r:${d.edit}`; return render(); }
    if (d.sched) { editing = `s:${d.sched}`; return render(); }
    if (d.carry) { editing = `c:${d.carry}`; return render(); }
    if (d.schedround) { editing = `j:${d.schedround}`; return render(); }
    if (d.editpair) { editing = `p:${d.editpair}`; return render(); }
    if (d.reopen && confirm('¿Reabrir esta partida? Se borra su resultado.')) return act('/api/torneo/admin/reabrir', { id: d.reopen }, 'Partida reabierta');
    if (d.delpair && confirm('¿Borrar esta pareja?')) return act('/api/torneo/admin/pareja/borrar', { id: d.delpair }, 'Pareja borrada');
    if (d.wo) {
      const id = b.closest('form').dataset.result;
      if (confirm('¿Gana por W.O.? (la otra pareja no se presentó)')) return act('/api/torneo/admin/resultado', { id, wo: true, winner: d.wo }, 'Resultado guardado');
    }
    if (d.play) {
      try {
        const r = await api('/api/torneo/sala', { id: d.play });
        location.href = `/sala/${r.code}`;
      } catch (err) { flash(err.message, false); }
    }
  };
  view.onsubmit = e => {
    const f = e.target, d = f.dataset;
    if (d.result) { e.preventDefault(); const x = formData(f); return act('/api/torneo/admin/resultado', { id: d.result, scoreA: +x.scoreA, scoreB: +x.scoreB }, 'Resultado guardado'); }
    if (d.carryform) { e.preventDefault(); const x = formData(f); return act('/api/torneo/admin/marcador', { id: d.carryform, a: +x.a || 0, b: +x.b || 0 }, 'Marcador guardado: la sala arrancará así'); }
    if (d.schedform) { e.preventDefault(); return act('/api/torneo/admin/fecha', { id: d.schedform, ...formData(f) }, 'Partida programada'); }
    if (d.roundform) { e.preventDefault(); return act('/api/torneo/admin/jornada', { n: +d.roundform, ...formData(f) }, 'Jornada programada'); }
    if (d.pairform) { e.preventDefault(); return act('/api/torneo/admin/pareja/editar', { id: d.pairform, ...formData(f) }, 'Pareja actualizada'); }
  };
}

async function logout(callServer) {
  if (callServer) { try { await api('/api/torneo/admin/salir', {}); } catch { /* sin sesión */ } }
  token = ''; localStorage.removeItem('torneo-token');
  await refresh();
}

function setTab(t) {
  tab = t;
  editing = null;
  history.replaceState(null, '', `#${t}`);
  render();
  scrollTo({ top: 0, behavior: 'smooth' });
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });

// refresco automático (sin pisar formularios abiertos ni lo que se esté escribiendo)
setInterval(() => {
  const typing = document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
  if (!editing && !typing && !document.hidden) refresh();
}, 20000);
refresh();
