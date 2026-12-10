import { useState } from "react";

// =====================================================================
// NÚT "BỎ QUA MỞ ĐẦU" (+85 giây) — dùng chung cho trình phát chính và trình phát phim đã tải.
// Chỉ với tập dài hơn 10 phút, trong 5 phút đầu.
// LỖI CŨ: nút hiện suốt từ giây 5 tới phút 5, bấm rồi vẫn còn.
// Giờ: hiện khoảng 12 giây (tính từ lúc bắt đầu hiện), bấm 1 lần là ẩn hẳn cho tới tập sau.
// =====================================================================
const SHOW_SECONDS = 12;

export function useSkipIntro(epKey, time, duration, enabled) {
  const [state, setState] = useState({ key: epKey, start: null, done: false });
  let s = state;
  // Đổi tập -> bắt đầu lại (cập nhật state ngay khi vẽ: cách React cho phép, không cần effect)
  if (s.key !== epKey) {
    s = { key: epKey, start: null, done: false };
    setState(s);
  }
  const inRange = !!enabled && duration > 600 && time >= 5 && time <= 300;
  if (inRange && s.start == null && !s.done) {
    s = { ...s, start: time };
    setState(s);
  }
  const visible = inRange && !s.done && s.start != null && time >= s.start - 1 && time - s.start <= SHOW_SECONDS;
  const dismiss = () => setState({ ...s, done: true });
  return [visible, dismiss];
}
