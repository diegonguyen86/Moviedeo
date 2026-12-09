import { useSyncExternalStore } from "react";
import { adSegmentFlags } from "./adBreaks";

// =====================================================================
// TẢI PHIM VỀ MÁY ĐỂ XEM KHÔNG CẦN MẠNG (chỉ Máy chủ 1 - link m3u8)
//
// Lưu trong "bộ nhớ riêng của trang web" (OPFS: navigator.storage.getDirectory()):
//   downloads/{slug}/{epId}/
//     meta.json   : { slug, title, epName, version, image, duration, segments, bytes, createdAt, status... }
//     plan.json   : danh sách đoạn cần tải (link gốc) + khoá giải mã
//     index.m3u8  : playlist trỏ tới các file trong máy (seg-0, seg-1, ... key-0, init-0)
//     seg-N       : từng đoạn phim
// Quảng cáo chèn trong m3u8 (xem utils/adBreaks.js) bị bỏ luôn, không tải.
//
// - Tải 4 đoạn cùng lúc, mỗi đoạn thử lại 3 lần; tải lần lượt từng tập.
// - Tải dở mà tắt tab / F5: lần sau mở web tự tải tiếp, bỏ qua đoạn đã có.
// - Xem lại: playlist dựng từ blob URL của các file trong máy -> không cần mạng.
// Dữ liệu nằm trong trình duyệt này: xoá dữ liệu trang web là mất.
// =====================================================================

const ROOT = "downloads";
const CONCURRENCY = 4;
const RETRIES = 3;
const PENDING_FLAG = "dl_pending_v1"; // còn tập đang tải dở -> mở web là tự tải tiếp

export const isOfflineSupported = () => {
  try {
    return typeof navigator !== "undefined" &&
      !!navigator.storage?.getDirectory &&
      typeof FileSystemFileHandle !== "undefined" &&
      "createWritable" in FileSystemFileHandle.prototype;
  } catch {
    return false;
  }
};

// Tên file/thư mục an toàn: bỏ dấu, chỉ giữ a-z 0-9 và "-"
export const toSafeName = (str) => String(str || "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d")
  .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";

export const makeEpId = (version, ep) => `${toSafeName(version || "ban-chinh")}--${toSafeName(ep?.slug || ep?.name)}`;
export const jobKey = (slug, epId) => `${slug}/${epId}`;

// ---------------------------------------------------------------------
// KHO TRẠNG THÁI (dùng với useSyncExternalStore)
// ---------------------------------------------------------------------
const jobs = new Map(); // key -> job
let snapshot = [];
let ready = false;
let loadPromise = null;
const listeners = new Set();
const controllers = new Map(); // key -> AbortController (tập đang tải)
const intents = new Map();     // key -> "pause" | "cancel"
let running = null;

const emit = () => {
  snapshot = [...jobs.values()].sort((a, b) =>
    (a.createdAt || 0) - (b.createdAt || 0) || (a.epIndex ?? 0) - (b.epIndex ?? 0));
  listeners.forEach((l) => l());
};
const setJob = (key, patch) => {
  const prev = jobs.get(key);
  if (!prev) return;
  jobs.set(key, { ...prev, ...patch });
  emit();
};
const updatePendingFlag = () => {
  try {
    const pending = [...jobs.values()].some((j) => j.status === "queued" || j.status === "downloading");
    if (pending) localStorage.setItem(PENDING_FLAG, "1");
    else localStorage.removeItem(PENDING_FLAG);
  } catch { /* bỏ qua */ }
};
export const hasPendingDownloads = () => {
  try { return localStorage.getItem(PENDING_FLAG) === "1"; } catch { return false; }
};

const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getSnapshot = () => snapshot;
const getReady = () => ready;

/** Danh sách tập đã tải / đang tải (tự cập nhật). */
export function useDownloads() {
  const list = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const isReady = useSyncExternalStore(subscribe, getReady, getReady);
  return { jobs: list, ready: isReady };
}

// ---------------------------------------------------------------------
// OPFS
// ---------------------------------------------------------------------
async function rootDir() {
  const r = await navigator.storage.getDirectory();
  return r.getDirectoryHandle(ROOT, { create: true });
}
async function epDir(slug, epId, create = true) {
  const root = await rootDir();
  const movie = await root.getDirectoryHandle(slug, { create });
  return movie.getDirectoryHandle(epId, { create });
}
async function writeFile(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    try { await w.abort(); } catch { /* bỏ qua */ }
    throw e;
  }
}
async function readJson(dir, name) {
  const fh = await dir.getFileHandle(name);
  return JSON.parse(await (await fh.getFile()).text());
}
// Các file đã có trong thư mục tập: Map(name -> size)
async function listFiles(dir) {
  const out = new Map();
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== "file") continue;
    try { out.set(name, (await handle.getFile()).size); } catch { /* file hỏng */ }
  }
  return out;
}
const META_FIELDS = ["slug", "epId", "title", "epName", "epSlug", "epIndex", "version", "image", "sourceUrl",
  "duration", "segments", "bytes", "createdAt", "status", "done", "adSkipped", "encrypted", "error"];
