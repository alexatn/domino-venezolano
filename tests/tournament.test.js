'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../server/tournament');
const { FileStore } = require('../server/store');
const { TournamentService } = require('../server/tournament-api');

// la clave se cifra con scrypt (lento a propósito): se crea una vez y se clona para cada prueba
const BASE = T.create({ name: 'Copa HKA', password: 'secreto123' });
const mk = n => {
  const t = JSON.parse(JSON.stringify(BASE));
  for (let i = 1; i <= n; i++) T.register(t, { name: `Pareja ${i}`, p1: `Jugador ${i}A`, p2: `Jugador ${i}B` });
  return t;
};
const id = (t, name) => t.pairs.find(p => p.name === name).id;
const row = (t, name) => T.standings(t).find(r => r.name === name);
/* busca la partida de liga entre dos parejas y carga el resultado (tantos de la primera, de la segunda) */
function play(t, n1, n2, s1, s2) {
  const a = id(t, n1), b = id(t, n2);
  const m = T.leagueMatches(t).find(x => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  const flip = m.a !== a;
  return T.setResult(t, m.id, { scoreA: flip ? s2 : s1, scoreB: flip ? s1 : s2 });
}

test('crear torneo: nombre y clave obligatorios, la clave se guarda cifrada', () => {
  assert.throws(() => T.create({ name: '', password: 'secreto123' }), /nombre/);
  assert.throws(() => T.create({ name: 'X', password: '123' }), /6 caracteres/);
  const t = JSON.parse(JSON.stringify(BASE));
  assert.ok(!JSON.stringify(t).includes('secreto123'));
  assert.ok(T.checkPassword(t, 'secreto123'));
  assert.ok(!T.checkPassword(t, 'otra-clave'));
  const tk = T.newSession(t);
  assert.ok(T.isAdmin(t, tk));
  assert.ok(!T.isAdmin(t, 'falso'));
  const v = JSON.stringify(T.view(t, true));
  assert.ok(!v.includes(t.admin.hash) && !v.includes('sessions'), 'la vista nunca incluye la clave');
  assert.deepEqual(t.cfg.points, { win: 3, zapato: 5, close: 1, closeMin: 50, wo: 3 });
  assert.equal(t.cfg.leagueTarget, 100);
  assert.equal(t.cfg.finalTarget, 200);
});

test('inscripción por pareja con validaciones', () => {
  const t = mk(2);
  assert.throws(() => T.register(t, { name: 'pareja 1', p1: 'X', p2: 'Y' }), /Ya hay una pareja/);
  assert.throws(() => T.register(t, { name: 'Nueva', p1: 'jugador 1a', p2: 'Z' }), /ya está inscrito/);
  assert.throws(() => T.register(t, { name: 'Nueva', p1: 'Ana', p2: 'ana' }), /misma persona/);
  assert.throws(() => T.register(t, { name: 'Nueva', p1: 'Ana', p2: '' }), /dos jugadores/);
  T.register(t, { name: 'Los Duros', p1: 'Ana', p2: 'Luis', contact: 'ext 123' });
  T.configure(t, { registrationOpen: false });
  assert.throws(() => T.register(t, { name: 'Tarde', p1: 'M', p2: 'N' }), /cerradas/);
  T.register(t, { name: 'Tarde', p1: 'M', p2: 'N' }, { admin: true }); // el admin sí puede
  assert.equal(t.pairs.length, 4);
  assert.ok(!('contact' in T.view(t, false).pairs[2]), 'el contacto solo lo ve el admin');
  assert.equal(T.view(t, true).pairs[2].contact, 'ext 123');
});

test('6 parejas: 5 jornadas de 3 partidas, todos contra todos una sola vez', () => {
  for (let k = 0; k < 200; k++) {
    const t = mk(6);
    T.generateLeague(t);
    assert.equal(t.status, 'liga');
    assert.equal(t.registrationOpen, false);
    const J = t.league.jornadas;
    assert.equal(J.length, 5);
    J.forEach(j => {
      assert.equal(j.matches.length, 3);
      assert.equal(j.rest, null);
      const ids = j.matches.flatMap(m => [m.a, m.b]);
      assert.equal(new Set(ids).size, 6, 'cada pareja juega exactamente una vez por jornada');
    });
    const seen = new Set();
    for (const m of T.leagueMatches(t)) {
      const key = [m.a, m.b].sort().join('|');
      assert.ok(!seen.has(key), 'nunca se repite un cruce');
      seen.add(key);
    }
    assert.equal(seen.size, 15);
    assert.ok(t.final && t.third);
    assert.equal(t.final.a, null);
  }
});

test('con número impar de parejas, en cada jornada descansa una', () => {
  const t = mk(5);
  T.generateLeague(t);
  assert.equal(t.league.jornadas.length, 5);
  const rests = t.league.jornadas.map(j => j.rest);
  assert.equal(new Set(rests).size, 5, 'cada pareja descansa una vez');
  assert.equal(T.leagueMatches(t).length, 10);
});

test('puntos por partida: gana 3, zapato 5, pierde con 50+ 1, pierde 0, W.O. 3/0', () => {
  const t = mk(4);
  T.generateLeague(t);
  const [m1, m2, m3, m4] = T.leagueMatches(t);
  T.setResult(t, m1.id, { scoreA: 100, scoreB: 30 });
  assert.deepEqual(T.matchPoints(t, m1), { a: 3, b: 0 });
  T.setResult(t, m2.id, { scoreA: 0, scoreB: 104 });
  assert.deepEqual(T.matchPoints(t, m2), { a: 0, b: 5 }, 'zapato');
  assert.ok(m2.result.zapato);
  T.setResult(t, m3.id, { scoreA: 101, scoreB: 50 });
  assert.deepEqual(T.matchPoints(t, m3), { a: 3, b: 1 }, 'perdió llegando a 50');
  T.setResult(t, m4.id, { winner: 'b', wo: true });
  assert.deepEqual(T.matchPoints(t, m4), { a: 0, b: 3 }, 'W.O.');
  const v = T.view(t, false);
  assert.deepEqual(v.league.jornadas.flatMap(j => j.matches).find(m => m.id === m2.id).points, { a: 0, b: 5 });
});

test('tabla de posiciones y desempates', () => {
  const t = mk(4);
  T.generateLeague(t);
  // P1 gana todo; P2, P3 y P4 quedan empatados a 3 puntos y 1 victoria
  play(t, 'Pareja 1', 'Pareja 2', 100, 20);
  play(t, 'Pareja 1', 'Pareja 3', 100, 20);
  play(t, 'Pareja 1', 'Pareja 4', 100, 20);
  play(t, 'Pareja 2', 'Pareja 3', 100, 40);   // P2 +60
  play(t, 'Pareja 3', 'Pareja 4', 100, 10);   // P3 +90
  play(t, 'Pareja 4', 'Pareja 2', 100, 45);   // P4 +55
  const st = T.standings(t);
  assert.equal(st[0].name, 'Pareja 1');
  assert.equal(st[0].pts, 9);
  assert.equal(st[0].pg, 3);
  // empate triple a 3 puntos y 1 victoria; enfrentamiento directo en la mini-liga también empata (3 c/u)
  // → decide la diferencia de tantos: P3 (+90-60-80... ) calculada sobre toda la liga
  const tied = st.slice(1).map(r => r.name);
  const dif = n => row(t, n).dif;
  assert.ok(dif(tied[0]) >= dif(tied[1]) && dif(tied[1]) >= dif(tied[2]), 'ordenados por diferencia de tantos');
  assert.equal(t.status, 'final', 'liga completa: pasa a la final');
  assert.equal(t.final.a, st[0].id);
  assert.equal(t.final.b, st[1].id);
  assert.equal(t.third.a, st[2].id);
  assert.equal(t.third.b, st[3].id);
});

test('el zapato pesa: con iguales victorias, quien dio zapato queda arriba', () => {
  const t = mk(4);
  T.generateLeague(t);
  play(t, 'Pareja 1', 'Pareja 2', 100, 0);   // zapato: +5
  play(t, 'Pareja 3', 'Pareja 4', 100, 30);  // +3
  assert.ok(row(t, 'Pareja 1').pts > row(t, 'Pareja 3').pts);
  assert.equal(row(t, 'Pareja 1').zg, 1);
  assert.equal(row(t, 'Pareja 2').zr, 1);
});

test('liga completa de 6 parejas → gran final 1º vs 2º a 200 y tercer lugar 3º vs 4º', () => {
  for (let k = 0; k < 100; k++) {
    const t = mk(6);
    T.generateLeague(t);
    for (const m of T.leagueMatches(t)) {
      const r = Math.random();
      if (r < 0.1) T.setResult(t, m.id, { winner: Math.random() < 0.5 ? 'a' : 'b', wo: true });
      else {
        const loser = r < 0.25 ? 0 : Math.floor(Math.random() * 100);
        T.setResult(t, m.id, Math.random() < 0.5 ? { scoreA: 100 + Math.floor(Math.random() * 20), scoreB: loser } : { scoreA: loser, scoreB: 100 + Math.floor(Math.random() * 20) });
      }
    }
    const st = T.standings(t);
    assert.equal(t.status, 'final');
    assert.deepEqual([t.final.a, t.final.b, t.third.a, t.third.b], st.slice(0, 4).map(r => r.id));
    // los puntos de la tabla suman exactamente lo que dieron las partidas
    const total = T.leagueMatches(t).reduce((s, m) => { const p = T.matchPoints(t, m); return s + p.a + p.b; }, 0);
    assert.equal(st.reduce((s, r) => s + r.pts, 0), total);
    assert.ok(st.every(r => r.pj === 5));
    // orden correcto
    for (let i = 1; i < st.length; i++) assert.ok(st[i - 1].pts >= st[i].pts);
    assert.equal(T.targetFor(t, 'FINAL'), 200);
    assert.equal(T.targetFor(t, 'P3'), 100);
    assert.equal(T.targetFor(t, 'J1P1'), 100);
    T.setResult(t, 'FINAL', { scoreA: 205, scoreB: 180 });
    assert.equal(t.status, 'final', 'falta el tercer lugar');
    T.setResult(t, 'P3', { scoreA: 40, scoreB: 101 });
    assert.equal(t.status, 'finalizado');
    assert.equal(t.champion, st[0].id);
    assert.match(t.log[t.log.length - 1].text, /campeón/);
  }
});

test('validaciones de resultados', () => {
  const t = mk(6);
  T.generateLeague(t);
  const m = T.leagueMatches(t)[0];
  assert.throws(() => T.setResult(t, 'FINAL', { scoreA: 200, scoreB: 0 }), /Todavía no se sabe/);
  assert.throws(() => T.setResult(t, m.id, { scoreA: 50, scoreB: 50 }), /empate/);
  assert.throws(() => T.setResult(t, m.id, { scoreA: -1, scoreB: 50 }), /entre 0 y 999/);
  assert.throws(() => T.setResult(t, m.id, { scoreA: 100, scoreB: 50, winner: 'b' }), /no coincide/);
  assert.throws(() => T.setResult(t, m.id, { wo: true }), /W\.O\./);
  assert.throws(() => T.setResult(t, 'J9P9', { scoreA: 1, scoreB: 0 }), /No existe/);
});

test('corregir un resultado recalcula la tabla y anula la final si cambian los clasificados', () => {
  const t = mk(4);
  T.generateLeague(t);
  play(t, 'Pareja 1', 'Pareja 2', 100, 10);
  play(t, 'Pareja 1', 'Pareja 3', 100, 10);
  play(t, 'Pareja 1', 'Pareja 4', 100, 10);
  play(t, 'Pareja 2', 'Pareja 3', 100, 10);
  play(t, 'Pareja 2', 'Pareja 4', 100, 10);
  play(t, 'Pareja 3', 'Pareja 4', 100, 10);
  assert.equal(t.final.a, id(t, 'Pareja 1'));
  assert.equal(t.final.b, id(t, 'Pareja 2'));
  T.setResult(t, 'FINAL', { scoreA: 200, scoreB: 100 });
  // corrección: en realidad P3 le ganó a P2 con zapato
  play(t, 'Pareja 2', 'Pareja 3', 0, 100);
  assert.equal(t.final.b, id(t, 'Pareja 3'));
  assert.equal(t.final.result, null, 'la final se anuló porque cambió un clasificado');
  assert.ok(t.log.some(l => /anuló/.test(l.text)));
  // reabrir una partida de liga devuelve el torneo a la fase de liga
  T.clearResult(t, T.leagueMatches(t)[0].id);
  assert.equal(t.status, 'liga');
  assert.equal(t.final.a, null);
});

test('programar fechas por partida y por jornada', () => {
  const t = mk(6);
  T.generateLeague(t);
  T.scheduleRound(t, 2, { date: 'Martes 15/12 12:30', place: 'Comedor' });
  assert.ok(t.league.jornadas[1].matches.every(m => m.date === 'Martes 15/12 12:30' && m.place === 'Comedor'));
  T.schedule(t, 'J2P1', { date: 'Miércoles 16/12', place: '' });
  assert.equal(T.findMatch(t, 'J2P1').date, 'Miércoles 16/12');
  assert.throws(() => T.scheduleRound(t, 9, { date: 'x' }), /No existe/);
});

test('horario automático: viernes 11/12, jornada en la mañana y otra en la tarde, saltando el fin de semana', () => {
  const t = mk(6);
  T.generateLeague(t);
  T.scheduleAll(t, { start: '2026-12-11', slots: T.defaultPlan().slots });
  const dates = t.league.jornadas.map(j => j.matches[0].date);
  assert.deepEqual(dates, [
    'Viernes 11/12 · 10:00 a 10:45', 'Viernes 11/12 · 3:00 a 3:45',
    'Lunes 14/12 · 10:00 a 10:45', 'Lunes 14/12 · 3:00 a 3:45',
    'Martes 15/12 · 10:00 a 10:45',
  ]);
  assert.ok(t.league.jornadas.every(j => j.matches.every(m => m.date === j.matches[0].date)), 'las 3 partidas de la jornada a la vez');
  assert.equal(t.final.date, 'Martes 15/12 · 3:00 a 4:15');
  assert.equal(t.third.date, t.final.date);
  // cada horario cae dentro del horario de trabajo (8:00–12:30 y 14:10–17:00)
  const inWork = (a, b) => (a >= 480 && b <= 750) || (a >= 850 && b <= 1020);
  const plan = t.cfg.plan;
  for (const s of plan.slots) {
    const [h, m] = s.split(':').map(Number), a = h * 60 + m;
    assert.ok(inWork(a, a + plan.leagueMin) && inWork(a, a + plan.finalMin), `${s} fuera del horario`);
  }
  assert.throws(() => T.scheduleAll(t, { start: 'mañana' }), /inválida/);
});

test('no se puede borrar parejas con la liga en marcha; deshacer el calendario', () => {
  const t = mk(6);
  T.generateLeague(t);
  assert.throws(() => T.removePair(t, t.pairs[0].id), /liga en marcha/);
  assert.throws(() => T.configure(t, { registrationOpen: true }), /liga ya empezó/);
  assert.throws(() => T.generateLeague(t), /ya está armada/);
  T.editPair(t, t.pairs[0].id, { p1: 'Sustituto' }); // sustituir un jugador sí
  assert.equal(t.pairs[0].p1, 'Sustituto');
  T.resetLeague(t);
  assert.equal(t.status, 'inscripcion');
  T.removePair(t, t.pairs[0].id);
  assert.equal(t.pairs.length, 5);
  assert.throws(() => T.generateLeague(mk(2)), /al menos 3/);
});

test('el torneo se guarda y se recupera tal cual tras reiniciar el servidor', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'torneo-')), 'store.json');
  const store = new FileStore(file);
  await store.init();
  const svc = new TournamentService(store, { openRoom: () => 'ABCD' });
  svc.t = mk(6);
  T.generateLeague(svc.t);
  T.setResult(svc.t, 'J1P1', { scoreA: 100, scoreB: 0 });
  T.scheduleRound(svc.t, 2, { date: 'Mañana 12:00', place: 'Sala 3' });
  await svc.save();
  // "reinicio": otro almacenamiento leyendo el mismo archivo
  const store2 = new FileStore(file);
  await store2.init();
  const svc2 = new TournamentService(store2, { openRoom: () => 'ABCD' });
  await svc2.load();
  const { rev: r2, ...a } = svc2.t, { rev: r1, ...b } = JSON.parse(JSON.stringify(svc.t));
  assert.deepEqual(a, b);
  assert.ok(r2 > r1, 'cada guardado sube la versión');
  assert.equal((await store2.keys('torneo:copia:')).length, 1, 'hay copia diaria');
  // resultado que llega de una sala en línea
  const m = T.findMatch(svc2.t, 'J1P2');
  await svc2.fromRoom(m.id, m.a, m.b, 1, [64, 101]);
  assert.equal(m.result.winner, 'b');
  assert.equal(m.result.by, 'sala');
  // no se pisa un resultado ya cargado
  await svc2.fromRoom(m.id, m.a, m.b, 0, [101, 0]);
  assert.equal(m.result.winner, 'b');
});

