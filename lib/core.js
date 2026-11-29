// Lõi phân tích bài viết Rednote / Xiaohongshu. Không cần thư viện ngoài (Node >= 18).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

// Chỉ cho phép tải media từ các CDN này (tránh biến server thành proxy mở).
const MEDIA_HOSTS = /(^|\.)(xhscdn\.com|rednotecdn\.com|xiaohongshu\.com)$/i;
const PAGE_HOSTS = /(^|\.)(xiaohongshu\.com|rednote\.com|xhslink\.com)$/i;

class RednoteError extends Error {}

/** Lấy URL đầu tiên trong một đoạn chữ chia sẻ. */
function extractUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s"'<>，。！]+/i);
  if (!m) throw new RednoteError('Không tìm thấy link trong nội dung đã dán.');
  const url = new URL(m[0]);
  if (!PAGE_HOSTS.test(url.hostname)) throw new RednoteError(`Link không phải Rednote/Xiaohongshu: ${url.hostname}`);
  return url;
}

function noteIdFrom(url) {
  const m = url.pathname.match(/\/(?:explore|discovery\/item|item)\/([0-9a-f]{24})/i);
  return m ? m[1] : null;
}

/** Fetch theo chuyển hướng thủ công, giữ cookie giữa các bước (Rednote cần cookie acw_tc). */
async function fetchFollow(startUrl, { ua = MOBILE_UA, cookie = '', maxHops = 8 } = {}) {
  const jar = new Map();
  if (cookie) for (const part of cookie.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  let url = new URL(startUrl);
  for (let hop = 0; hop <= maxHops; hop++) {
    // Mỗi bước chuyển hướng chỉ được đi tới domain của Rednote (chống SSRF khi chạy công khai).
    if (!/^https?:$/.test(url.protocol) || !PAGE_HOSTS.test(url.hostname)) {
      throw new RednoteError(`Link chuyển hướng tới nơi không hợp lệ: ${url.hostname}`);
    }
    const res = await fetch(url, {
      redirect: 'manual',
      headers: {
        'user-agent': ua,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      },
      signal: AbortSignal.timeout(20000),
    });
    for (const sc of res.headers.getSetCookie?.() || []) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url);
      continue;
    }
    const html = await res.text();
    if (html.length > 5_000_000) throw new RednoteError('Trang trả về quá lớn.');
    return { url, status: res.status, html };
  }
  throw new RednoteError('Chuyển hướng quá nhiều lần.');
}

