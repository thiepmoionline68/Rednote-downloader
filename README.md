# NoteSave: trang web tải video Rednote / Xiaohongshu

Bản web công khai của tool. Người dùng dán link rồi bấm tải, dùng được trên **điện thoại và máy tính**, không cần cài gì.

```
rednote-web/
├── public/index.html   ← giao diện (trang duy nhất)
├── public/vendor/ffmpeg/ ← ffmpeg.wasm (MIT) để chuyển H.265 → H.264 trên trình duyệt
├── api/parse.js        ← API phân tích link cho giao diện web (Vercel Function)
├── api/info.js         ← API công khai GET /api/info?url=... trả JSON thông tin bài
├── api/config.js       ← cấu hình công khai (Turnstile site key)
├── lib/core.js         ← lõi đọc dữ liệu bài viết Rednote
├── lib/handler.js      ← giới hạn tần suất, bộ đệm, cầu dao chống bị chặn, Turnstile
├── server.js           ← chạy trên VPS / máy thường (không cần cho Vercel)
├── vercel.json         ← cấu hình Vercel + header bảo mật
└── package.json
```

Không có thư viện ngoài. Chỉ cần Node.js 18 trở lên.

---

## ⚠️ Đọc trước khi đưa lên

1. **Rednote chặn theo IP.** Khi phát triển tool, máy thử nghiệm bị Rednote chặn (`error_code=300011`, "账号异常") chỉ sau vài chục lần truy cập trong một buổi. Một trang công khai mà mọi người dùng chung IP máy chủ sẽ bị chặn **nhanh hơn nhiều**, và IP của máy chủ thuê (Vercel, AWS, VPS) thường bị chặn sớm hơn IP nhà mạng.
   Tool đã có sẵn cách giảm thiểu: bộ đệm 60 phút theo bài viết, giới hạn mỗi IP 6 lần/phút và 40 lần/giờ, tạm ngừng gọi Rednote 10 phút khi bị chặn. Nhưng **không có gì đảm bảo trang chạy ổn định lâu dài**. Hãy thử trên gói miễn phí trước.
2. **Vercel gói Hobby (miễn phí) chỉ cho dùng phi thương mại.** Nếu gắn quảng cáo hay thu tiền thì phải lên gói Pro.
3. **Pháp lý:** điều khoản của Rednote cấm thu thập dữ liệu tự động, còn nội dung tải về thuộc bản quyền của tác giả. Trang đã có sẵn dòng miễn trừ (không liên kết với Rednote, chỉ dùng cá nhân) và **không lưu** nội dung trên máy chủ. Nếu định kiếm tiền, hãy hỏi ý kiến người có chuyên môn pháp lý trước.
4. **Đổi tên** nếu muốn: tìm `NoteSave` trong `public/index.html`. **Không** dùng logo hoặc tên Rednote/小红书 làm tên trang để tránh bị khiếu nại nhãn hiệu.

---

## Cách 1: Vercel (miễn phí, khuyến nghị để thử)

