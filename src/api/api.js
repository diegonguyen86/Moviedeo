import axios from "axios";

// Ưu tiên gọi trực tiếp https://phimapi.com để tránh độ trễ qua Vercel Serverless proxy (tiết kiệm 300-800ms)
// PhimAPI đã bật sẵn CORS (Access-Control-Allow-Origin: *)
const PRIMARY_BASE_URL = 'https://phimapi.com';
const FALLBACK_BASE_URL = '/phim-proxy';

const apiClient = axios.create({ 
  baseURL: PRIMARY_BASE_URL,
  timeout: 8000 // 8s timeout tránh treo request
});

// --- BỘ NHỚ ĐỆM KÉP: RAM (Memory Cache 0ms) + LocalStorage (Persistent) ---
const CACHE_TIME = 24 * 60 * 60 * 1000; // 24 giờ
const STALE_TIME = 10 * 60 * 1000;      // 10 phút (SWR: sau 10p sẽ âm thầm tải mới ở background)

const memoryCache = new Map();

export const getCachedData = (key) => {
  // 1. Kiểm tra RAM trước (Tốc độ 0ms, không tốn CPU parse JSON)
  if (memoryCache.has(key)) {
    const mem = memoryCache.get(key);
    if (Date.now() - mem.timestamp < CACHE_TIME) {
      return mem.data;
    }
    memoryCache.delete(key);
  }

  // 2. Kiểm tra LocalStorage
  try {
    const cached = localStorage.getItem("kkphim_" + key);
    if (!cached) return null;
    const { data, timestamp } = JSON.parse(cached);
    if (Date.now() - timestamp > CACHE_TIME) {
      localStorage.removeItem("kkphim_" + key);
      return null;
    }
    // Đưa ngược vào RAM để lần sau gọi có ngay trong 0ms
    memoryCache.set(key, { data, timestamp });
    return data;
  } catch (e) {
    return null;
  }
};

export const setCachedData = (key, data) => {
  const timestamp = Date.now();
  memoryCache.set(key, { data, timestamp });
  try {
    localStorage.setItem("kkphim_" + key, JSON.stringify({ data, timestamp }));
  } catch (error) {
    // Nếu LocalStorage đầy, dọn bớt các cache cũ
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("kkphim_")) {
          localStorage.removeItem(k);
          break;
        }
      }
    } catch (_) {}
  }
};

// CƠ CHẾ SWR (Stale-While-Revalidate):
// - Nếu đã có cache: Trả về NGAY LẬP TỨC trong 0ms cho UI hiển thị
// - Nếu cache đã cũ (> 10 phút): Tự động fetch ngầm ở background để cập nhật cache mới nhất
export const safeGet = async (url) => {
  const cached = getCachedData(url);
  const mem = memoryCache.get(url);
  const isStale = !mem || (Date.now() - mem.timestamp > STALE_TIME);

  if (cached) {
    // Nếu cache đã hơi cũ (> 10 phút), âm thầm tải mới ở background
    if (isStale) {
      fetchAndCache(url).catch(() => {});
    }
    return cached;
  }

  // Chưa có cache -> Phải chờ lấy dữ liệu lần đầu
  return await fetchAndCache(url);
};

const fetchAndCache = async (url) => {
  try {
    // Thử gọi trực tiếp phimapi.com
    const res = await apiClient.get(url);
    if (res.data) {
      setCachedData(url, res.data);
      return res.data;
    }
  } catch (error) {
    // Nếu lỗi mạng, thử fallback qua proxy /phim-proxy
    try {
      const fallbackRes = await axios.get(`${FALLBACK_BASE_URL}${url}`, { timeout: 8000 });
      if (fallbackRes.data) {
        setCachedData(url, fallbackRes.data);
        return fallbackRes.data;
      }
    } catch (fallbackError) {
      console.warn("Lỗi gọi API (cả trực tiếp và proxy):", url);
    }
  }
  // PhimAPI sập / bị chặn hẳn -> lấy danh sách / chi tiết từ nguồn dự phòng (Nguồn C)
  const backup = await backupMirror(url);
  if (backup) {
    setCachedData(url, backup);
    return backup;
  }
  return { status: false, items: [], data: { items: [] } };
};

