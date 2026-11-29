// Chạy trên VPS / máy thường:  node server.js   (HOST=0.0.0.0 PORT=3000 để mở ra ngoài)
// Trên Vercel không dùng file này: Vercel tự phục vụ public/ và api/.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleParse, handleInfo, handleConfig } = require('./lib/handler');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = +process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf8'));
// Dùng chung header bảo mật với cấu hình Vercel.
const SEC_HEADERS = Object.fromEntries((vercel.headers?.[0]?.headers || []).map((h) => [h.key, h.value]));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/parse') return await handleParse(req, res);
    if (url.pathname === '/api/info') return await handleInfo(req, res);
    if (url.pathname === '/api/config') return handleConfig(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404; res.setHeader('content-type', 'text/plain; charset=utf-8'); return res.end('Không tìm thấy');
    }
    res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.statusCode = 500; res.end('Lỗi máy chủ'); }
  }
});

server.listen(PORT, HOST, () => console.log(`Đang chạy: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
