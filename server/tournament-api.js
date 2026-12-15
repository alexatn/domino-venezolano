'use strict';
/* API del torneo (HTTP + JSON). Cada cambio se guarda de inmediato en el almacenamiento persistente
   y además se guarda una copia diaria (torneo:copia:AAAA-MM-DD) por si hay que recuperar algo. */
const crypto = require('crypto');
const T = require('./tournament');

const KEY = 'torneo:actual';

/* Si el servidor arranca sin torneo guardado (en Render gratis el disco se borra al reiniciar),
   se restaura desde server/seed-torneo.json: parejas, calendario sorteado y horario. */
function restoreFromSeed() {
  let s;
  try { s = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'seed-torneo.json'), 'utf8')); } catch { return null; }
  const at = new Date().toISOString();
  const t = {
    v: 2, id: s.id || crypto.createHash('sha1').update(s.name).digest('hex').slice(0, 12), name: s.name, createdAt: s.createdAt || at, updatedAt: at,
    rev: 0, fromSeed: true, status: 'inscripcion', registrationOpen: !s.league,
    cfg: { ...JSON.parse(JSON.stringify(T.DEFAULT_CFG)), plan: s.plan || T.defaultPlan() },
    admin: s.admin, sessions: [], pairs: s.pairs.map(p => ({ ...p, contact: '' })),
    league: s.league || null, final: s.final || null, third: s.third || null, champion: null,
    log: [{ at, text: `Se restauró el torneo desde el respaldo (${s.pairs.length} parejas${s.league ? ', calendario incluido' : ''})` }],
  };
  console.log(`Torneo restaurado desde el respaldo: "${t.name}" (${t.pairs.length} parejas)`);
  return t;
}

/* ---------- copias firmadas en los navegadores ----------
   El servidor firma (HMAC) cada versión del torneo y se la da a los navegadores. Si el servidor
   se reinicia y pierde datos, el primer navegador con una copia más nueva la devuelve y se recupera
   todo. Como va firmada, nadie puede inventar ni cambiar resultados. La copia del admin incluye la
   clave (cifrada); la pública no lleva clave ni contactos. */
const SECRET = crypto.createHash('sha256').update(`domino-snap|${process.env.SNAPSHOT_SECRET || process.env.RENDER_SERVICE_ID || 'local-dev'}`).digest();
const sign = payload => crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
function snapshot(t, withAdmin) {
  const { sessions: _s, admin, ...rest } = t;
  const doc = JSON.parse(JSON.stringify(rest));
  if (withAdmin) doc.admin = admin; else doc.pairs.forEach(p => { delete p.contact; });
  const payload = JSON.stringify(doc);
  return { payload, sig: sign(payload), rev: t.rev || 0, admin: !!withAdmin };
}
/* ---------- copia cifrada externa (GitHub) ----------
   Una tarea de GitHub descarga cada 10 min /api/torneo/cifrado y lo guarda en la rama `respaldo`
   del repositorio. Va cifrado con AES-256-GCM: nadie puede leerlo ni modificarlo; solo este servidor.
   Al arrancar, si el servidor perdió los datos, se recupera desde ahí aunque nadie abra la página. */
const BACKUP_URL = process.env.BACKUP_URL || 'https://raw.githubusercontent.com/alexatn/domino-venezolano/respaldo/torneo.json';
function encryptDoc(t) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', SECRET, iv);
  const data = Buffer.concat([c.update(JSON.stringify({ ...t, sessions: [] }), 'utf8'), c.final()]);
  return { v: 1, name: t.name, rev: t.rev || 0, fromSeed: !!t.fromSeed, at: new Date().toISOString(), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function decryptDoc(b) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', SECRET, Buffer.from(b.iv, 'base64'));
    d.setAuthTag(Buffer.from(b.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(b.data, 'base64')), d.final()]).toString('utf8'));
  } catch { return null; }
}

function verifySnapshot(snap) {
  if (!snap || typeof snap.payload !== 'string' || typeof snap.sig !== 'string') return null;
  const a = Buffer.from(sign(snap.payload), 'hex'), b = Buffer.from(snap.sig, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(snap.payload); } catch { return null; }
}

class TournamentService {
  constructor(store, { openRoom }) {
    this.store = store;
    this.openRoom = openRoom; // (match, meta) => código de sala
    this.t = null;
    this.queue = Promise.resolve();
  }