test('el sorteo del calendario es justo: cualquier pareja puede jugar en cualquier jornada contra cualquiera', () => {
  const N = 3000, firstRival = new Map();
  for (let k = 0; k < N; k++) {
    const t = mk(6);
    T.generateLeague(t);
    const p1 = id(t, 'Pareja 1');
    const m = t.league.jornadas[0].matches.find(x => x.a === p1 || x.b === p1);
    const rival = t.pairs.find(p => p.id === (m.a === p1 ? m.b : m.a)).name;
    firstRival.set(rival, (firstRival.get(rival) || 0) + 1);
  }
  const counts = [...firstRival.values()];
  assert.equal(counts.length, 5);
  const chi = counts.reduce((s, c) => s + (c - N / 5) ** 2 / (N / 5), 0);
  assert.ok(chi < 18.47, `chi2 ${chi}`); // 4 g.l., p=0.001
});

test('si el servidor se reinicia y pierde todo, se recupera con la copia firmada de un navegador', async () => {
  const { snapshot, verifySnapshot } = require('../server/tournament-api');
  const mkSvc = async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'torneo-')), 'store.json');
    const st = new FileStore(file); await st.init();
    return new TournamentService(st, { openRoom: () => 'ABCD' });
  };
  // servidor original: liga sorteada, resultados, clave cambiada por el admin
  const svc = await mkSvc();
  svc.t = mk(6);
  T.generateLeague(svc.t);
  T.setResult(svc.t, 'J1P1', { scoreA: 100, scoreB: 0 });
  T.setResult(svc.t, 'J1P2', { scoreA: 40, scoreB: 102 });
  svc.t.admin = T.hashPassword('mi-clave-nueva');
  await svc.save();
  const pub = snapshot(svc.t, false), adm = snapshot(svc.t, true);
  const pd = JSON.parse(pub.payload);
  assert.ok(!('admin' in pd) && !('sessions' in pd) && pd.pairs.every(p => !('contact' in p)), 'la copia pública no lleva clave ni contactos');
  assert.ok(verifySnapshot(adm).admin, 'la del admin sí lleva la clave cifrada');

  // reinicio: servidor vacío que arranca con el respaldo básico (sin resultados, clave temporal)
  const fresh = await mkSvc();
  fresh.t = JSON.parse(JSON.stringify(BASE));
  fresh.t.name = svc.t.name;
  fresh.t.pairs = JSON.parse(JSON.stringify(svc.t.pairs));
  fresh.t.rev = 1;
  fresh.t.fromSeed = true; // arrancó desde el respaldo automático
  // una copia falsificada (cambiando un resultado) se rechaza
  const forged = { ...pub, payload: pub.payload.replace('"scoreA":100', '"scoreA":1') };
  await assert.rejects(fresh.recover(forged), /Copia inválida/);
  // la copia pública recupera calendario y resultados
  assert.equal(await fresh.recover(pub), true);
  assert.equal(T.findMatch(fresh.t, 'J1P1').result.scoreA, 100);
  assert.deepEqual(T.standings(fresh.t), T.standings(svc.t));
  // una copia vieja ya no se aplica (la versión del servidor es más nueva)
  assert.equal(await fresh.recover(pub), false);
  // la copia del admin (más nueva) además devuelve su clave
  svc.t.log.push({ at: 'x', text: 'y' }); await svc.save();
  assert.equal(await fresh.recover(snapshot(svc.t, true)), true);
  assert.ok(T.checkPassword(fresh.t, 'mi-clave-nueva'));
});

