// functions/api/reactions.js — Cloudflare Pages Function
// 베어스 로그 공감 리액션 7종 실시간 공유 집계 (KV binding: env.BEARS_LOG_KV)
//
//   GET  /api/reactions?game={gameId}
//     -> 200 { ok:true, gameId, counts:{ fire:n, heart:n, popcorn:n, lol:n, tear:n, cheer:n, sigh:n }, kvBound:true }
//   POST /api/reactions   { gameId, key, delta: 1 | -1 }
//     -> 200 { ok:true, gameId, counts, kvBound:true }
//
// - KV key: rx:{gameId}  (JSON object of the 7 reaction counts, non-negative ints)
// - env.BEARS_LOG_KV 가 아직 바인딩되지 않았으면 503 { ok:false, error:"kv_not_bound" }
//   → 프런트(app.js)는 조용히 localStorage(기기 저장) 모드로 자동 폴백한다.
// - delta 는 정확히 1 또는 -1 만 허용, 카운트는 0 미만으로 내려가지 않게 clamp.
// - 프런트가 브라우저별 토글 상태(localStorage)를 추적해 on=+1 / off=-1 을 보낸다.
//   서버는 가벼운 버스트 가드(IP+경기+리액션 당 10초 60회)로 도배성 연타만 막는다.

const REACTIONS = ["fire", "heart", "popcorn", "lol", "tear", "cheer", "sigh"];
const GAME_RE = /^[0-9A-Za-z_-]{4,40}$/;
const KV_PREFIX = "rx:";
const MAX_COUNT = 1000000;

// isolate 로컬(메모리) 버스트 가드 — KV 쓰기를 쓰지 않는 초경량 레이트리밋
const RL_WINDOW_MS = 10000;
const RL_MAX = 60;
const rlBuckets = new Map();

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const gameId = String(url.searchParams.get("game") || url.searchParams.get("gameId") || "");
  if (!GAME_RE.test(gameId)) return json({ ok: false, error: "bad_game" }, 400);
  if (!env || !env.BEARS_LOG_KV) return json({ ok: false, error: "kv_not_bound" }, 503);

  try {
    const counts = await readCounts(env.BEARS_LOG_KV, gameId);
    return json({ ok: true, gameId, counts, kvBound: true });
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
  const key = String(body.key || "");
  const delta = body.delta;

  if (!GAME_RE.test(gameId)) return json({ ok: false, error: "bad_game" }, 400);
  if (!REACTIONS.includes(key)) return json({ ok: false, error: "bad_key" }, 400);
  if (delta !== 1 && delta !== -1) return json({ ok: false, error: "bad_delta" }, 400);

  if (rateLimited(request, gameId + ":" + key)) {
    return json({ ok: false, error: "rate_limited" }, 429, { "retry-after": "10" });
  }

  try {
    const kv = env.BEARS_LOG_KV;
    const counts = await readCounts(kv, gameId);
    const next = Math.max(0, Math.min(MAX_COUNT, (counts[key] || 0) + delta));
    counts[key] = next;
    await kv.put(KV_PREFIX + gameId, JSON.stringify(counts));
    return json({ ok: true, gameId, counts, kvBound: true });
  } catch (e) {
    return json({ ok: false, error: "kv_error" }, 500);
  }
}

async function readCounts(kv, gameId) {
  let src = {};
  try {
    const raw = await kv.get(KV_PREFIX + gameId);
    if (raw) {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) src = parsed;
    }
  } catch (e) {
    src = {};
  }
  const out = {};
  for (const r of REACTIONS) {
    const n = Number(src[r]);
    out[r] = Number.isFinite(n) && n > 0 ? Math.min(MAX_COUNT, Math.floor(n)) : 0;
  }
  return out;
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
