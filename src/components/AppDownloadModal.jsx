import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const ANDROID_ICON = (
  <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true"><path d="M17.523 15.341a.999.999 0 1 1 0-1.998.999.999 0 0 1 0 1.998m-11.046 0a.999.999 0 1 1 0-1.998.999.999 0 0 1 0 1.998m11.405-6.02 1.997-3.459a.416.416 0 0 0-.152-.568.416.416 0 0 0-.568.152l-2.022 3.503A12.4 12.4 0 0 0 12 7.855c-1.853 0-3.59.389-5.137 1.095L4.841 5.447a.416.416 0 0 0-.568-.152.416.416 0 0 0-.152.568l1.997 3.459C2.689 11.187.343 14.659 0 18.761h24c-.343-4.102-2.689-7.574-6.118-9.44z"/></svg>
);
const APPLE_ICON = (
  <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true"><path d="M16.365 21.439c-1.424.966-2.584.872-3.877.01-1.282-.857-2.673-.896-4.043.013-1.884 1.258-3.323.518-4.498-1.25-2.73-4.12-3.66-9.134-1.636-12.72 1.134-2.003 2.946-3.136 4.963-3.174 1.706-.033 3.238.995 4.148 1.054.912.06 2.687-1.127 4.707-1.026 1.834.053 3.407.785 4.394 2.115-3.626 2.05-3.084 6.814.395 8.192-1.035 2.502-2.316 4.887-4.553 6.786zm-2.825-18.423c-.782 1.028-2.062 1.637-3.342 1.503-.232-1.393.425-2.756 1.233-3.699.82-.988 2.146-1.632 3.37-1.488.225 1.346-.43 2.683-1.261 3.684z"/></svg>
);

// Mã của app Downloader trên TV (trỏ tới file APK bản TV)
const TV_DOWNLOADER_CODE = "1115404";

const PLATFORMS = [
  { key: "android", name: "Điện thoại Android", note: "Tệp APK", icon: ANDROID_ICON },
  { key: "ios", name: "iPhone / iPad", note: "Cài bằng SideStore, tự gia hạn", icon: APPLE_ICON },
  { key: "tv", name: "Smart TV Android", note: "Cài bằng app Downloader", icon: <span className="material-symbols-outlined text-[20px]">tv</span> },
];

// Mở sẵn hướng dẫn hợp với máy đang xem
const detectPlatform = () => {
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return /TV|AFT|BRAVIA|SmartTV/i.test(ua) ? "tv" : "android";
  return null;
};

const Step = ({ n, children }) => (
  <li className="flex gap-3">
    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white/10 text-[11px] font-semibold text-fg">{n}</span>
    <div className="min-w-0 flex-1 text-[13px] leading-relaxed text-fg-2">{children}</div>
  </li>
);
const B = ({ children }) => <span className="font-medium text-fg">{children}</span>;

function TvCode() {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(TV_DOWNLOADER_CODE).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <div className="my-1 flex items-center justify-between gap-3 rounded-lg border border-line bg-black/30 px-3 py-2">
      <span className="font-mono text-xl font-bold tracking-[0.2em] text-fg">{TV_DOWNLOADER_CODE}</span>
      <button onClick={copy} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-3 transition-colors hover:bg-white/5 hover:text-fg">
        <span className="material-symbols-outlined text-[16px]">{copied ? "check" : "content_copy"}</span>
        {copied ? "Đã chép" : "Chép"}
      </button>
    </div>
  );
}

