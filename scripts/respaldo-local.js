'use strict';
/* Respaldo del torneo desde esta laptop (tarea programada de Windows cada 10 minutos).
   1. Descarga la copia cifrada del servidor (/api/torneo/cifrado). Solo el servidor puede leerla.
   2. Si es más nueva que la guardada, la sube a la rama `respaldo` de GitHub: si el servidor de
      Render se reinicia y pierde los datos, al arrancar se recupera desde ahí.
   3. Guarda además un historial local de versiones en %LOCALAPPDATA%\domino-respaldo\historial. */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const SERVER = 'https://domino-venezolano.onrender.com/api/torneo/cifrado';
const REPO_URL = 'https://github.com/alexatn/domino-venezolano.git';
const GH = 'C:/Program Files/GitHub CLI/gh.exe';
const DIR = path.join(process.env.LOCALAPPDATA || __dirname, 'domino-respaldo');
const REPO = path.join(DIR, 'repo');
const HIST = path.join(DIR, 'historial');
const LOG = path.join(DIR, 'respaldo.log');

fs.mkdirSync(HIST, { recursive: true });
function log(msg) {
  const line = `${new Date().toLocaleString('es-VE')}  ${msg}\n`;
  fs.appendFileSync(LOG, line);
  try { const s = fs.readFileSync(LOG, 'utf8').split('\n'); if (s.length > 2000) fs.writeFileSync(LOG, s.slice(-1500).join('\n')); } catch { /* */ }
}
const git = (args, cwd = REPO) => execFileSync('git', ['-c', 'credential.helper=', '-c', `credential.helper=!'${GH}' auth git-credential`, ...args], { cwd, stdio: 'pipe', windowsHide: true }).toString();

async function download() {
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(SERVER, { signal: AbortSignal.timeout(90000) });
      if (r.ok) return await r.json();
    } catch { /* el servidor puede estar despertando */ }
    await new Promise(r => setTimeout(r, 20000));
  }
  return null;
}

(async () => {
  try {
    if (!fs.existsSync(path.join(REPO, '.git'))) git(['clone', '--branch', 'respaldo', '--single-branch', REPO_URL, REPO], DIR);
    git(['pull', '--ff-only', '-q']);
    const blob = await download();
    if (!blob || !blob.data) return log('El servidor no respondió; se intenta en 10 minutos');
    if (blob.fromSeed) return log('El servidor está recién reiniciado (solo respaldo básico): no se pisa la copia buena');
    const file = path.join(REPO, 'torneo.json');
    const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { rev: 0 };
    if ((blob.rev || 0) <= (old.rev || 0)) return log(`Sin cambios (versión ${old.rev})`);
    fs.writeFileSync(file, JSON.stringify(blob));
    fs.writeFileSync(path.join(HIST, `torneo-v${String(blob.rev).padStart(5, '0')}.json`), JSON.stringify(blob));
    git(['add', 'torneo.json']);
    git(['-c', 'user.name=respaldo-torneo', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-q', '-m', `Respaldo del torneo (versión ${blob.rev})`]);
    git(['push', '-q', 'origin', 'respaldo']);
    log(`Copia subida a GitHub: versión ${blob.rev}`);
  } catch (e) {
    log(`Error: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
})();
