import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import Hls from "hls.js";
import { doc, setDoc, serverTimestamp, increment } from "firebase/firestore";
import { auth, db } from "../firebase";
import { useAuth } from "../context/AuthContext";
import { useAppSettings } from "../hooks/useAppSettings";
import { useSkipIntro } from "../hooks/useSkipIntro";
import { readLocalProgress, writeLocalProgress, progressKey } from "../utils/watchProgress";
import { openOfflinePlayback, initDownloads, useDownloads } from "../utils/offlineDownloads";
import LoadingLogo from "../components/LoadingLogo";

const CLOUD_SAVE_INTERVAL = 3 * 60 * 1000;

const epLabel = (name) => {
  const s = String(name || "").replace(/tập/gi, "").replace(/:/g, "").trim();
  return /^\d+$/.test(s) ? `Tập ${s}` : s || name;
};

// Trang xem phim đã tải (nằm ngoài Layout như /play). Cần đã đăng nhập + được duyệt; trạng thái này
// được nhớ trong máy (AuthContext) nên mất mạng vẫn mở được phim đã tải.
export default function OfflinePlayerGuard() {
  const { user, isApproved, hasPassword } = useAuth();
  if (!user || !isApproved || !hasPassword) return <Navigate to="/" replace />;
  return <OfflinePlayer />;
}