// =====================================================================
// NHIỀU NGUỒN PHIM: KKPhim (chính) + Nguồn C + VSMOV (dự phòng)
//
// Phân biệt 2 khái niệm (trước đây bị trộn chung 1 danh sách "Nguồn C · Vietsub #1"):
//   - NGUỒN PHIM (source): nơi cung cấp phim — s1 (KKPhim) | s2 (Nguồn C) | s3 (VSMOV)
//   - PHIÊN BẢN (version): bản ngôn ngữ trong 1 nguồn — Vietsub | Lồng tiếng | Thuyết minh | 4K...
// Mỗi server trong episodes[] có: source, version, server_name (= version), backup (nguồn khác KKPhim).
//
// Cách dùng nguồn dự phòng:
//  1. Danh mục: KKPhim không trả lời được (kể cả qua proxy) -> đọc danh sách / tìm kiếm / chi tiết từ
//     Nguồn C, rồi VSMOV (đổi về đúng định dạng KKPhim mà web đang đọc).
//  2. Server phát: mỗi phim được ghép thêm server của Nguồn C và VSMOV (tìm ĐÚNG phim theo mã TMDB,
//     không đoán theo tên). Link KKPhim hỏng -> trình phát tự chuyển Nguồn C, rồi VSMOV.
//  Nguồn C và VSMOV chỉ có link nhúng (embed) -> phát bằng trình phát nhúng của họ
//  (không tự bỏ quảng cáo / lưu tiến độ). Trình nhúng Nguồn C trả 403 nếu không có Referer
//  -> iframe trong VideoPlayer.jsx đặt referrerPolicy.
// =====================================================================
export const SOURCES = [
  // Tên hiển thị trung tính, không lộ tên nhà cung cấp (s1 = KKPhim, s2 = Nguồn C, s3 = VSMOV)
  { id: "s1", label: "Máy chủ 1" },
  { id: "s2", label: "Máy chủ 2" },
  { id: "s3", label: "Máy chủ 3" },
];
export const sourceLabel = (id) => SOURCES.find((s) => s.id === id)?.label || "Máy chủ 1";

const toSlug = (str) => String(str || "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d")
  .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const normName = (str) => toSlug(str).replace(/-/g, "");

