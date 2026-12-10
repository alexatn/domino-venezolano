'use strict';
/* Almacenamiento persistente clave → JSON.
   - Con DATABASE_URL (Render Postgres): tabla `kv` en Postgres. Sobrevive reinicios y despliegues.
   - Sin DATABASE_URL (en tu PC): archivo data/store.json (escritura atómica). */
const fs = require('fs');
const path = require('path');

class FileStore {
  constructor(file) { this.file = file; this.kind = 'archivo'; this.data = {}; }
  async init() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
  }
  async get(key) { return key in this.data ? JSON.parse(JSON.stringify(this.data[key])) : null; }
  async set(key, value) {
    this.data[key] = JSON.parse(JSON.stringify(value));
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
  async keys(prefix) { return Object.keys(this.data).filter(k => k.startsWith(prefix)).sort(); }
}

class PgStore {
  constructor(url) {
    const { Pool } = require('pg');
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    // en Render la URL interna (sin dominio) no usa SSL; la externa sí
    const ssl = host.includes('.') && !/^(localhost|127\.)/.test(host) ? { rejectUnauthorized: false } : false;
    this.pool = new Pool({ connectionString: url, ssl, max: 3, idleTimeoutMillis: 30000 });
    this.pool.on('error', e => console.error('Postgres:', e.message));
    this.kind = 'postgres';
  }
  async init() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS kv (
      key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
  }
  async get(key) {
    const r = await this.pool.query('SELECT value FROM kv WHERE key = $1', [key]);
    return r.rows[0] ? r.rows[0].value : null;
  }
  async set(key, value) {
    await this.pool.query(
      'INSERT INTO kv (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
      [key, JSON.stringify(value)]);
  }
  async keys(prefix) {
    const r = await this.pool.query('SELECT key FROM kv WHERE key LIKE $1 ORDER BY key', [prefix.replace(/[%_]/g, '\\$&') + '%']);
    return r.rows.map(x => x.key);
  }
}

async function createStore() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const s = new PgStore(url);
    for (let i = 1; ; i++) {
      try { await s.init(); console.log('Almacenamiento: Postgres'); return s; } catch (e) {
        if (i >= 5) throw e;
        console.error(`Postgres no responde (intento ${i}): ${e.message}`);
        await new Promise(r => setTimeout(r, 2000 * i));
      }
    }
  }
  const s = new FileStore(process.env.STORE_FILE || path.join(__dirname, '..', 'data', 'store.json'));
  await s.init();
  console.log(`Almacenamiento: archivo ${s.file}`);
  return s;
}

module.exports = { createStore, FileStore, PgStore };
