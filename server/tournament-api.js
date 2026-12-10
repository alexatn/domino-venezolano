'use strict';
/* API del torneo (HTTP + JSON). Cada cambio se guarda de inmediato en el almacenamiento persistente
   y además se guarda una copia diaria (torneo:copia:AAAA-MM-DD) por si hay que recuperar algo. */
const T = require('./tournament');

const KEY = 'torneo:actual';

/* Si el servidor arranca sin torneo guardado (p. ej. se borró el archivo temporal antes de conectar la
   base de datos), se restauran las inscripciones desde server/seed-torneo.json. */
function restoreFromSeed() {
  let s;
  try { s = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'seed-torneo.json'), 'utf8')); } catch { return null; }
  const at = new Date().toISOString();
  const t = {
    v: 2, id: require('crypto').randomBytes(6).toString('hex'), name: s.name, createdAt: s.createdAt || at, updatedAt: at,
    status: 'inscripcion', registrationOpen: true,
    cfg: { ...JSON.parse(JSON.stringify(T.DEFAULT_CFG)), plan: s.plan || T.defaultPlan() },
    admin: s.admin, sessions: [], pairs: s.pairs.map(p => ({ ...p, contact: '' })),
    league: null, final: null, third: null, champion: null,
    log: [{ at, text: `Se restauraron las ${s.pairs.length} parejas inscritas` }],
  };
  console.log(`Torneo restaurado desde el respaldo: "${t.name}" (${t.pairs.length} parejas)`);
  return t;
}

class TournamentService {
  constructor(store, { openRoom }) {
    this.store = store;
    this.openRoom = openRoom; // (match, meta) => código de sala
    this.t = null;
    this.queue = Promise.resolve();
  }

  async load() {
    this.t = await this.store.get(KEY);
    if (!this.t) this.t = restoreFromSeed();
    if (!this.t) return;
    // se deshace el ajuste de "todo el viernes": vuelve el horario de una jornada en la mañana y otra en la tarde
    const plan = this.t.cfg.plan;
    if (!this.t.league && plan && plan.slots.join() === '08:00,08:50,09:40,10:30,11:20,14:10') {
      this.t.cfg.plan = { ...plan, slots: ['10:00', '15:00'] };
      this.t.log.push({ at: new Date().toISOString(), text: 'Horario restablecido: viernes, lunes y martes (10:00 y 3:00)' });
    }
    T.rebuild(this.t);
    await this.save();
  }

  save() {
    const snap = JSON.parse(JSON.stringify(this.t));
    const day = new Date().toISOString().slice(0, 10);
    this.queue = this.queue
      .then(() => this.store.set(KEY, snap))
      .then(() => this.store.set(`torneo:copia:${day}`, snap))
      .catch(e => console.error('No se pudo guardar el torneo:', e));
    return this.queue;
  }

  /* Resultado que llega de una sala de juego en línea ligada a un partido. */
  async fromRoom(matchId, pairA, pairB, winnerTeam, scores) {
    const t = this.t;
    if (!t) return;
    let m;
    try { m = T.findMatch(t, matchId); } catch { return; }
    if (m.result || m.a !== pairA || m.b !== pairB) return; // ya tenía resultado o cambiaron las parejas
    T.setResult(t, matchId, { scoreA: scores[0], scoreB: scores[1], winner: winnerTeam === 0 ? 'a' : 'b' }, 'sala');
    await this.save();
  }
}

function readBody(req, limit = 300000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new T.TError('Datos demasiado grandes')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new T.TError('JSON inválido')); } });
    req.on('error', reject);
  });
}

const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
};