async function saveMeta(job) {
  const dir = await epDir(job.slug, job.epId);
  const meta = {};
  for (const f of META_FIELDS) if (job[f] !== undefined) meta[f] = job[f];
  await writeFile(dir, "meta.json", JSON.stringify(meta));
}

// ---------------------------------------------------------------------
// ĐỌC DANH SÁCH ĐÃ TẢI KHI MỞ WEB (và tự tải tiếp tập đang dở)
// ---------------------------------------------------------------------
export function initDownloads() {
  if (!isOfflineSupported()) {
    ready = true;
    return Promise.resolve();
  }
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      const root = await rootDir();
      for await (const [slug, movieHandle] of root.entries()) {
        if (movieHandle.kind !== "directory") continue;
        for await (const [epId, dir] of movieHandle.entries()) {
          if (dir.kind !== "directory") continue;
          let meta;
          try { meta = await readJson(dir, "meta.json"); } catch { continue; } // chưa kịp ghi meta -> bỏ qua
          const key = jobKey(slug, epId);
          const job = { ...meta, slug, epId, key };
          if (job.status !== "done") {
            // Đếm lại phần đã tải thật trong máy
            const files = await listFiles(dir);
            let done = 0, bytes = 0;
            for (const [name, size] of files) {
              if (name.startsWith("seg-") && size > 0) { done++; bytes += size; }
            }
            job.done = done;
            job.bytes = bytes;
            // Đang tải dở lúc đóng tab -> tải tiếp; đã tạm dừng / lỗi thì giữ nguyên chờ người xem bấm
            if (job.status === "downloading" || job.status === "queued" || job.status === "preparing") job.status = "queued";
          }
          jobs.set(key, job);
        }
      }
    } catch (e) {
      console.warn("Không đọc được danh sách phim đã tải:", e);
    }
    ready = true;
    emit();
    updatePendingFlag();
    pump();
  })();
  return loadPromise;
}

// Có mạng lại -> tải tiếp các tập lỗi vì mất mạng
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    let changed = false;
    for (const j of jobs.values()) {
      if (j.status === "error" && j.errorKind === "network") {
        jobs.set(j.key, { ...j, status: "queued", error: "", errorKind: "" });
        changed = true;
      }
    }
    if (changed) { emit(); updatePendingFlag(); pump(); }
  });
}

// ---------------------------------------------------------------------
// THÊM / TẠM DỪNG / TIẾP TỤC / XOÁ
// ---------------------------------------------------------------------
/**
 * Thêm các tập vào hàng chờ tải.
 * @param {{ slug, title, image, version, episodes: Array<{ ep, index }> }} opts
 * @returns số tập mới được thêm
 */
export async function addDownloads({ slug, title, image, version, episodes }) {
  await initDownloads();
  requestPersist();
  let added = 0;
  const now = Date.now();
  for (const { ep, index } of episodes) {
    const url = ep?.link_m3u8 || ep?.m3u8;
    if (!url) continue;
    const epId = makeEpId(version, ep);
    const key = jobKey(slug, epId);
    const existing = jobs.get(key);
    if (existing) {
      if (existing.status === "error" || existing.status === "paused") resumeDownload(key);
      continue;
    }
    jobs.set(key, {
      key, slug, epId, title, image: image || "", version: version || "",
      epName: ep.name, epSlug: ep.slug || "", epIndex: index ?? 0,
      sourceUrl: url.replace("http://", "https://"),
      status: "queued", done: 0, segments: 0, bytes: 0, duration: 0,
      createdAt: now + added, // giữ đúng thứ tự tập đã chọn
    });
    added++;
  }
  emit();
  updatePendingFlag();
  pump();
  return added;
}

export function pauseDownload(key) {
  const job = jobs.get(key);
  if (!job || job.status === "done") return;
  if (controllers.has(key)) {
    intents.set(key, "pause");
    controllers.get(key).abort();
  }
  setJob(key, { status: "paused" });
  saveMeta(jobs.get(key)).catch(() => {});
  updatePendingFlag();
}