function Guide({ platform }) {
  if (platform === "android") {
    return (
      <ol className="space-y-2.5">
        <Step n={1}>Bấm nút <B>Tải</B> ở trên (mở trang này bằng trình duyệt trên chính điện thoại).</Step>
        <Step n={2}>Tải xong, mở tệp <B>.apk</B> trong thông báo hoặc mục Tệp đã tải xuống.</Step>
        <Step n={3}>Nếu máy hỏi, chọn <B>Cài đặt</B> → bật <B>Cho phép từ nguồn này</B> cho trình duyệt, rồi quay lại bấm <B>Cài đặt</B>.</Step>
        <Step n={4}>Nếu Play Protect cảnh báo, chọn <B>Thông tin chi tiết → Vẫn cài đặt</B>.</Step>
        <Step n={5}>Mở app và đăng nhập. Các bản sau app sẽ <B>tự báo cập nhật</B>, không cần tải lại từ web.</Step>
      </ol>
    );
  }
  if (platform === "tv") {
    return (
      <ol className="space-y-2.5">
        <Step n={1}>Trên TV, mở <B>CH Play</B> (hoặc Amazon Appstore), tìm và cài app <B>Downloader</B> (biểu tượng cam, của AFTVnews).</Step>
        <Step n={2}>Mở Downloader, nếu được hỏi thì bấm <B>Allow</B> cho phép truy cập tệp.</Step>
        <Step n={3}>Ở ô nhập địa chỉ, gõ mã sau rồi bấm <B>Go</B>:<TvCode /></Step>
        <Step n={4}>Lần đầu, TV sẽ yêu cầu cho phép Downloader <B>cài ứng dụng không rõ nguồn</B> — bật lên rồi quay lại.</Step>
        <Step n={5}>Bấm <B>Install / Cài đặt</B>, xong bấm <B>Open</B>. Có thể xoá tệp APK trong Downloader cho nhẹ máy.</Step>
      </ol>
    );
  }
  // iOS: SideStore — cài 1 lần bằng máy tính, sau đó TỰ GIA HẠN 7 ngày ngay trên iPhone
  // và tự báo bản mới qua nguồn app /api/altsource.
  return <IosGuide />;
}

const LINK = "font-medium text-fg underline underline-offset-2";

function IosGuide() {
  const sourceUrl = `${window.location.origin}/api/altsource`;
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(sourceUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <div className="space-y-3">
      <p className="text-[13px] leading-relaxed text-fg-3">
        App không có trên App Store nên cài qua <B>SideStore</B> (miễn phí). Chỉ cần máy tính + cáp <B>một lần đầu</B>; sau đó SideStore
        tự gia hạn và tự báo bản mới ngay trên iPhone.
      </p>

      <p className="text-xs font-semibold uppercase tracking-wide text-fg-3">Lần đầu (khoảng 10 phút)</p>
      <ol className="space-y-2.5">
        <Step n={1}>
          Trên iPhone, cài app{" "}
          <a href="https://apps.apple.com/app/id6755608044" target="_blank" rel="noopener noreferrer" className={LINK}>LocalDevVPN</a>{" "}
          từ App Store (miễn phí).
        </Step>
        <Step n={2}>
          Trên máy tính Windows/Mac: cài <B>iTunes</B> (Windows), rồi tải <B>iloader</B> theo{" "}
          <a href="https://docs.sidestore.io/docs/installation/prerequisites" target="_blank" rel="noopener noreferrer" className={LINK}>hướng dẫn của SideStore</a>.
        </Step>
        <Step n={3}>Cắm iPhone vào máy tính, mở khoá máy, chọn <B>Tin cậy</B>.</Step>
        <Step n={4}>Mở iloader, đăng nhập <B>Apple ID</B> của bạn, chọn iPhone, bấm <B>Install SideStore (Stable)</B>.</Step>
        <Step n={5}>Trên iPhone: <B>Cài đặt → Cài đặt chung → Quản lý VPN & thiết bị</B> → chọn Apple ID → <B>Tin cậy</B>.</Step>
        <Step n={6}>iOS 16 trở lên: <B>Cài đặt → Quyền riêng tư & Bảo mật → Chế độ nhà phát triển</B> → bật (máy khởi động lại, chọn <B>Bật</B>).</Step>
        <Step n={7}>Mở <B>LocalDevVPN</B> → bấm kết nối. Mở <B>SideStore</B> → đăng nhập Apple ID. Từ đây có thể rút cáp.</Step>
      </ol>

      <p className="text-xs font-semibold uppercase tracking-wide text-fg-3">Cài Phim Hay Quá Trời</p>
      <ol className="space-y-2.5">
        <Step n={8}>
          Mở trang này trên iPhone và bấm nút dưới (hoặc chép link, vào SideStore → <B>Sources</B> → <B>+</B> → dán):
          <div className="mt-2 flex flex-wrap gap-2">
            <a href={`sidestore://source?url=${encodeURIComponent(sourceUrl)}`} className="btn-primary flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold">
              <span className="material-symbols-outlined text-[18px]">add_circle</span>
              Thêm vào SideStore
            </a>
            <button onClick={copy} className="flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm text-fg-2 transition-colors hover:bg-white/5 hover:text-fg">
              <span className="material-symbols-outlined text-[18px]">{copied ? "check" : "content_copy"}</span>
              {copied ? "Đã chép" : "Chép link nguồn"}
            </button>
          </div>
        </Step>
        <Step n={9}>Trong SideStore vào <B>Browse</B> → <B>Phim Hay Quá Trời</B> → <B>Free</B> để cài (nhớ bật LocalDevVPN).</Step>
      </ol>

      <div className="space-y-1.5 rounded-lg bg-emerald-400/10 px-3 py-2 text-[12px] leading-relaxed text-emerald-100/90">
        <p><B>Tự gia hạn:</B> SideStore tự làm mới app trước hạn 7 ngày khi iPhone có Wi‑Fi và LocalDevVPN đang bật. Thỉnh thoảng mở SideStore một lần cho chắc.</p>
        <p><B>Bản mới:</B> hiện ở mục <B>Updates</B> của SideStore, bấm cập nhật là xong (dữ liệu giữ nguyên).</p>
      </div>
      <p className="text-[12px] leading-relaxed text-fg-3">
        Apple ID miễn phí chỉ chạy tối đa 3 app tự cài cùng lúc (tính cả SideStore). Nút "Thêm vào SideStore" chỉ chạy khi đã cài SideStore.
      </p>
    </div>
  );
}

