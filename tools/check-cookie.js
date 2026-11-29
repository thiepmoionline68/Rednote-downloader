// Kiểm tra RED_COOKIE có đọc được trang PC và có luồng video không logo (258) không.
// Chạy (PowerShell):  $env:RED_COOKIE = '<cookie>'; node tools/check-cookie.js "<link bài video>"
// Script KHÔNG in cookie ra màn hình.
'use strict';
const link = process.argv[2];
const cookie = String(process.env.RED_COOKIE || '').replace(/[\r\n]+/g, '').trim();
if (!link) { console.log('Thiếu link. Ví dụ: node tools/check-cookie.js "https://www.rednote.com/discovery/item/..."'); process.exit(1); }
if (!cookie) { console.log('Chưa đặt biến RED_COOKIE.'); process.exit(1); }

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const names = cookie.split(';').map((p) => p.split('=')[0].trim()).filter(Boolean);
console.log(`Cookie có ${names.length} mục. Có web_session: ${names.includes('web_session') ? 'CÓ' : 'KHÔNG (thường là chưa đăng nhập)'}`);

(async () => {
  let url = new URL(link);
  let jar = cookie;
  for (let hop = 0; hop < 8; hop++) {
    const r = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA, cookie: jar, accept: 'text/html', 'accept-language': 'zh-CN,zh;q=0.9' } });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { console.log(`  ${r.status} → ${new URL(loc, url).pathname}`); url = new URL(loc, url); continue; }
    const html = await r.text();
    console.log(`Trang cuối: ${r.status} ${url.host}${url.pathname}`);
    if (/login|captcha|404/.test(url.pathname)) { console.log('=> Bị chuyển tới trang đăng nhập/xác minh: cookie hết hạn, sai, hoặc bị nghi là bot.'); return; }
    const m = html.match(/window\.__INITIAL_STATE__\s*=\s*([\s\S]*?)<\/script>/);
    if (!m) { console.log('=> Không thấy __INITIAL_STATE__ trong trang.'); return; }
    const state = JSON.parse(m[1].replace(/\bundefined\b/g, 'null'));
    const map = state?.note?.noteDetailMap || {};
    const note = Object.values(map).map((e) => e?.note).find((n) => n?.noteId);
    console.log(`Đăng nhập (theo trang): ${state?.user?.loggedIn ?? 'không rõ'}`);
    if (!note) { console.log('=> Có state nhưng không có dữ liệu bài viết (noteDetailMap rỗng).'); return; }
    const stream = note.video?.media?.stream || {};
    const list = Object.entries(stream).flatMap(([codec, arr]) => (arr || []).map((s) => `${codec} type=${s.streamType} ${s.width}x${s.height} ${String(s.masterUrl || '').split('/').pop()}`));
    console.log(`Bài: ${note.noteId} (${note.type}), originVideoKey: ${note.video?.consumer?.originVideoKey ? 'có' : 'không'}`);
    console.log('Các luồng stream:'); list.forEach((x) => console.log('  ' + x));
    console.log(list.some((x) => /type=258/.test(x)) ? '=> CÓ luồng 258 (không logo).' : '=> KHÔNG có luồng 258 trên trang PC.');
    return;
  }
  console.log('Chuyển hướng quá nhiều lần.');
})().catch((e) => console.log('Lỗi:', e.message));