export function resumeDownload(key) {
  const job = jobs.get(key);
  if (!job || job.status === "done" || job.status === "downloading" || job.status === "preparing") return;
  setJob(key, { status: "queued", error: "", errorKind: "" });
  saveMeta(jobs.get(key)).catch(() => {});
  updatePendingFlag();
  pump();
}

async function removeDir(slug, epId) {
  const root = await rootDir();
  let movie;
  try { movie = await root.getDirectoryHandle(slug); } catch { return; }
  try { await movie.removeEntry(epId, { recursive: true }); } catch { /* đã xoá */ }
  // Phim không còn tập nào -> xoá luôn thư mục phim
  let empty = true;
  for await (const entry of movie.keys()) { if (entry) { empty = false; break; } }
  if (empty) { try { await root.removeEntry(slug, { recursive: true }); } catch { /* bỏ qua */ } }
}

/** Huỷ tải / xoá tập đã tải (xoá hẳn file trong máy). */
export async function deleteDownload(key) {
  const job = jobs.get(key);
  if (!job) return;
  if (controllers.has(key)) {
    intents.set(key, "cancel");
    controllers.get(key).abort();
  }
  jobs.delete(key);
  emit();
  updatePendingFlag();
  // Đợi tập đang tải dừng hẳn (không còn ghi file) rồi mới xoá thư mục
  for (let i = 0; i < 50 && running === key; i++) await new Promise((r) => setTimeout(r, 100));
  await removeDir(job.slug, job.epId).catch(() => {});
}

