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
  // Cookie web của một tài khoản Rednote (nên dùng tài khoản phụ). Có thì đọc được luồng video không logo (258).
  // Bí mật: không bao giờ ghi log hay trả về cho client.
  cookie: String(process.env.RED_COOKIE || '').replace(/[\r\n]+/g, '').trim(),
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

/**
 * Phân tích dùng chung cho mọi endpoint: cache → giới hạn IP → (Turnstile) → cầu dao → Rednote.
 * Trả về {status, data} hoặc {status, error, headers}. Cache giữ đầy đủ kết quả parse().
 */
async function getNote(req, share, { token, turnstile }) {
  const key = cacheKey(share);
  const cached = cacheGet(key);
  if (cached) return { status: 200, data: cached, cached: true };

  const ip = clientIp(req);
  const wait = rateLimited(ip);
  if (wait) return { status: 429, error: `Bạn thao tác quá nhanh. Thử lại sau ${wait} giây.`, headers: { 'retry-after': String(wait) } };

  if (turnstile && !(await verifyTurnstile(token, ip))) return { status: 403, error: 'Xác minh chống bot thất bại. Tải lại trang rồi thử lại.' };

  if (Date.now() < blockedUntil) {
    const mins = Math.ceil((blockedUntil - Date.now()) / 60_000);
    return { status: 503, error: `Máy chủ đang bị Rednote giới hạn tạm thời. Vui lòng thử lại sau khoảng ${mins} phút.`, headers: { 'retry-after': String(mins * 60) } };
  }

  try {
    const note = await parse(share, { cookie: CFG.cookie || undefined });
    cacheSet(key, note);
    return { status: 200, data: note };
  } catch (e) {
    if (e?.cause === 'blocked') {
      blockedUntil = Date.now() + CFG.cooldownMinutes * 60_000;
      console.warn(`[rednote] bị chặn, tạm ngừng ${CFG.cooldownMinutes} phút: ${e.message}`);
      return { status: 503, error: `Máy chủ đang bị Rednote giới hạn tạm thời. Vui lòng thử lại sau khoảng ${CFG.cooldownMinutes} phút.` };
    }
    if (e instanceof RednoteError) return { status: 400, error: e.message };
    console.error('[rednote] lỗi:', e);
    return { status: 502, error: 'Không kết nối được tới Rednote. Thử lại sau.' };
  }
}

/** POST /api/parse  body: {"share": "...", "token": "<turnstile>"}  (dùng cho giao diện web) */
async function handleParse(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Chỉ hỗ trợ POST.' }, { allow: 'POST' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: 'Dữ liệu không hợp lệ.' }); }
  const share = String(body.share || '').slice(0, 2000).trim();
  if (!share) return send(res, 400, { error: 'Hãy dán link bài viết.' });

  const r = await getNote(req, share, { token: body.token, turnstile: true });
  if (r.error) return send(res, r.status, { error: r.error }, r.headers);
  const n = r.data;
  const data = { noteId: n.noteId, type: n.type, title: n.title, author: n.author, url: n.url, media: n.media };
  return send(res, 200, r.cached ? { ...data, cached: true } : data);
}

/** Chuyển kết quả parse() sang định dạng API công khai gọn gàng. */
function toInfo(n) {
  const strip = (m) => ({ url: m.url, fallback: m.fallback || [] });
  const videos = n.media.filter((m) => m.kind === 'video');
  const images = n.media.filter((m) => m.kind === 'image');
  const isVideo = n.type === 'video';
  const main = videos.find((m) => m.origin) || videos[0] || null;
  return {
    noteId: n.noteId,
    type: n.type, // "video" | "normal" (bài ảnh)
    title: n.title,
    desc: n.desc,
    author: { name: n.author, id: n.authorId },
    time: n.time,
    likes: n.likes,
    url: n.url,
    thumbnail: images[0]?.url || null,
    video: isVideo && main ? strip(main) : null,
    // Bản H.264 không logo (luồng 258), mở được ngay; chỉ có khi máy chủ đặt RED_COOKIE. Thường độ phân giải thấp hơn bản gốc.
    videoFast: (() => { const f = videos.find((m) => m.fast); return f ? { ...strip(f), width: f.width || null, height: f.height || null, size: f.size || null } : null; })(),
    streams: videos.filter((m) => m.codec).map((m) => ({
      codec: m.codec, width: m.width || null, height: m.height || null, size: m.size || null,
      streamType: m.streamType || null, watermark: m.watermark ?? null, // true = có logo, false = không logo, null = chưa rõ
      url: m.url, fallback: m.fallback || [],
    })),
    images: isVideo ? [] : images.map((m) => ({ ...strip(m), width: m.width || null, height: m.height || null })),
    livePhotos: n.media.filter((m) => m.kind === 'live').map((m) => m.url),
  };
}

/** GET /api/info?url=<link hoặc đoạn chia sẻ>  → JSON thông tin bài viết (API công khai, cho phép CORS). */
async function handleInfo(req, res) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS' };
  if (req.method === 'OPTIONS') { res.statusCode = 204; for (const [k, v] of Object.entries(cors)) res.setHeader(k, v); return res.end(); }
  if (req.method !== 'GET') return send(res, 405, { error: 'Chỉ hỗ trợ GET.' }, { allow: 'GET, OPTIONS', ...cors });
  const q = new URL(req.url, 'http://x').searchParams;
  const share = String(q.get('url') || q.get('share') || '').slice(0, 2000).trim();
  if (!share) return send(res, 400, { error: 'Thiếu tham số url. Ví dụ: /api/info?url=https://xhslink.com/...' }, cors);

  const r = await getNote(req, share, { turnstile: false });
  if (r.error) return send(res, r.status, { error: r.error }, { ...cors, ...r.headers });
  return send(res, 200, { ...toInfo(r.data), cached: !!r.cached }, cors);
}

/** GET /api/config: cấu hình công khai cho giao diện. */
function handleConfig(req, res) {
  send(res, 200, { turnstileSiteKey: CFG.turnstileSecret ? CFG.turnstileSiteKey : '' });
}

module.exports = { handleParse, handleInfo, handleConfig };
