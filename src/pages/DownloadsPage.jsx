import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useNotification } from "../context/NotificationContext";
import {
  isOfflineSupported, initDownloads, useDownloads, pauseDownload, resumeDownload, deleteDownload,
  getStorageInfo, formatBytes,
} from "../utils/offlineDownloads";

const epLabel = (name) => {
  const s = String(name || "").replace(/tập/gi, "").replace(/:/g, "").trim();
  return /^\d+$/.test(s) ? `Tập ${s}` : s || name;
};

const STATUS_TEXT = {
  queued: "Đang chờ tải",
  preparing: "Đang chuẩn bị",
  downloading: "Đang tải",
  paused: "Đã tạm dừng",
  error: "Lỗi",
  done: "Đã tải xong",
};

// Ảnh poster lấy từ mạng: mất mạng thì hiện ô trống có icon
function Poster({ src, alt }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex aspect-[2/3] w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-card ring-1 ring-white/10 sm:w-20">
      {src && !failed
        ? <img src={src} alt={alt} onError={() => setFailed(true)} className="h-full w-full object-cover" />
        : <span className="material-symbols-outlined text-[28px] text-fg-3">movie</span>}
    </div>
  );
}

export default function DownloadsPage() {
  const supported = isOfflineSupported();
  const { jobs, ready } = useDownloads();
  const { showConfirm, showToast } = useNotification();
  const navigate = useNavigate();
  const [storage, setStorage] = useState(null);
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);

  useEffect(() => {
    if (!supported) return;
    initDownloads();
    // Tải sẵn trình phát ngoại tuyến (để service worker lưu lại -> mất mạng vẫn mở được)
    import("./OfflinePlayer").catch(() => {});
  }, [supported]);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  // Dung lượng: cập nhật mỗi khi danh sách đổi trạng thái (không theo từng đoạn tải để đỡ tốn)
  const statusSig = jobs.map((j) => `${j.key}:${j.status}`).join("|");
  const doneBytes = Math.round(jobs.reduce((s, j) => s + (j.bytes || 0), 0) / (50 * 1024 * 1024));
  useEffect(() => {
    if (!supported) return;
    getStorageInfo().then(setStorage);
  }, [supported, statusSig, doneBytes]);

  const groups = [];
  for (const j of jobs) {
    let g = groups.find((x) => x.slug === j.slug);
    if (!g) { g = { slug: j.slug, title: j.title, image: j.image, items: [] }; groups.push(g); }
    g.items.push(j);
  }
  groups.forEach((g) => g.items.sort((a, b) => (a.version || "").localeCompare(b.version || "") || (a.epIndex ?? 0) - (b.epIndex ?? 0)));
  const totalBytes = jobs.reduce((s, j) => s + (j.bytes || 0), 0);

  const confirmDelete = (j) => {
    showConfirm(`Xoá ${epLabel(j.epName)} của "${j.title}" khỏi máy? Không khôi phục được, muốn xem lại phải tải lại.`, async () => {
      await deleteDownload(j.key);
      showToast("Đã xoá khỏi máy", "success");
    });
  };

  return (
    <main className="relative mx-auto min-h-screen max-w-container-max px-4 pb-24 pt-24 sm:px-6">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-brand/[0.12] via-accent-to/[0.04] to-transparent" aria-hidden="true" />
      <div className="relative">
        <h1 className="text-xl font-semibold tracking-tight text-fg">Phim đã tải</h1>
        <p className="mt-1 text-sm text-fg-2">Xem không cần mạng, ngay trong trình duyệt này.</p>

        {!online && (
          <p className="mt-4 flex items-center gap-2 rounded-xl bg-amber-400/10 px-3.5 py-2.5 text-sm text-amber-200">
            <span className="material-symbols-outlined text-[18px]">wifi_off</span>
            Đang không có mạng: vẫn xem được các tập đã tải xong.
          </p>
        )}

        {!supported ? (
          <div className="mt-8 rounded-2xl border border-line px-6 py-12 text-center">
            <span className="material-symbols-outlined mb-3 text-[40px] text-fg-3">download_for_offline</span>
            <p className="text-base font-medium text-fg">Trình duyệt này chưa hỗ trợ tải phim về</p>
            <p className="mt-1 text-sm text-fg-2">Hãy dùng Chrome hoặc Edge bản mới trên máy tính.</p>
          </div>
        ) : (
          <>
            {/* Dung lượng */}
            <section className="mt-6 rounded-2xl border border-line bg-card p-4 sm:p-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm text-fg-2">
                  Phim đã tải chiếm <span className="font-semibold tabular-nums text-fg">{formatBytes(totalBytes)}</span>
                </p>
                {storage?.quota > 0 && (
                  <p className="text-xs tabular-nums text-fg-3">
                    Trang web đang dùng {formatBytes(storage.usage)} / tối đa {formatBytes(storage.quota)}
                  </p>
                )}
              </div>
              {storage?.quota > 0 && (
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Dung lượng đã dùng"
                  aria-valuenow={Math.round((storage.usage / storage.quota) * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full rounded-full bg-cat-1" style={{ width: `${Math.max(1, Math.min(100, (storage.usage / storage.quota) * 100))}%` }} />
                </div>
              )}
              <p className="mt-3 text-xs leading-relaxed text-fg-3">
                Phim tải về nằm bên trong trình duyệt này: xoá dữ liệu trang web / lịch sử duyệt web là mất. Chạy tốt nhất trên Chrome / Edge máy tính.
                {storage && !storage.persisted && " Trình duyệt chưa cho lưu cố định nên có thể tự dọn khi máy đầy ổ."}
                {" "}Giữ tab mở trong lúc tải; tắt tab thì lần sau mở web sẽ tải tiếp.
              </p>
            </section>

            {!ready ? (
              <div className="mt-8 space-y-3">
                {[0, 1].map((i) => <div key={i} className="skeleton h-28 rounded-2xl" />)}
              </div>
            ) : groups.length === 0 ? (
              <div className="mt-8 flex flex-col items-center justify-center rounded-2xl border border-line px-6 py-16 text-center">
                <span className="material-symbols-outlined mb-3 text-[40px] text-fg-3">download_for_offline</span>
                <p className="text-base font-medium text-fg">Chưa tải phim nào</p>
                <p className="mt-1 text-sm text-fg-2">Mở trang một phim rồi bấm “Tải về” để chọn tập.</p>
                <Link to="/search" className="mt-5 flex h-10 items-center rounded-lg border border-line-strong px-4 text-sm font-medium text-fg transition-colors hover:bg-white/5">
                  Mở kho phim
                </Link>
              </div>
            ) : (
              <div className="mt-8 space-y-4">
                {groups.map((g) => (
                  <section key={g.slug} className="rounded-2xl border border-line bg-card p-4 sm:p-5">
                    <div className="flex gap-4">
                      <Poster src={g.image} alt={g.title} />
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate text-base font-semibold text-fg">{g.title}</h2>
                        <p className="mt-0.5 text-sm text-fg-3">
                          {g.items.length} tập · {formatBytes(g.items.reduce((s, j) => s + (j.bytes || 0), 0))}
                        </p>
                        {online && (
                          <Link to={`/movie/${g.slug}`} className="mt-1 inline-block text-sm text-fg-2 hover:text-fg hover:underline">Trang phim</Link>
                        )}
                      </div>
                    </div>

                    <ul className="mt-4 divide-y divide-line">
                      {g.items.map((j) => {
                        const pct = j.segments > 0 ? Math.min(100, Math.round((j.done / j.segments) * 100)) : 0;
                        const active = j.status === "downloading" || j.status === "preparing" || j.status === "queued";
                        return (
                          <li key={j.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                            <div className="min-w-0 flex-1 basis-48">
                              <p className="text-sm font-medium text-fg">
                                {epLabel(j.epName)}
                                {j.version && <span className="font-normal text-fg-3"> · {j.version}</span>}
                              </p>
                              <p className={`mt-0.5 text-xs tabular-nums ${j.status === "error" ? "text-red-400" : "text-fg-3"}`}>
                                {j.status === "error" ? j.error || STATUS_TEXT.error : (
                                  <>
                                    {STATUS_TEXT[j.status] || j.status}
                                    {j.status !== "done" && j.segments > 0 && ` · ${pct}%`}
                                    {" · "}{formatBytes(j.bytes)}
                                    {j.status === "done" && j.adSkipped > 0 && " · đã bỏ quảng cáo"}
                                  </>
                                )}
                              </p>
                              {j.status !== "done" && (
                                <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                                  <div className={`h-full rounded-full transition-[width] ${j.status === "error" ? "bg-red-500/70" : "bg-gradient-to-r from-brand to-accent-to"}`} style={{ width: `${pct}%` }} />
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              {j.status === "done" && (
                                <button
                                  onClick={() => navigate(`/phim-da-tai/xem/${encodeURIComponent(j.slug)}/${encodeURIComponent(j.epId)}`)}
                                  className="btn-primary flex h-10 items-center gap-1.5 rounded-xl px-4 text-sm font-semibold"
                                >
                                  <span className="material-symbols-outlined text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>play_arrow</span>
                                  Xem
                                </button>
                              )}
                              {active && (
                                <button onClick={() => pauseDownload(j.key)} className="flex size-10 items-center justify-center rounded-xl text-fg-2 hover:bg-white/5 hover:text-fg" aria-label="Tạm dừng" title="Tạm dừng">
                                  <span className="material-symbols-outlined text-[22px]">pause</span>
                                </button>
                              )}
                              {(j.status === "paused" || j.status === "error") && (
                                <button onClick={() => resumeDownload(j.key)} className="flex size-10 items-center justify-center rounded-xl text-fg-2 hover:bg-white/5 hover:text-fg" aria-label="Tải tiếp" title="Tải tiếp">
                                  <span className="material-symbols-outlined text-[22px]">{j.status === "error" ? "refresh" : "play_arrow"}</span>
                                </button>
                              )}
                              <button onClick={() => confirmDelete(j)} className="flex size-10 items-center justify-center rounded-xl text-red-400 hover:bg-red-500/15" aria-label={j.status === "done" ? "Xoá" : "Huỷ tải"} title={j.status === "done" ? "Xoá khỏi máy" : "Huỷ tải và xoá"}>
                                <span className="material-symbols-outlined text-[22px]">delete</span>
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