// ---------------------------------------------------------------------
// DUNG LƯỢNG
// ---------------------------------------------------------------------
let persistAsked = false;
export async function requestPersist() {
  if (persistAsked || !navigator.storage?.persist) return false;
  persistAsked = true;
  try {
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
export async function getStorageInfo() {
  const info = { usage: 0, quota: 0, persisted: false };
  try {
    const est = await navigator.storage?.estimate?.();
    info.usage = est?.usage || 0;
    info.quota = est?.quota || 0;
  } catch { /* bỏ qua */ }
  try { info.persisted = !!(await navigator.storage?.persisted?.()); } catch { /* bỏ qua */ }
  return info;
}

export const formatBytes = (n) => {
  const v = Number(n) || 0;
  if (v < 1024 * 1024) return `${Math.max(0, Math.round(v / 1024))} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(v < 100 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
};

// ---------------------------------------------------------------------
// TẢI MẠNG
// ---------------------------------------------------------------------
class DownloadError extends Error {
  constructor(message, kind = "other") {
    super(message);
    this.kind = kind;
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
});

async function fetchWithRetry(url, signal, as = "arrayBuffer") {
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(url, { signal, credentials: "omit" });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return as === "text" ? await res.text() : await res.arrayBuffer();
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
      // 404/403... thử lại cũng vô ích
      if (e.status && e.status >= 400 && e.status < 500 && e.status !== 429) break;
      if (attempt < RETRIES) await sleep(800 * 2 ** attempt, signal);
    }
  }
  if (lastErr?.status) {
    throw new DownloadError(`Máy chủ phim trả lỗi ${lastErr.status} khi tải. Link tập này có thể đã hỏng, thử lại sau.`, "http");
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new DownloadError("Mất mạng nên đã dừng tải. Có mạng lại sẽ tự tải tiếp.", "network");
  }
  // fetch() lỗi mà vẫn có mạng: thường là máy chủ phim chặn tải từ trang web khác (CORS)
  throw new DownloadError("Không tải được từ máy chủ phim: máy chủ chặn tải trực tiếp từ trình duyệt (CORS) hoặc mạng chập chờn. Thử lại sau, hoặc chọn phiên bản khác.", "cors");
}

const resolveUrl = (base, rel) => {
  try { return new URL(rel, base).toString(); } catch { return rel; }
};
const attr = (line, name) => {
  const m = line.match(new RegExp(`${name}=("([^"]*)"|[^,]*)`, "i"));
  return m ? (m[2] ?? m[1]) : null;
};

/**
 * Đọc m3u8 gốc -> playlist trong máy + danh sách file cần tải.
 * Master playlist: chọn chất lượng cao nhất.
 */
async function buildPlan(sourceUrl, signal) {
  let url = sourceUrl;
  let text = await fetchWithRetry(url, signal, "text");
  for (let depth = 0; depth < 2 && text.includes("#EXT-X-STREAM-INF"); depth++) {
    const lines = text.split("\n").map((l) => l.trim());
    let best = null;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
      const next = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
      if (!next) continue;
      const bw = Number(attr(lines[i], "BANDWIDTH")) || 0;
      if (!best || bw > best.bw) best = { bw, uri: next };
    }
    if (!best) throw new DownloadError("Playlist của tập này không có luồng phát nào.");
    url = resolveUrl(url, best.uri);
    text = await fetchWithRetry(url, signal, "text");
  }
  if (!text.includes("#EXTINF")) throw new DownloadError("Playlist của tập này không có đoạn phim nào.");
  if (text.includes("#EXT-X-BYTERANGE")) throw new DownloadError("Tập này dùng định dạng chưa hỗ trợ tải về (BYTERANGE).");

  const flags = adSegmentFlags(text);
  const out = [];
  const segments = [];
  const extras = []; // khoá giải mã + init (fMP4)
  const extraByUrl = new Map();
  const addExtra = (prefix, absUrl) => {
    if (!extraByUrl.has(absUrl)) {
      const name = `${prefix}-${extras.length}`;
      extraByUrl.set(absUrl, name);
      extras.push({ name, url: absUrl });
    }
    return extraByUrl.get(absUrl);
  };
  let segIdx = -1;
  let pendingInf = null;
  let duration = 0;
  let adSkipped = 0;
  let encrypted = false;
  const pushDiscontinuity = () => {
    // Bỏ quảng cáo -> 2 thẻ DISCONTINUITY liền nhau, gộp lại 1; không đặt trước đoạn đầu tiên
    if (segments.length && out[out.length - 1] !== "#EXT-X-DISCONTINUITY") out.push("#EXT-X-DISCONTINUITY");
  };

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      pendingInf = line;
    } else if (line === "#EXT-X-DISCONTINUITY") {
      pushDiscontinuity();
    } else if (line.startsWith("#EXT-X-KEY")) {
      const method = (attr(line, "METHOD") || "").toUpperCase();
      if (method === "NONE") { out.push(line); continue; }
      if (method !== "AES-128") throw new DownloadError(`Tập này được mã hoá kiểu ${method || "lạ"}, chưa hỗ trợ tải về.`);
      const uri = attr(line, "URI");
      if (!uri) throw new DownloadError("Tập này được mã hoá nhưng thiếu khoá giải mã.");
      encrypted = true;
      const name = addExtra("key", resolveUrl(url, uri));
      out.push(line.replace(/URI="[^"]*"/i, `URI="${name}"`));
    } else if (line.startsWith("#EXT-X-MAP")) {
      const uri = attr(line, "URI");
      if (!uri) continue;
      const name = addExtra("init", resolveUrl(url, uri));
      out.push(line.replace(/URI="[^"]*"/i, `URI="${name}"`));
    } else if (line.startsWith("#EXT-X-ENDLIST")) {
      // thêm ở cuối
    } else if (line.startsWith("#")) {
      out.push(line);
    } else {
      segIdx++;
      if (flags[segIdx]) {
        adSkipped++;
        pendingInf = null;
        continue;
      }
      const name = `seg-${segments.length}`;
      segments.push({ name, url: resolveUrl(url, line) });
      duration += parseFloat((pendingInf || "#EXTINF:0").slice(8)) || 0;
      out.push(pendingInf || "#EXTINF:0,");
      out.push(name);
      pendingInf = null;
    }
  }
  while (out[out.length - 1] === "#EXT-X-DISCONTINUITY") out.pop();
  out.push("#EXT-X-ENDLIST");
  // MEDIA-SEQUENCE/PLAYLIST-TYPE giữ nguyên; thêm PLAYLIST-TYPE nếu thiếu để hls.js coi là VOD
  if (!out.some((l) => l.startsWith("#EXT-X-PLAYLIST-TYPE"))) out.splice(1, 0, "#EXT-X-PLAYLIST-TYPE:VOD");
  if (out[0] !== "#EXTM3U") out.unshift("#EXTM3U");
  return { playlist: out.join("\n") + "\n", segments, extras, duration, adSkipped, encrypted };
}

function pump() {
  if (running || !ready) return;
  const next = snapshot.find((j) => j.status === "queued");
  if (!next) { updatePendingFlag(); return; }
  running = next.key;
  runJob(next.key).finally(() => {
    running = null;
    controllers.delete(next.key);
    intents.delete(next.key);
    pump();
  });
}

