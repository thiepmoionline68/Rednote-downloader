// Xử lý API dùng chung cho Vercel (api/*.js) và máy chủ Node thường (server.js).
'use strict';
const { parse, RednoteError } = require('./core');

const CFG = {
  perMinute: +process.env.RATE_PER_MINUTE || 6,      // số lần phân tích tối đa / IP / phút
  perHour: +process.env.RATE_PER_HOUR || 40,         // ... / IP / giờ
  cacheMinutes: +process.env.CACHE_MINUTES || 60,    // giữ kết quả bao lâu
  cooldownMinutes: +process.env.BLOCK_COOLDOWN_MINUTES || 10, // nghỉ bao lâu khi Rednote chặn
  turnstileSecret: process.env.TURNSTILE_SECRET || '',
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
  trustProxy: process.env.VERCEL ? true : process.env.TRUST_PROXY === '1',
};

// ---- Giới hạn theo IP (trong bộ nhớ; trên serverless chỉ là "cố gắng hết sức") ----
const hits = new Map(); // ip -> number[] (mốc thời gian)
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  const lastMin = arr.filter((t) => now - t < 60_000).length;
  if (lastMin >= CFG.perMinute) return Math.ceil((60_000 - (now - arr.filter((t) => now - t < 60_000)[0])) / 1000);
  if (arr.length >= CFG.perHour) return Math.ceil((3600_000 - (now - arr[0])) / 1000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 10_000) hits.delete(hits.keys().next().value);
  return 0;
}

// ---- Bộ nhớ đệm: cùng một bài thì không gọi Rednote lại ----
const cache = new Map(); // key -> {at, data}
function cacheKey(share) {
  const m = String(share).match(/https?:\/\/[^\s"'<>，。！]+/i);
  if (!m) return null;
  try {
    const u = new URL(m[0]);
    const id = u.pathname.match(/([0-9a-f]{24})/i)?.[1];
    return id ? `note:${id}` : `url:${u.hostname}${u.pathname}`;
  } catch { return null; }
}
function cacheGet(key) {
  const e = key && cache.get(key);
  if (e && Date.now() - e.at < CFG.cacheMinutes * 60_000) return e.data;
  if (e) cache.delete(key);
  return null;
}
function cacheSet(key, data) {
  if (!key) return;
  cache.set(key, { at: Date.now(), data });
  cache.set(`note:${data.noteId}`, { at: Date.now(), data });
  while (cache.size > 1000) cache.delete(cache.keys().next().value);
}

// ---- "Cầu dao": khi Rednote chặn IP máy chủ thì ngừng gọi một lúc ----
let blockedUntil = 0;

async function verifyTurnstile(token, ip) {
  if (!CFG.turnstileSecret) return true;
  if (!token) return false;
  const body = new URLSearchParams({ secret: CFG.turnstileSecret, response: token, remoteip: ip });
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(8000) })
    .then((x) => x.json()).catch(() => ({ success: false }));
  return !!r.success;
}

function clientIp(req) {
  if (CFG.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
    if (req.headers['x-real-ip']) return String(req.headers['x-real-ip']);
  }
  return req.socket?.remoteAddress || 'unknown';
}

function send(res, code, data, headers = {}) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body; // Vercel đã parse sẵn
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let s = '';
  for await (const c of req) { s += c; if (s.length > 10_000) throw new RednoteError('Dữ liệu gửi lên quá lớn.'); }
  return s ? JSON.parse(s) : {};
}

/** POST /api/parse  body: {"share": "...", "token": "<turnstile>"} */
async function handleParse(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Chỉ hỗ trợ POST.' }, { allow: 'POST' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: 'Dữ liệu không hợp lệ.' }); }
  const share = String(body.share || '').slice(0, 2000).trim();
  if (!share) return send(res, 400, { error: 'Hãy dán link bài viết.' });

  const key = cacheKey(share);
  const cached = cacheGet(key);
  if (cached) return send(res, 200, { ...cached, cached: true });

  const ip = clientIp(req);
  const wait = rateLimited(ip);
  if (wait) return send(res, 429, { error: `Bạn thao tác quá nhanh. Thử lại sau ${wait} giây.` }, { 'retry-after': String(wait) });

  if (!(await verifyTurnstile(body.token, ip))) return send(res, 403, { error: 'Xác minh chống bot thất bại. Tải lại trang rồi thử lại.' });

  if (Date.now() < blockedUntil) {
    const mins = Math.ceil((blockedUntil - Date.now()) / 60_000);
    return send(res, 503, { error: `Máy chủ đang bị Rednote giới hạn tạm thời. Vui lòng thử lại sau khoảng ${mins} phút.` }, { 'retry-after': String(mins * 60) });
  }

  try {
    const note = await parse(share);
    const data = {
      noteId: note.noteId, type: note.type, title: note.title, author: note.author,
      url: note.url, media: note.media,
    };
    cacheSet(key, data);
    return send(res, 200, data);
  } catch (e) {
    if (e?.cause === 'blocked') {
      blockedUntil = Date.now() + CFG.cooldownMinutes * 60_000;
      console.warn(`[rednote] bị chặn, tạm ngừng ${CFG.cooldownMinutes} phút: ${e.message}`);
      return send(res, 503, { error: `Máy chủ đang bị Rednote giới hạn tạm thời. Vui lòng thử lại sau khoảng ${CFG.cooldownMinutes} phút.` });
    }
    if (e instanceof RednoteError) return send(res, 400, { error: e.message });
    console.error('[rednote] lỗi:', e);
    return send(res, 502, { error: 'Không kết nối được tới Rednote. Thử lại sau.' });
  }
}

/** GET /api/config: cấu hình công khai cho giao diện. */
function handleConfig(req, res) {
  send(res, 200, { turnstileSiteKey: CFG.turnstileSecret ? CFG.turnstileSiteKey : '' });
}

module.exports = { handleParse, handleConfig };