// "Vietsub\r\n   #1" / "Lồng Tiếng #1" / "Thuyết minh #2" -> "Vietsub" / "Lồng tiếng" / "Thuyết minh #2"
const cleanVersion = (name) => {
  const s = String(name || "").replace(/\s+/g, " ").replace(/\s*#1$/, "").trim();
  const key = normName(s);
  if (key.startsWith("longtieng")) return "Lồng tiếng" + s.slice(s.toLowerCase().indexOf("tiếng") + 5);
  if (key.startsWith("thuyetminh")) return "Thuyết minh" + s.slice(s.toLowerCase().indexOf("minh") + 4);
  return s || "Vietsub";
};

// Gắn nhãn nguồn + phiên bản cho danh sách server
const tagServers = (servers, source) => (servers || []).map((sv) => {
  const version = cleanVersion(sv.server_name);
  return { ...sv, source, version, server_name: version, backup: source !== "s1" };
});

const epNumber = (name) => {
  const m = String(name || "").match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
};

// Có phải cùng 1 phim? Ưu tiên mã TMDB (chắc chắn); phim không có mã TMDB thì phải trùng tên + năm
const isSameMovie = (movie, item) => {
  const a = movie?.tmdb, b = item?.tmdb;
  if (a?.id && b?.id) {
    if (String(a.id) !== String(b.id) || a.type !== b.type) return false;
    if (a.type === "tv") {
      const sa = a.season ? Number(a.season) : null;
      const sb = b.season ? Number(b.season) : null;
      if (sa && sb) return sa === sb;
      if (sa && sa > 1 && !sb) return false; // phần 2+ mà bên kia không ghi phần -> không chắc, bỏ
    }
    return true;
  }
  return normName(item.name) === normName(movie.name) &&
    (!movie.year || !item.year || String(movie.year) === String(item.year));
};

// Đổi tên tập của nguồn dự phòng theo tên tập KKPhim ("1" -> "Tập 01") để lịch sử xem,
// "tập tiếp theo" và đổi nguồn giữ đúng tập.
const alignEpisodeNames = (servers, primaryServers) => {
  const primaryEps = primaryServers?.[0]?.server_data || [];
  if (!primaryEps.length) return servers;
  const byNum = new Map();
  for (const ep of primaryEps) {
    const n = epNumber(ep.name);
    if (n !== null && !byNum.has(n)) byNum.set(n, ep.name);
  }
  const byName = new Map(primaryEps.map((ep) => [normName(ep.name), ep.name]));
  return servers.map((sv) => ({
    ...sv,
    server_data: sv.server_data.map((ep) => {
      const n = epNumber(ep.name);
      return { ...ep, name: byName.get(normName(ep.name)) || (n !== null && byNum.get(n)) || ep.name };
    }),
  }));
};

const pagedList = (items, pagination, source) => ({
  status: true, items, pagination, data: { items, params: { pagination } }, source,
});

// ----------------------------- NGUỒN C -----------------------------
// Tài liệu: https://phim.nguonc.com/api-document — định dạng KHÁC KKPhim nên phải đổi lại.
const ncClient = axios.create({ baseURL: "https://phim.nguonc.com/api", timeout: 8000 });

// Nguồn C đặt NGƯỢC tên ảnh: thumb_url là ảnh dọc, poster_url là ảnh ngang.
const ncMovie = (it = {}) => {
  const groups = Object.values(it.category || {});
  const groupList = (name) => (groups.find((g) => g?.group?.name === name)?.list || [])
    .map((c) => ({ id: c.id, name: c.name, slug: toSlug(c.name) }));
  const split = (v) => (v ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : []);
  return {
    name: it.name || "",
    origin_name: it.original_name || "",
    slug: it.slug,
    year: it.year ? Number(it.year) || it.year : "",
    poster_url: it.thumb_url || it.poster_url_webp || "",
    thumb_url: it.poster_url || it.thumb_url || "",
    quality: it.quality || "HD",
    lang: it.language || "Vietsub",
    episode_current: it.current_episode || "",
    episode_total: it.total_episodes ? String(it.total_episodes) : "",
    time: it.time || "",
    content: it.description || "",
    actor: split(it.casts),
    director: split(it.director),
    category: groupList("Thể loại"),
    country: groupList("Quốc gia"),
    tmdb: it.tmdb?.id ? { ...it.tmdb, id: String(it.tmdb.id) } : null,
  };
};

const ncEpisodes = (episodes) => (episodes || [])
  .map((sv) => ({
    server_name: sv.server_name,
    server_data: (sv.items || []).filter((ep) => ep.embed || ep.m3u8).map((ep) => ({
      name: ep.name, slug: ep.slug, filename: ep.name,
      link_embed: ep.embed || "", link_m3u8: ep.m3u8 || "",
    })),
  }))
  .filter((sv) => sv.server_data.length > 0);

const ncPagination = (pg = {}) => ({
  totalItems: pg.total_items || 0,
  totalItemsPerPage: pg.items_per_page || 10,
  currentPage: pg.current_page || 1,
  totalPages: pg.total_page || 1,
});

const NGUONC = {
  id: "s2",
  get: async (path) => {
    const key = "nc:" + path;
    const cached = getCachedData(key);
    if (cached) return cached;
    const data = (await ncClient.get(path))?.data;
    if (data && data.status !== "error" && data.status !== false) setCachedData(key, data);
    return data;
  },
  async list(kind, slug, page) {
    const path = {
      new: `/films/phim-moi-cap-nhat?page=${page}`,
      "danh-sach": `/films/danh-sach/${slug}?page=${page}`,
      "the-loai": `/films/the-loai/${slug}?page=${page}`,
      "quoc-gia": `/films/quoc-gia/${slug}?page=${page}`,
      nam: `/films/nam-phat-hanh/${slug}?page=${page}`,
      search: `/films/search?keyword=${encodeURIComponent(slug)}&page=${page}`,
    }[kind];
    const nc = await this.get(path);
    const items = (nc?.items || []).map(ncMovie).filter((m) => m.slug);
    return items.length ? pagedList(items, ncPagination(nc.paginate), this.id) : null;
  },
  async detail(slug) {
    const d = await this.get(`/film/${slug}`);
    if (!d?.movie) return null;
    return { status: true, msg: "", movie: ncMovie(d.movie), episodes: ncEpisodes(d.movie.episodes) };
  },
  async search(keyword) {
    return (await this.list("search", keyword, 1))?.items || [];
  },
};

// ----------------------------- VSMOV -----------------------------
// Tài liệu: https://vsmov.com/api — cùng định dạng KKPhim (chỉ có link_embed, không có m3u8).
const vsClient = axios.create({ baseURL: "https://vsmov.com/api", timeout: 8000 });

const VSMOV = {
  id: "s3",
  get: async (path) => {
    const key = "vs:" + path;
    const cached = getCachedData(key);
    if (cached) return cached;
    const data = (await vsClient.get(path))?.data;
    if (data && data.status !== false) setCachedData(key, data);
    return data;
  },
  async list(kind, slug, page) {
    const path = {
      new: `/danh-sach/phim-moi-cap-nhat?page=${page}`,
      "danh-sach": `/danh-sach/${slug}?page=${page}`,
      "the-loai": `/the-loai/${slug}?page=${page}`,
      "quoc-gia": `/quoc-gia/${slug}?page=${page}`,
      nam: `/nam/${slug}?page=${page}`,
      search: `/tim-kiem?keyword=${encodeURIComponent(slug)}&page=${page}&limit=20`,
    }[kind];
    const vs = await this.get(path);
    const items = vs?.items || [];
    return items.length ? pagedList(items, vs.pagination || {}, this.id) : null;
  },
  async detail(slug) {
    const d = await this.get(`/phim/${slug}`);
    if (!d?.movie) return null;
    const episodes = (d.episodes || [])
      .map((sv) => ({ ...sv, server_data: (sv.server_data || []).filter((ep) => ep.link_embed || ep.link_m3u8) }))
      .filter((sv) => sv.server_data.length > 0);
    return { status: true, msg: "", movie: d.movie, episodes };
  },
  async search(keyword) {
    return (await this.list("search", keyword, 1))?.items || [];
  },
};

// Thứ tự dự phòng: Nguồn C trước (VSMOV phát hay bị giật), rồi VSMOV
const BACKUP_PROVIDERS = [NGUONC, VSMOV];

// Đổi đường dẫn KKPhim -> lời gọi tương ứng của từng nguồn dự phòng (nguồn đầu tiên trả được là dùng)
const backupMirror = async (url) => {
  const [path, qs = ""] = url.split("?");
  const params = new URLSearchParams(qs);
  const page = params.get("page") || "1";
  let m;
  let call = null;
  if (path === "/danh-sach/phim-moi-cap-nhat") call = (p) => p.list("new", "", page);
  else if ((m = path.match(/^\/v1\/api\/(danh-sach|the-loai|quoc-gia|nam)\/([^/]+)$/))) call = (p) => p.list(m[1], m[2], page);
  else if (path === "/v1/api/tim-kiem") call = (p) => p.list("search", params.get("keyword") || "", page);
  else if ((m = path.match(/^\/phim\/([^/]+)$/))) {
    call = async (p) => {
      const d = await p.detail(m[1]);
      return d ? { ...d, episodes: tagServers(d.episodes, p.id), source: p.id } : null;
    };
  }
  if (!call) return null;
  for (const provider of BACKUP_PROVIDERS) {
    try {
      const res = await call(provider);
      if (res) return res;
    } catch {
      // nguồn này cũng lỗi -> thử nguồn kế
    }
  }
  return null;
};

// Tìm slug của phim trên 1 nguồn dự phòng (nhớ 24 giờ, kể cả "không có" để khỏi tìm lại)
const lookups = new Map();
const findSlugOn = (provider, movie) => {
  const key = `${provider.id}_match_${movie.slug}`;
  const cached = getCachedData(key);
  if (cached) return Promise.resolve(cached.slug || null);
  if (lookups.has(key)) return lookups.get(key);
  const job = (async () => {
    let found = null;
    // Hay trùng luôn slug với KKPhim -> thử thẳng trước (1 lần gọi), không khớp mới tìm kiếm
    try {
      const d = await provider.detail(movie.slug);
      if (d?.movie && isSameMovie(movie, d.movie)) found = d.movie;
    } catch { /* không có slug này */ }
    if (!found) found = (await provider.search(movie.name).catch(() => [])).find((it) => isSameMovie(movie, it));
    if (!found && movie.origin_name && movie.origin_name !== movie.name) {
      found = (await provider.search(movie.origin_name).catch(() => [])).find((it) => isSameMovie(movie, it));
    }
    setCachedData(key, { slug: found?.slug || "" });
    return found?.slug || null;
  })().finally(() => lookups.delete(key));
  lookups.set(key, job);
  return job;
};

const serversFrom = async (provider, movie, primaryServers) => {
  try {
    const slug = await findSlugOn(provider, movie);
    if (!slug) return [];
    const d = await provider.detail(slug);
    return alignEpisodeNames(tagServers(d?.episodes, provider.id), primaryServers);
  } catch {
    return [];
  }
};

/**
 * Server của các nguồn dự phòng (Nguồn C, VSMOV) cho 1 phim của KKPhim, theo thứ tự nguồn.
 * Mỗi server: { source, version, server_name, backup: true, server_data[] }.
 */
export const apiGetBackupServers = async (movie, primaryServers = []) => {
  if (!movie?.slug) return [];
  const lists = await Promise.all(BACKUP_PROVIDERS.map((p) => serversFrom(p, movie, primaryServers)));
  return lists.flat();
};

const withTimeout = (promise, ms, fallback) => Promise.race([
  promise,
  new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
]);

// --- CÁC HÀM EXPORT ---
export const apiGetPhimMoiCapNhat = (page = 1) => safeGet(`/danh-sach/phim-moi-cap-nhat?page=${page}`);
export const apiGetPhimTheoDanhSach = (slug, page = 1) => safeGet(`/v1/api/danh-sach/${slug}?page=${page}`);
// Chi tiết phim: server KKPhim (gắn nhãn nguồn + phiên bản) + server của các nguồn dự phòng.
// KKPhim không có phim này -> lấy chi tiết từ nguồn dự phòng. Chỉ chờ nguồn dự phòng tối đa 1.2 giây
// (không làm chậm trang); quá giờ thì việc tìm vẫn chạy nền, trình phát tự ghép thêm khi có,
// lần mở sau có sẵn trong bộ nhớ đệm.
export const apiGetPhimDetail = async (slug) => {
  const res = await safeGet(`/phim/${slug}`);
  if (!res?.movie) {
    const backup = await backupMirror(`/phim/${slug}`);
    return backup || res;
  }
  if (res.source && res.source !== "s1") return res; // đã là dữ liệu của nguồn dự phòng
  const primary = tagServers(res.episodes, "s1");
  const backup = await withTimeout(apiGetBackupServers(res.movie, primary), 1200, []);
  return { ...res, source: "s1", episodes: [...primary, ...backup] };
};
export const apiGetPhimTheoTheLoai = (slug, page = 1) => safeGet(`/v1/api/the-loai/${slug}?page=${page}`);
export const apiGetPhimTheoQuocGia = (slug, page = 1) => safeGet(`/v1/api/quoc-gia/${slug}?page=${page}`);
export const apiGetPhimTheoNam = (slug, page = 1) => safeGet(`/v1/api/nam/${slug}?page=${page}`);
export const apiSearchPhim = (keyword, page = 1) => safeGet(`/v1/api/tim-kiem?keyword=${encodeURIComponent(keyword)}&page=${page}`);
export const apiSearchByTitle = (title) => safeGet(`/v1/api/tim-kiem?keyword=${encodeURIComponent(title)}&page=1`);

// TMDB: gọi qua API trung gian /api/tmdb (khoá TMDB nằm ở server, không còn trong mã web)
const tmdbGet = async (path, params = {}) => {
  const qs = new URLSearchParams({ path, ...params });
  const res = await fetch(`/api/tmdb?${qs.toString()}`);
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return res.json();
};

/**
 * Logo phim (ảnh tên phim trong suốt) cho banner trang chủ.
 * movie: chi tiết phim từ PhimAPI (cần tmdb.id). Trước đây tìm theo TÊN -> dễ ra logo phim khác
 * (cùng lỗi với trailer "Xóm Nhỏ" -> "Hamlet"); giờ chỉ dùng mã TMDB có sẵn, không có thì thôi.
 */
export const apiGetMovieLogo = async (movie) => {
  const tmdb = movie?.tmdb;
  if (!tmdb?.id || (tmdb.type !== "movie" && tmdb.type !== "tv")) return null;
  const cacheKey = `logo_v2_${tmdb.type}_${tmdb.id}`;
  const cached = getCachedData(cacheKey);
  if (cached !== null && cached !== undefined) return cached || null;
  try {
    const data = await tmdbGet(`${tmdb.type}/${tmdb.id}/images`, { include_image_language: "vi,en,null" });
    const logos = data.logos || [];
    const best = logos.find((l) => l.iso_639_1 === "vi") || logos.find((l) => l.iso_639_1 === "en") || logos[0];
    const url = best ? `https://image.tmdb.org/t/p/w500${best.file_path}` : "";
    setCachedData(cacheKey, url);
    return url || null;
  } catch {
    return null;
  }
};

// =====================================================================
// TRAILER (sửa 11/2026)
// Lỗi cũ: (1) PhimAPI không có trailer -> tìm TMDB theo TÊN rồi lấy kết quả đầu tiên => hay ra
// trailer phim khác; (2) không kiểm tra video còn sống / còn cho nhúng.
// Giờ, theo thứ tự, lấy video ĐẦU TIÊN còn phát được (kiểm tra qua YouTube oEmbed):
//   1. Trailer do PhimAPI gắn sẵn (thường là bản Việt hoá / đúng phần)
//   2. TMDB theo MÃ phim có sẵn trong dữ liệu (phim bộ: ưu tiên đúng PHẦN), chỉ lấy Trailer/Teaser,
//      ưu tiên tiếng Việt > chính thức > mới nhất
//   (KHÔNG tìm theo tên: "Xóm Nhỏ" có tên gốc "Hamlet" -> trùng cả năm mà ra trailer phim Hamlet của
//    Universal. Thà báo chưa có trailer còn hơn mở nhầm phim.)
// Không tìm được -> null (nút Trailer báo "chưa có trailer"), không bao giờ mở nhầm phim khác.
// =====================================================================
const youtubeIdOf = (url) => {
  const m = String(url || "").match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
};

// 200 = còn sống và cho nhúng; 401 = chủ kênh tắt nhúng; 404/400 = đã xoá / riêng tư
const isYoutubePlayable = async (key) => {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${key}`)}&format=json`);
    return res.ok;
  } catch {
    return true; // mạng chặn oEmbed thì cứ thử phát
  }
};