test('copia cifrada para GitHub: solo el servidor la puede leer y no se puede alterar', () => {
  const { encryptDoc, decryptDoc } = require('../server/tournament-api');
  const t = mk(6);
  T.generateLeague(t);
  T.setResult(t, 'J1P1', { scoreA: 100, scoreB: 7 });
  t.rev = 12;
  const blob = encryptDoc(t);
  assert.equal(blob.rev, 12);
  assert.equal(blob.name, t.name);
  assert.ok(!blob.data.includes('Pareja') && !JSON.stringify(blob).includes(t.admin.hash), 'no se ve nada en claro');
  const back = decryptDoc(blob);
  assert.equal(T.findMatch(back, 'J1P1').result.scoreB, 7);
  assert.equal(back.admin.hash, t.admin.hash, 'incluye la clave del admin (cifrada)');
  const tampered = { ...blob, data: Buffer.from(Buffer.from(blob.data, 'base64').map((x, i) => (i === 5 ? x ^ 1 : x))).toString('base64') };
  assert.equal(decryptDoc(tampered), null, 'si alguien la toca, se rechaza');
});

test('marcador presencial: se guarda en la partida y se valida', () => {
  const t = mk(4);
  T.generateLeague(t);
  for (const m of T.leagueMatches(t)) T.setResult(t, m.id, { scoreA: 100, scoreB: 10 });
  T.setCarry(t, 'FINAL', { a: 118, b: 86 });
  assert.deepEqual(T.findMatch(t, 'FINAL').carry, { a: 118, b: 86 });
  assert.throws(() => T.setCarry(t, 'FINAL', { a: 200, b: 0 }), /entre 0 y 199/);
  T.setResult(t, 'FINAL', { scoreA: 203, scoreB: 150 });
  assert.throws(() => T.setCarry(t, 'FINAL', { a: 1, b: 1 }), /ya tiene resultado/);
});
