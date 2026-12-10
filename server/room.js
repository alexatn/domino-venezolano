'use strict';
const Rules = require('../public/rules');
const Fair = require('./fair');

const TURN_MS = +process.env.TURN_MS || 35000; // tiempo para jugar
const DISCONNECTED_TURN_MS = 6000; // si el jugador está desconectado, la máquina juega por él
const NEXT_HAND_MS = 15000;     // pausa entre manos
const LOBBY_GRACE_MS = 30000;   // en la sala de espera, se libera el asiento si no vuelve
const EMPTY_ROOM_MS = 10 * 60 * 1000;
const BOT_NAMES = ['Pedro', 'Carlos', 'María', 'Luisa', 'José', 'Carmen', 'Yolanda', 'Chuo', 'Nené', 'Gustavo'];
const REACTIONS = ['👏', '😂', '😡', '🔥', '👀', '🙏', '😎', '💀'];

const rand = (a, b) => a + Math.random() * (b - a);

/* Opciones de la mesa. Por defecto, la regla venezolana más común. */
const DEFAULT_CFG = { target: 100, reparto: 'una', salida: 'cochina', rotacion: 'turno', capicua: false };
const CFG_OPTIONS = {
  target: [50, 100, 150, 200],
  reparto: ['una', 'siete'],     // una a una, o de 7 en 7
  salida: ['cochina', 'sorteo'], // primera mano: sale el doble seis, o sorteo de la salida
  rotacion: ['turno', 'ganador'],// manos siguientes: a la derecha del que salió, o sale el que ganó
  capicua: [false, true],        // regla de casa: +25 al dominar con capicúa
};
const CAPICUA_BONUS = 25;

class Room {
  constructor(code, onDestroy) {
    this.code = code;
    this.onDestroy = onDestroy;
    this.members = new Map();
    this.seats = [null, null, null, null];
    this.host = null;
    this.phase = 'lobby';
    this.cfg = { ...DEFAULT_CFG };
    this.chat = [];
    this.seq = 0;
    this.prepareNextSeed();
    this.handFair = null;
    this.resetMatch();
    this.timer = null;
    this.emptyTimer = null;
  }

  resetMatch() {
    this.scores = [0, 0];
    this.history = [];
    this.handNo = 0;
    this.hands = [[], [], [], []];
    this.chain = Rules.emptyChain();
    this.turn = -1;
    this.mano = -1;
    this.action = null;
    this.result = null;
    this.lastResult = null;
    this.passes = 0;
    this.deadline = 0;
    this.nextAt = 0;
  }

  /* ---------------- barajeo verificable ---------------- */
  // Semilla secreta para la próxima mano; su huella se publica ya, antes de que lleguen las de los jugadores.
  prepareNextSeed() {
    this.nextSeed = Fair.newSeed();
    this.nextCommit = Fair.sha256(this.nextSeed);
  }

  // Cada jugador aporta su propia semilla aleatoria (la genera su navegador) para la próxima mano.
  seed(pid, { seed }) {
    const m = this.members.get(pid);
    if (m && Fair.isClientSeed(seed)) m.seed = seed;
  }

  clientMix() {
    return this.seats.map(s => (!s ? '-' : s.bot ? 'bot' : (this.members.get(s.pid)?.seed || '0'))).join('.');
  }

  /* ---------------- miembros ---------------- */
  seatName(i) {
    const s = this.seats[i];
    if (!s) return null;
    return s.bot ? s.name : (this.members.get(s.pid)?.name || 'Jugador');
  }

  join(socket, pid, name) {
    let m = this.members.get(pid);
    if (m) {
      if (m.socket && m.socket.id !== socket.id) m.socket.emit('replaced');
      m.socket = socket; m.connected = true; m.name = name || m.name;
      clearTimeout(m.discTimer);
    } else {
      m = { pid, name, socket, connected: true, seat: -1, lastChat: 0 };
      this.members.set(pid, m);
      if (!this.host) this.host = pid;
      if (this.phase === 'lobby') {
        const free = this.seats.findIndex(s => !s);
        if (free >= 0) { this.seats[free] = { pid }; m.seat = free; }
      }
      this.sys(`${name} entró a la sala${m.seat < 0 ? ' (mirando)' : ''}`);
    }
    clearTimeout(this.emptyTimer);
    socket.join(this.code);
    socket.emit('chatHistory', this.chat);
    if (this.phase === 'playing' && m.seat === this.turn) this.schedule(0);
    this.broadcast();
  }

