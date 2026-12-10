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

## Commands
- Tests: `npm test` (node:test; includes statistical shuffle checks and 3000 simulated matches).
- Install: `npm install`
- Run locally: `npm start` (port `PORT`, default 3000). `TURN_MS` env var shortens the turn timer for tests.
- Deploy: Render web service defined in `render.yaml` (free plan, `npm ci` / `npm start`).