### 1a. Qua GitHub (không cần gõ lệnh)
1. Tạo tài khoản [github.com](https://github.com), bấm **New repository**, đặt tên ví dụ `notesave`, chọn **Private**, rồi **Create**.
2. Trong repo vừa tạo, bấm **uploading an existing file** và kéo **toàn bộ nội dung** thư mục `rednote-web` vào (cả các thư mục `api`, `lib`, `public`), rồi bấm **Commit changes**.
3. Vào [vercel.com](https://vercel.com) → **Sign Up** → chọn **Continue with GitHub**.
4. Bấm **Add New… → Project** → chọn repo `notesave` → **Import**.
5. Giữ nguyên cài đặt (Framework Preset: **Other**), bấm **Deploy**.
6. Sau khoảng 1 phút bạn sẽ có link dạng `https://notesave-xxxx.vercel.app`. Mở link đó và dán thử vài link Rednote.

### 1b. Qua dòng lệnh
```powershell
cd rednote-web
npx vercel login
npx vercel --prod
```

### Kiểm tra sau khi đưa lên
- Dán 2–3 link, mỗi link một lần. Nếu báo **"Máy chủ đang bị Rednote giới hạn tạm thời"** ngay từ lần đầu, nghĩa là Rednote chặn IP của Vercel. Hãy thử đổi vùng (xem bên dưới) hoặc chuyển sang VPS.
- Xem log: Vercel → Project → **Logs**. Tìm dòng `[rednote] bị chặn`.

### Đổi vùng máy chủ
Trong `vercel.json`, sửa `"regions": ["hkg1"]` (Hồng Kông). Có thể thử `"sin1"` (Singapore), `"hnd1"` (Tokyo) hoặc `"icn1"` (Seoul), rồi deploy lại.

---

## Cách 2: VPS / máy chủ riêng
Hợp khi Vercel bị chặn, hoặc bạn muốn chọn IP và nhà cung cấp.

```bash
# Ubuntu, đã cài Node.js >= 18
git clone <repo của bạn> notesave && cd notesave
HOST=127.0.0.1 PORT=3000 TRUST_PROXY=1 node server.js
```

Nên chạy sau reverse proxy có HTTPS. Ví dụ dùng **Caddy** (tự lấy chứng chỉ SSL):
```
notesave.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Để tool tự khởi động lại khi máy chủ reboot, tạo dịch vụ systemd `/etc/systemd/system/notesave.service`:
```ini
[Unit]
Description=NoteSave
After=network.target

[Service]
WorkingDirectory=/home/ubuntu/notesave
Environment=HOST=127.0.0.1 PORT=3000 TRUST_PROXY=1
ExecStart=/usr/bin/node server.js
Restart=always
User=ubuntu

[Install]
WantedBy=multi-user.target
```
```bash
sudo systemctl enable --now notesave
```

> `TRUST_PROXY=1` chỉ bật khi chạy **sau** reverse proxy. Nếu không, người dùng có thể giả header `X-Forwarded-For` để vượt giới hạn tần suất.

---

## Chống bot bằng Cloudflare Turnstile (khuyến nghị khi trang đông người dùng)
1. Vào [dash.cloudflare.com](https://dash.cloudflare.com) → **Turnstile** → **Add widget**. Nhập domain của trang và chọn chế độ **Managed**.
2. Copy **Site Key** và **Secret Key**.
3. Đặt biến môi trường. Trên Vercel: Project → Settings → **Environment Variables**:
   - `TURNSTILE_SITE_KEY` = Site Key
   - `TURNSTILE_SECRET` = Secret Key
4. Deploy lại. Ô xác minh sẽ tự hiện trên trang.

Không đặt các biến này thì trang chạy bình thường, chỉ là không có bước xác minh.

---

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `RATE_PER_MINUTE` | `6` | Số lần phân tích tối đa mỗi IP mỗi phút |
| `RATE_PER_HOUR` | `40` | Số lần phân tích tối đa mỗi IP mỗi giờ |
| `CACHE_MINUTES` | `60` | Thời gian giữ kết quả một bài trong bộ đệm |
| `BLOCK_COOLDOWN_MINUTES` | `10` | Thời gian ngừng gọi Rednote khi bị chặn |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET` | trống | Bật chống bot Cloudflare Turnstile |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | Chỉ dùng cho `server.js` |
| `TRUST_PROXY` | tắt | `1` khi `server.js` chạy sau reverse proxy |
| `RED_COOKIE` | trống | Cookie web của một tài khoản Rednote đã đăng nhập. Có thì máy chủ đọc thêm trang bản PC để lấy bản **H.264 không logo** (luồng 258) cho nút "Tải nhanh" và trường `videoFast` của API |

### Lấy `RED_COOKIE`

1. **Dùng tài khoản phụ.** Máy chủ gọi Rednote nhiều lần bằng tài khoản này nên nó có thể bị hạn chế hoặc khoá.
2. Đăng nhập tài khoản đó trên https://www.rednote.com bằng Chrome/Edge, mở DevTools (F12) → tab **Network**, tải lại trang, chọn một request tới `www.rednote.com`, rồi copy toàn bộ giá trị header **Cookie** trong phần Request Headers.
3. Trên Vercel: **Settings → Environment Variables**, thêm `RED_COOKIE` với giá trị vừa copy, rồi **Redeploy**.
4. Cookie hết hạn sau một thời gian. Khi đó trang vẫn chạy (quay về bản mobile, không có "Tải nhanh") và log Vercel có dòng `Có thể RED_COOKIE đã hết hạn`: lấy cookie mới và thay vào.

Cookie là bí mật: không đưa vào code hay commit lên git. Máy chủ không ghi log hay trả cookie về cho người dùng.

> Trên Vercel, giới hạn tần suất và bộ đệm nằm trong bộ nhớ của từng phiên bản hàm. Vì vậy chúng chỉ chặn được ở mức "cố gắng hết sức". Turnstile hoặc Vercel Firewall (Rate Limiting) chặn chắc hơn.

---

## API công khai: `GET /api/info`

Nhận link (hoặc cả đoạn chữ chia sẻ) và trả JSON thông tin bài viết. Không cần key, cho phép CORS (`*`) nên gọi được từ script, server khác hay trình duyệt.

```powershell
curl "https://<domain-cua-ban>/api/info?url=https%3A%2F%2Fxhslink.com%2Fo%2Fxxxx"
```

Nhớ mã hoá URL (`encodeURIComponent`) khi truyền vào tham số `url`. Kết quả:

```json
{
  "noteId": "6745...", "type": "video",
  "title": "...", "desc": "...",
  "author": { "name": "...", "id": "..." },
  "time": 1732800000000, "likes": "1.2万",
  "url": "https://www.xiaohongshu.com/explore/6745...",
  "thumbnail": "https://sns-img-bd.xhscdn.com/...",
  "video": { "url": "https://sns-video-hw.xhscdn.com/...", "fallback": ["..."] },
  "videoFast": { "url": "https://sns-v28.rednotecdn.com/stream/.../..._258.mp4", "fallback": [], "width": 576, "height": 1024, "size": 7430850 },
  "streams": [
    { "codec": "H264", "width": 576, "height": 1024, "size": 7430850, "streamType": 258, "watermark": false, "url": "...", "fallback": [] },
    { "codec": "H264", "width": 576, "height": 1024, "size": 7641175, "streamType": 259, "watermark": true, "url": "...", "fallback": [] }
  ],
  "images": [],
  "livePhotos": [],
  "cached": false
}
```

- `type`: `video` hoặc `normal` (bài ảnh). Với bài ảnh, `video` là `null`, `images` chứa từng ảnh `{url, fallback, width, height}`, `thumbnail` là ảnh đầu tiên.
- `video.url` là bản gốc chất lượng cao nhất, không logo, thường nén **H.265 (HEVC)** và không có đuôi file: hãy lưu với đuôi `.mp4`. Nhiều máy Windows không phát được H.265 nếu chưa cài codec; muốn mở được mọi nơi thì phải tự chuyển sang H.264 (ví dụ `ffmpeg -i in -c:v libx264 -c:a aac out.mp4`).
- `video.fallback`: các host khác của cùng file gốc, sau cùng là bản stream (bản không logo đứng trước bản có logo).
- `videoFast`: bản **H.264 không logo**, tải về mở được ngay ở mọi nơi nhưng thường độ phân giải thấp hơn bản gốc (ví dụ 576×1024). Chỉ có khi máy chủ đặt `RED_COOKIE`; không có thì là `null`.
- `streams[].watermark`: `true` = có logo (luồng 259), `false` = không logo (luồng 258), `null` = chưa rõ. Đây là quan sát thực tế, Rednote có thể thay đổi.
- Lỗi trả về `{"error": "..."}` với mã 400 (link sai / bài không đọc được), 429 (gọi quá nhanh, xem header `retry-after`), 502/503 (Rednote lỗi hoặc đang chặn).
- Dùng chung giới hạn tần suất theo IP và bộ đệm với giao diện web, nhưng **không** qua Turnstile. Link CDN có thể hết hạn sau một thời gian, nên dùng hoặc tải sớm.

---

## Cách hoạt động
1. Trình duyệt gửi `POST /api/parse {"share": "<link>"}`.
2. Máy chủ mở trang bài viết bằng User-Agent điện thoại (không cần đăng nhập), rồi đọc `window.__INITIAL_STATE__`. Mỗi bước chuyển hướng chỉ được đi tới `rednote.com`, `xiaohongshu.com` hoặc `xhslink.com`.
3. Máy chủ trả về danh sách link file trên CDN (`sns-video-bd.xhscdn.com/<originVideoKey>`, `sns-img-bd.xhscdn.com/<fileId>`, …).
4. **Trình duyệt người dùng tự tải file từ CDN** (CDN cho phép CORS `*`). Máy chủ không truyền video nên gần như không tốn băng thông.
5. Nếu video là H.265, trang tự chuyển sang H.264 bằng ffmpeg.wasm **ngay trên máy người dùng** rồi mới lưu `.mp4`. Lõi ffmpeg (~32 MB) tải từ `cdn.jsdelivr.net` lần đầu rồi được trình duyệt lưu đệm. Tốc độ khoảng 2–3 giây xử lý cho mỗi giây video 1080p trên máy tính (chậm hơn trên điện thoại); người dùng có thể bấm "Bỏ qua, lưu bản gốc H.265". CSP trong `vercel.json` đã cho phép `'wasm-unsafe-eval'` và `cdn.jsdelivr.net` cho việc này.

Khi Rednote đổi cấu trúc trang, thường chỉ cần sửa `findNote` / `buildMedia` trong `lib/core.js`.

## Chạy thử trên máy
```powershell
node server.js
```
Rồi mở http://127.0.0.1:3000