  disconnect(pid, socketId) {
    const m = this.members.get(pid);
    if (!m || !m.socket || m.socket.id !== socketId) return;
    m.connected = false;
    if (this.phase === 'lobby') m.discTimer = setTimeout(() => this.removeMember(pid), LOBBY_GRACE_MS);
    else if (this.phase === 'playing' && m.seat === this.turn) this.schedule(0);
    if (![...this.members.values()].some(x => x.connected)) {
      this.emptyTimer = setTimeout(() => this.destroy(), EMPTY_ROOM_MS);
    }
    this.broadcast();
  }

  leave(pid) {
    const m = this.members.get(pid);
    if (!m) return;
    if (m.socket) m.socket.leave(this.code);
    this.removeMember(pid);
  }

  removeMember(pid) {
    const m = this.members.get(pid);
    if (!m) return;
    this.members.delete(pid);
    if (m.seat >= 0) {
      if (this.phase === 'lobby') this.seats[m.seat] = null;
      else {
        this.seats[m.seat] = { bot: true, name: `${m.name} (bot)` };
        if (this.phase === 'playing' && m.seat === this.turn) this.schedule(0);
      }
    }
    if (this.host === pid) {
      const next = [...this.members.values()].find(x => x.connected) || [...this.members.values()][0];
      this.host = next ? next.pid : null;
    }
    this.sys(`${m.name} salió de la sala`);
    if (!this.members.size) return this.destroy();
    this.broadcast();
  }

  destroy() {
    clearTimeout(this.timer);
    clearTimeout(this.emptyTimer);
    for (const m of this.members.values()) clearTimeout(m.discTimer);
    this.onDestroy(this);
  }

  /* ---------------- sala de espera ---------------- */
  isHost(pid) { return this.host === pid; }

  sit(pid, { seat }) {
    const m = this.members.get(pid);
    if (this.phase !== 'lobby') return 'Solo puedes cambiar de puesto en la sala de espera';
    if (!(seat >= -1 && seat <= 3)) return 'Puesto inválido';
    if (seat >= 0 && this.seats[seat]) return 'Ese puesto está ocupado';
    if (m.seat >= 0) this.seats[m.seat] = null;
    m.seat = seat;
    if (seat >= 0) this.seats[seat] = { pid };
    this.broadcast();
  }

  addBot(pid, { seat }) {
    if (!this.isHost(pid)) return 'Solo el anfitrión puede agregar bots';
    if (this.phase !== 'lobby') return 'La partida ya empezó';
    if (!(seat >= 0 && seat <= 3) || this.seats[seat]) return 'Ese puesto está ocupado';
    const used = new Set(this.seats.filter(s => s && s.bot).map(s => s.name));
    const name = BOT_NAMES.find(n => !used.has(n) && ![...this.members.values()].some(x => x.name === n)) || 'Bot';
    this.seats[seat] = { bot: true, name };
    this.broadcast();
  }

  removeSeat(pid, { seat }) {
    if (!this.isHost(pid)) return 'Solo el anfitrión puede hacer eso';
    if (this.phase !== 'lobby') return 'La partida ya empezó';
    const s = this.seats[seat];
    if (!s) return;
    if (!s.bot) { const m = this.members.get(s.pid); if (m) m.seat = -1; }
    this.seats[seat] = null;
    this.broadcast();
  }

  setCfg(pid, cfg) {
    if (!this.isHost(pid)) return 'Solo el anfitrión cambia las opciones';
    if (this.phase !== 'lobby' && this.phase !== 'matchEnd') return 'No se puede cambiar durante la partida';
    for (const [k, allowed] of Object.entries(CFG_OPTIONS)) {
      if (k in cfg && allowed.includes(cfg[k])) this.cfg[k] = cfg[k];
    }
    this.broadcast();
  }