function OfflinePlayer() {
  const { slug, epId } = useParams();
  const navigate = useNavigate();
  const [settings] = useAppSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const { jobs } = useDownloads();
  const videoRef = useRef(null);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState("");
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showSkipIntro, dismissSkipIntro] = useSkipIntro(`${slug}|${epId}`, time, duration, settings.showSkipIntro);
  const [nextCountdown, setNextCountdown] = useState(null);
  const metaRef = useRef(null);
  const watchSecondsRef = useRef(0);
  const lastTickRef = useRef(0);
  const lastLocalSaveRef = useRef(0);

  useEffect(() => { initDownloads(); }, []);

  // Tập kế tiếp đã tải xong (cùng phim, cùng phiên bản)
  const siblings = jobs
    .filter((j) => j.slug === slug && j.status === "done" && j.version === meta?.version)
    .sort((a, b) => (a.epIndex ?? 0) - (b.epIndex ?? 0));
  const next = meta ? siblings.find((j) => (j.epIndex ?? 0) > (meta.epIndex ?? 0)) : null;

  // Đẩy tiến độ lên tài khoản (khi có mạng + phiên đăng nhập thật của Firebase)
  const pushCloud = () => {
    const m = metaRef.current;
    const video = videoRef.current;
    const fbUser = auth.currentUser;
    if (!m || !video || !fbUser || !navigator.onLine) return;
    const t = video.currentTime || 0;
    if (t < 1 && watchSecondsRef.current < 1) return;
    const dur = video.duration || m.duration || 0;
    const finished = dur > 0 && t >= dur * 0.95;
    setDoc(doc(db, "users", fbUser.uid, "watchHistory", m.slug), {
      slug: m.slug, movieId: m.slug, title: m.title, epName: m.epName, image: m.image || "",
      progress: finished ? 0 : t, lastWatched: serverTimestamp(),
      ...(dur > 0 ? { duration: Math.floor(dur) } : null),
      ...(m.version ? { version: m.version } : null),
    }, { merge: true }).catch(() => {});
    const secs = Math.min(3600, Math.floor(watchSecondsRef.current));
    if (secs > 0) {
      watchSecondsRef.current -= secs;
      setDoc(doc(db, "users", fbUser.uid), { totalWatchSeconds: increment(secs) }, { merge: true }).catch(() => {});
    }
  };
  const pushRef = useRef(pushCloud);
  pushRef.current = pushCloud;

  // Nạp phim từ bộ nhớ máy
  useEffect(() => {
    let hls = null;
    let revoke = null;
    let alive = true;
    setMeta(null);
    setError("");
    setNextCountdown(null);
    const video = videoRef.current;
    (async () => {
      let opened;
      try {
        opened = await openOfflinePlayback(slug, epId);
      } catch {
        if (alive) setError("Không tìm thấy tập này trong máy (có thể đã bị xoá).");
        return;
      }
      if (!alive) { opened.revoke(); return; }
      revoke = opened.revoke;
      metaRef.current = opened.meta;
      setMeta(opened.meta);
      if (opened.meta.status !== "done") {
        setError("Tập này chưa tải xong.");
        return;
      }
      const startAt = readLocalProgress(progressKey(opened.meta.slug, opened.meta.epName))?.t || 0;
      const start = () => {
        const d = video.duration || opened.meta.duration || 0;
        // Đã xem gần hết -> xem lại từ đầu
        video.currentTime = d > 0 && startAt >= d * 0.95 ? 0 : startAt;
        video.defaultPlaybackRate = settingsRef.current.defaultSpeed || 1;
        video.playbackRate = settingsRef.current.defaultSpeed || 1;
        video.play().catch(() => {});
      };
      if (Hls.isSupported()) {
        hls = new Hls({ enableWorker: true, maxBufferLength: 60 });
        hls.on(Hls.Events.MANIFEST_PARSED, start);
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else setError("Không phát được tập này từ bộ nhớ máy. Thử xoá rồi tải lại.");
        });
        hls.loadSource(opened.url);
        hls.attachMedia(video);
      } else {
        setError("Trình duyệt này không phát được phim đã tải. Hãy dùng Chrome hoặc Edge.");
      }
    })();
    return () => {
      alive = false;
      pushRef.current();
      if (hls) hls.destroy();
      if (revoke) revoke();
    };
  }, [slug, epId]);

  // Đếm giờ xem + đẩy định kỳ / khi ẩn tab / đóng trang
  useEffect(() => {
    const interval = setInterval(() => {
      const v = videoRef.current;
      if (v && !v.paused) pushRef.current();
    }, CLOUD_SAVE_INTERVAL);
    const onHide = () => { if (document.visibilityState === "hidden") pushRef.current(); };
    const onPageHide = () => pushRef.current();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  // Đếm ngược tự chuyển tập
  useEffect(() => {
    if (nextCountdown == null) return;
    if (nextCountdown <= 0) {
      if (next) navigate(`/phim-da-tai/xem/${encodeURIComponent(next.slug)}/${encodeURIComponent(next.epId)}`, { replace: true });
      return;
    }
    const t = setTimeout(() => setNextCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [nextCountdown, next, navigate]);

  const onTimeUpdate = (e) => {
    const v = e.currentTarget;
    const now = performance.now();
    if (!v.paused && lastTickRef.current) watchSecondsRef.current += Math.min(2, (now - lastTickRef.current) / 1000);
    lastTickRef.current = v.paused ? 0 : now;
    setTime(v.currentTime);
    const m = metaRef.current;
    if (m && Math.abs(v.currentTime - lastLocalSaveRef.current) >= 1) {
      lastLocalSaveRef.current = v.currentTime;
      writeLocalProgress(progressKey(m.slug, m.epName), v.currentTime);
    }
  };


  return (
    <main className="min-h-[100dvh] bg-canvas px-2 pb-10 pt-3 text-white md:px-4 md:pt-4">
      <div className="mx-auto w-full" style={{ maxWidth: "max(360px, min(1632px, calc((100dvh - 90px) * 16 / 9 + 32px)))" }}>
        <div className="mb-3 flex items-center gap-2 px-1 md:gap-3">
          <button
            onClick={() => navigate("/phim-da-tai")}
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
            aria-label="Quay lại Phim đã tải"
          >
            <span className="material-symbols-outlined text-[22px]">arrow_back</span>
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold md:text-xl">{meta?.title || "Phim đã tải"}</h1>
            {meta && <p className="text-sm text-white/60">{epLabel(meta.epName)}{meta.version ? ` · ${meta.version}` : ""} · Xem không cần mạng</p>}
          </div>
        </div>

        <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black md:rounded-[2rem]">
          <video
            ref={videoRef}
            controls
            playsInline
            className="h-full w-full object-contain"
            onTimeUpdate={onTimeUpdate}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onPause={(e) => { lastTickRef.current = 0; if (!e.currentTarget.ended) pushRef.current(); }}
            onEnded={() => {
              pushRef.current();
              if (next && settingsRef.current.autoNext) setNextCountdown(5);
            }}
          />
          {!meta && !error && (
            <div className="absolute inset-0 flex items-center justify-center"><LoadingLogo className="size-12" /></div>
          )}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 px-6 text-center">
              <span className="material-symbols-outlined text-[40px] text-white/60">error</span>
              <p className="text-sm text-white/80">{error}</p>
              <button onClick={() => navigate("/phim-da-tai")} className="flex h-10 items-center rounded-xl border border-white/20 px-4 text-sm font-medium hover:bg-white/10">Về Phim đã tải</button>
            </div>
          )}
          {showSkipIntro && (
            <button
              onClick={() => { dismissSkipIntro(); if (videoRef.current) videoRef.current.currentTime += 85; }}
              className="absolute bottom-16 right-3 z-10 flex h-10 items-center gap-1.5 rounded-full border border-white/25 bg-black/70 px-4 text-sm font-semibold text-white backdrop-blur-md hover:bg-black/85 md:right-6"
            >
              Bỏ qua mở đầu
              <span className="material-symbols-outlined text-[18px]">fast_forward</span>
            </button>
          )}
          {nextCountdown != null && next && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/90">
              <p className="text-lg font-semibold">{epLabel(next.epName)} sau {nextCountdown}s</p>
              <div className="flex gap-3">
                <button onClick={() => setNextCountdown(0)} className="h-10 rounded-xl bg-white px-5 text-sm font-semibold text-black">Phát ngay</button>
                <button onClick={() => setNextCountdown(null)} className="h-10 rounded-xl border border-white/20 px-5 text-sm font-medium hover:bg-white/10">Huỷ</button>
              </div>
            </div>
          )}
        </div>

        {siblings.length > 1 && (
          <section className="mt-4 rounded-2xl border border-line bg-card/80 p-4">
            <p className="mb-2 text-xs text-white/50">Các tập đã tải</p>
            <div className="flex flex-wrap gap-1">
              {siblings.map((j) => (
                <button
                  key={j.key}
                  onClick={() => navigate(`/phim-da-tai/xem/${encodeURIComponent(j.slug)}/${encodeURIComponent(j.epId)}`, { replace: true })}
                  aria-current={j.epId === epId ? "true" : undefined}
                  className={`h-9 min-w-[3.25rem] rounded-lg px-3 text-sm tabular-nums ${j.epId === epId ? "bg-brand font-medium text-white" : "bg-white/[0.05] text-white/70 hover:bg-white/10 hover:text-white"}`}
                >
                  {String(j.epName).replace(/tập/gi, "").replace(/:/g, "").trim() || j.epName}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
