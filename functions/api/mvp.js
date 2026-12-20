// functions/api/mvp.js — Cloudflare Pages Function
// 베어스 로그 '1경기 1표 MVP 투표' 실시간 공유 집계 (KV binding: env.BEARS_LOG_KV)
//
//   GET  /api/mvp?game={gameId}
//     -> 200 { ok:true, gameId, counts:{ playerName:n, ... }, total:n, kvBound:true }
//   POST /api/mvp   { gameId, player, prevPlayer?, voterId }
//     -> 200 { ok:true, gameId, counts, total, myVote:player, kvBound:true }
//
// - KV keys:
//     mvp:{gameId}        -> { playerName: count, ... }   (non-negative ints)
//     mvp_voters:{gameId} -> { voterId: playerName, ... } (1경기 1표 강제)
// - env.BEARS_LOG_KV 가 아직 바인딩되지 않았으면 503 { ok:false, error:"kv_not_bound" }
//   → 프런트(app.js)는 조용히 localStorage(기기 저장) 모드로 자동 폴백한다.
// - voterId(브라우저 localStorage) 당 1경기 1표:
//     · 같은 voterId + 같은 player 재전송(더블클릭) → 변화 없음(idempotent, 절대 inflate 안 됨)
//     · 같은 voterId 가 다른 player 선택 → 기존 표 -1, 새 표 +1 로 깔끔하게 이동
//     · 서버에 voter 기록이 없고 prevPlayer 가 오면 그 표를 -1(clamp>=0) 후 새 표 +1
// - 모든 카운트는 0 미만으로 내려가지 않게 clamp.

const GAME_RE = /^[0-9A-Za-z_-]{4,40}$/;
const VOTER_RE = /^[0-9A-Za-z_-]{8,64}$/;
const PLAYER_MAX = 30;
const MAX_COUNT = 1000000;
const KV_COUNTS = "mvp:";
const KV_VOTERS = "mvp_voters:";

// isolate 로컬(메모리) 버스트 가드 — KV 쓰기를 쓰지 않는 초경량 레이트리밋
const RL_WINDOW_MS = 10000;
const RL_MAX = 30;
const rlBuckets = new Map();

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const gameId = String(url.searchParams.get("game") || url.searchParams.get("gameId") || "");
  if (!GAME_RE.test(gameId)) return json({ ok: false, error: "bad_game" }, 400);
  if (!env || !env.BEARS_LOG_KV) return json({ ok: false, error: "kv_not_bound" }, 503);

  try {
    const counts = await readCounts(env.BEARS_LOG_KV, gameId);
    return json({ ok: true, gameId, counts, total: totalOf(counts), kvBound: true });
  } catch (e) {
    return json({ ok: false, error: "kv_error" }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env || !env.BEARS_LOG_KV) return json({ ok: false, error: "kv_not_bound" }, 503);

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  if (!body || typeof body !== "object") return json({ ok: false, error: "bad_json" }, 400);

  const gameId = String(body.gameId || "");
  if (!GAME_RE.test(gameId)) return json({ ok: false, error: "bad_game" }, 400);

  const player = sanitizePlayer(body.player);
  if (!player) return json({ ok: false, error: "bad_player" }, 400);

  const voterId = String(body.voterId || "");
  if (!VOTER_RE.test(voterId)) return json({ ok: false, error: "bad_voter" }, 400);

  const prevPlayer = sanitizePlayer(body.prevPlayer);

  if (rateLimited(request, gameId)) {
    return json({ ok: false, error: "rate_limited" }, 429, { "retry-after": "10" });
  }

  try {
    const kv = env.BEARS_LOG_KV;
    const counts = await readCounts(kv, gameId);
    const voters = await readVoters(kv, gameId);
    const existing = typeof voters[voterId] === "string" ? sanitizePlayer(voters[voterId]) : "";

    if (existing && existing === player) {
      // 더블클릭·재전송: 이미 같은 선택 — 아무것도 더하지 않고 현재 집계만 돌려준다.
      return json({ ok: true, gameId, counts, total: totalOf(counts), myVote: player, kvBound: true });
    }

    if (existing) {
      // 같은 유권자가 다른 선수로 변경 — 기존 표 -1, 새 표 +1
      if (counts[existing]) counts[existing] = Math.max(0, counts[existing] - 1);
      counts[player] = Math.min(MAX_COUNT, (counts[player] || 0) + 1);
    } else {
      // 서버에 기록이 없는 유권자(예: 이전에 기기 저장으로만 투표했던 표) — prevPlayer 가 오면 그 표를 회수
      if (prevPlayer && prevPlayer !== player && counts[prevPlayer]) {
        counts[prevPlayer] = Math.max(0, counts[prevPlayer] - 1);
      }
      counts[player] = Math.min(MAX_COUNT, (counts[player] || 0) + 1);
    }

    for (const k of Object.keys(counts)) { if (!counts[k]) delete counts[k]; }
    voters[voterId] = player;

    await Promise.all([
      kv.put(KV_COUNTS + gameId, JSON.stringify(counts)),
      kv.put(KV_VOTERS + gameId, JSON.stringify(voters)),
    ]);
    return json({ ok: true, gameId, counts, total: totalOf(counts), myVote: player, kvBound: true });
  } catch (e) {
    return json({ ok: false, error: "kv_error" }, 500);
  }
}

function sanitizePlayer(v) {
  if (v == null) return "";
  return String(v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, PLAYER_MAX);
}

async function readCounts(kv, gameId) {
  const raw = await readJSON(kv, KV_COUNTS + gameId);
  return cleanCounts(raw);
}

function cleanCounts(src) {
  const out = {};
  if (!src || typeof src !== "object" || Array.isArray(src)) return out;
  for (const k of Object.keys(src)) {
    const name = sanitizePlayer(k);
    if (!name) continue;
    const n = Number(src[k]);
    if (Number.isFinite(n) && n > 0) out[name] = Math.min(MAX_COUNT, Math.floor(n));
  }
  return out;
}

async function readVoters(kv, gameId) {
  const raw = await readJSON(kv, KV_VOTERS + gameId);
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const k of Object.keys(raw)) {
    if (VOTER_RE.test(k) && typeof raw[k] === "string") out[k] = sanitizePlayer(raw[k]);
  }
  return out;
}

async function readJSON(kv, key) {
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (e) {
    return null;
  }
}

function totalOf(counts) {
  return Object.keys(counts).reduce(function (a, k) { return a + (counts[k] || 0); }, 0);
}

function rateLimited(request, bucketKey) {
  const headers = (request && request.headers) || null;
  const ip = (headers && (headers.get("cf-connecting-ip") || headers.get("x-forwarded-for"))) || "local";
  const k = ip + "|" + bucketKey;
  const now = Date.now();
  let arr = rlBuckets.get(k);
  if (!arr) { arr = []; rlBuckets.set(k, arr); }
  while (arr.length && now - arr[0] > RL_WINDOW_MS) arr.shift();
  if (arr.length >= RL_MAX) return true;
  arr.push(now);
  if (rlBuckets.size > 4000) rlBuckets.clear();
  return false;
}

function json(obj, status = 200, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: Object.assign(
      { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      extraHeaders || {}
    ),
  });
}