  start(pid) {
    if (!this.isHost(pid)) return 'Solo el anfitrión puede empezar';
    if (this.phase !== 'lobby' && this.phase !== 'matchEnd') return 'La partida ya está en curso';
    if (this.seats.some(s => !s)) return 'Faltan jugadores: llena los 4 puestos (puedes agregar bots)';
    this.resetMatch();
    this.sys('¡Empezó la partida!');
    this.startHand();
  }

  toLobby(pid) {
    if (!this.isHost(pid)) return 'Solo el anfitrión puede hacer eso';
    if (this.phase === 'playing') return 'Termina la mano primero';
    clearTimeout(this.timer);
    this.phase = 'lobby';
    this.resetMatch();
    this.broadcast();
  }

  /* ---------------- juego ---------------- */
  setTimer(ms, fn) { clearTimeout(this.timer); this.timer = setTimeout(fn, ms); }

  startHand() {
    this.handNo++;
    this.phase = 'playing';
    this.chain = Rules.emptyChain();
    this.passes = 0;
    this.lacks = [0, 1, 2, 3].map(() => new Set());
    this.result = null;
    this.nextAt = 0;
    this.mustSixSix = false;

    // 1) Quién sale (si se sabe antes de repartir)
    let sorteo = null;
    if (this.handNo === 1) {
      if (this.cfg.salida === 'sorteo') { sorteo = Rules.drawLots(); this.mano = sorteo.winner; }
    } else this.mano = Rules.nextMano(this.mano, this.lastResult, this.cfg.rotacion);

    // 2) Barajeada verificable (semilla del servidor + semillas de los jugadores) y reparto de las 28 fichas
    const first = this.mano >= 0 ? this.mano : 0;
    const mix = this.clientMix();
    const deck = Fair.deck(this.nextSeed, this.code, this.handNo, mix);
    this.handFair = { seed: this.nextSeed, commit: this.nextCommit, mix, handNo: this.handNo, mode: this.cfg.reparto, first };
    this.prepareNextSeed();
    this.hands = Rules.deal(deck, this.cfg.reparto, first).map(Rules.sortHand);

    // 3) Primera mano con la cochina: sale obligatoriamente quien tenga el doble seis, con él
    if (this.handNo === 1 && this.cfg.salida === 'cochina') {
      this.mano = this.hands.findIndex(h => h.some(t => t.id === '6-6'));
      this.mustSixSix = true;
    }
    this.turn = this.mano;
    this.action = {
      seq: ++this.seq, type: 'deal', mode: this.cfg.reparto, first, mano: this.mano, mustSixSix: this.mustSixSix,
      sorteo: sorteo ? sorteo.rounds.map(r => Object.entries(r).map(([seat, t]) => ({ seat: +seat, tile: t }))) : null,
    };
    this.schedule(3600 + (sorteo ? 2600 * sorteo.rounds.length : 0)); // revolver + repartir (+ sorteo) en pantalla
    this.broadcast();
  }

  legal(seat) { return Rules.legalMoves(this.hands[seat], this.chain, this.mustSixSix); }

  isAuto(seat) {
    const s = this.seats[seat];
    if (!s || s.bot) return 'bot';
    const m = this.members.get(s.pid);
    return m && m.connected ? null : 'away';
  }

  schedule(animMs) {
    if (this.phase !== 'playing') return;
    const p = this.turn;
    this.passPending = false;
    if (!this.legal(p).length) {
      this.passPending = true;
      this.deadline = 0;
      return this.setTimer(animMs + 1000, () => this.doPass(p));
    }
    const auto = this.isAuto(p);
    const wait = auto === 'bot' ? rand(800, 1400) : auto === 'away' ? DISCONNECTED_TURN_MS : TURN_MS;
    this.deadline = auto === 'bot' ? 0 : Date.now() + animMs + wait;
    this.setTimer(animMs + wait, () => this.autoPlay(p));
  }

  autoPlay(p) {
    if (this.phase !== 'playing' || this.turn !== p) return;
    const m = Rules.aiChoose(p, this.hands[p], this.chain, this.lacks, this.mustSixSix);
    if (!m) return this.doPass(p);
    const bot = this.isAuto(p) === 'bot';
    if (!bot) this.sys(`Se acabó el tiempo: la máquina jugó por ${this.seatName(p)}`);
    this.doPlay(p, m.t, m.side, bot ? m.slam : 0);
  }