function parseState(html) {
  const m = html.match(/window\.__INITIAL_STATE__\s*=\s*([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    return JSON.parse(m[1].replace(/\bundefined\b/g, 'null'));
  } catch {
    return null;
  }
}

/** Tìm object bài viết trong state (hỗ trợ cả bản mobile và bản PC). */
function findNote(state, noteId) {
  const mobile = state?.noteData?.data?.noteData;
  if (mobile?.noteId) return mobile;
  const map = state?.note?.noteDetailMap;
  if (map) {
    const entry = (noteId && map[noteId]) || Object.values(map).find((e) => e?.note?.noteId);
    if (entry?.note?.noteId) return entry.note;
  }
  return null;
}

/** Lấy "token" ảnh (fileId) từ URL ảnh của Rednote. */
function imageToken(img) {
  if (img.fileId) return img.fileId;
  const u = img.urlDefault || img.url || img.infoList?.[0]?.url || '';
  const last = u.split('?')[0].split('/').pop() || '';
  return last.split('!')[0] || null;
}

function bestStream(stream) {
  const all = ['h265', 'h264', 'av1', 'h266']
    .flatMap((codec) => (stream?.[codec] || []).map((s) => ({ ...s, codec })))
    .filter((s) => s.masterUrl);
  // Ưu tiên: độ phân giải cao hơn → bản không logo → dung lượng lớn hơn.
  const wm = (s) => (watermarkOf(s) === true ? 1 : 0);
  all.sort((a, b) => (b.width * b.height || 0) - (a.width * a.height || 0) || wm(a) - wm(b) || (b.size || 0) - (a.size || 0));
  return all;
}

/**
 * Rednote có nhiều luồng stream cho một video, phân biệt bằng streamType (cũng nằm trong tên file "_259.mp4").
 * Quan sát thực tế: 259 = bản chia sẻ có logo 小红书 + ID; 258 = bản sạch không logo (chỉ thấy khi đọc trang PC
 * đã đăng nhập). Loại khác: chưa rõ → null.
 */
function watermarkOf(s) {
  const t = +s.streamType || +(String(s.masterUrl || '').match(/_(\d+)\.mp4/)?.[1]) || 0;
  return t === 259 ? true : t === 258 ? false : null;
}

const imageFallbacks = (tk) => [
  `https://sns-img-hw.xhscdn.com/${tk}`,
  `https://ci.xiaohongshu.com/${tk}?imageView2/format/png`,
];

const https = (u) => (u ? u.replace(/^http:\/\//i, 'https://') : u);

function buildMedia(note) {
  const media = [];
  if (note.type === 'video') {
    const key = note.video?.consumer?.originVideoKey;
    const streams = bestStream(note.video?.media?.stream);
    if (key) {
      media.push({
        kind: 'video', label: 'Video gốc (chất lượng cao nhất, không logo; tự chuyển H.264 khi tải)',
        // sns-video-bd hay bị treo; hw/al (Akamai/Aliyun) ổn định hơn. Cùng một file gốc trên các host.
        url: `https://sns-video-hw.xhscdn.com/${key}`,
        // Sau các host của bản gốc mới tới bản stream (đã nén lại, có thể có logo).
        fallback: [
          `https://sns-video-al.xhscdn.com/${key}`,
          `https://sns-video-bd.xhscdn.com/${key}`,
          ...streams.map((s) => https(s.masterUrl)),
        ],
        origin: true, // file gốc (thường là H.265): giao diện sẽ chuyển sang H.264 khi tải
        ext: 'mp4',
      });
    }
    for (const s of streams) {
      const watermark = watermarkOf(s);
      const codec = s.codec.toUpperCase();
      const info = `${codec} ${s.width}×${s.height}${s.size ? ` · ${(s.size / 1048576).toFixed(1)} MB` : ''}`;
      const fast = watermark === false && codec === 'H264';
      const label = fast ? `Tải nhanh: ${info} · không logo, mở được ngay`
        : watermark ? `${info} · có logo` : info;
      const item = {
        kind: 'video', label,
        url: https(s.masterUrl), fallback: (s.backupUrls || []).map(https), ext: 'mp4', alt: !!key && !fast,
        codec, width: s.width, height: s.height, size: s.size || null,
        streamType: +s.streamType || null, watermark, fast,
      };
      // Bản tải nhanh không logo đặt lên đầu danh sách để dễ thấy.
      if (fast) media.unshift(item); else media.push(item);
    }
    // Có bản nhanh không logo thì "Tải tất cả" dùng bản đó; bản gốc 1080p vẫn tải riêng được.
    const orig = media.find((m) => m.origin);
    if (orig && media.some((m) => m.fast)) orig.alt = true;
    const cover = note.imageList?.[0];
    const tk = cover && imageToken(cover);
    if (tk) media.push({ kind: 'image', label: 'Ảnh bìa', url: `https://sns-img-bd.xhscdn.com/${tk}`, fallback: imageFallbacks(tk), ext: 'jpg', alt: true });
  } else {
    (note.imageList || []).forEach((img, i) => {
      const tk = imageToken(img);
      if (tk) {
        media.push({
          kind: 'image', label: `Ảnh ${i + 1}${img.width ? ` · ${img.width}×${img.height}` : ''}`,
          url: `https://sns-img-bd.xhscdn.com/${tk}`,
          fallback: imageFallbacks(tk), width: img.width, height: img.height,
          ext: 'jpg',
        });
      }
      const live = img.livePhoto && bestStream(img.stream)[0];
      if (live) media.push({ kind: 'live', label: `Live Photo ${i + 1}`, url: https(live.masterUrl), ext: 'mp4' });
    });
  }
  return media;
}

/**
 * Phân tích một link/đoạn chia sẻ → thông tin bài viết + danh sách media.
 * @param {string} input
 * @param {{cookie?: string}} [opts]
 */
async function parse(input, opts = {}) {
  let url = extractUrl(input);
  // Có cookie: thử trang PC (đã đăng nhập) trước vì có thêm luồng không logo (258); lỗi thì quay về bản mobile.
  // Không cookie: chỉ đọc bản mobile (không cần đăng nhập).
  const attempts = [];
  if (opts.cookie) attempts.push({ ua: DESKTOP_UA, cookie: opts.cookie, soft: true });
  attempts.push({ ua: MOBILE_UA });

  let lastReason = 'Không đọc được dữ liệu bài viết.';
  for (const a of attempts) {
    let page;
    try { page = await fetchFollow(url, a); } catch (e) {
      if (a.soft) { console.warn('[rednote] đọc trang PC bằng cookie lỗi, chuyển sang bản mobile:', e.message); continue; }
      throw e;
    }
    if (a.soft && /\/(captcha|(website-)?login|404)/.test(page.url.pathname)) {
      // Cookie hết hạn / bị bắt xác minh: không coi là bị chặn, thử bản mobile.
      console.warn(`[rednote] trang PC với cookie bị chuyển tới ${page.url.pathname}${page.url.searchParams.get('error_code') ? ' (mã ' + page.url.searchParams.get('error_code') + ')' : ''}. Có thể RED_COOKIE đã hết hạn.`);
      continue;
    }
    const noteId = noteIdFrom(page.url) || noteIdFrom(url);
    const code = page.url.searchParams.get('error_code');
    const msg = page.url.searchParams.get('error_msg');
    if (/\/captcha/.test(page.url.pathname)) {
      // Rednote nghi là bot và bắt xác minh CAPTCHA: không tự vượt, coi như đang bị chặn.
      throw new RednoteError('Rednote đang yêu cầu xác minh CAPTCHA với mạng này (nghi là truy cập tự động). Hãy thử lại sau vài giờ hoặc dùng mạng khác.', { cause: 'blocked' });
    }
    if (code === '300011' || code === '300012' || code === '300013') {
      // 300011 "账号异常": Rednote tạm chặn IP vì truy cập quá nhiều.
      throw new RednoteError(`Rednote đang tạm chặn vì truy cập quá nhiều (mã ${code}: ${msg || ''}). Hãy thử lại sau 30–60 phút.`, { cause: 'blocked' });
    }
    if (/\/(website-)?login/.test(page.url.pathname)) {
      lastReason = code ? `Rednote báo lỗi ${code}: ${msg || ''}` : 'Rednote yêu cầu đăng nhập cho bài này. Hãy thêm cookie.';
      continue;
    }
    if (/\/404/.test(page.url.pathname)) {
      lastReason = `Rednote báo lỗi: ${msg || 'bài viết không tồn tại hoặc thiếu xsec_token'}`;
      continue;
    }
    const note = findNote(parseState(page.html), noteId);
    if (!note) continue;
    const media = buildMedia(note);
    return {
      noteId: note.noteId,
      type: note.type,
      title: note.title || (note.desc || '').split('\n')[0].replace(/#\S+?\[话题\]#/g, '').trim().slice(0, 60),
      desc: note.desc || '',
      author: note.user?.nickName || note.user?.nickname || '',
      authorId: note.user?.userId || '',
      time: note.time || null,
      likes: note.interactInfo?.likedCount ?? null,
      url: page.url.toString(),
      media,
    };
  }
  throw new RednoteError(lastReason);
}

function safeName(s, max = 60) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || 'rednote';
}

function extFromType(type, fallback) {
  if (!type) return fallback;
  if (type.includes('mp4')) return 'mp4';
  if (type.includes('png')) return 'png';
  if (type.includes('webp')) return 'webp';
  if (type.includes('heic')) return 'heic';
  if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
  return fallback;
}

/** Mở luồng tải media (thử URL chính rồi các URL dự phòng). */
async function openMedia(urls) {
  let lastErr;
  for (const u of urls.filter(Boolean)) {
    const host = new URL(u).hostname;
    if (!MEDIA_HOSTS.test(host)) throw new RednoteError(`Host không được phép: ${host}`);
    // Hết hạn nếu 30 giây không nhận được phản hồi, hoặc dữ liệu ngừng chảy 30 giây.
    // Không giới hạn tổng thời gian tải (file video có thể lớn).
    const ac = new AbortController();
    let timer = setTimeout(() => ac.abort(new RednoteError(`Hết thời gian chờ ${host}`)), 30000);
    try {
      const res = await fetch(u, { headers: { 'user-agent': DESKTOP_UA }, signal: ac.signal });
      if (res.ok && res.body) {
        const kick = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(new RednoteError(`Mạng bị treo khi tải ${host}`)), 30000); };
        kick();
        const watched = res.body.pipeThrough(new TransformStream({
          transform(chunk, ctl) { kick(); ctl.enqueue(chunk); },
          flush() { clearTimeout(timer); },
        }));
        return new Response(watched, { status: res.status, headers: res.headers });
      }
      clearTimeout(timer);
      lastErr = new RednoteError(`HTTP ${res.status} khi tải ${host}`);
    } catch (e) { clearTimeout(timer); lastErr = e; }
  }
  throw lastErr || new RednoteError('Không có URL để tải.');
}

/** Tải một media về thư mục, trả về đường dẫn file. */
async function saveMedia(item, dir, baseName, onProgress, retries = 2) {
  const urls = [item.url, ...(item.fallback || [])].filter(Boolean);
  fs.mkdirSync(dir, { recursive: true });
  let lastErr;
  // Thử từng URL; mỗi URL thử lại nếu bị ngắt giữa chừng.
  for (const u of urls) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      let part;
      try {
        const res = await openMedia([u]);
        const ext = extFromType(res.headers.get('content-type'), item.ext);
        const file = path.join(dir, `${baseName}.${ext}`);
        part = `${file}.part`;
        const total = +res.headers.get('content-length') || 0;
        let done = 0;
        const src = Readable.fromWeb(res.body);
        if (onProgress) src.on('data', (c) => { done += c.length; onProgress(done, total); });
        await pipeline(src, fs.createWriteStream(part));
        if (total && fs.statSync(part).size !== total) throw new RednoteError('File tải về bị thiếu dữ liệu');
        fs.renameSync(part, file);
        return file;
      } catch (e) {
        lastErr = e;
        if (part) fs.rmSync(part, { force: true }); // không để lại file dở
        if (e instanceof RednoteError && /Host không được phép|HTTP 4\d\d/.test(e.message)) break;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new RednoteError('Không có URL để tải.');
}

module.exports = { parse, saveMedia, openMedia, safeName, extFromType, RednoteError, MEDIA_HOSTS };
