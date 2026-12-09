/* =====================================================================
   SERVICE WORKER - Phim Hay Quá Trời
   Mục đích: mở được web (khung app + trang "Phim đã tải") khi KHÔNG có mạng.
   - Trang (điều hướng): mạng trước, mất mạng / quá 4s mới lấy bản index.html đã lưu
     -> không bao giờ kẹt mãi ở bản web cũ.
   - /assets/* (tên file có mã băm, không bao giờ đổi nội dung): lưu rồi dùng lại (cache-first).
   - Icon, manifest, font Google: dùng bản lưu, tải bản mới phía sau.
   - KHÔNG đụng tới: /api/*, /phim-proxy, Firebase, phimapi, ảnh phim, video (đi thẳng ra mạng).
   Đổi cách lưu -> tăng VERSION: các bộ nhớ cũ tự bị xoá khi bản mới chạy.
   ===================================================================== */
const VERSION = "v1";
const SHELL_CACHE = `phq-shell-${VERSION}`;
const ASSET_CACHE = `phq-assets-${VERSION}`;
const FONT_CACHE = `phq-fonts-${VERSION}`;
const KEEP = [SHELL_CACHE, ASSET_CACHE, FONT_CACHE];
const MAX_ASSETS = 150; // mỗi lần cập nhật web có file mới -> giữ tối đa 150 file, bỏ file cũ nhất
const SHELL_URLS = ["/", "/manifest.webmanifest", "/icon.png", "/pwa-192x192.png", "/pwa-512x512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL_URLS.map((u) => shell.add(new Request(u, { cache: "reload" })).catch(() => {})));
    // Lưu luôn các file JS/CSS chính mà index.html đang dùng
    try {
      const res = await shell.match("/");
      const html = res ? await res.text() : "";
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      const assetCache = await caches.open(ASSET_CACHE);
      await Promise.all(assets.map((u) => assetCache.add(u).catch(() => {})));
    } catch { /* bỏ qua */ }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith("phq-") && !KEEP.includes(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

const trimAssets = async () => {
  const cache = await caches.open(ASSET_CACHE);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSETS; i++) await cache.delete(keys[i]);
};

const networkFirstPage = async (request) => {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
    // Mọi đường dẫn đều trả về index.html (Vercel rewrite) -> lưu dưới khoá "/"
    if (res.ok && (res.headers.get("content-type") || "").includes("text/html")) {
      cache.put("/", res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    const cached = await cache.match("/");
    if (cached) return cached;
    // Hết giờ chờ nhưng chưa có bản lưu -> vẫn đợi mạng
    if (err?.message === "timeout") return fetch(request);
    throw err;
  }
};

const cacheFirst = async (request, cacheName, trim) => {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok || res.type === "opaque") {
    cache.put(request, res.clone()).then(() => trim && trimAssets()).catch(() => {});
  }
  return res;
};

const staleWhileRevalidate = async (request, cacheName) => {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const fresh = fetch(request).then((res) => {
    if (res.ok) cache.put(request, res.clone()).catch(() => {});
    return res;
  }).catch(() => cached);
  return cached || fresh;
};

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    const p = url.pathname;
    // Không bao giờ lưu: API, proxy phim, trang xử lý đăng nhập của Firebase
    if (p.startsWith("/api/") || p.startsWith("/phim-proxy") || p.startsWith("/__/")) return;
    if (request.mode === "navigate") {
      event.respondWith(networkFirstPage(request));
      return;
    }
    if (p.startsWith("/assets/")) {
      event.respondWith(cacheFirst(request, ASSET_CACHE, true));
      return;
    }
    if (SHELL_URLS.includes(p) && p !== "/") {
      event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
    }
    return;
  }

  // Font chữ + font icon của Google: mất mạng vẫn hiện đúng chữ / icon
  if (url.hostname === "fonts.googleapis.com") {
    event.respondWith(staleWhileRevalidate(request, FONT_CACHE));
    return;
  }
  if (url.hostname === "fonts.gstatic.com") {
    event.respondWith(cacheFirst(request, FONT_CACHE, false));
  }
  // Mọi thứ khác (Firebase, phimapi, ảnh phim, video...) -> trình duyệt tự xử lý, không lưu
});
