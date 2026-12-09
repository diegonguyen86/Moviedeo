import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useNotification } from "../context/NotificationContext";
import { srcOf, episodesOf } from "../utils/watchProgress";
import { addDownloads, initDownloads, useDownloads, makeEpId, jobKey } from "../utils/offlineDownloads";

const epLabel = (name) => String(name || "").replace(/tập/gi, "").replace(/:/g, "").trim() || name;

// Hộp chọn phiên bản + tập để tải về máy (chỉ Máy chủ 1 có link m3u8 tải được)
export default function DownloadModal({ onClose, slug, title, image, servers, initialServerIndex }) {
  const { showToast } = useNotification();
  const { jobs } = useDownloads();
  useEffect(() => { initDownloads(); }, []);

  const versions = useMemo(() => (servers || [])
    .map((sv, idx) => ({ sv, idx }))
    .filter(({ sv }) => srcOf(sv) === "s1" && episodesOf(sv).some((e) => e.link_m3u8)), [servers]);
  const [serverIdx, setServerIdx] = useState(() =>
    versions.some((v) => v.idx === initialServerIndex) ? initialServerIndex : versions[0]?.idx);
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);

  const server = servers?.[serverIdx];
  const version = server?.server_name || server?.version || "";
  const episodes = episodesOf(server).map((ep, index) => ({ ep, index })).filter(({ ep }) => ep.link_m3u8);
  const statusOf = (ep) => jobs.find((j) => j.key === jobKey(slug, makeEpId(version, ep)))?.status;
  const selectable = episodes.filter(({ ep }) => !statusOf(ep));

  // Esc để đóng
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (i) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });
  const allSelected = selectable.length > 0 && selectable.every(({ index }) => selected.has(index));

  const start = async () => {
    const chosen = episodes.filter(({ index }) => selected.has(index));
    if (!chosen.length) return;
    setBusy(true);
    try {
      const n = await addDownloads({ slug, title, image, version, episodes: chosen });
      showToast(n > 0 ? `Đã thêm ${n} tập vào hàng chờ tải` : "Các tập này đã có trong danh sách tải", "success");
      setSelected(new Set());
    } catch {
      showToast("Không bắt đầu tải được, thử lại sau nhé", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dl-title"
        onClick={(e) => e.stopPropagation()}
        className="animate-fade-in flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-2xl border border-line bg-raised shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 id="dl-title" className="text-lg font-semibold text-fg">Tải về máy</h2>
            <p className="mt-0.5 truncate text-sm text-fg-2">{title}</p>
          </div>
          <button onClick={onClose} className="flex size-9 shrink-0 items-center justify-center rounded-full text-fg-2 hover:bg-white/10 hover:text-fg" aria-label="Đóng">
            <span className="material-symbols-outlined text-[22px]">close</span>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {versions.length > 1 && (
            <div className="mb-4">
              <span className="mb-1.5 block text-xs text-fg-3">Phiên bản</span>
              <div className="scrollbar-clean flex max-w-full gap-1 overflow-x-auto rounded-xl bg-white/[0.04] p-1" role="tablist" aria-label="Phiên bản">
                {versions.map(({ sv, idx }) => (
                  <button
                    key={idx}
                    role="tab"
                    aria-selected={serverIdx === idx}
                    onClick={() => { setServerIdx(idx); setSelected(new Set()); }}
                    className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-sm transition-colors ${serverIdx === idx ? "bg-white/10 font-medium text-fg" : "text-fg-2 hover:text-fg"}`}
                  >
                    {sv.version || sv.server_name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs text-fg-3">Chọn tập ({episodes.length})</span>
            {selectable.length > 1 && (
              <button
                onClick={() => setSelected(allSelected ? new Set() : new Set(selectable.map(({ index }) => index)))}
                className="h-8 rounded-lg px-2 text-sm font-medium text-fg hover:bg-white/5"
              >
                {allSelected ? "Bỏ chọn hết" : "Chọn hết"}
              </button>
            )}
          </div>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
            {episodes.map(({ ep, index }) => {
              const st = statusOf(ep);
              const on = selected.has(index);
              return (
                <button
                  key={`${ep.slug || ep.name}-${index}`}
                  disabled={!!st}
                  onClick={() => toggle(index)}
                  aria-pressed={on}
                  title={st === "done" ? "Đã tải về máy" : st ? "Đang trong danh sách tải" : undefined}
                  className={`relative h-10 truncate rounded-lg px-2 text-sm tabular-nums transition-colors disabled:cursor-default ${
                    st ? "bg-white/[0.03] text-fg-3"
                      : on ? "bg-fg font-medium text-canvas"
                      : "bg-white/[0.05] text-fg-2 hover:bg-white/10 hover:text-fg"}`}
                >
                  {epLabel(ep.name)}
                  {st && (
                    <span className={`material-symbols-outlined absolute right-0.5 top-0.5 text-[14px] ${st === "done" ? "text-emerald-400" : "text-cat-1"}`}>
                      {st === "done" ? "check_circle" : "downloading"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <p className="mt-4 rounded-xl bg-white/[0.04] px-3.5 py-3 text-xs leading-relaxed text-fg-2">
            Phim tải về nằm trong trình duyệt này (xoá dữ liệu trang web là mất), xem được cả khi không có mạng ở mục
            {" "}<Link to="/phim-da-tai" onClick={onClose} className="font-medium text-fg underline-offset-2 hover:underline">Phim đã tải</Link>.
            {" "}Chạy tốt nhất trên Chrome / Edge máy tính. Mỗi tập khoảng vài trăm MB, giữ tab mở trong lúc tải; tắt tab thì lần sau mở web sẽ tải tiếp.
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Link to="/phim-da-tai" onClick={onClose} className="flex h-11 items-center rounded-xl px-4 text-sm font-medium text-fg-2 hover:bg-white/5 hover:text-fg">
            Phim đã tải
          </Link>
          <button
            onClick={start}
            disabled={busy || selected.size === 0}
            className="btn-primary flex h-11 items-center gap-2 rounded-xl px-5 text-sm font-semibold disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[20px]">download</span>
            {selected.size > 0 ? `Tải ${selected.size} tập` : "Chọn tập để tải"}
          </button>
        </div>
      </div>
    </div>
  );
}
