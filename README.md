# stratoshift-examples

Example apps deployed on **Stratoshift** (GalaxyGate's Railway-equivalent PaaS).

- `game/` — **Stratoshift Arena**: a real-time multiplayer .io-style blob arena (Node + `ws`). Serves a static client and a websocket game loop; many clients share one room. Exercises the platform's load-balancer / multiplayer networking.
- `api/`  — **Scoreboard API**: a dependency-free REST/JSON service the game posts high scores to (`/scores`, `/stats`, `/healthz`).

Each app ships a `Dockerfile`; Stratoshift builds and runs them.
