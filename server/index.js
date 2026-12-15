'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const Room = require('./room');
const { createStore } = require('./store');
const TournamentApi = require('./tournament-api');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

/* Versión = huella de los archivos del juego. Si cambia (nuevo despliegue), los navegadores con la
   versión vieja abierta se recargan solos al reconectar. */
const VERSION = (() => {
  const h = crypto.createHash('sha1');
  for (const f of fs.readdirSync(PUB).sort()) h.update(f).update(fs.readFileSync(path.join(PUB, f)));
  return h.digest('hex').slice(0, 10);
})();
const INDEX = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/__V__/g, VERSION);
const TORNEO = fs.readFileSync(path.join(PUB, 'torneo.html'), 'utf8').replace(/__V__/g, VERSION);

let tournament = null; // servicio del torneo (se crea al arrancar, cuando el almacenamiento está listo)

const server = http.createServer(async (req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (p === '/version') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end(VERSION); }
  if (p.startsWith('/api/torneo')) {
    if (!tournament) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end('{"ok":false,"error":"Arrancando, intenta en unos segundos"}'); }
    return TournamentApi.handle(tournament, req, res, p);
  }
  if (p === '/' || p === '/index.html' || p.startsWith('/sala/')) {
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
    return res.end(INDEX);
  }
  if (p === '/torneo' || p === '/torneo/' || p === '/torneo.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
    return res.end(TORNEO);
  }
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('No encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const io = new Server(server, { pingInterval: 20000, pingTimeout: 25000 });
const rooms = new Map();

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  while (rooms.has(c));
  return c;
}
const cleanName = s => String(s || '').replace(/[<>&"']/g, '').trim().slice(0, 16) || 'Jugador';
const cleanPid = s => String(s || '').replace(/[^\w-]/g, '').slice(0, 40);

io.on('connection', socket => {
  let room = null, pid = null;
  socket.emit('hello', { version: VERSION });

  const enter = (r, d) => {
    if (room && room !== r) room.leave(pid);
    pid = cleanPid(d.pid);
    if (!pid) return false;
    room = r;
    r.join(socket, pid, cleanName(d.name));
    return true;
  };

  socket.on('create', (d = {}, ack = () => {}) => {
    const r = new Room(newCode(), rm => rooms.delete(rm.code));
    rooms.set(r.code, r);
    if (!enter(r, d)) return ack({ ok: false, error: 'Identificador inválido' });
    if (d.solo) for (const s of [1, 2, 3]) r.addBot(pid, { seat: s });
    ack({ ok: true, code: r.code });
  });

  socket.on('join', (d = {}, ack = () => {}) => {
    const r = rooms.get(String(d.code || '').toUpperCase().trim());
    if (!r) return ack({ ok: false, error: 'Esa sala no existe o ya cerró' });
    if (!enter(r, d)) return ack({ ok: false, error: 'Identificador inválido' });
    ack({ ok: true, code: r.code });
  });

  const actions = { sit: 'sit', addBot: 'addBot', removeSeat: 'removeSeat', setCfg: 'setCfg', start: 'start', next: 'next', play: 'play', chat: 'chatMsg', react: 'react', toLobby: 'toLobby', seed: 'seed', voiceNote: 'voiceNote', claim: 'claim' };
  for (const [ev, fn] of Object.entries(actions)) {
    socket.on(ev, (d = {}, ack) => {
      if (!room) return typeof ack === 'function' && ack({ ok: false, error: 'No estás en una sala' });
      let err;
      try { err = room[fn](pid, d || {}); } catch (e) { console.error(e); err = 'Error del servidor'; }
      if (err) socket.emit('toast', err);
      if (typeof ack === 'function') ack({ ok: !err, error: err });
    });
  }

  socket.on('leave', () => { if (room) { room.leave(pid); room = null; } });
  socket.on('disconnect', () => { if (room) room.disconnect(pid, socket.id); });
});

/* Sala ligada a un partido del torneo: Pareja 1 (asientos 0 y 2) = pareja A, Pareja 2 = pareja B.
   Sin bots; al terminar la partida con los 4 jugadores humanos, el resultado se guarda solo. */
function openMatchRoom(m, meta) {
  const existing = m.room && rooms.get(m.room);
  if (existing && existing.match && existing.match.id === m.id && existing.match.a === m.a && existing.match.b === m.b) {
    if (existing.phase === 'lobby') { existing.match.carry = meta.carry || null; existing.broadcast(); }
    return existing.code;
  }
  const r = new Room(newCode(), rm => rooms.delete(rm.code));
  const pub = p => (p ? { name: p.name, p1: p.p1, p2: p.p2 } : null); // sin datos de contacto
  r.match = { id: m.id, a: m.a, b: m.b, title: meta.title, pairA: pub(meta.pairA), pairB: pub(meta.pairB), carry: meta.carry || null };
  r.cfg.target = meta.target;
  r.onMatchEnd = (winnerTeam, scores) => tournament && tournament.fromRoom(m.id, m.a, m.b, winnerTeam, scores);
  r.emptyTimer = setTimeout(() => { if (!r.members.size) r.destroy(); }, 30 * 60 * 1000);
  rooms.set(r.code, r);
  return r.code;
}

server.listen(PORT, () => console.log(`Dominó venezolano escuchando en http://localhost:${PORT}`));

/* En Render gratis el servidor se duerme tras 15 min sin visitas (y al dormirse pierde el disco).
   Se visita a sí mismo cada 10 min por su dirección pública para mantenerse despierto. */
if (process.env.RENDER_EXTERNAL_URL) {
  const ping = () => fetch(`${process.env.RENDER_EXTERNAL_URL}/health`).catch(() => {});
  setInterval(ping, 10 * 60 * 1000);
  setTimeout(ping, 60 * 1000);
}

createStore()
  .then(async store => {
    const svc = new TournamentApi.TournamentService(store, { openRoom: openMatchRoom });
    await svc.load();
    tournament = svc;
    console.log(`Torneo: ${svc.t ? `"${svc.t.name}" (${svc.t.pairs.length} parejas, ${svc.t.status})` : 'ninguno todavía'}`);
  })
  .catch(e => console.error('No se pudo iniciar el almacenamiento del torneo:', e));