/* Devuelve true si atendió la petición. */
async function handle(svc, req, res, pathname) {
  if (!pathname.startsWith('/api/torneo')) return false;
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const t = svc.t;
  const admin = T.isAdmin(t, token);
  const out = (extra = {}) => send(res, 200, { ok: true, storage: svc.store.kind, torneo: T.view(svc.t, T.isAdmin(svc.t, extra.token || token)), ...extra });
  const route = `${req.method} ${pathname}`;
  try {
    if (route === 'GET /api/torneo') return out(), true;

    if (route === 'GET /api/torneo/respaldo') {
      if (!admin) return send(res, 403, { ok: false, error: 'Solo el administrador' }), true;
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="torneo-${day}.json"`, 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(t, null, 2));
      return true;
    }

    if (req.method !== 'POST') return send(res, 404, { ok: false, error: 'No encontrado' }), true;
    const body = await readBody(req);

    if (pathname === '/api/torneo/crear') {
      if (t && !admin) throw new T.TError('Ya hay un torneo; solo su administrador puede reemplazarlo');
      if (t && !body.replace) throw new T.TError('Ya hay un torneo en curso');
      svc.t = T.create(body);
      const tk = T.newSession(svc.t);
      await svc.save();
      return out({ token: tk }), true;
    }
    if (!t) throw new T.TError('Todavía no se ha creado el torneo');

    if (pathname === '/api/torneo/entrar') {
      if (!T.checkPassword(t, body.password)) throw new T.TError('Clave incorrecta');
      const tk = T.newSession(t);
      await svc.save();
      return out({ token: tk }), true;
    }
    if (pathname === '/api/torneo/inscribir') {
      const p = T.register(t, body);
      await svc.save();
      return out({ pair: { id: p.id, name: p.name } }), true;
    }
    if (pathname === '/api/torneo/sala') {
      // abrir (o volver a abrir) la sala para jugar en línea un partido listo
      const m = T.findMatch(t, String(body.id || ''));
      if (!m.a || !m.b) throw new T.TError('Esa partida todavía no tiene las dos parejas');
      if (m.result) throw new T.TError('Esa partida ya se jugó');
      const code = svc.openRoom(m, {
        title: `${t.name} · ${T.matchTitle(t, m.id)}`, target: T.targetFor(t, m.id),
        pairA: t.pairs.find(p => p.id === m.a), pairB: t.pairs.find(p => p.id === m.b),
      });
      if (m.room !== code) { m.room = code; await svc.save(); }
      return out({ code }), true;
    }

    // ---------- de aquí en adelante, solo el administrador ----------
    if (!admin) return send(res, 403, { ok: false, error: 'Necesitas entrar como administrador' }), true;
    switch (pathname) {
      case '/api/torneo/admin/config': T.configure(t, body); break;
      case '/api/torneo/admin/pareja': T.register(t, body, { admin: true }); break;
      case '/api/torneo/admin/pareja/editar': T.editPair(t, String(body.id), body); break;
      case '/api/torneo/admin/pareja/borrar': T.removePair(t, String(body.id)); break;
      case '/api/torneo/admin/liga': T.generateLeague(t); break;
      case '/api/torneo/admin/liga/deshacer':
        if (body.confirm !== 'DESHACER') throw new T.TError('Escribe DESHACER para confirmar');
        T.resetLeague(t); break;
      case '/api/torneo/admin/resultado': T.setResult(t, String(body.id), body); break;
      case '/api/torneo/admin/reabrir': T.clearResult(t, String(body.id)); break;
      case '/api/torneo/admin/fecha': T.schedule(t, String(body.id), body); break;
      case '/api/torneo/admin/jornada': T.scheduleRound(t, body.n, body); break;
      case '/api/torneo/admin/horario': T.scheduleAll(t, body); break;
      case '/api/torneo/admin/clave':
        if (String(body.password || '').length < 6) throw new T.TError('La clave debe tener al menos 6 caracteres');
        t.admin = T.hashPassword(body.password); t.sessions = []; break;
      case '/api/torneo/admin/restaurar': {
        const doc = body.doc;
        if (!doc || !Array.isArray(doc.pairs) || !('league' in doc) || !doc.admin) throw new T.TError('Ese archivo no es un respaldo del torneo');
        svc.t = doc;
        T.rebuild(svc.t);
        break;
      }
      case '/api/torneo/admin/salir':
        t.sessions = (t.sessions || []).filter(s => s.h !== require('crypto').createHash('sha256').update(token).digest('hex'));
        break;
      default: return send(res, 404, { ok: false, error: 'No encontrado' }), true;
    }
    await svc.save();
    return out(), true;
  } catch (e) {
    if (e instanceof T.TError) return send(res, 400, { ok: false, error: e.message }), true;
    console.error(e);
    return send(res, 500, { ok: false, error: 'Error del servidor' }), true;
  }
}

module.exports = { TournamentService, handle };