export default function AppDownloadModal({ isOpen, onClose }) {
  const [releases, setReleases] = useState(null); // null = đang tải
  const [failed, setFailed] = useState(false);
  const [openGuide, setOpenGuide] = useState(() => detectPlatform());
  // Header truyền onClose dạng hàm mới mỗi lần vẽ -> giữ trong ref để không gọi API lại liên tục
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (!isOpen) return;
    document.body.style.overflow = "hidden";
    const onKey = (e) => { if (e.key === "Escape") onCloseRef.current(); };
    window.addEventListener("keydown", onKey);

    let isCurrent = true;
    setFailed(false);
    fetch("/api/releases")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(res.status))))
      .then((data) => { if (isCurrent) setReleases(data); })
      .catch(() => { if (isCurrent) { setFailed(true); setReleases({}); } });

    return () => {
      isCurrent = false;
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-end justify-center bg-black/70 p-4 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="download-title"
        className="animate-fade-in max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-line bg-raised p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-4">
          <img src={`${import.meta.env.BASE_URL}icon.png`} alt="" className="size-12 rounded-xl object-contain" />
          <div className="min-w-0 flex-1">
            <h2 id="download-title" className="text-lg font-semibold text-fg">Tải app Phim Hay Quá Trời</h2>
            <p className="mt-0.5 text-sm text-fg-2">Xem mượt hơn trên điện thoại và TV.</p>
          </div>
          <button onClick={onClose} className="-mr-2 -mt-2 flex size-9 items-center justify-center rounded-lg text-fg-3 transition-colors hover:bg-white/5 hover:text-fg" aria-label="Đóng">
            <span className="material-symbols-outlined text-[22px]">close</span>
          </button>
        </div>

        <ul className="mt-6 divide-y divide-line rounded-xl border border-line">
          {PLATFORMS.map((p) => {
            const info = releases?.[p.key];
            const url = info?.url;
            const guideOpen = openGuide === p.key;
            return (
              <li key={p.key} className="px-4 py-3.5">
                <div className="flex items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-fg">{p.icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-fg">{p.name}</p>
                  {releases === null ? (
                    <div className="skeleton mt-1.5 h-3 w-24 rounded-full" />
                  ) : (
                    <p className="text-xs text-fg-3">{url ? `${p.note}${info.version ? ` · v${info.version}` : ""}` : "Chưa có bản phát hành"}</p>
                  )}
                </div>
                {url ? (
                  <a
                    href={url}
                    target={p.key === "ios" ? "_blank" : undefined}
                    rel="noopener noreferrer"
                    className="btn-primary flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold"
                  >
                    <span className="material-symbols-outlined text-[18px]">download</span>
                    Tải
                  </a>
                ) : (
                  releases !== null && p.key !== "tv" && <span className="shrink-0 text-xs text-fg-3">Sắp có</span>
                )}
                </div>
                <button
                  onClick={() => setOpenGuide(guideOpen ? null : p.key)}
                  aria-expanded={guideOpen}
                  className="mt-2 flex items-center gap-1 text-xs font-medium text-fg-3 transition-colors hover:text-fg"
                >
                  <span className="material-symbols-outlined text-[16px]">{guideOpen ? "expand_less" : "help"}</span>
                  {guideOpen ? "Ẩn hướng dẫn" : "Hướng dẫn cài đặt"}
                </button>
                {guideOpen && (
                  <div className="mt-3">
                    <Guide platform={p.key} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        {failed && <p className="mt-3 text-sm text-red-400">Chưa lấy được link tải. Thử lại sau ít phút.</p>}
      </div>
    </div>,
    document.body
  );
}
