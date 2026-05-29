'use strict';
// Stratoshift Scoreboard API — a small dependency-free REST/JSON service.
// Endpoints:
//   GET  /healthz            -> {ok:true,...}
//   GET  /                   -> service info JSON
//   GET  /scores             -> top scores (optional ?game=&limit=)
//   POST /scores             -> {name, score, game} record a score
//   GET  /scores/:game/top   -> top score for a game
//   GET  /stats              -> aggregate stats
// Persists to disk if SCOREBOARD_DATA is set (e.g. a mounted volume), else in-memory.

const http = require('http');
const fs = require('fs');

const PORT = process.env.PORT || 8080;
const DATA_FILE = process.env.SCOREBOARD_DATA || '';

/** @type {{id:number,name:string,score:number,game:string,ts:string}[]} */
let scores = [];
let nextId = 1;

if (DATA_FILE && fs.existsSync(DATA_FILE)) {
  try { const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); scores = d.scores || []; nextId = d.nextId || (scores.length + 1); } catch (_) {}
}
function persist() {
  if (!DATA_FILE) return;
  try { fs.writeFileSync(DATA_FILE, JSON.stringify({ scores, nextId })); } catch (_) {}
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve(null); } });
  });
}

const startedAt = new Date().toISOString();

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, {});

  if (p === '/healthz' || p === '/health') {
    return send(res, 200, { ok: true, service: 'scoreboard-api', records: scores.length, uptime: process.uptime(), persistent: !!DATA_FILE });
  }
  if (p === '/' && req.method === 'GET') {
    return send(res, 200, {
      service: 'stratoshift-scoreboard-api', version: '1.0.0', startedAt,
      endpoints: ['GET /healthz', 'GET /scores', 'POST /scores {name,score,game}', 'GET /scores/:game/top', 'GET /stats'],
      records: scores.length,
    });
  }
  if (p === '/scores' && req.method === 'GET') {
    const game = u.searchParams.get('game');
    const limit = Math.min(parseInt(u.searchParams.get('limit') || '20', 10) || 20, 100);
    let list = scores.slice();
    if (game) list = list.filter(s => s.game === game);
    list.sort((a, b) => b.score - a.score);
    return send(res, 200, { count: list.length, top: list.slice(0, limit) });
  }
  if (p === '/scores' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || typeof body.score !== 'number') return send(res, 400, { error: 'score (number) required' });
    const rec = {
      id: nextId++,
      name: String(body.name || 'anon').slice(0, 24),
      score: Math.max(0, Math.floor(body.score)),
      game: String(body.game || 'default').slice(0, 32),
      ts: new Date().toISOString(),
    };
    scores.push(rec);
    if (scores.length > 5000) scores = scores.slice(-5000);
    persist();
    return send(res, 201, { ok: true, record: rec });
  }
  const m = p.match(/^\/scores\/([^/]+)\/top$/);
  if (m && req.method === 'GET') {
    const list = scores.filter(s => s.game === m[1]).sort((a, b) => b.score - a.score);
    return send(res, 200, { game: m[1], top: list[0] || null });
  }
  if (p === '/stats' && req.method === 'GET') {
    const games = {};
    for (const s of scores) { games[s.game] = games[s.game] || { count: 0, max: 0 }; games[s.game].count++; games[s.game].max = Math.max(games[s.game].max, s.score); }
    return send(res, 200, { totalRecords: scores.length, games });
  }
  send(res, 404, { error: 'not found', path: p });
});

server.listen(PORT, '0.0.0.0', () => console.log(`scoreboard-api listening on :${PORT} persistent=${!!DATA_FILE}`));
