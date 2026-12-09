import { useSyncExternalStore } from "react";

// =====================================================================
// CÀI ĐẶT CỦA NGƯỜI XEM (lưu trong máy, localStorage "app_settings_v1")
// Dùng chung cho trang /cai-dat và trình phát (đổi ở trang cài đặt là trình phát theo ngay,
// kể cả ở tab khác nhờ sự kiện "storage").
// =====================================================================
const KEY = "app_settings_v1";

export const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export const DEFAULT_SETTINGS = {
  autoNext: true,      // Hết tập -> đếm ngược 5s rồi tự sang tập kế
  autoSkipAds: true,   // Tự nhảy qua đoạn quảng cáo chèn trong phim (trình phát chính)
  defaultSpeed: 1,     // Tốc độ phát khi mở phim
  showSkipIntro: true, // Hiện nút "Bỏ qua mở đầu" (+85s) ở 5 phút đầu
};

const read = () => {
  try {
    const raw = localStorage.getItem(KEY);
    const saved = raw ? JSON.parse(raw) : {};
    const merged = { ...DEFAULT_SETTINGS, ...(saved && typeof saved === "object" ? saved : {}) };
    if (!SPEED_OPTIONS.includes(Number(merged.defaultSpeed))) merged.defaultSpeed = 1;
    merged.defaultSpeed = Number(merged.defaultSpeed);
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
};

let current = read();
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    current = read();
    emit();
  });
}

/** Đọc cài đặt hiện tại (ngoài React, vd trong handler của trình phát). */
export const getAppSettings = () => current;

export const setAppSettings = (patch) => {
  current = { ...current, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* bộ nhớ bị chặn */ }
  emit();
};

const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useAppSettings() {
  const settings = useSyncExternalStore(subscribe, getAppSettings, getAppSettings);
  return [settings, setAppSettings];
}
