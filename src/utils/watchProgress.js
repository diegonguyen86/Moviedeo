// =====================================================================
// TIẾN ĐỘ XEM DÙNG CHUNG (trình phát, trang chi tiết, thẻ "Xem tiếp", trình phát ngoại tuyến)
//
// - Trong máy: localStorage "progress_{slug}_{epName}" = {t, at} (giây đang xem + lúc lưu).
// - Trên tài khoản: users/{uid}/watchHistory/{slug} = { epName, progress, duration, version, lastWatched... }
//   (dùng chung với app điện thoại / TV, luôn ghi kiểu merge).
// =====================================================================

// VỊ TRÍ XEM LƯU TRONG MÁY: lưu kèm thời điểm {t, at} để so với bản trên tài khoản (Firestore).
// Bản nào lưu GẦN ĐÂY HƠN thì dùng bản đó. (Bản cũ chỉ là số, không có thời điểm -> coi là cũ hơn.)
export const readLocalProgress = (key) => {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    if (raw.startsWith("{")) {
      const o = JSON.parse(raw);
      return { t: Number(o.t) || 0, at: Number(o.at) || 0 };
    }
    return { t: parseFloat(raw) || 0, at: 0 };
  } catch {
    return null;
  }
};

export const writeLocalProgress = (key, t) => {
  try { localStorage.setItem(key, JSON.stringify({ t: Number(t) || 0, at: Date.now() })); } catch { /* đầy bộ nhớ */ }
};

export const progressKey = (slug, epName) => `progress_${slug}_${epName}`;

// Nguồn của 1 server (dữ liệu cũ chưa gắn nhãn = KKPhim "s1")
export const srcOf = (sv) => sv?.source || "s1";
export const episodesOf = (sv) => {
  const list = sv?.server_data || sv?.items || [];
  return Array.isArray(list) ? list : [];
};

/**
 * "XEM TIẾP" MỞ ĐÚNG BẢN: chọn server + tập để phát tiếp từ lịch sử xem.
 *  1. Máy chủ 1 (s1) có server_name === history.version VÀ có đúng tập history.epName
 *  2. Server đang chọn (preferredIdx) có tập đó
 *  3. Server đầu tiên có tập đó
 *  4. Không server nào có tập đó -> tập 1 của server đang chọn / đầu tiên, phát từ 0s
 *     (matched = false: KHÔNG được tua tới số giây của tập khác)
 * Trả về { ep, serverIndex, matched } hoặc null nếu phim không có tập nào.
 */
export function pickResumeTarget(servers, history, preferredIdx = null) {
  const list = Array.isArray(servers) ? servers : [];
  const epName = history?.epName;
  const version = history?.version;
  const hasEp = (sv) => episodesOf(sv).find((e) => e.name === epName);

  if (epName) {
    if (version) {
      const idx = list.findIndex((sv) => srcOf(sv) === "s1" && sv.server_name === version && hasEp(sv));
      if (idx !== -1) return { ep: hasEp(list[idx]), serverIndex: idx, matched: true };
    }
    if (preferredIdx != null && list[preferredIdx] && hasEp(list[preferredIdx])) {
      return { ep: hasEp(list[preferredIdx]), serverIndex: preferredIdx, matched: true };
    }
    const idx = list.findIndex((sv) => hasEp(sv));
    if (idx !== -1) return { ep: hasEp(list[idx]), serverIndex: idx, matched: true };
  }

  const startIdx = preferredIdx != null && episodesOf(list[preferredIdx]).length
    ? preferredIdx
    : list.findIndex((sv) => episodesOf(sv).length > 0);
  if (startIdx == null || startIdx < 0) return null;
  return { ep: episodesOf(list[startIdx])[0], serverIndex: startIdx, matched: false };
}
