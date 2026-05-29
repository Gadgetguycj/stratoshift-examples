'use strict';
// Stratoshift Arena — real-time multiplayer .io-style game.
// A single HTTP server serves the static client AND hosts the websocket game loop.
// Multiple browser clients connect, each controls a blob; players move with WASD/arrows,
// eat food pellets to grow, and collide with other players. All state is server-authoritative
// and broadcast to every client at ~20Hz. This exercises the platform's networking/LB path:
// every connected client shares one room hosted by this pod.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const SCOREBOARD_URL = process.env.SCOREBOARD_URL || ''; // optional API service for persistent high scores

const WORLD = { w: 2000, h: 2000 };
const TICK_MS = 50; // 20 Hz
const FOOD_TARGET = 220;
const START_RADIUS = 16;

/** @type {Map<string, any>} */
const players = new Map();
const food = [];
let nextFoodId = 1;

function rand(min, max) { return min + Math.random() * (max - min); }
function spawnFood() {
  food.push({ id: nextFoodId++, x: rand(0, WORLD.w), y: rand(0, WORLD.h), r: 6, c: `hsl(${(Math.random()*360)|0} 80% 60%)` });
}
for (let i = 0; i < FOOD_TARGET; i++) spawnFood();

function radiusToMass(r) { return Math.PI * r * r; }
function massToRadius(m) { return Math.sqrt(m / Math.PI); }

const COLORS = ['#ff5d5d','#5dff8f','#5db8ff','#ffd75d','#d65dff','#5dffe0','#ff995d','#9bff5d'];
let colorIx = 0;

function addPlayer(ws) {
  const id = Math.random().toString(36).slice(2, 10);
  const p = {
    id, ws,
    name: 'anon',
    x: rand(200, WORLD.w - 200),
    y: rand(200, WORLD.h - 200),
    r: START_RADIUS,
    color: COLORS[(colorIx++) % COLORS.length],
    vx: 0, vy: 0,
    score: 0,
    alive: true,
  };
  players.set(id, p);
  return p;
}

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const p of players.values()) {
    if (p.ws.readyState === 1) p.ws.send(msg);
  }
}

async function postScore(name, score) {
  if (!SCOREBOARD_URL) return;
  try {
    const u = new URL('/scores', SCOREBOARD_URL);
    const body = JSON.stringify({ name, score, game: 'arena' });
    const mod = u.protocol === 'https:' ? require('https') : require('http');
    const req = mod.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } });
    req.on('error', () => {});
    req.write(body); req.end();
  } catch (_) {}
}

// ---- game loop ----
setInterval(() => {
  // move players toward their target
  for (const p of players.values()) {
    if (!p.alive) continue;
    const speed = Math.max(1.4, 6.5 - p.r * 0.03);
    p.x = Math.max(p.r, Math.min(WORLD.w - p.r, p.x + p.vx * speed));
    p.y = Math.max(p.r, Math.min(WORLD.h - p.r, p.y + p.vy * speed));
  }
  // eat food
  for (const p of players.values()) {
    if (!p.alive) continue;
    for (let i = food.length - 1; i >= 0; i--) {
      const f = food[i];
      const dx = f.x - p.x, dy = f.y - p.y;
      if (dx*dx + dy*dy < (p.r + f.r) * (p.r + f.r)) {
        p.r = massToRadius(radiusToMass(p.r) + radiusToMass(f.r) * 0.9);
        p.score += 1;
        food.splice(i, 1);
      }
    }
  }
  while (food.length < FOOD_TARGET) spawnFood();
  // player vs player: bigger eats smaller (must be >15% bigger and overlapping center)
  const arr = [...players.values()].filter(p => p.alive);
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      const a = arr[i], b = arr[j];
      if (!a.alive || !b.alive) continue;
      const dx = a.x - b.x, dy = a.y - b.y;
      const dist = Math.sqrt(dx*dx + dy*dy);
      const big = a.r >= b.r ? a : b, small = a.r >= b.r ? b : a;
      if (dist < big.r && big.r > small.r * 1.15) {
        big.r = massToRadius(radiusToMass(big.r) + radiusToMass(small.r));
        big.score += Math.round(small.score / 2) + 5;
        small.alive = false;
        postScore(small.name, small.score);
        if (small.ws.readyState === 1) small.ws.send(JSON.stringify({ t: 'dead', by: big.name, score: small.score }));
      }
    }
  }
  // broadcast state
  const state = {
    t: 'state',
    world: WORLD,
    players: [...players.values()].filter(p => p.alive).map(p => ({ id: p.id, n: p.name, x: Math.round(p.x), y: Math.round(p.y), r: Math.round(p.r), c: p.color, s: p.score })),
    food: food.map(f => ({ id: f.id, x: f.x|0, y: f.y|0, r: f.r, c: f.c })),
  };
  broadcast(state);
}, TICK_MS);

// ---- static client ----
const CLIENT = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

const server = http.createServer((req, res) => {
  if (req.url === '/healthz' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, players: players.size, food: food.length, uptime: process.uptime() }));
  }
  if (req.url === '/' || req.url.startsWith('/?') || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(CLIENT);
  }
  res.writeHead(404); res.end('not found');
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  const p = addPlayer(ws);
  ws.send(JSON.stringify({ t: 'welcome', id: p.id, world: WORLD, color: p.color }));
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const me = players.get(p.id);
    if (!me) return;
    if (m.t === 'name' && typeof m.name === 'string') me.name = m.name.slice(0, 16).replace(/[<>]/g, '') || 'anon';
    if (m.t === 'move' && typeof m.dx === 'number' && typeof m.dy === 'number') {
      const len = Math.hypot(m.dx, m.dy) || 1;
      me.vx = m.dx / len; me.vy = m.dy / len;
    }
    if (m.t === 'respawn' && !me.alive) {
      me.alive = true; me.r = START_RADIUS; me.score = 0;
      me.x = rand(200, WORLD.w - 200); me.y = rand(200, WORLD.h - 200);
    }
  });
  ws.on('close', () => { players.delete(p.id); });
  ws.on('error', () => { players.delete(p.id); });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Stratoshift Arena listening on :${PORT} (ws path /ws). scoreboard=${SCOREBOARD_URL || 'none'}`);
});