  /* Si el servidor arrancó sin datos (solo con el respaldo básico), trae la copia cifrada de GitHub. */
  async restoreFromBackup() {
    if (this.t && !this.t.fromSeed) return false;
    try {
      const r = await fetch(`${BACKUP_URL}?t=${Date.now()}`, { signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' } });
      if (!r.ok) return false;
      const doc = decryptDoc(await r.json());
      if (!doc || (this.t && doc.name !== this.t.name)) return false;
      this.t = { ...doc, sessions: [] };
      delete this.t.fromSeed;
      this.t.log.push({ at: new Date().toISOString(), text: `El servidor se reinició: se recuperó el torneo desde la copia de GitHub (versión ${doc.rev})` });
      T.rebuild(this.t);
      this.t.rev = (doc.rev || 0) - 1;
      await this.save(false);
      console.log(`Torneo recuperado desde la copia de GitHub (versión ${doc.rev})`);
      return true;
    } catch (e) { console.error('No se pudo leer la copia de GitHub:', e.message); return false; }
  }

  async load() {
    this.t = await this.store.get(KEY);
    if (!this.t) this.t = restoreFromSeed();
    await this.restoreFromBackup();
    if (!this.t) return;
    // se deshace el ajuste de "todo el viernes": vuelve el horario de una jornada en la mañana y otra en la tarde
    const plan = this.t.cfg.plan;
    if (!this.t.league && plan && plan.slots.join() === '08:00,08:50,09:40,10:30,11:20,14:10') {
      this.t.cfg.plan = { ...plan, slots: ['10:00', '15:00'] };
      this.t.log.push({ at: new Date().toISOString(), text: 'Horario restablecido: viernes, lunes y martes (10:00 y 3:00)' });
    }
    T.rebuild(this.t);
    await this.save(false);
  }

  /* Recupera el torneo desde una copia firmada que guardaba un navegador, si es más nueva. */
  async recover(snap) {
    const doc = verifySnapshot(snap);
    if (!doc) throw new T.TError('Copia inválida');
    const t = this.t;
    // se acepta si es del mismo torneo y es más nueva; si el servidor viene del respaldo automático
    // (se reinició y no ha habido cambios), cualquier copia real de un navegador gana
    if (t && doc.name !== t.name) return false;
    // la copia del admin de la misma versión solo devuelve la clave (si se había perdido)
    if (t && doc.admin && (doc.rev || 0) === (t.rev || 0) && !t.fromSeed) {
      if (t.admin && t.admin.hash === doc.admin.hash) return false;
      t.admin = doc.admin;
      t.log.push({ at: new Date().toISOString(), text: 'Se recuperó la clave del administrador desde su navegador' });
      t.rev = (t.rev || 0) - 1;
      await this.save(false);
      return true;
    }
    if (t && !(t.fromSeed && !doc.fromSeed) && (doc.rev || 0) <= (t.rev || 0)) return false;
    const contacts = new Map((t ? t.pairs : []).map(p => [p.id, p.contact]));
    const next = { ...doc, admin: doc.admin || (t && t.admin), sessions: t ? t.sessions : [] };
    next.pairs.forEach(p => { if (p.contact === undefined) p.contact = contacts.get(p.id) || ''; });
    next.log = [...(next.log || []), { at: new Date().toISOString(), text: `Se recuperó el torneo desde la copia de un navegador (versión ${doc.rev})` }];
    this.t = next;
    T.rebuild(this.t);
    this.t.rev = (doc.rev || 0) - 1; // queda con la misma versión de la copia (save() suma 1)
    await this.save(false);
    console.log(`Torneo recuperado desde un navegador (versión ${doc.rev})`);
    return true;
  }

  save(touch = true) {
    if (touch) delete this.t.fromSeed; // hubo un cambio real: ya no es solo el respaldo automático
    this.t.rev = (this.t.rev || 0) + 1;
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
  const out = (extra = {}) => {
    const isAdm = T.isAdmin(svc.t, extra.token || token);
    send(res, 200, { ok: true, storage: svc.store.kind, torneo: T.view(svc.t, isAdm), snap: svc.t ? snapshot(svc.t, isAdm) : null, ...extra });
  };
  const route = `${req.method} ${pathname}`;
  try {
    if (route === 'GET /api/torneo') return out(), true;
    if (route === 'GET /api/torneo/cifrado') {
      if (!t) return send(res, 404, { ok: false, error: 'Sin torneo' }), true;
      return send(res, 200, encryptDoc(t)), true;
    }

    if (route === 'GET /api/torneo/respaldo') {
      if (!admin) return send(res, 403, { ok: false, error: 'Solo el administrador' }), true;
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="torneo-${day}.json"`, 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(t, null, 2));
      return true;
    }

    if (req.method !== 'POST') return send(res, 404, { ok: false, error: 'No encontrado' }), true;
    const body = await readBody(req, 2000000);

    if (pathname === '/api/torneo/recuperar') {
      const done = await svc.recover(body.snap);
      return out({ recovered: done }), true;
    }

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
        title: `${t.name} · ${T.matchTitle(t, m.id)}`, target: T.targetFor(t, m.id), carry: m.carry || null,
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
      case '/api/torneo/admin/marcador': T.setCarry(t, String(body.id), body); break;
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

module.exports = { TournamentService, handle, snapshot, verifySnapshot, encryptDoc, decryptDoc };