const pickTmdbTrailers = (videos = []) => {
  const typeRank = { Trailer: 0, Teaser: 1 };
  return videos
    .filter((v) => v.site === "YouTube" && v.key && v.type in typeRank)
    .sort((a, b) =>
      (typeRank[a.type] - typeRank[b.type]) ||
      ((b.iso_639_1 === "vi") - (a.iso_639_1 === "vi")) ||
      ((b.official ? 1 : 0) - (a.official ? 1 : 0)) ||
      (new Date(b.published_at || 0) - new Date(a.published_at || 0))
    )
    .map((v) => v.key);
};

const tmdbVideos = async (path) => {
  try {
    const data = await tmdbGet(`${path}/videos`, { include_video_language: "vi,en,null" });
    return data.results || [];
  } catch {
    return [];
  }
};

/**
 * movie: chi tiết phim từ PhimAPI (trailer_url, tmdb{id,type,season}, year, name, origin_name).
 * Trả về mã video YouTube hoặc null.
 */
export const apiGetTrailer = async (slug, title, movie = null) => {
  const cacheKey = `trailer_v3_${(slug || title || "").toLowerCase().trim()}`;
  const cached = getCachedData(cacheKey);
  if (cached !== null && cached !== undefined) return cached || null;

  let detail = movie;
  if (!detail && slug) {
    try { detail = (await apiGetPhimDetail(slug))?.movie || null; } catch { detail = null; }
  }
  void title; // giữ tham số cho tương thích, không còn tìm theo tên

  const candidates = [];
  const fromPhimApi = youtubeIdOf(detail?.trailer_url);
  if (fromPhimApi) candidates.push(fromPhimApi);

  const tmdb = detail?.tmdb;
  if (tmdb?.id && (tmdb.type === "movie" || tmdb.type === "tv")) {
    if (tmdb.type === "tv" && tmdb.season) {
      candidates.push(...pickTmdbTrailers(await tmdbVideos(`tv/${tmdb.id}/season/${tmdb.season}`)));
    }
    candidates.push(...pickTmdbTrailers(await tmdbVideos(`${tmdb.type}/${tmdb.id}`)));
  }

  const seen = new Set();
  for (const key of candidates) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > 5) break; // đủ rồi, không kiểm tra quá nhiều
    if (await isYoutubePlayable(key)) {
      setCachedData(cacheKey, key);
      return key;
    }
  }
  setCachedData(cacheKey, "");
  return null;
};


