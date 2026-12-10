import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// Trang phát được mở do trình duyệt KHÔI PHỤC tab / tải lại (không phải bấm trong web)?
// -> trình phát không tin dữ liệu cũ dính theo tab (tập của nhiều ngày trước), lấy chỗ xem mới nhất từ tài khoản.
try {
  const navType = performance.getEntriesByType?.('navigation')?.[0]?.type
  window.__phqRestoredPlay = (navType === 'reload' || navType === 'back_forward') && window.location.pathname.startsWith('/play')
} catch { /* trình duyệt cũ: bỏ qua */ }

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// SERVICE WORKER (chỉ bản build thật): lưu khung web để mở được khi mất mạng (trang "Phim đã tải").
// Không lưu /api, Firebase, phimapi hay video. Xem public/sw.js.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
