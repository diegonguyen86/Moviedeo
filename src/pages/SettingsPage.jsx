import { Link } from "react-router-dom";
import { useAppSettings, SPEED_OPTIONS } from "../hooks/useAppSettings";
import { isOfflineSupported } from "../utils/offlineDownloads";

// Công tắc bật/tắt (cùng kiểu với "Ánh sáng nền" trong trình phát)
function ToggleRow({ icon, title, desc, checked, onChange }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-4 px-4 py-4 text-left transition-colors hover:bg-white/[0.03] sm:px-5"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-fg-2" aria-hidden="true">
        <span className="material-symbols-outlined text-[20px]">{icon}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-sm text-fg-2">{desc}</span>
      </span>
      <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? "bg-brand" : "bg-white/20"}`}>
        <span className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0"}`} />
      </span>
    </button>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useAppSettings();
  const offline = isOfflineSupported();

  return (
    <main className="relative mx-auto min-h-screen max-w-2xl px-4 pb-24 pt-24 sm:px-6">
      <h1 className="text-xl font-semibold tracking-tight text-fg">Cài đặt</h1>
      <p className="mt-1 text-sm text-fg-2">Lưu trong máy này, áp dụng cho trình phát của web.</p>

      <section className="mt-6" aria-labelledby="player-settings">
        <h2 id="player-settings" className="mb-2 px-1 text-sm font-medium text-fg-3">Trình phát</h2>
        <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card">
          <ToggleRow
            icon="skip_next"
            title="Tự chuyển tập"
            desc="Hết tập thì đếm ngược 5 giây rồi tự phát tập kế tiếp."
            checked={settings.autoNext}
            onChange={(v) => setSettings({ autoNext: v })}
          />
          <ToggleRow
            icon="bolt"
            title="Tự bỏ quảng cáo"
            desc="Tự nhảy qua đoạn quảng cáo chèn giữa phim (trình phát chính, Máy chủ 1)."
            checked={settings.autoSkipAds}
            onChange={(v) => setSettings({ autoSkipAds: v })}
          />
          <ToggleRow
            icon="fast_forward"
            title="Nút “Bỏ qua mở đầu”"
            desc="Hiện nút tua nhanh 85 giây trong 5 phút đầu của phim dài hơn 10 phút."
            checked={settings.showSkipIntro}
            onChange={(v) => setSettings({ showSkipIntro: v })}
          />
          <div className="px-4 py-4 sm:px-5">
            <div className="flex items-center gap-4">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-fg-2" aria-hidden="true">
                <span className="material-symbols-outlined text-[20px]">speed</span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium text-fg">Tốc độ mặc định</span>
                <span className="mt-0.5 block text-sm text-fg-2">Tốc độ khi bắt đầu xem phim.</span>
              </span>
            </div>
            <div className="scrollbar-clean mt-3 flex gap-1 overflow-x-auto rounded-xl bg-white/[0.04] p-1 sm:ml-[3.25rem]" role="radiogroup" aria-label="Tốc độ mặc định">
              {SPEED_OPTIONS.map((rate) => (
                <button
                  key={rate}
                  role="radio"
                  aria-checked={settings.defaultSpeed === rate}
                  onClick={() => setSettings({ defaultSpeed: rate })}
                  className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-sm tabular-nums transition-colors ${settings.defaultSpeed === rate ? "bg-fg font-medium text-canvas" : "text-fg-2 hover:text-fg"}`}
                >
                  {rate === 1 ? "Bình thường" : `${rate}x`}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="mt-8" aria-labelledby="offline-settings">
        <h2 id="offline-settings" className="mb-2 px-1 text-sm font-medium text-fg-3">Xem không cần mạng</h2>
        <div className="overflow-hidden rounded-2xl border border-line bg-card">
          {offline ? (
            <Link to="/phim-da-tai" className="flex items-center gap-4 px-4 py-4 transition-colors hover:bg-white/[0.03] sm:px-5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-cat-1/15 text-cat-1" aria-hidden="true">
                <span className="material-symbols-outlined text-[20px]">download_for_offline</span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium text-fg">Phim đã tải</span>
                <span className="mt-0.5 block text-sm text-fg-2">Xem, tạm dừng, xoá phim đã tải và dung lượng đang dùng.</span>
              </span>
              <span className="material-symbols-outlined text-[20px] text-fg-3">chevron_right</span>
            </Link>
          ) : (
            <p className="px-4 py-4 text-sm text-fg-2 sm:px-5">Trình duyệt này chưa hỗ trợ tải phim về. Hãy dùng Chrome hoặc Edge bản mới trên máy tính.</p>
          )}
        </div>
      </section>
    </main>
  );
}