  play(pid, { id, side, slam }) {
    const m = this.members.get(pid);
    if (this.phase !== 'playing' || !m || m.seat !== this.turn) return 'No es tu turno';
    const t = this.hands[m.seat].find(x => x.id === id);
    if (!t) return 'No tienes esa ficha';
    if (!this.legal(m.seat).some(x => x.t === t && x.side === side)) return 'Esa ficha no entra ahí';
    const power = Math.max(0, Math.min(1, Number(slam) || 0));
    this.doPlay(m.seat, t, side, power);
  }

  doPlay(p, t, side, slam) {
    const capicua = Rules.isCapicua(this.chain, this.hands[p], t);
    Rules.applyPlay(this.chain, t, side);
    this.hands[p] = this.hands[p].filter(x => x !== t);
    this.passes = 0;
    this.mustSixSix = false;
    this.action = { seq: ++this.seq, type: 'play', seat: p, tile: t, side, slam };
    // Dominó: se quedó sin fichas
    if (!this.hands[p].length) return this.endHand('domino', p, capicua);
    // Tranque: la mano se acaba con la ficha que la trancó (no hace falta que todos pasen)
    if (Rules.isBlocked(this.hands, this.chain)) return this.endHand('tranque', p, false);
    this.turn = Rules.nextSeat(p);
    this.schedule(slam > 0 ? 1300 : 650);
    this.broadcast();
  }

  doPass(p) {
    if (this.phase !== 'playing' || this.turn !== p) return;
    const e = Rules.ends(this.chain);
    if (e) { this.lacks[p].add(e.L); this.lacks[p].add(e.R); }
    this.passes++;
    this.action = { seq: ++this.seq, type: 'pass', seat: p };
    if (this.passes >= 4) return this.endHand('tranque', p, false); // salvaguarda; el tranque se detecta al jugar
    this.turn = Rules.nextSeat(p);
    this.schedule(700);
    this.broadcast();
  }

  endHand(type, seat, capicua) {
    clearTimeout(this.timer);
    const r = Rules.scoreHand(this.hands, type, seat, { capicua, capicuaBonus: this.cfg.capicua ? CAPICUA_BONUS : 0 });
    r.hand = this.handNo;
    if (r.team !== null) this.scores[r.team] += r.pts;
    this.lastResult = r;
    this.history.push({
      n: this.handNo, type, team: r.team, pts: r.pts, bonus: r.bonus, winner: r.winner, pairTotals: r.pairTotals,
      winnerName: r.winner >= 0 ? this.seatName(r.winner) : null, blockerName: r.blocker >= 0 ? this.seatName(r.blocker) : null,
    });
    const over = this.scores.some(s => s >= this.cfg.target);
    r.matchOver = over;
    if (over) {
      const w = this.scores[0] >= this.cfg.target ? 0 : 1;
      r.matchWinner = w;
      r.zapatero = this.scores[1 - w] === 0;
    }
    this.result = r;
    this.action.end = r;
    this.turn = -1;
    this.deadline = 0;
    this.phase = over ? 'matchEnd' : 'handEnd';
    if (!over) {
      this.nextAt = Date.now() + NEXT_HAND_MS + 3500;
      this.setTimer(NEXT_HAND_MS + 3500, () => this.startHand());
    }
    this.broadcast();
  }

  next(pid) {
    if (this.phase !== 'handEnd') return;
    if (!this.isHost(pid)) return 'El anfitrión decide cuándo seguir (o espera el contador)';
    this.startHand();
  }

  /* ---------------- chat ---------------- */
  pushChat(msg) {
    msg.ts = Date.now();
    this.chat.push(msg);
    if (this.chat.length > 60) this.chat.shift();
    for (const m of this.members.values()) if (m.connected) m.socket.emit('chat', msg);
  }
  sys(text) { this.pushChat({ kind: 'sys', text }); }