async function runJob(key) {
  const ctrl = new AbortController();
  controllers.set(key, ctrl);
  const { signal } = ctrl;
  let job = jobs.get(key);
  try {
    setJob(key, { status: "preparing", error: "", errorKind: "" });
    updatePendingFlag();
    const dir = await epDir(job.slug, job.epId);

    // Kế hoạch tải: đã có (tải tiếp sau F5) thì dùng lại, chưa có thì đọc m3u8
    let plan;
    try { plan = await readJson(dir, "plan.json"); } catch { plan = null; }
    if (!plan) {
      const built = await buildPlan(job.sourceUrl, signal);
      plan = { segments: built.segments, extras: built.extras };
      await writeFile(dir, "index.m3u8", built.playlist);
      await writeFile(dir, "plan.json", JSON.stringify(plan));
      setJob(key, { duration: Math.round(built.duration), segments: built.segments.length, adSkipped: built.adSkipped, encrypted: built.encrypted });
    }
    job = jobs.get(key);
    setJob(key, { status: "downloading", segments: plan.segments.length });
    await saveMeta(jobs.get(key));

    const existing = await listFiles(dir);
    // Khoá giải mã / init: nhỏ, tải trước
    for (const ex of plan.extras || []) {
      if ((existing.get(ex.name) || 0) > 0) continue;
      const buf = await fetchWithRetry(ex.url, signal);
      await writeFile(dir, ex.name, buf);
    }

    let done = 0, bytes = 0;
    const todo = [];
    for (const seg of plan.segments) {
      const size = existing.get(seg.name) || 0;
      if (size > 0) { done++; bytes += size; } else todo.push(seg);
    }
    setJob(key, { done, bytes });

    let lastMetaAt = Date.now();
    let failure = null;
    let cursor = 0;
    const worker = async () => {
      while (!failure && !signal.aborted && cursor < todo.length) {
        const seg = todo[cursor++];
        try {
          const buf = await fetchWithRetry(seg.url, signal);
          if (signal.aborted) return;
          await writeFile(dir, seg.name, buf);
          done++;
          bytes += buf.byteLength;
          setJob(key, { done, bytes });
          if (Date.now() - lastMetaAt > 4000) {
            lastMetaAt = Date.now();
            saveMeta(jobs.get(key)).catch(() => {});
          }
        } catch (e) {
          if (!signal.aborted && !failure) {
            failure = e;
            ctrl.abort(); // dừng các luồng còn lại
          }
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (failure) throw failure;
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    setJob(key, { status: "done", done, bytes, finishedAt: Date.now() });
    await saveMeta(jobs.get(key));
    // Đã có index.m3u8 trong máy -> bỏ kế hoạch tải cho gọn
    try { await dir.removeEntry("plan.json"); } catch { /* bỏ qua */ }
  } catch (e) {
    const intent = intents.get(key);
    if (intent === "cancel") return; // deleteDownload tự xoá thư mục
    if (intent === "pause") {
      if (jobs.get(key)) await saveMeta({ ...jobs.get(key), status: "paused" }).catch(() => {});
      return;
    }
    if (!jobs.get(key)) return;
    const isQuota = e?.name === "QuotaExceededError";
    const message = isQuota
      ? "Hết dung lượng trình duyệt cho phép. Xoá bớt phim đã tải rồi thử lại."
      : e instanceof DownloadError ? e.message
      : `Lỗi khi tải: ${e?.message || e}`;
    setJob(key, { status: "error", error: message, errorKind: e?.kind || (isQuota ? "quota" : "other") });
    saveMeta(jobs.get(key)).catch(() => {});
  } finally {
    updatePendingFlag();
  }
}

// ---------------------------------------------------------------------
// PHÁT LẠI KHÔNG CẦN MẠNG
// ---------------------------------------------------------------------
/**
 * Dựng playlist phát từ file trong máy (blob URL) cho hls.js.
 * @returns {{ meta, url, revoke }}
 */
export async function openOfflinePlayback(slug, epId) {
  const dir = await epDir(slug, epId, false);
  const meta = await readJson(dir, "meta.json");
  const fh = await dir.getFileHandle("index.m3u8");
  const text = await (await fh.getFile()).text();
  const urls = [];
  const blobFor = async (name) => {
    const file = await (await dir.getFileHandle(name)).getFile();
    const u = URL.createObjectURL(file);
    urls.push(u);
    return u;
  };
  const out = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith("#")) {
      out.push(await blobFor(line));
    } else if (/^#EXT-X-(KEY|MAP)/.test(line) && /URI="([^"]+)"/.test(line)) {
      const name = line.match(/URI="([^"]+)"/)[1];
      out.push(line.replace(/URI="[^"]*"/, `URI="${await blobFor(name)}"`));
    } else {
      out.push(line);
    }
  }
  const playlistUrl = URL.createObjectURL(new Blob([out.join("\n") + "\n"], { type: "application/vnd.apple.mpegurl" }));
  urls.push(playlistUrl);
  return {
    meta: { ...meta, slug, epId },
    url: playlistUrl,
    revoke: () => urls.forEach((u) => URL.revokeObjectURL(u)),
  };
}
