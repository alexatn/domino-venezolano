'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const Room = require('./room');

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

const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (p === '/version') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end(VERSION); }
  if (p === '/' || p === '/index.html' || p.startsWith('/sala/')) {
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
    return res.end(INDEX);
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

  const actions = { sit: 'sit', addBot: 'addBot', removeSeat: 'removeSeat', setCfg: 'setCfg', start: 'start', next: 'next', play: 'play', chat: 'chatMsg', react: 'react', toLobby: 'toLobby', seed: 'seed', voiceNote: 'voiceNote' };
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

server.listen(PORT, () => console.log(`Dominó venezolano escuchando en http://localhost:${PORT}`));