  chatMsg(pid, { text, voice }) {
    const m = this.members.get(pid);
    const now = Date.now();
    if (!m || now - m.lastChat < 350) return;
    text = String(text || '').trim().slice(0, voice ? 120 : 200);
    if (!text) return;
    // frase con voz: todos la escuchan en voz alta; máximo una cada 2,5 s por persona
    if (voice) {
      if (now - (m.lastVoice || 0) < 2500) return 'Espera un momentico antes de mandar otra frase con voz';
      m.lastVoice = now;
    }
    m.lastChat = now;
    this.pushChat({ kind: 'msg', name: m.name, seat: m.seat, pid, text, voice: !!voice });
  }

  /* Nota de voz grabada (hasta ~6 s). Se reenvía a todos los de la sala y no se guarda. */
  voiceNote(pid, { mime, data }) {
    const m = this.members.get(pid);
    const now = Date.now();
    if (!m) return;
    const size = data && (data.byteLength ?? data.length);
    if (!(Buffer.isBuffer(data) || data instanceof ArrayBuffer) || !size) return 'Nota de voz inválida';
    if (size > 200000) return 'La nota de voz es muy larga';
    if (typeof mime !== 'string' || mime.length > 80 || !/^audio\/[\w.+-]+(;[\w=.,\s-]*)?$/.test(mime)) return 'Formato de audio no soportado';
    if (now - (m.lastVoice || 0) < 3000) return 'Espera un momentico antes de mandar otra nota de voz';
    m.lastVoice = now;
    for (const o of this.members.values()) if (o.connected && o.pid !== pid) o.socket.emit('voiceNote', { name: m.name, seat: m.seat, pid, mime, data });
    this.pushChat({ kind: 'voicenote', name: m.name, seat: m.seat, pid, text: 'mandó una nota de voz' });
  }

  react(pid, { emoji }) {
    const m = this.members.get(pid);
    const now = Date.now();
    if (!m || now - m.lastChat < 350 || !REACTIONS.includes(emoji)) return;
    m.lastChat = now;
    this.pushChat({ kind: 'react', name: m.name, seat: m.seat, pid, text: emoji });
  }

  /* ---------------- estado ---------------- */
  view(pid) {
    const m = this.members.get(pid);
    const seat = m ? m.seat : -1;
    const playing = this.phase === 'playing';
    const ended = this.phase === 'handEnd' || this.phase === 'matchEnd';
    const now = Date.now();
    return {
      code: this.code,
      phase: this.phase,
      cfg: this.cfg,
      host: this.host,
      you: { pid, seat, name: m ? m.name : '' },
      seats: this.seats.map((s, i) => s ? {
        name: this.seatName(i), bot: !!s.bot, pid: s.pid || null,
        connected: s.bot ? true : !!this.members.get(s.pid)?.connected,
        count: this.hands[i].length,
      } : null),
      spectators: [...this.members.values()].filter(x => x.seat < 0).map(x => ({ pid: x.pid, name: x.name, connected: x.connected })),
      scores: this.scores,
      history: this.history,
      handNo: this.handNo,
      turn: playing ? this.turn : -1,
      mano: this.mano,
      mustSixSix: !!this.mustSixSix,
      chain: this.chain,
      hand: seat >= 0 ? this.hands[seat] : [],
      reveal: ended ? this.hands : null,
      moves: playing && seat === this.turn && !this.passPending ? this.legal(seat).map(x => ({ id: x.t.id, side: x.side })) : [],
      action: this.action,
      result: ended ? this.result : null,
      turnEndsIn: playing && this.deadline ? Math.max(0, this.deadline - now) : 0,
      turnTotal: TURN_MS,
      nextHandIn: this.phase === 'handEnd' && this.nextAt ? Math.max(0, this.nextAt - now) : 0,
      reactions: REACTIONS,
      fair: {
        nextCommit: this.nextCommit,
        hand: this.handFair && this.phase !== 'lobby' ? {
          commit: this.handFair.commit, mix: this.handFair.mix, handNo: this.handFair.handNo,
          mode: this.handFair.mode, first: this.handFair.first, room: this.code,
          seed: ended ? this.handFair.seed : null, // la semilla solo se revela al terminar la mano
        } : null,
      },
    };
  }

  broadcast() {
    for (const m of this.members.values()) if (m.connected && m.socket) m.socket.emit('state', this.view(m.pid));
  }
}

module.exports = Room;
