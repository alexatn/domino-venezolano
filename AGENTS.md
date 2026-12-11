# Dominó venezolano multijugador

- Stack: Node (>=18) + Socket.IO 4.8.1 on the server, plain HTML/CSS/JS on the client (no build step).
- `server/index.js`: HTTP server for static files (`public/`) + Socket.IO; `/health` for Render; `/sala/XXXX` serves `index.html`.
- `server/room.js`: authoritative game state per room (seats, bots, turns, timers, chat). Rooms live only in memory.
- `public/rules.js`: rules shared by server and browser (UMD). `public/client.js`: UI, animations, "tirar duro" effect.
- Seats 0 and 2 = pair 1, seats 1 and 3 = pair 2. Turn order is (seat + 1) % 4 (counterclockwise on screen).

## Venezuelan rules implemented (see `public/rules.js`, verified by `tests/`)
- Shuffle: Fisher–Yates with crypto RNG (`randomInt` uses rejection sampling). Deal 28 tiles, 7 each, no boneyard; `reparto` = `una` (round-robin) or `siete`.
- First hand: holder of 6-6 ("la cochina") must open with it (`salida: 'cochina'`), or `sorteo` (highest pips, double wins ties, tied players redraw).
- Next hands: `rotacion: 'turno'` (to the right of previous opener) or `ganador` (winner; tranque → lowest of winning pair; tied tranque → same opener).
- Domino: winning pair scores only the two opponents' pips. Tranque: detected right after the blocking tile; pairs sum their pips, lower pair scores the other pair's total; tie → nobody scores.
- Capicúa is not Venezuelan: optional house rule (+25), off by default. Zapato announced, no extra points.

## Tournament (`/torneo`) and persistence
- League (round robin) + grand final: `server/tournament.js` (pure logic), `server/tournament-api.js` (HTTP API, saving), `public/torneo.*` (page).
- Tournament rooms: players identify with "¿Quién eres?"; no bots; no autoplay (game pauses while someone is away); results saved only with the 4 registered players.
- Storage: Postgres if `DATABASE_URL`, else file `data/store.json` (ephemeral on Render free). Recovery layers on startup/visit:
  1. `server/seed-torneo.json` (pairs + drawn calendar; refresh it from the live API before every deploy, since deploys wipe the disk).
  2. Encrypted copy in branch `respaldo` (`torneo.json`, AES-256-GCM keyed by `RENDER_SERVICE_ID`), uploaded every 10 min by the Windows scheduled task "Domino - respaldo del torneo" (`scripts/respaldo-local.js`, copy in `%LOCALAPPDATA%\domino-respaldo`). The GitHub Actions workflow `respaldo.yml` does the same but is disabled (account billing lock).
  3. Signed snapshots kept in browsers (`localStorage`), sent back via `/api/torneo/recuperar`.
- Server pings itself every 10 min (`RENDER_EXTERNAL_URL`) to avoid Render sleep.

## Commands
- Tests: `npm test` (node:test; includes statistical shuffle checks and 3000 simulated matches).
- Install: `npm install`
- Run locally: `npm start` (port `PORT`, default 3000). `TURN_MS` env var shortens the turn timer for tests.
- Deploy: Render web service defined in `render.yaml` (free plan, `npm ci` / `npm start`).
