# Dominó venezolano multijugador

- Stack: Node (>=18) + Socket.IO 4.8.1 on the server, plain HTML/CSS/JS on the client (no build step).
- `server/index.js`: HTTP server for static files (`public/`) + Socket.IO; `/health` for Render; `/sala/XXXX` serves `index.html`.
- `server/room.js`: authoritative game state per room (seats, bots, turns, timers, chat). Rooms live only in memory.
- `public/rules.js`: rules shared by server and browser (UMD). `public/client.js`: UI, animations, "tirar duro" effect.
- Seats 0 and 2 = pair 1, seats 1 and 3 = pair 2. Turn order is (seat + 1) % 4 (counterclockwise on screen).

## Commands
- Install: `npm install`
- Run locally: `npm start` (port `PORT`, default 3000). `TURN_MS` env var shortens the turn timer for tests.
- Deploy: Render web service defined in `render.yaml` (free plan, `npm ci` / `npm start`).