const getFullImageUrl = (url) => {
  if (!url) return "";
  if (url.startsWith("http")) return url;
  return `https://phimimg.com/${url}`;
};

export const formatMovieItem = (item) => ({
  id: item.slug || item.id, 
  title: item.name || item.title || "",
  name: item.name || item.title || "",
  origin_name: item.origin_name || item.original_name || item.original_title || "",
  image: getFullImageUrl(item.poster_url || item.thumb_url),
  thumb_url: getFullImageUrl(item.thumb_url || item.poster_url),
  year: item.year || item.time || "2024",
  quality: item.quality || "HD",
  lang: item.lang || "Vietsub",
  description: item.content?.replace(/<[^>]*>?/gm, '') || item.description || ""
});

// --- GROUP SEASONS & MOVIES LOGIC (THUẬT TOÁN GỘP PHẦN VÀ MOVIE THEO NĂM PHÁT HÀNH) ---
export const apiGetRelatedSeasons = async (movieName, originalName) => {
  if (!movieName) return [];
  
  // 1. Tách tên gốc của phim (loại bỏ "Phần X", "Season X", "Mùa X", "SS X")
  const seasonRegex = /(.+?)\s*(?:[([-]?\s*(?:Phần|Season|Mùa|SS|S)\s*(\d+)[)\]-]?)/i;
  const match = movieName.match(seasonRegex);
  
  let baseName = movieName;
  if (match) {
    baseName = match[1].trim();
  } else if (originalName) {
    const origMatch = originalName.match(seasonRegex);
    baseName = origMatch ? origMatch[1].trim() : originalName.trim();
  }

  // Dọn dẹp ký tự thừa ở đuôi (dấu hai chấm, gạch nối, ngoặc)
  baseName = baseName.replace(/[:\-–—()]+$/, '').trim();
  
  // 2. Tìm kiếm các phim liên quan theo baseName
  const searchRes = await apiSearchByTitle(baseName);
  const items = searchRes?.data?.items || searchRes?.items || [];
  
  if (items.length <= 1) return [];

  // Bỏ dấu tiếng Việt trước khi so (trước đây [^a-z0-9] xoá luôn chữ có dấu -> "Chức Nữ" thành "chcn")
  const normalize = (str) => String(str || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
  const stripSeason = (str) => {
    const m = String(str || '').match(seasonRegex);
    return (m ? m[1] : String(str || '')).replace(/[:\-–—()]+$/, '').trim();
  };
  // Hai tên "cùng gốc": trùng nhau, hoặc tên này chứa tên kia (đủ dài để không bắt nhầm chữ ngắn như "Yêu")
  const sameBase = (a, b) => {
    if (!a || !b) return false;
    if (a === b) return true;
    const shorter = a.length < b.length ? a : b;
    return shorter.length >= 6 && (a.includes(b) || b.includes(a));
  };

  const vnBase = normalize(stripSeason(movieName));
  const origBase = normalize(stripSeason(originalName));

  // LỖI CŨ: chỉ cần trùng tên gốc tiếng Anh là bị gộp -> "Ngưu Lang Chức Nữ" (2025) và "Yêu Điên Dại" (2001)
  // cùng tên "Head Over Heels" bị gộp thành Movie 1 / Movie 2.
  // Giờ phải cùng tên tiếng Việt (bỏ "Phần X"); nếu cả hai đều có tên gốc thì tên gốc cũng không được khác hẳn nhau.
  const related = items.filter(item => {
    const itemVn = normalize(stripSeason(item.name));
    if (!sameBase(itemVn, vnBase)) return false;
    const itemOrig = normalize(stripSeason(item.origin_name || item.original_name));
    if (origBase && itemOrig && !sameBase(itemOrig, origBase)) return false;
    return true;
  });

  if (related.length <= 1) return [];

  // 3. Phân loại chuẩn: Có chữ "Phần/Season" xếp vào Seasons, Không có chữ "Phần" xếp vào Movies
  const extractNumRegex = /(?:Phần|Mùa|Season|SS)\s*(\d+)/i;
  const slugNumRegex = /(?:phan|mua|season|ss)-?(\d+)/i;

  const numberedSeasons = [];
  const movieExtras = [];

  for (const item of related) {
    let sNum = null;
    const m = (item.name && item.name.match(extractNumRegex)) ||
              (item.origin_name && item.origin_name.match(extractNumRegex)) ||
              (item.slug && item.slug.match(slugNumRegex));
    if (m) {
      sNum = parseInt(m[1]);
    }

    if (sNum !== null) {
      numberedSeasons.push({
        ...formatMovieItem(item),
        exactName: normalize(stripSeason(item.name)) === vnBase,
        seasonNumber: sNum,
        label: `Phần ${sNum}`,
        rawName: item.name
      });
    } else {
      movieExtras.push(item);
    }
  }

  // Sắp xếp các Phần theo thứ tự: Phần 1, Phần 2, Phần 3...
  // Cùng số phần thì ưu tiên bản trùng đúng tên (vd "Trò Chơi Con Mực (Phần 2)" thắng "Thử Thách Trò Chơi Con Mực (Phần 2)")
  numberedSeasons.sort((a, b) => (a.seasonNumber - b.seasonNumber) || (b.exactName - a.exactName));

  // Khử trùng lặp: Mỗi phần chỉ lấy 1 bản chuẩn duy nhất
  const seenSeasons = new Set();
  const uniqueSeasons = [];
  for (const s of numberedSeasons) {
    if (!seenSeasons.has(s.seasonNumber)) {
      seenSeasons.add(s.seasonNumber);
      uniqueSeasons.push(s);
    }
  }

  // Sắp xếp các Movie dựa vào thời gian phát hành (Năm / Year) từ cũ đến mới (Ascending)
  const getYear = (it) => {
    const match = String(it.year || it.time || '').match(/\d{4}/);
    return match ? parseInt(match[0]) : 0;
  };
  movieExtras.sort((a, b) => getYear(a) - getYear(b));

  // Gán nhãn cho Movie: Nếu chỉ có 1 movie thì nhãn là "Movie", nếu có từ 2 movie trở lên thì là "Movie 1", "Movie 2", "Movie 3"...
  const formattedMovies = movieExtras.map((item, idx) => {
    const label = movieExtras.length === 1 ? 'Movie' : `Movie ${idx + 1}`;
    return {
      ...formatMovieItem(item),
      seasonNumber: 1000 + idx,
      label,
      rawName: item.name
    };
  });

  // Khử trùng lặp giữa các Movie (tránh trùng slug)
  const seenIds = new Set(uniqueSeasons.map(s => s.id));
  const uniqueMovies = [];
  for (const m of formattedMovies) {
    if (!seenIds.has(m.id)) {
      seenIds.add(m.id);
      uniqueMovies.push(m);
    }
  }

  // Trả về danh sách gồm các Phần phim trước, tiếp theo là các Movie sắp xếp theo năm phát hành
  return [...uniqueSeasons, ...uniqueMovies];
};

export const deduplicateSeasons = (movies) => {
  if (!movies || movies.length === 0) return [];
  
  const seasonRegex = /(.+?)\s*(?:Phần|Season|Mùa)\s*(\d+)/i;
  const groups = {};
  
  for (const movie of movies) {
    const rawName = movie.title || movie.name || "";
    const match = rawName.match(seasonRegex);
    
    let baseName = rawName;
    let seasonNum = 1;
    
    if (match) {
      baseName = match[1].trim();
      seasonNum = parseInt(match[2]);
    }
    
    const normalizedBase = String(baseName).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!normalizedBase) continue;
    
    if (!groups[normalizedBase]) {
      groups[normalizedBase] = { bestMovie: movie, maxSeason: seasonNum };
    } else {
      if (seasonNum > groups[normalizedBase].maxSeason) {
        groups[normalizedBase] = { bestMovie: movie, maxSeason: seasonNum };
      }
    }
  }
  
  const bestMoviesSet = new Set(Object.values(groups).map(g => g.bestMovie.id));
  return movies.filter(m => bestMoviesSet.has(m.id));
};
