import { useNavigate, useLocation, useParams, Navigate } from "react-router-dom";
import { useState, useEffect, useRef } from "react";
import Hls from "hls.js";
import { useAuth } from "../context/AuthContext";
import { db } from "../firebase";
import { doc, setDoc, getDoc, serverTimestamp, increment } from "firebase/firestore";
import LoadingLogo from "../components/LoadingLogo";
import AmbientGlow from "../components/AmbientGlow";
import FrameFill from "../components/FrameFill";
import CommentSection from "../components/CommentSection";
import { PlayIcon, PauseIcon, Back10Icon, Fwd10Icon, VolumeIcon, EpisodesIcon, SpeedIcon, SubtitlesIcon, FullscreenIcon, ExitFullscreenIcon, NextIcon } from "../components/PlayerIcons";
import { apiGetRelatedSeasons, apiGetPhimDetail, apiGetPhimTheoTheLoai, apiGetBackupServers, SOURCES, sourceLabel } from "../api/api";
import { findAdBreaks } from "../utils/adBreaks";
// VỊ TRÍ XEM LƯU TRONG MÁY {t, at}: bản nào lưu GẦN ĐÂY HƠN (máy này hay tài khoản) thì dùng bản đó.
// LỖI CŨ: bản trong máy LUÔN thắng -> xem trên TV tới phút 40, mở PC (từng xem tập đó tới phút 5)
// thì PC quay về phút 5, rồi còn lưu đè mất vị trí của TV. (Xem utils/watchProgress.js)
import { readLocalProgress, writeLocalProgress, pickResumeTarget } from "../utils/watchProgress";
import { useAppSettings, SPEED_OPTIONS } from "../hooks/useAppSettings";
import { useSkipIntro } from "../hooks/useSkipIntro";

// Đẩy tiến độ lên tài khoản mỗi 3 phút khi đang phát (trước đây 15 phút: đổi thiết bị hay mất chỗ đang xem)
const CLOUD_SAVE_INTERVAL = 3 * 60 * 1000;

const toFullImageUrl = (url) => {
  if (!url) return "";
  return url.startsWith("http") ? url : `https://phimimg.com/${url}`;
};

// Trang /play nằm ngoài Layout nên phải tự chặn người chưa đăng nhập / chưa được duyệt.
// (Trước đây chỉ có comment "tự bảo vệ" nhưng thực tế ai mở link /play/... cũng xem được.)
export default function VideoPlayerGuard() {
  const { user, isApproved, hasPassword } = useAuth();
  if (!user || !isApproved || !hasPassword) {
    return <Navigate to="/" replace />;
  }
  return <VideoPlayer />;
}

function VideoPlayer() {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams(); 
  const { user } = useAuth();
  const [settings] = useAppSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // LỖI CŨ: tab trang phát để mở nhiều ngày (vd. đang ở Tập 5) được trình duyệt khôi phục / tải lại -> tự phát lại
  // Tập 5 theo dữ liệu cũ của tab rồi lưu lên tài khoản, ĐÈ MẤT chỗ đã xem tới Tập 7-8 ở nơi khác.
  // Giờ: mở do khôi phục / tải lại thì bỏ dữ liệu cũ của tab, lấy tập + giây mới nhất từ tài khoản (như mở thẳng link).
  const [restoredLoad] = useState(() => window.__phqRestoredPlay === true);
  useEffect(() => { window.__phqRestoredPlay = false; }, []); // chỉ áp dụng cho lần mở đầu tiên
  const { videoUrl, embedFallback, movieName, epName, allServers, currentServerIndex, posterUrl, cloudProgress, cloudProgressAt: stateCloudAt } = (restoredLoad ? null : location.state) || {};
  // Mở thẳng link /play/... (không có state): lấy lịch sử trên tài khoản -> biết thời điểm tài khoản lưu
  const [cloudProgressAt, setCloudProgressAt] = useState(stateCloudAt || 0);

  const videoRef = useRef(null);
  const playerWrapperRef = useRef(null);
  const controlsTimeoutRef = useRef(null);
  const controlsShownAtRef = useRef(0);
  const progressBarRef = useRef(null);
  // Nguồn chính hỏng -> tự chuyển sang server dự phòng (gán ở dưới, sau handleSwitchLanguage)
  const failoverRef = useRef(null);
  // Thông báo "Máy chủ 1 lỗi -> đã tự chuyển sang máy chủ 2" (hiện ở thẻ Nguồn phim dưới khung phát)
  const [failoverNote, setFailoverNote] = useState("");
  // Trình phát phụ (nhúng) luôn phát lại từ đầu -> nhắc chỗ đang xem dở để người xem tự tua tới
  const [resumeHint, setResumeHint] = useState(null); // { ep, t }

  const [activeServerIdx, setActiveServerIdx] = useState(currentServerIndex || 0);
  const [currentVideo, setCurrentVideo] = useState(videoUrl);
  const [currentEmbed, setCurrentEmbed] = useState(embedFallback);
  const [currentEpName, setCurrentEpName] = useState(epName);
  const [currentMovieName, setCurrentMovieName] = useState(movieName);
  const [currentPosterUrl, setCurrentPosterUrl] = useState(posterUrl);
  const [currentAllServers, setCurrentAllServers] = useState(allServers);
  const [currentSlug, setCurrentSlug] = useState(id);
  
  const [relatedSeasons, setRelatedSeasons] = useState([]);
  const [isLoadingSeason, setIsLoadingSeason] = useState(false);
  
  // ĐỀ XUẤT PHIM CÙNG THỂ LOẠI KHI HẾT PHIM (BUG 6 NÂNG CẤP)
  const [recommendedMovies, setRecommendedMovies] = useState([]);
  const [recommendCategoryName, setRecommendCategoryName] = useState("");
  const [showRecommendations, setShowRecommendations] = useState(false);
  
  // Quản lý tiến trình Firebase (Trị Zombie Progress)
  const [activeCloudProgress, setActiveCloudProgress] = useState(cloudProgress);

  const [useIframe, setUseIframe] = useState(!videoUrl && !!embedFallback);
  
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [seekTime, setSeekTime] = useState(0);
  const lastSavedTimeRef = useRef(0);
  const [duration, setDuration] = useState(0);
  // Nút "Bỏ qua mở đầu": hiện ~12 giây, bấm là ẩn hẳn cho tới tập sau (xem hooks/useSkipIntro.js)
  const [showSkipIntro, dismissSkipIntro] = useSkipIntro(`${currentSlug}|${currentEpName}`, currentTime, duration, settings.showSkipIntro && !useIframe);
  // Tỉ lệ thật của file video (chỉ để biết khung 16:9 có dư sọc hay không, KHÔNG đổi kích thước khung)
  const [videoNatAspect, setVideoNatAspect] = useState(16 / 9);
  const readNatAspect = (v) => {
    if (!v?.videoWidth || !v?.videoHeight) return;
    const r = v.videoWidth / v.videoHeight;
    setVideoNatAspect(prev => (Math.abs(prev - r) > 0.005 ? r : prev));
  };
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  // Tốc độ mặc định lấy từ trang Cài đặt
  const [playbackRate, setPlaybackRate] = useState(() => settings.defaultSpeed || 1);
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  // Ánh sáng nền theo khung hình (chỉ khi không toàn màn hình). Nhớ lựa chọn trong máy.
  // Chưa chọn bao giờ: máy mạnh -> bật; điện thoại / máy yếu (≤4 nhân CPU hoặc ≤4GB RAM) -> tắt cho mượt.
  const [ambientOn, setAmbientOn] = useState(() => {
    try {
      const saved = localStorage.getItem("ambient_mode");
      if (saved) return saved !== "off";
    } catch { /* bỏ qua */ }
    const cores = navigator.hardwareConcurrency || 8;
    const memory = navigator.deviceMemory || 8;
    const isPhone = window.matchMedia?.("(max-width: 767px)").matches;
    return !(isPhone || cores <= 4 || memory <= 4);
  });
  const toggleAmbient = () => {
    setAmbientOn((prev) => {
      const next = !prev;
      try { localStorage.setItem("ambient_mode", next ? "on" : "off"); } catch { /* bỏ qua */ }
      return next;
    });
  };
  
  const [showSettings, setShowSettings] = useState(false);
  const [showEpisodes, setShowEpisodes] = useState(false);
  const [showLangMenu, setShowLangMenu] = useState(false); 

  // TỰ BỎ QUA QUẢNG CÁO: đọc m3u8 của TỪNG TẬP để biết chính xác quảng cáo chèn ở giây nào
  // (thường ~15:00-15:33 nhưng mỗi tập lệch vài giây). Xem src/utils/adBreaks.js.
  // Trước đây soi màu đỏ trên khung hình + tua cố định 31,5s -> hay trượt hoặc tua lố.
  const [adBreaks, setAdBreaks] = useState([]); // [{ start, end }] (giây)
  const adBreaksRef = useRef([]);
  // Quảng cáo là cờ bạc -> KHÔNG cho xem lại: lần nào phát/tua/kéo vào đoạn đó cũng tự nhảy qua (không có nút hoàn tác)
  const [adNotice, setAdNotice] = useState(null); // { msg }
  const adNoticeTimerRef = useRef(null);

  const showAdNotice = (msg) => {
    setAdNotice({ msg });
    clearTimeout(adNoticeTimerRef.current);
    adNoticeTimerRef.current = setTimeout(() => {
      setAdNotice(null);
    }, 4000);
  };

  // STATE: AUTO-NEXT
  const [isAutoNexting, setIsAutoNexting] = useState(false);
  const [autoNextCounter, setAutoNextCounter] = useState(5);

  // BỘ ĐẾM THỜI GIAN XEM THỰC TẾ
  const lastPlayTimeRef = useRef(Date.now());
  const unsavedWatchTimeRef = useRef(0);
  // Lần đẩy tiến độ lên tài khoản gần nhất { slug, ep, t, at } (chống ghi trùng)
  const lastCloudSaveRef = useRef(null);
  // Số giây THẬT SỰ phát kể từ lần đẩy lên tài khoản gần nhất.
  // = 0 nghĩa là tab này không xem thêm gì (vd. tab cũ để quên đang dừng ở Tập 2) -> KHÔNG được đẩy lên,
  // nếu không sẽ đè mất chỗ đã xem tiếp trên TV / điện thoại / tab khác (lỗi "Xem tiếp" lùi về tập cũ).
  const playedSinceCloudRef = useRef(0);

  useEffect(() => {
    let interval;
    // Trình phát phụ (nhúng) không báo được đang phát hay dừng -> KHÔNG đếm giờ xem
    // (trước đây vẫn đếm như đang xem: cộng sai tổng giờ xem và thêm phim vào "Xem tiếp" ở 0:00)
    if (isPlaying && !useIframe) {
      lastPlayTimeRef.current = Date.now();
      interval = setInterval(() => {
        const now = Date.now();
        unsavedWatchTimeRef.current += (now - lastPlayTimeRef.current) / 1000;
        playedSinceCloudRef.current += (now - lastPlayTimeRef.current) / 1000;
        lastPlayTimeRef.current = now;
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isPlaying, useIframe]);

  const rawEpisodes = currentAllServers?.[activeServerIdx]?.server_data || currentAllServers?.[activeServerIdx]?.items || [];
  const currentEpisodes = Array.isArray(rawEpisodes) ? rawEpisodes : [];

  // TÌM TẬP TIẾP THEO
  const currentIndex = currentEpisodes.findIndex(e => e.name === currentEpName);
  const nextEpisode = currentIndex !== -1 && currentIndex < currentEpisodes.length - 1 ? currentEpisodes[currentIndex + 1] : null;

  useEffect(() => {
    // Tự động khôi phục phim khi người dùng F5 hoặc truy cập trực tiếp link /play/:id
    if (!currentVideo && !currentEmbed && currentSlug) {
      let isMounted = true;
      // Lịch sử xem trên tài khoản (tối đa chờ 3s, mất mạng thì bỏ qua) -> "xem tiếp" đúng bản + đúng tập
      const historyPromise = user?.uid
        ? Promise.race([
            getDoc(doc(db, "users", user.uid, "watchHistory", currentSlug)).then((s) => (s.exists() ? s.data() : null)).catch(() => null),
            new Promise((r) => setTimeout(() => r(null), 3000)),
          ])
        : Promise.resolve(null);
      Promise.all([apiGetPhimDetail(currentSlug), historyPromise])
        .then(([res, history]) => {
          if (!isMounted) return;
          if (res && res.movie) {
            setCurrentMovieName(res.movie.name);
            setCurrentPosterUrl(toFullImageUrl(res.movie.poster_url));
            const servers = res.episodes || [];
            setCurrentAllServers(servers);
            const target = pickResumeTarget(servers, history);
            if (target?.ep) {
              const ep = target.ep;
              const nVideo = ep.link_m3u8 || ep.m3u8 || "";
              const nEmbed = ep.link_embed || ep.embed || "";
              // Chỉ tua tới số giây đã lưu khi đúng là tập đó (không bao giờ dùng số giây của tập khác)
              if (target.matched && history?.progress) {
                setActiveCloudProgress(history.progress);
                setCloudProgressAt(history.lastWatched?.toMillis?.() || 0);
              }
              setCurrentVideo(nVideo);
              setCurrentEmbed(nEmbed);
              setCurrentEpName(ep.name);
              setActiveServerIdx(target.serverIndex);
              setUseIframe(!nVideo && !!nEmbed);
              return;
            }
          }
          navigate(`/movie/${currentSlug}`, { replace: true });
        })
        .catch(() => {
          if (isMounted) navigate(`/movie/${currentSlug}`, { replace: true });
        });
      return () => {
        isMounted = false;
      };
    }
  }, [currentVideo, currentEmbed, currentSlug, navigate]);

  // Tự động lấy danh sách phim cùng thể loại để đề xuất khi hết phim
  useEffect(() => {
    if (!currentSlug) return;
    let isMounted = true;
    apiGetPhimDetail(currentSlug)
      .then((res) => {
        if (!isMounted || !res || !res.movie) return;
        // Ghép server dự phòng nếu danh sách hiện tại chưa có (vd: trang chi tiết mở trước khi tìm xong)
        if (!res.source || res.source === "s1") {
          apiGetBackupServers(res.movie, res.episodes || []).then((extra) => {
            if (!isMounted || !extra.length) return;
            setCurrentAllServers((prev) => {
              const list = prev || [];
              return list.some((sv) => sv.backup) ? list : [...list, ...extra];
            });
          });
        }
        const categories = res.movie.category || [];
        if (categories.length > 0) {
          const mainCat = categories[0];
          setRecommendCategoryName(mainCat.name);
          apiGetPhimTheoTheLoai(mainCat.slug, 1)
            .then((catRes) => {
              if (!isMounted) return;
              const items = catRes?.data?.items || catRes?.items || [];
              const filtered = items.filter((m) => m.slug !== currentSlug);
              setRecommendedMovies(filtered.slice(0, 6));
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [currentSlug]);

  // Lấy danh sách các phần liên quan (dùng currentMovieName để vẫn chạy khi F5 / mở link trực tiếp)
  const seasonsBaseNameRef = useRef(null);
  useEffect(() => {
    if (!currentMovieName) return;
    // Đã có danh sách chứa phim hiện tại (vừa đổi phần) thì không cần tìm lại
    if (seasonsBaseNameRef.current && relatedSeasons.some(s => s.id === currentSlug)) return;
    seasonsBaseNameRef.current = currentMovieName;
    let isMounted = true;
    apiGetRelatedSeasons(currentMovieName, "")
      .then(seasons => { if (isMounted) setRelatedSeasons(seasons); })
      .catch(() => {});
    return () => { isMounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentMovieName]);

  const changeSeason = async (seasonSlug) => {
    if (seasonSlug === currentSlug || isLoadingSeason) return;
    setIsLoadingSeason(true);
    try {
      const res = await apiGetPhimDetail(seasonSlug);
      if (res && res.movie) {
        saveToFirebase(); // save current progress
        
        const newServers = res.episodes || [];
        const newEps = newServers[0]?.server_data || newServers[0]?.items || [];
        const firstEp = newEps[0];

        if (firstEp) {
          // Chỉ đổi thông tin phim khi phần mới thực sự có tập để phát
          setCurrentMovieName(res.movie.name);
          setCurrentPosterUrl(toFullImageUrl(res.movie.poster_url));
          setCurrentAllServers(newServers);
          setCurrentSlug(seasonSlug);

          const nVideo = firstEp.link_m3u8 || firstEp.m3u8 || "";
          const nEmbed = firstEp.link_embed || firstEp.embed || "";
          
          setCurrentVideo(nVideo);
          setCurrentEmbed(nEmbed);
          setCurrentEpName(firstEp.name);
          setActiveServerIdx(0);
          setUseIframe(!nVideo && !!nEmbed);
          setActiveCloudProgress(null); // start from 0 for new season
          setShowRecommendations(false);

          // Cập nhật lại đường dẫn URL trên trình duyệt để tránh bị lỗi khi user ấn F5
          navigate(`/play/${seasonSlug}`, {
            replace: true,
            state: {
              videoUrl: nVideo,
              embedFallback: nEmbed,
              movieName: res.movie.name,
              epName: firstEp.name,
              allServers: res.episodes || [],
              currentServerIndex: 0,
              posterUrl: toFullImageUrl(res.movie.poster_url),
              cloudProgress: null
            }
          });
        }
      }
    } catch (e) {
      console.log("Error changing season:", e);
    } finally {
      setIsLoadingSeason(false);
    }
  };

  const saveToFirebase = async () => {
    if (!user || !currentMovieName || !currentSlug) return;
    // Trình phát nhúng không cho biết đang xem tới đâu: currentTime lúc này là số giây CŨ của trình phát chính
    // (thường là tập khác) -> lưu vào sẽ gán nhầm tiến độ cho tập đang chọn
    if (useIframe) return;
    try {
      const currentProgress = videoRef.current?.currentTime || currentTime;
      // Chưa xem giây nào (vd: vừa mở trang đã thoát, hoặc đang dùng server dự phòng iframe)
      // -> không ghi đè tiến trình cũ trên Firebase về 0
      if (!currentProgress && unsavedWatchTimeRef.current < 1) return;

      let epToSave = currentEpName;
      let progressToSave = currentProgress;
      
      // Thuật toán gỡ bẫy End-Credit: Chuyển thẳng sang tập tiếp theo nếu đã xem > 95%
      if (duration > 0 && currentProgress >= duration * 0.95) {
        if (nextEpisode) {
          epToSave = nextEpisode.name;
          progressToSave = 0;
        } else {
          // Phim lẻ hoặc tập cuối: Reset tiến trình về 0 để không bị kẹt ở credit
          progressToSave = 0;
        }
      }

      // Backup tiến trình vào máy để chắc chắn 100% không mất
      if (progressToSave >= 0) {
        writeLocalProgress(`progress_${currentSlug}_${epToSave}`, progressToSave);
      }

      // Tab này không phát thêm giây nào kể từ lần đẩy trước -> chỉ giữ bản trong máy, không đè tài khoản
      if (playedSinceCloudRef.current < 1) return;
      playedSinceCloudRef.current = 0;

      // Chống ghi trùng (vd: dừng phim rồi thoát trang ngay -> 2 lần lưu cùng một chỗ trong vài giây)
      const last = lastCloudSaveRef.current;
      if (last && last.slug === currentSlug && last.ep === epToSave && Date.now() - last.at < 10000 &&
          Math.abs(last.t - progressToSave) < 3 && unsavedWatchTimeRef.current < 2) return;
      lastCloudSaveRef.current = { slug: currentSlug, ep: epToSave, t: progressToSave, at: Date.now() };

      const historyRef = doc(db, "users", user.uid, "watchHistory", currentSlug);
      // merge: KHÔNG xoá các trường do app điện thoại / TV ghi thêm (duration, version, epIndex...)
      // duration: để thẻ "Xem tiếp" ở app vẽ được thanh tiến độ (chỉ khi vẫn là tập đang xem)
      // version: bản đang xem (tên server của KKPhim) -> "Xem tiếp" ở app mở đúng Vietsub / Lồng tiếng
      const curServer = serverList[activeServerIdx];
      await setDoc(historyRef, {
        slug: currentSlug, movieId: currentSlug, title: currentMovieName, epName: epToSave,
        image: currentPosterUrl, progress: progressToSave, lastWatched: serverTimestamp(),
        ...(epToSave === currentEpName && duration > 0 ? { duration: Math.floor(duration) } : null),
        ...(curServer && srcOf(curServer) === "s1" && curServer.server_name ? { version: curServer.server_name } : null),
      }, { merge: true });

      // Lưu thời gian xem thực tế vào global
      const secondsToSave = Math.floor(unsavedWatchTimeRef.current);
      if (secondsToSave > 0) {
        unsavedWatchTimeRef.current = 0; // Reset ngay để tránh lưu trùng
        const userRef = doc(db, "users", user.uid);
        await setDoc(userRef, { totalWatchSeconds: increment(secondsToSave) }, { merge: true });
      }
    } catch (error) {}
  };

  // Tính lượt xem duy nhất cho thống kê cá nhân (chỉ chạy 1 lần khi load phim mới)
  useEffect(() => {
    const recordUniqueWatch = async () => {
      if (!user || !currentSlug) return;
      try {
        const historyRef = doc(db, "users", user.uid, "watchHistory", currentSlug);
        const snap = await getDoc(historyRef);
        
        // Nếu phim này chưa từng có trong lịch sử (hoặc đã bị xóa), thì cộng thêm 1 vào tổng phim đã xem
        if (!snap.exists()) {
          const userRef = doc(db, "users", user.uid);
          await setDoc(userRef, { watchedCount: increment(1) }, { merge: true });
        }
      } catch (error) {
        console.error("Lỗi cập nhật thống kê:", error);
      }
    };
    recordUniqueWatch();
  }, [currentSlug, user]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [currentVideo, useIframe]);

  // ĐẢM BẢO LƯU TIẾN TRÌNH KHI NGƯỜI DÙNG RỜI KHỎI TRANG (UNMOUNT)
  const saveProgressRef = useRef(saveToFirebase);
  useEffect(() => { saveProgressRef.current = saveToFirebase; });
  useEffect(() => {
    return () => {
      saveProgressRef.current();
    };
  }, []);

  // ĐẨY TIẾN ĐỘ LÊN TÀI KHOẢN:
  // Tiến trình chi tiết đã được lưu liên tục mỗi giây vào localStorage của máy.
  // Lên Firebase: mỗi 3 phút khi đang phát + khi dừng / đổi tập / ẩn tab / đóng trang / hết phim
  // (1 người xem 2 tiếng ≈ 40 lượt ghi, vẫn rất xa hạn 20k lượt ghi/ngày của gói Free).
  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      saveProgressRef.current();
    }, CLOUD_SAVE_INTERVAL);
    return () => clearInterval(interval);
  }, [isPlaying]);

  // Đóng tab / tải lại trang: cố lưu lần cuối (trình duyệt có thể không đợi kịp -> bản trong máy vẫn còn)
  useEffect(() => {
    const onPageHide = () => saveProgressRef.current();
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || useIframe || !currentVideo) return;

    let hls;
    const safeVideoUrl = currentVideo.replace("http://", "https://");
    // Chỗ bắt đầu xem: bản lưu GẦN ĐÂY NHẤT giữa máy này và tài khoản (thiết bị khác: TV, điện thoại...)
    const progressKey = `progress_${currentSlug}_${currentEpName}`;
    const cloudAt = Number(cloudProgressAt) || 0;
    const pickResumeTime = () => {
      const local = readLocalProgress(progressKey);
      const cloud = activeCloudProgress ? Number(activeCloudProgress) : null;
      if (cloud == null) return local?.t || 0;
      if (!local) return cloud;
      // Không biết lúc nào tài khoản được lưu -> tin tài khoản (an toàn khi đổi thiết bị)
      if (!cloudAt) return cloud;
      return local.at > cloudAt ? local.t : cloud;
    };

    // QUAN TRỌNG: Đặt lại thời gian về 0 trước khi nạp video mới để tránh lỗi dính thời gian của tập cũ
    video.currentTime = 0;
    setCurrentTime(0);

    // Hết cách cứu link hiện tại: ưu tiên server dự phòng cùng tập (CDN khác hẳn), không có thì trình phát nhúng của PhimAPI
    const failover = () => {
      if (failoverRef.current?.()) return;
      if (currentEmbed) setUseIframe(true);
    };

    let retryCount = 0;
    let networkRetry = 0;
    let mediaRetry = 0;
    let disposed = false;

    const onLoadedMetadata = () => {
      video.currentTime = pickResumeTime();
      video.play().catch(() => {});
    };

    const onError = () => {
      // Tự động phục hồi nếu video bị lỗi do thuộc tính crossorigin trên mobile
      if (video && video.hasAttribute("crossorigin")) {
        video.removeAttribute("crossorigin");
        video.src = safeVideoUrl;
        video.load();
        video.play().catch(() => {});
        return;
      }
      if (retryCount < 3) {
        retryCount++;
        const recoverTime = pickResumeTime();
        video.src = safeVideoUrl;
        video.load();
        video.currentTime = recoverTime;
      } else {
        failover();
      }
    };

    let wasPlayingBeforeHidden = true;
    let wasHidden = document.hidden;

    const initHls = (autoPlay = true) => {
      if (hls) hls.destroy();
      hls = new Hls({
        debug: false,
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 60,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        maxBufferSize: 30 * 1000 * 1000,
        startFragPrefetch: true
      });
      
      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        hls.loadSource(safeVideoUrl);
      });
      
      hls.attachMedia(video);
      
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        // Lấy lại tiến trình mới nhất phòng khi crash
        video.currentTime = pickResumeTime();
        if (autoPlay) {
          video.play().catch(() => {});
        }
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              // Trước đây thử lại VÔ HẠN -> mạng 4G yếu / link hỏng là quay vòng "Đang tải..." mãi.
              // Giờ thử tối đa 4 lần (cách nhau 1.5s), sau đó tự chuyển sang server dự phòng.
              if (networkRetry < 4) {
                networkRetry++;
                // Lỗi tải chính file playlist (manifest): startLoad() KHÔNG tải lại manifest -> trước đây
                // kẹt "Đang tải" mãi, không bao giờ sang nguồn dự phòng. Phải nạp lại nguồn từ đầu.
                const manifestFailed = !data.frag && /manifest/i.test(String(data.details || ""));
                setTimeout(() => {
                  try {
                    if (!hls || disposed) return;
                    if (manifestFailed) hls.loadSource(safeVideoUrl);
                    else hls.startLoad();
                  } catch {}
                }, 1500);
              } else {
                hls.destroy();
                hls = null;
                failover();
              }
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              if (mediaRetry < 2) {
                mediaRetry++;
                hls.recoverMediaError();
              } else if (retryCount < 3) {
                retryCount++;
                initHls();
              } else {
                hls.destroy();
                hls = null;
                failover();
              }
              break;
            default:
              if (retryCount < 3) {
                retryCount++;
                initHls(); // Khởi tạo lại HLS thay vì bỏ cuộc ngay
              } else {
                hls.destroy();
                hls = null;
                failover();
              }
              break;
          }
        }
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" || !document.hidden) {
        if (wasHidden) {
          wasHidden = false;
          if (video && wasPlayingBeforeHidden) {
            video.play().catch(() => {});
          }
        }
      } else {
        wasHidden = true;
        // TẮT MÀN HÌNH / ẨN WEB: Lập tức lưu tiến trình lên Firebase và LocalStorage
        // Dùng ref để luôn gọi bản saveToFirebase mới nhất (tránh closure cũ với duration = 0)
        saveProgressRef.current();
        if (video) {
          wasPlayingBeforeHidden = !video.paused;
          writeLocalProgress(`progress_${currentSlug}_${currentEpName}`, video.currentTime);
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    // Xóa sự kiện focus vì nó gây lỗi re-init liên tục khi người dùng click chuột
    // window.addEventListener("focus", handleVisibilityChange);

    // iPhone / iPad / Safari: ưu tiên trình phát HLS gốc của Apple (ổn định, ít tốn pin, không phụ thuộc MediaSource).
    // hls.js trên iOS đời mới vẫn "isSupported" nhưng hay lỗi -> trước đây iPhone hay không load được phim.
    const ua = navigator.userAgent;
    const isAppleWebKit = /iPhone|iPad|iPod/i.test(ua) ||
      (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) ||
      (/Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|Android/i.test(ua));
    const canPlayNativeHls = !!video.canPlayType("application/vnd.apple.mpegurl");

    if (isAppleWebKit && canPlayNativeHls) {
      video.src = safeVideoUrl;
      video.addEventListener("loadedmetadata", onLoadedMetadata);
      video.addEventListener("error", onError);
    } else if (Hls.isSupported()) {
      initHls();
    } else if (canPlayNativeHls) {
      video.src = safeVideoUrl;
      video.addEventListener("loadedmetadata", onLoadedMetadata);
      video.addEventListener("error", onError);
    } else if (currentEmbed) {
      // Trình duyệt không phát được HLS -> dùng server dự phòng luôn
      setUseIframe(true);
    }

    return () => {
      disposed = true;
      if (hls) hls.destroy();
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("error", onError);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [currentVideo, useIframe, currentEpName, currentSlug, activeCloudProgress]);

  // ĐẾM NGƯỢC AUTO-NEXT
  useEffect(() => {
    let timer;
    if (isAutoNexting && autoNextCounter > 0) {
      timer = setTimeout(() => setAutoNextCounter(c => c - 1), 1000);
    } else if (isAutoNexting && autoNextCounter === 0) {
      handleSwitchEpisode(nextEpisode);
    }
    return () => clearTimeout(timer);
  }, [isAutoNexting, autoNextCounter, nextEpisode]);

  const togglePlay = () => {
    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
      } else {
        const p = videoRef.current.play();
        if (p !== undefined) {
          p.catch((err) => {
            console.warn("Autoplay bị trình duyệt chặn:", err);
            setIsPlaying(false);
            setShowControls(true);
          });
        }
      }
    }
  };

  // 👇 XỬ LÝ CHẠM MÀN HÌNH CHUẨN XÁC TRÊN CẢ MOBILE VÀ PC:
  // - Nếu video đang dừng: Chạm bất cứ đâu là PHÁT NGAY LẬP TỨC (không bị đơ, không cần reload trang)
  // - Nếu video đang phát: Trên PC bấm để Pause, trên Mobile chạm để bật/tắt thanh điều khiển
  const handlePlayerTap = (e) => {
    e?.stopPropagation();
    if (!isPlaying) {
      togglePlay();
      handleUserActivity();
      return;
    }
    const isDesktop = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (isDesktop) {
      togglePlay();
      handleUserActivity();
    } else {
      toggleControls(e);
    }
  };

  const handleSkip = (amount) => {
    if (videoRef.current) videoRef.current.currentTime += amount;
  };

  // Tải danh sách quảng cáo mỗi khi đổi tập / đổi phiên bản
  useEffect(() => {
    let alive = true;
    adBreaksRef.current = [];
    setAdBreaks([]);
    setAdNotice(null);
    findAdBreaks(currentVideo).then((list) => {
      if (!alive) return;
      adBreaksRef.current = list;
      setAdBreaks(list);
    });
    return () => { alive = false; };
  }, [currentVideo]);

  // Gọi trong onTimeUpdate (chạy cả khi phát, tua, kéo thanh thời gian, mở "xem tiếp"):
  // vị trí rơi vào đoạn quảng cáo -> nhảy tới cuối đoạn. Lần nào cũng bỏ qua, kể cả khi đang dừng.
  // Trả về true nếu vừa nhảy.
  const checkAdSkip = (current) => {
    const video = videoRef.current;
    if (!video) return false;
    // Tắt "Tự bỏ quảng cáo" trong Cài đặt -> vẫn đánh dấu vạch vàng nhưng không tự nhảy
    if (!settingsRef.current.autoSkipAds) return false;
    const b = adBreaksRef.current.find((ad) => current >= ad.start - 0.5 && current < ad.end);
    if (!b) return false;
    video.currentTime = b.end + 0.3;
    showAdNotice(`Đã tự bỏ qua ${Math.round(b.end - b.start)} giây quảng cáo`);
    return true;
  };
  const toggleMute = () => {
    if (videoRef.current) {
      videoRef.current.muted = !isMuted;
      setIsMuted(!isMuted);
    }
  };

  const handleVolumeChange = (e) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = val === 0;
      setIsMuted(val === 0);
    }
  };

  const changeSpeed = (rate) => {
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
    setShowSettings(false);
  };

  // Chỉnh âm lượng bằng phím (↑ ↓)
  const setVolumeTo = (val) => {
    const v = Math.max(0, Math.min(1, Math.round(val * 100) / 100));
    setVolume(v);
    setIsMuted(v === 0);
    if (videoRef.current) {
      videoRef.current.volume = v;
      videoRef.current.muted = v === 0;
    }
    showOsd(v === 0 ? "volume_off" : "volume_up", `${Math.round(v * 100)}%`);
  };

  // Chữ nổi nhỏ giữa khung khi dùng phím tắt (âm lượng, tốc độ...)
  const [osd, setOsd] = useState(null);
  const osdTimerRef = useRef(null);
  const showOsd = (icon, text) => {
    setOsd({ icon, text });
    clearTimeout(osdTimerRef.current);
    osdTimerRef.current = setTimeout(() => setOsd(null), 900);
  };

  // ---- HÌNH TRONG HÌNH (PiP): phim nổi trong cửa sổ nhỏ, vẫn xem khi chuyển tab / làm việc khác ----
  const [isPip, setIsPip] = useState(false);
  const pipSupported = typeof document !== "undefined" && (
    document.pictureInPictureEnabled ||
    (typeof HTMLVideoElement !== "undefined" && "webkitSetPresentationMode" in HTMLVideoElement.prototype)
  );
  const togglePip = async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (video.requestPictureInPicture) {
        if (isFullscreen) await toggleFullscreen();
        await video.requestPictureInPicture();
      } else if (video.webkitSetPresentationMode) {
        // Safari cũ
        video.webkitSetPresentationMode(video.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture");
      }
    } catch {
      showOsd("error", "Trình duyệt chưa cho mở hình trong hình");
    }
  };
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnter = () => setIsPip(true);
    const onLeave = () => setIsPip(false);
    const onWebkit = () => setIsPip(video.webkitPresentationMode === "picture-in-picture");
    video.addEventListener("enterpictureinpicture", onEnter);
    video.addEventListener("leavepictureinpicture", onLeave);
    video.addEventListener("webkitpresentationmodechanged", onWebkit);
    return () => {
      video.removeEventListener("enterpictureinpicture", onEnter);
      video.removeEventListener("leavepictureinpicture", onLeave);
      video.removeEventListener("webkitpresentationmodechanged", onWebkit);
    };
  }, [useIframe]);

  const toggleFullscreen = async () => {
    const elem = playerWrapperRef.current;
    const video = videoRef.current;

    const isCurrentlyFullscreen = !!(
      document.fullscreenElement || 
      document.webkitFullscreenElement ||
      (video && video.webkitDisplayingFullscreen)
    );

    if (!isCurrentlyFullscreen) {
      try {
        if (elem?.requestFullscreen) {
          await elem.requestFullscreen();
        } else if (elem?.webkitRequestFullscreen) { 
          await elem.webkitRequestFullscreen();
        } else if (video?.webkitEnterFullscreen) { 
          video.webkitEnterFullscreen();
        }
      } catch (err) {
        if (video?.webkitEnterFullscreen) {
          try { video.webkitEnterFullscreen(); } catch (e) {}
        }
      }
      
      try {
        if (window.screen?.orientation?.lock) {
          await window.screen.orientation.lock("landscape").catch(() => {});
        }
      } catch (error) {}
      
      setIsFullscreen(true);
    } else {
      try {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          await document.webkitExitFullscreen();
        } else if (video?.webkitExitFullscreen) {
          video.webkitExitFullscreen();
        }
      } catch (err) {}

      try {
        if (window.screen?.orientation?.unlock) {
          window.screen.orientation.unlock();
        }
      } catch (error) {}

      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      const isFs = !!(
        document.fullscreenElement || 
        document.webkitFullscreenElement ||
        (videoRef.current && videoRef.current.webkitDisplayingFullscreen)
      );
      setIsFullscreen(isFs);
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    
    const video = videoRef.current;
    if (video) {
      video.addEventListener("webkitbeginfullscreen", handleFullscreenChange);
      video.addEventListener("webkitendfullscreen", handleFullscreenChange);
    }

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
      if (video) {
        video.removeEventListener("webkitbeginfullscreen", handleFullscreenChange);
        video.removeEventListener("webkitendfullscreen", handleFullscreenChange);
      }
    };
  }, []);

  const handlePointerUpdate = (e) => {
    if (!progressBarRef.current || !videoRef.current) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    let pos = (e.clientX - rect.left) / rect.width;
    pos = Math.max(0, Math.min(1, pos)); 
    setSeekTime(pos * duration);
  };

  const handlePointerDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    handlePointerUpdate(e);
  };

  const handlePointerMove = (e) => {
    if (e.buttons === 1 && isDragging) handlePointerUpdate(e); 
  };

  const handlePointerUp = () => {
    setIsDragging(false);
    if (videoRef.current) {
      videoRef.current.currentTime = seekTime;
    }
  };

  const handleTimeUpdate = () => {
    if (videoRef.current && !isDragging) {
      const current = videoRef.current.currentTime;
      // Bỏ qua quảng cáo TRƯỚC khi cập nhật/lưu vị trí -> không bao giờ lưu "xem tiếp" ở giữa quảng cáo
      if (checkAdSkip(current)) return;
      setCurrentTime(current);
      if (Math.abs(current - lastSavedTimeRef.current) >= 1) {
        writeLocalProgress(`progress_${currentSlug}_${currentEpName}`, current);
        lastSavedTimeRef.current = current;
      }
    }
  };

  const formatTime = (secs) => {
    if (!secs || isNaN(secs)) return "00:00";
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) return `${h}:${m < 10 ? '0'+m : m}:${s < 10 ? '0'+s : s}`;
    return `${m < 10 ? '0'+m : m}:${s < 10 ? '0'+s : s}`;
  };

  const handleUserActivity = () => {
    setShowControls(true);
    clearTimeout(controlsTimeoutRef.current);
    if (isPlaying && !showSettings && !showEpisodes && !showLangMenu && !isAutoNexting) {
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 3000); 
    }
  };

  const toggleControls = (e) => {
    e?.stopPropagation();
    // Điều khiển vừa được bật bởi chính cử chỉ này (mousemove ngay trước click) -> giữ nguyên, không tắt đi
    if (Date.now() - controlsShownAtRef.current < 500) {
      controlsShownAtRef.current = 0;
      handleUserActivity();
      return;
    }
    setShowControls((prev) => {
      const willShow = !prev;
      if (willShow) {
        clearTimeout(controlsTimeoutRef.current);
        if (isPlaying && !showSettings && !showEpisodes && !showLangMenu && !isAutoNexting) {
          controlsTimeoutRef.current = setTimeout(() => setShowControls(false), 3000);
        }
      } else {
        clearTimeout(controlsTimeoutRef.current);
      }
      return willShow;
    });
  };

  useEffect(() => {
    if (showControls) handleUserActivity();
    return () => clearTimeout(controlsTimeoutRef.current);
  }, [isPlaying, showSettings, showEpisodes, showLangMenu, isAutoNexting]);

  // Bấm ra ngoài menu (Phiên bản / Tốc độ / Danh sách tập) -> đóng menu.
  // Chỉ chặn cú bấm đó (không play/pause video) để người xem không bị giật mình.
  useEffect(() => {
    if (!showLangMenu && !showSettings && !showEpisodes) return;
    const onDown = (e) => {
      if (e.target.closest?.("[data-player-menu]")) return;
      setShowLangMenu(false);
      setShowSettings(false);
      setShowEpisodes(false);
      const playerEl = playerWrapperRef.current;
      // Bấm vào hình video (không phải nút) -> chỉ đóng menu, không play/pause
      if (playerEl && playerEl.contains(e.target) && !e.target.closest?.("button, input, a")) {
        const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        playerEl.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => playerEl.removeEventListener("click", swallow, { capture: true }), 600);
      }
    };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      setShowLangMenu(false); setShowSettings(false); setShowEpisodes(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [showLangMenu, showSettings, showEpisodes]);

  // PHÍM TẮT (giống YouTube). Handler mới mỗi lần vẽ (qua ref) -> luôn thấy đúng tập kế / âm lượng hiện tại.
  //  Space/K phát-dừng · F toàn màn hình · M tắt tiếng · I hình trong hình · J/← lùi 10s · L/→ tới 10s
  //  ↑/↓ âm lượng ±10% · N tập kế · 0–9 nhảy tới 0%–90% · Shift + > / < tăng / giảm tốc độ
  const keyHandlerRef = useRef(null);
  keyHandlerRef.current = (e) => {
    if (useIframe) return;
    // Không kích hoạt phím tắt nếu đang gõ trong input hoặc textarea (ví dụ: gõ bình luận)
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const video = videoRef.current;
    const key = e.key.toLowerCase();
    let handled = true;
    if (key === ' ' || key === 'k') togglePlay();
    else if (key === 'f') toggleFullscreen();
    else if (key === 'm') toggleMute();
    else if (key === 'i' && pipSupported) togglePip();
    else if (key === 'j' || e.code === 'ArrowLeft') handleSkip(-10);
    else if (key === 'l' || e.code === 'ArrowRight') handleSkip(10);
    else if (e.code === 'ArrowUp') setVolumeTo((isMuted ? 0 : volume) + 0.1);
    else if (e.code === 'ArrowDown') setVolumeTo((isMuted ? 0 : volume) - 0.1);
    else if (key === 'n' && nextEpisode) handleSwitchEpisode(nextEpisode);
    else if (/^[0-9]$/.test(e.key) && video && duration > 0) video.currentTime = (duration * Number(e.key)) / 10;
    else if (e.key === '>' || e.key === '<') {
      const rates = SPEED_OPTIONS;
      const i = rates.indexOf(playbackRate);
      const next = rates[Math.max(0, Math.min(rates.length - 1, (i === -1 ? 1 : i) + (e.key === '>' ? 1 : -1)))];
      setPlaybackRate(next);
      if (video) video.playbackRate = next;
      showOsd("speed", next === 1 ? "Bình thường" : `${next}x`);
    } else handled = false;
    if (handled) {
      e.preventDefault(); // không cuộn trang khi bấm Space / ↑ / ↓
      handleUserActivity();
    }
  };
  useEffect(() => {
    const onKey = (e) => keyHandlerRef.current?.(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSwitchEpisode = (ep) => {
    if (!ep) return;
    saveToFirebase();
    setActiveCloudProgress(null);
    
    const newVideo = ep.link_m3u8 || ep.m3u8 || "";
    const newEmbed = ep.link_embed || ep.embed || "";

    setCurrentVideo(newVideo); 
    setCurrentEmbed(newEmbed);
    setCurrentEpName(ep.name);
    if (ep.name !== currentEpName) setResumeHint(null);
    
    // Nếu không có m3u8 nhưng có embed thì tự động chuyển sang dùng Iframe
    setUseIframe(!newVideo && !!newEmbed);
    
    setShowEpisodes(false); 
    setIsAutoNexting(false); 
    setIsPlaying(true);

    navigate(location.pathname, {
      replace: true,
      state: {
        ...location.state,
        videoUrl: newVideo,
        embedFallback: newEmbed,
        epName: ep.name,
        cloudProgress: null 
      }
    });
  };

  const handleSwitchLanguage = (idx) => {
    const newServerEpisodes = currentAllServers?.[idx]?.server_data || currentAllServers?.[idx]?.items || [];
    const equivalentEp = newServerEpisodes.find(e => e.name === currentEpName) || newServerEpisodes[0];
    setShowLangMenu(false);
    if (!equivalentEp) return; // Server này không có tập nào -> giữ nguyên server hiện tại
    setActiveServerIdx(idx);
    handleSwitchEpisode(equivalentEp);
    navigate(location.pathname, {
      replace: true,
      state: { ...location.state, currentServerIndex: idx, videoUrl: equivalentEp.link_m3u8 || equivalentEp.m3u8 || "", embedFallback: equivalentEp.link_embed || equivalentEp.embed || "", epName: equivalentEp.name, cloudProgress: null }
    });
  };

  // Nguồn của 1 server (dữ liệu cũ chưa gắn nhãn = KKPhim)
  const srcOf = (sv) => sv?.source || "s1";
  const serverList = currentAllServers || [];
  const currentSource = srcOf(serverList[activeServerIdx]);
  const availableSources = SOURCES.filter((src) => serverList.some((sv) => srcOf(sv) === src.id));
  const versionsOfCurrent = serverList
    .map((sv, idx) => ({ sv, idx }))
    .filter(({ sv }) => srcOf(sv) === currentSource);

  // Đổi sang nguồn khác: giữ phiên bản đang xem nếu nguồn kia có, và phải có đúng tập đang xem
  const switchSource = (sourceId) => {
    if (sourceId === currentSource) return false;
    const curVersion = serverList[activeServerIdx]?.version || serverList[activeServerIdx]?.server_name;
    const candidates = serverList
      .map((sv, idx) => ({ sv, idx }))
      .filter(({ sv }) => srcOf(sv) === sourceId);
    if (!candidates.length) return false;
    const hasEp = ({ sv }) => (sv.server_data || sv.items || []).some((e) => e.name === currentEpName);
    const pick = candidates.find((c) => hasEp(c) && (c.sv.version || c.sv.server_name) === curVersion) ||
      candidates.find(hasEp) || candidates[0];
    setFailoverNote("");
    handleSwitchLanguage(pick.idx);
    return true;
  };

  // Rời trình phát chính (đổi máy chủ / trình phát): lưu tiến độ và nhớ giây đang xem để nhắc ở trình phát phụ
  const leaveMainPlayer = () => {
    if (useIframe) return;
    saveToFirebase();
    const t = videoRef.current?.currentTime || currentTime;
    setResumeHint(t > 30 ? { ep: currentEpName, t } : null);
  };

  // Link máy chủ 1 hỏng hẳn -> tự sang máy chủ dự phòng (chỉ nguồn có đúng tập đang xem)
  failoverRef.current = () => {
    if (currentSource !== "s1") return false; // đang ở nguồn dự phòng rồi
    for (const src of ["s2"]) {
      const ok = serverList.some((sv) => srcOf(sv) === src &&
        (sv.server_data || []).some((e) => e.name === currentEpName));
      if (ok && switchSource(src)) {
        leaveMainPlayer();
        setFailoverNote(`${sourceLabel("s1")} không phát được tập này nên đã tự chuyển sang ${sourceLabel(src)}.`);
        return true;
      }
    }
    return false;
  };


  // Khuôn nút điều khiển: tròn 40px, icon 24px, rê thì nền mờ (mọi nút cùng một cỡ)
  const CTRL = "flex size-10 items-center justify-center rounded-full text-white/90 outline-none transition-colors hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70";
  // Khuôn menu bật lên từ thanh điều khiển (phiên bản, tốc độ)
  const MENU = "animate-fade-in absolute bottom-full right-0 z-50 mb-3 flex w-44 flex-col gap-0.5 rounded-xl border border-white/10 bg-raised/95 p-1.5 shadow-2xl";

  const renderEpisodeName = (name) => {
    if (!name) return "";
    const clean = String(name).replace(/tập/gi, "").replace(/:/g, "").trim();
    return /^\d+$/.test(clean) ? `Tập ${clean}` : clean; // "Full", "Trailer" giữ nguyên

  };

  // ---- SỌC ĐEN DO KHUNG HÌNH -> ÁNH SÁNG MỜ (đi theo nút "Ánh sáng nền") ----
  // Phim khác tỉ lệ khung (khung 16:9 trong trang / tỉ lệ màn khi toàn màn hình) có vùng trống trên/dưới
  // hoặc hai bên -> lớp FrameFill (bản mờ của chính cảnh phim) phía sau lộ ra. Khung khớp tỉ lệ thì không chạy.
  // Sọc đen do nguồn chèn sẵn TRONG file thì để nguyên (giống Netflix).
  const frameAspect = isFullscreen ? window.innerWidth / Math.max(1, window.innerHeight) : 16 / 9;
  const hasFitBars = Math.abs(videoNatAspect - frameAspect) > 0.02;
  const fillActive = ambientOn && !useIframe && hasFitBars;

  const displayTime = isDragging ? seekTime : currentTime;
  const progressPercent = duration > 0 ? (displayTime / duration) * 100 : 0;

  return (
    <main className="relative min-h-screen bg-canvas text-white pt-3 md:pt-4 pb-16 font-sans overflow-hidden select-none">
      
      {/* AMBIENT ÁNH SÁNG */}
      <div className="fixed inset-0 z-0 pointer-events-none overflow-hidden">
        <div 
          className={`absolute inset-0 bg-cover bg-center ${ambientOn && !useIframe ? 'opacity-15 md:opacity-20' : 'opacity-30 md:opacity-40'} blur-2xl md:blur-[100px] scale-105 md:scale-110 saturate-150 transition-all duration-1000 transform-gpu will-change-transform`}
          style={{ backgroundImage: `url(${currentPosterUrl})` }}
        ></div>
        <div className="absolute inset-0 bg-black/60"></div>
      </div>

      {/* CỘT NỘI DUNG: khung phim to nhất có thể (tối đa 1600px) NHƯNG hàng trên + khung phim luôn vừa
          1 màn hình (trước đây khung cố định 1260px, màn laptop phải cuộn mới thấy hết khung).
          Chiều rộng = (chiều cao màn - hàng trên ~90px) x 16/9, không nhỏ hơn 360px. Điện thoại dọc vẫn full ngang.
          Nguồn phát + bình luận nằm dưới, cuộn xuống mới tới. */}
      <div
        className="relative z-10 mx-auto w-full px-2 md:px-4"
        style={{ maxWidth: "max(360px, min(1632px, calc((100dvh - 90px) * 16 / 9 + 32px)))" }}
      >

      {/* Đầu trang: quay lại + tên phim, tập | ánh sáng nền */}
      <div className="relative z-20 mb-3 flex items-center gap-2 px-1 md:gap-3">
        <button
          onClick={() => { saveToFirebase(); navigate(-1); }}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
          aria-label="Quay lại"
          title="Quay lại"
        >
          <span className="material-symbols-outlined text-[22px]">arrow_back</span>
        </button>
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold text-white md:text-xl">{currentMovieName}</h1>
          {currentEpName && <p className="text-sm text-white/60">{renderEpisodeName(currentEpName)}</p>}
        </div>

        {/* Trình phát phụ (nhúng) không có thanh điều khiển của web -> đưa nút đổi máy chủ + chọn tập lên đây,
            khỏi phải cuộn xuống mới đổi lại được */}
        {useIframe && (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {availableSources.length > 1 && (
              <div className="flex gap-0.5 rounded-full bg-white/10 p-0.5" role="tablist" aria-label="Máy chủ">
                {availableSources.map((src) => (
                  <button
                    key={src.id}
                    role="tab"
                    aria-selected={currentSource === src.id}
                    onClick={() => switchSource(src.id)}
                    className={`h-9 whitespace-nowrap rounded-full px-3 text-sm transition-colors ${currentSource === src.id ? "bg-white/15 font-medium text-white" : "text-white/65 hover:text-white"}`}
                  >
                    <span className="sm:hidden">MC {src.id.slice(1)}</span>
                    <span className="hidden sm:inline">{src.label}</span>
                  </button>
                ))}
              </div>
            )}
            {currentEpisodes.length > 1 && (
              <button
                onClick={() => document.getElementById("player-control-center")?.scrollIntoView({ behavior: "smooth", block: "center" })}
                className="flex h-10 items-center gap-1.5 rounded-full bg-white/10 px-3 text-sm text-white transition-colors hover:bg-white/20"
                title="Chọn tập"
              >
                <EpisodesIcon className="text-[20px]" />
                <span className="hidden sm:inline">Chọn tập</span>
              </button>
            )}
          </div>
        )}

        {/* Bật/tắt ánh sáng nền (máy yếu tắt cho mượt). Ẩn khi phát qua iframe vì không áp dụng được */}
        {!useIframe && (
          <button
            onClick={toggleAmbient}
            role="switch"
            aria-checked={ambientOn}
            title={ambientOn ? "Tắt ánh sáng nền (máy yếu nên tắt cho mượt)" : "Bật ánh sáng nền theo màu phim"}
            className={`group/amb ml-auto flex h-10 shrink-0 items-center gap-2 rounded-full border px-3 text-sm font-medium transition-all md:px-4 ${
              ambientOn
                ? 'border-white/25 bg-white/10 text-white shadow-[0_0_24px_-4px_rgba(229,9,20,0.55)]'
                : 'border-white/10 bg-white/5 text-white/60 hover:bg-white/10 hover:text-white'
            }`}
          >
            <span
              className={`material-symbols-outlined text-[20px] transition-colors ${ambientOn ? 'text-amber-300' : ''}`}
              style={ambientOn ? { fontVariationSettings: "'FILL' 1" } : undefined}
            >
              {ambientOn ? 'lightbulb' : 'light_off'}
            </span>
            <span className="hidden sm:inline">Ánh sáng nền</span>
            <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${ambientOn ? 'bg-gradient-to-r from-brand to-accent-to' : 'bg-white/20'}`}>
              <span className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform ${ambientOn ? 'translate-x-4' : 'translate-x-0'}`} />
            </span>
          </button>
        )}
      </div>

      <div className="relative">

        {/* ÁNH SÁNG NỀN THEO KHUNG HÌNH (nằm sau khung video, tắt khi toàn màn hình / phát qua iframe) */}
        <AmbientGlow
          videoRef={videoRef}
          isPlaying={isPlaying}
          active={ambientOn && !isFullscreen && !useIframe}
        />

        {/* --- KHUNG PHÁT VIDEO CHÍNH --- */}
        <div
          ref={playerWrapperRef}
          className={`relative z-[1] w-full aspect-video overflow-hidden group ${isFullscreen ? 'bg-black' : 'bg-black rounded-2xl md:rounded-[2rem] border border-white/10'} ${!showControls && isPlaying && !isAutoNexting ? 'cursor-none' : ''}`}
          // Chỉ chuột thật mới được "rê để hiện điều khiển".
          // Trên điện thoại mỗi cú chạm sinh ra mousemove giả trước khi click -> trước đây mousemove bật điều khiển lên,
          // rồi click lập tức tắt đi => chạm vào video không bao giờ hiện được nút.
          onPointerMove={(e) => {
            if (e.pointerType !== "mouse") return;
            if (e.movementX === 0 && e.movementY === 0) return;
            if (!showControls) controlsShownAtRef.current = Date.now();
            handleUserActivity();
          }}
          onPointerLeave={(e) => { if (e.pointerType === "mouse" && isPlaying && !showEpisodes && !showLangMenu && !showSettings && !isAutoNexting) setShowControls(false); }}
        >
          {/* no-referrer: không cho trình nhúng biết địa chỉ web mình */}
          {useIframe ? (
            <>
              <iframe src={currentEmbed?.replace("http://", "https://")} className="absolute inset-0 w-full h-full" frameBorder="0" allowFullScreen allow="autoplay; fullscreen; picture-in-picture" referrerPolicy="no-referrer" />
              {resumeHint?.ep === currentEpName && (
                <div className="animate-fade-in absolute left-1/2 top-3 z-10 flex max-w-[92%] -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-black/85 py-1.5 pl-4 pr-1.5 text-xs text-white md:text-sm">
                  <span className="material-symbols-outlined text-[18px] text-amber-300">history</span>
                  <span>Trình phát này phát lại từ đầu. Bạn đang xem tới <b className="tabular-nums">{formatTime(resumeHint.t)}</b>, tua tới đó nhé.</span>
                  <button onClick={() => setResumeHint(null)} className="flex size-7 shrink-0 items-center justify-center rounded-full text-white/70 hover:bg-white/15 hover:text-white" aria-label="Đóng">
                    <span className="material-symbols-outlined text-[18px]">close</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Ánh sáng mờ lấp các dải sọc đen (nằm sau <video>) */}
              <FrameFill videoRef={videoRef} active={fillActive} isPlaying={isPlaying} />

              {/* 👇 CẬP NHẬT MỚI: TÁCH BIỆT TRẢI NGHIỆM PC VÀ MOBILE QUA HARDWARE */}
              <video
                ref={videoRef}
                playsInline
                webkit-playsinline="true"
                x5-playsinline="true"
                preload="auto"
                crossOrigin="anonymous"
                // Giống Netflix: khung cố định 16:9, phim khác tỉ lệ hiện đủ hình kèm sọc đen (không cắt hình)
                className="relative w-full h-full object-contain cursor-pointer"
                onClick={handlePlayerTap}
                onTimeUpdate={handleTimeUpdate}
                onLoadedMetadata={(e) => {
                  setDuration(e.currentTarget.duration);
                  readNatAspect(e.currentTarget);
                  // Nạp nguồn mới làm trình duyệt đặt lại tốc độ -> giữ tốc độ đang chọn
                  e.currentTarget.defaultPlaybackRate = playbackRateRef.current;
                  e.currentTarget.playbackRate = playbackRateRef.current;
                }}
                onResize={(e) => readNatAspect(e.currentTarget)}
                onPlay={() => { setIsPlaying(true); setIsBuffering(false); }}
                onPause={(e) => {
                  setIsPlaying(false);
                  // Dừng phim -> đẩy tiến độ lên tài khoản (bỏ qua lúc hết phim: onEnded tự lưu)
                  if (!e.currentTarget.ended) saveProgressRef.current();
                }}
                onWaiting={() => setIsBuffering(true)}
                onPlaying={() => { setIsBuffering(false); setIsPlaying(true); }}
                onCanPlay={() => setIsBuffering(false)}
                onSeeking={() => setIsBuffering(true)}
                onSeeked={() => setIsBuffering(false)}
                onEnded={() => {
                  setIsPlaying(false);
                  saveToFirebase();
                  // Tắt "Tự chuyển tập" trong Cài đặt -> dừng ở cuối tập, chỉ hiện nút điều khiển
                  if (nextEpisode && !settingsRef.current.autoNext) {
                    setShowControls(true);
                  } else if (nextEpisode) {
                    setIsAutoNexting(true);
                    setAutoNextCounter(5);
                    setShowControls(true);
                  } else {
                    setShowRecommendations(true);
                    setShowControls(true);
                  }
                }}
              />

              {/* ẢNH POSTER: không dùng thuộc tính poster của <video> vì video có crossOrigin (để quét quảng cáo)
                  khiến poster bị tải kiểu CORS -> phimimg.com chặn -> trước khi phát chỉ thấy khung đen */}
              {currentPosterUrl && !isPlaying && currentTime < 1 && (
                <img
                  src={currentPosterUrl}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover pointer-events-none opacity-70"
                />
              )}

              {/* HIỆU ỨNG BUFFERING KHI MẠNG MOBILE CHẬM */}
              {isBuffering && isPlaying && (
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none z-30 bg-black/30 backdrop-blur-[2px]">
                  <div className="w-12 h-12 md:w-16 md:h-16 rounded-full border-4 border-white/20 border-t-white animate-spin"></div>
                  <span className="text-[11px] font-bold text-white/80 mt-2 tracking-widest uppercase">Đang tải...</span>
                </div>
              )}

              {/* MÀN HÌNH AUTO-NEXT */}
              {isAutoNexting && (
                <div className="absolute inset-0 bg-black/90 flex flex-col items-center justify-center z-40 backdrop-blur-sm pointer-events-auto">
                  <LoadingLogo className="w-20 h-20 md:w-24 md:h-24 mb-4 md:mb-6" />
                  <h3 className="text-lg md:text-2xl font-semibold uppercase tracking-widest text-white mb-2">Tập tiếp theo</h3>
                  <p className="text-sm md:text-base text-zinc-400 mb-6 md:mb-8 font-medium">Tập {nextEpisode?.name}</p>
                  
                  <div className="flex gap-3 md:gap-4">
                    <button onClick={() => handleSwitchEpisode(nextEpisode)} className="px-6 md:px-8 py-2 md:py-3 text-xs md:text-sm bg-white text-black font-semibold rounded-lg md:rounded-xl hover:scale-105 transition-all">PHÁT NGAY</button>
                    <button onClick={() => { setIsAutoNexting(false); setIsPlaying(false); }} className="px-6 md:px-8 py-2 md:py-3 text-xs md:text-sm bg-white/10 text-white font-bold rounded-lg md:rounded-xl hover:bg-white/20 transition-all border border-white/20">HỦY BỎ</button>
                  </div>
                </div>
              )}

              {/* MÀN HÌNH ĐỀ XUẤT PHIM CÙNG THỂ LOẠI (KHI HẾT PHIM / TẬP CUỐI) */}
              {showRecommendations && (
                <div className="absolute inset-0 bg-black/95 backdrop-blur-xl z-40 flex flex-col justify-between p-4 md:p-6 lg:p-8 animate-in fade-in duration-300 pointer-events-auto">
                  {/* Header đề xuất */}
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-1.5 text-white text-xs md:text-sm font-semibold uppercase tracking-wider mb-1">
                        <span className="material-symbols-outlined text-base md:text-lg">auto_awesome</span>
                        <span>Đề xuất tiếp theo</span>
                      </div>
                      <h3 className="text-base md:text-xl lg:text-2xl font-semibold text-white uppercase tracking-tight">
                        Cùng thể loại {recommendCategoryName ? `"${recommendCategoryName}"` : ""}
                      </h3>
                    </div>
                    
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          setShowRecommendations(false);
                          if (videoRef.current) {
                            videoRef.current.currentTime = 0;
                            videoRef.current.play().catch(() => {});
                          }
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 md:px-4 md:py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs md:text-sm font-bold transition-all border border-white/10 shadow-lg hover:scale-105 active:scale-95"
                      >
                        <span className="material-symbols-outlined text-base">replay</span>
                        <span>Xem lại</span>
                      </button>
                      <button
                        onClick={() => setShowRecommendations(false)}
                        className="w-8 h-8 md:w-9 md:h-9 rounded-full bg-white/10 hover:bg-white/20 text-zinc-400 hover:text-white flex items-center justify-center transition-all border border-white/10"
                        title="Đóng"
                      >
                        <span className="material-symbols-outlined text-base md:text-lg">close</span>
                      </button>
                    </div>
                  </div>

                  {/* Lưới phim đề xuất */}
                  <div className="my-auto py-2">
                    {recommendedMovies.length > 0 ? (
                      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2 md:gap-3 lg:gap-4">
                        {recommendedMovies.map((movie) => {
                          const poster = movie.poster_url?.startsWith("http")
                            ? movie.poster_url
                            : `https://phimimg.com/${movie.poster_url || movie.thumb_url}`;
                          return (
                            <div
                              key={movie.slug}
                              onClick={() => {
                                setShowRecommendations(false);
                                saveToFirebase();
                                navigate(`/movie/${movie.slug}`);
                              }}
                              className="group/rec cursor-pointer flex flex-col"
                            >
                              <div className="relative aspect-[2/3] rounded-lg md:rounded-xl overflow-hidden border border-white/10 group-hover/rec:border-white/80 transition-all duration-300 transform group-hover/rec:scale-105 shadow-lg">
                                <img
                                  src={poster}
                                  alt={movie.name}
                                  className="w-full h-full object-cover transition-transform duration-500 group-hover/rec:scale-110"
                                  loading="lazy"
                                />
                                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover/rec:opacity-100 transition-opacity flex items-center justify-center">
                                  <div className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center shadow-lg transform group-hover/rec:scale-110 transition-transform">
                                    <span className="material-symbols-outlined text-xl" style={{ fontVariationSettings: "'FILL' 1" }}>play_arrow</span>
                                  </div>
                                </div>
                                {movie.quality && (
                                  <span className="absolute top-1 right-1 bg-black/80 backdrop-blur-md text-white text-[8px] md:text-[9px] font-semibold px-1.5 py-0.5 rounded">
                                    {movie.quality}
                                  </span>
                                )}
                                {movie.year && (
                                  <span className="absolute bottom-1 left-1 bg-black/80 backdrop-blur-md text-white text-[8px] md:text-[9px] font-bold px-1.5 py-0.5 rounded">
                                    {movie.year}
                                  </span>
                                )}
                              </div>
                              <h4 className="text-white text-[11px] md:text-xs lg:text-sm font-bold truncate mt-1.5 group-hover/rec:text-white transition-colors">
                                {movie.name}
                              </h4>
                              <p className="text-zinc-500 text-[9px] md:text-[10px] truncate">
                                {movie.origin_name || movie.time || "Phim"}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center py-6 text-zinc-500">
                        <LoadingLogo className="w-8 h-8 mb-2" />
                        <span className="text-xs">Đang tìm các phim phù hợp...</span>
                      </div>
                    )}
                  </div>

                  {/* Footer */}
                  <div className="flex items-center justify-between text-[11px] md:text-xs text-zinc-400 border-t border-white/10 pt-2.5">
                    <span>Chọn phim bất kỳ để xem chi tiết & phát</span>
                    <button
                      onClick={() => {
                        saveToFirebase();
                        navigate("/");
                      }}
                      className="hover:text-white transition-colors font-medium"
                    >
                      Về Trang Chủ →
                    </button>
                  </div>
                </div>
              )}

              {/* LỚP PHỦ MỜ KHI HIỆN CONTROLS VÀ VÙNG NHẬN SỰ KIỆN CLICK (TỐI ƯU CẢ PC VÀ MOBILE) */}
              <div 
                className={`absolute inset-0 bg-black/40 transition-opacity duration-300 z-10 flex items-center justify-center ${!isPlaying || showControls ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
                onClick={handlePlayerTap}
                onDoubleClick={(e) => {
                  const isDesktop = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
                  if (isDesktop) {
                    toggleFullscreen();
                  } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = e.clientX - rect.left;
                    if (x < rect.width / 3) {
                      handleSkip(-10); // Lùi 10s bên trái
                    } else if (x > (rect.width * 2) / 3) {
                      handleSkip(10);  // Tiến 10s bên phải
                    } else {
                      toggleFullscreen(); // Phóng to ở giữa
                    }
                  }
                }}
              >
                {/* CỤM NÚT TRUNG TÂM */}
                {!isAutoNexting && (
                  <div className={`-mt-6 flex items-center justify-center gap-6 transition-transform duration-300 md:mt-0 md:gap-12 ${!isPlaying || showControls ? 'scale-100' : 'scale-95'}`}>
                    {/* Lùi 10s: icon trắng to, nền tròn mờ chỉ hiện khi rê / chạm */}
                    <button
                      onClick={(e) => { e.stopPropagation(); handleSkip(-10); handleUserActivity(); }}
                      className="flex size-12 items-center justify-center rounded-full text-[30px] text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.6)] transition-colors hover:bg-white/15 active:bg-white/25 md:size-16 md:text-[38px]"
                      aria-label="Lùi 10 giây"
                    >
                      <Back10Icon />
                    </button>

                    {/* Play / Pause: tròn kính mờ, icon tô đặc. Nổi nhất khung mà không loá như đĩa trắng đặc */}
                    <button
                      className="flex size-16 items-center justify-center rounded-full bg-black/45 text-[30px] text-white ring-1 ring-white/25 backdrop-blur-md transition-[transform,background-color] hover:scale-105 hover:bg-black/60 active:scale-95 md:size-20 md:text-[38px]"
                      onClick={(e) => { e.stopPropagation(); togglePlay(); handleUserActivity(); }}
                      aria-label={isPlaying ? "Tạm dừng" : "Phát"}
                    >
                      {isPlaying ? <PauseIcon /> : <PlayIcon className="translate-x-[2px]" />}
                    </button>

                    {/* Tiến 10s */}
                    <button
                      onClick={(e) => { e.stopPropagation(); handleSkip(10); handleUserActivity(); }}
                      className="flex size-12 items-center justify-center rounded-full text-[30px] text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.6)] transition-colors hover:bg-white/15 active:bg-white/25 md:size-16 md:text-[38px]"
                      aria-label="Tới 10 giây"
                    >
                      <Fwd10Icon />
                    </button>
                  </div>
                )}

              </div>

              {/* PANEL CHỌN TẬP */}
              <div data-player-menu className={`absolute top-0 right-0 bottom-0 z-40 flex w-[80%] flex-col border-l border-white/10 bg-raised/95 transition-transform duration-300 ease-in-out supports-[backdrop-filter]:bg-raised/85 supports-[backdrop-filter]:backdrop-blur-xl sm:w-[340px] ${showEpisodes ? 'translate-x-0' : 'translate-x-full'}`}>
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
                  <h3 className="text-base font-semibold text-white">Danh sách tập</h3>
                  <button onClick={() => setShowEpisodes(false)} className="flex size-9 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white" aria-label="Đóng danh sách tập">
                    <span className="material-symbols-outlined text-[22px]">close</span>
                  </button>
                </div>
                
                {/* SEASON SELECTOR IN PLAYER */}
                {relatedSeasons.length > 1 && (
                  <div className="p-4 border-b border-white/10">
                    <span className="text-xs font-bold text-zinc-500 uppercase tracking-widest mb-3 block">Các phần & Movie</span>
                    <div className="flex flex-wrap gap-2">
                      {relatedSeasons.map(season => {
                        const isActive = season.id === currentSlug;
                        return (
                          <button 
                            key={season.id}
                            onClick={() => changeSeason(season.id)}
                            disabled={isLoadingSeason}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${isActive ? 'bg-brand border-brand text-white' : 'bg-white/5 border-white/10 text-zinc-400 hover:bg-white/10 hover:text-white'} ${isLoadingSeason ? 'opacity-50' : 'opacity-100'}`}
                          >
                            {season.label || `Phần ${season.seasonNumber}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                
                <div className="flex-1 overflow-y-auto p-3 md:p-4 space-y-2 md:space-y-3 [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:bg-white/20 [&::-webkit-scrollbar-thumb]:rounded-full hover:[&::-webkit-scrollbar-thumb]:bg-white/40 relative">
                  {isLoadingSeason && (
                    <div className="absolute inset-0 bg-black/50 z-10 flex items-center justify-center backdrop-blur-sm">
                      <LoadingLogo className="w-12 h-12" />
                    </div>
                  )}
                  {currentEpisodes.map((ep, idx) => (
                    <button
                      key={`${ep.slug || ep.name}-${idx}`}
                      onClick={() => handleSwitchEpisode(ep)}
                      aria-current={ep.name === currentEpName ? "true" : undefined}
                      className={`flex h-11 w-full items-center justify-between rounded-xl px-4 text-sm transition-colors ${
                        ep.name === currentEpName
                          ? "bg-brand/15 font-medium text-white ring-1 ring-brand/50"
                          : "bg-white/[0.04] text-white/70 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <span>{renderEpisodeName(ep.name)}</span>
                      {ep.name === currentEpName && <span className="material-symbols-outlined text-[20px] text-brand" style={{ fontVariationSettings: "'FILL' 1" }}>equalizer</span>}
                    </button>
                  ))}
                </div>
              </div>

              {/* BOTTOM BAR */}
              {/* LỖI MOBILE CŨ: khung này có pt-24 trong suốt nhưng vẫn "bắt" chạm, trên màn hình điện thoại (khung video cao ~210px)
                  nó phủ lên cả nút Play / Tua ở giữa -> bấm không ăn, video không phát được.
                  Giờ chính khung luôn pointer-events-none, chỉ các hàng điều khiển bên trong mới nhận chạm. */}
              <div className={`absolute bottom-0 left-0 right-0 pt-10 md:pt-24 pb-2 md:pb-4 px-3 md:px-6 bg-gradient-to-t from-black via-black/80 to-transparent z-30 transition-opacity duration-300 flex flex-col justify-end pointer-events-none ${showControls || !isPlaying ? 'opacity-100 [&>*]:pointer-events-auto' : 'opacity-0'}`}>
                
                {/* ĐÃ BỎ NÚT SKIP QUẢNG CÁO DO CÓ AUTO-SKIP */}

                <div 
                  ref={progressBarRef}
                  className="group/progress relative mb-2 flex h-1 w-full cursor-pointer items-center rounded-full bg-white/25 transition-[height] duration-200 hover:h-1.5 md:mb-3"
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                >
                  <div className="absolute -inset-y-4 inset-x-0 bg-transparent z-10"></div>
                  {/* Vạch vàng: đoạn quảng cáo sẽ được tự bỏ qua */}
                  {duration > 0 && adBreaks.map((b, i) => (
                    <div
                      key={i}
                      className="pointer-events-none absolute inset-y-0 rounded-full bg-yellow-400/90"
                      style={{ left: `${(b.start / duration) * 100}%`, width: `max(3px, ${((b.end - b.start) / duration) * 100}%)` }}
                      title="Quảng cáo (tự bỏ qua)"
                    />
                  ))}
                  <div className="pointer-events-none relative h-full rounded-full bg-gradient-to-r from-brand to-accent-to" style={{ width: `${progressPercent}%` }}>
                    <div className={`absolute right-0 top-1/2 size-3.5 translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-transform md:scale-0 md:group-hover/progress:scale-100 ${isDragging ? 'md:scale-100' : ''}`}></div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-0.5 md:gap-1">
                    <button onClick={(e) => { e.stopPropagation(); togglePlay(); }} className={CTRL} aria-label={isPlaying ? "Tạm dừng" : "Phát"} title={isPlaying ? "Tạm dừng (K)" : "Phát (K)"}>
                      {isPlaying ? <PauseIcon className="text-[22px]" /> : <PlayIcon className="text-[22px]" />}
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); handleSkip(-10); }} className={`${CTRL} hidden sm:flex`} aria-label="Lùi 10 giây" title="Lùi 10 giây (J)">
                      <Back10Icon className="text-[24px]" />
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); handleSkip(10); }} className={`${CTRL} hidden sm:flex`} aria-label="Tới 10 giây" title="Tới 10 giây (L)">
                      <Fwd10Icon className="text-[24px]" />
                    </button>

                    <div className="group/volume hidden items-center md:flex">
                      <button onClick={(e) => { e.stopPropagation(); toggleMute(); }} className={CTRL} aria-label={isMuted ? "Bật tiếng" : "Tắt tiếng"} title="Âm lượng (M)">
                        <VolumeIcon className="text-[24px]" muted={isMuted || volume === 0} level={volume} />
                      </button>
                      <input
                        type="range" min="0" max="1" step="0.05"
                        value={isMuted ? 0 : volume}
                        onClick={(e) => e.stopPropagation()}
                        onChange={handleVolumeChange}
                        aria-label="Âm lượng"
                        className="h-1 w-0 cursor-pointer appearance-none overflow-hidden rounded-full bg-white/30 accent-white transition-all duration-300 group-hover/volume:mr-2 group-hover/volume:w-20"
                      />
                    </div>

                    <span className="ml-1.5 whitespace-nowrap text-xs tabular-nums text-white/80 md:ml-2 md:text-sm">
                      {formatTime(displayTime)} <span className="text-white/40">/ {formatTime(duration)}</span>
                    </span>
                  </div>

                  <div className="relative flex shrink-0 items-center gap-0.5 md:gap-1">
                    {/* Luôn hiện (kể cả máy chủ chỉ có 1 bản) để người xem biết đang xem bản nào */}
                    {versionsOfCurrent.length > 0 && (
                      <div className="relative" data-player-menu>
                        <button onClick={(e) => { e.stopPropagation(); setShowLangMenu(!showLangMenu); setShowSettings(false); setShowEpisodes(false); }} className={`${CTRL} ${showLangMenu ? 'bg-white/15 text-white' : ''}`} aria-label="Phiên bản" title="Phiên bản (Vietsub / Lồng tiếng / Thuyết minh)">
                          <SubtitlesIcon className="text-[24px]" />
                        </button>
                        {showLangMenu && (
                          <div className={MENU}>
                            <span className="px-3 pb-1.5 pt-1 text-xs text-white/50">Phiên bản</span>
                            {versionsOfCurrent.map(({ sv, idx }) => (
                              <button
                                key={idx}
                                onClick={(e) => { e.stopPropagation(); handleSwitchLanguage(idx); }}
                                className={`flex h-10 items-center justify-between rounded-lg px-3 text-left text-sm transition-colors ${activeServerIdx === idx ? 'bg-white/10 font-medium text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'}`}
                              >
                                {sv.version || sv.server_name}
                                {activeServerIdx === idx && <span className="material-symbols-outlined text-[18px]">check</span>}
                              </button>
                            ))}
                            {versionsOfCurrent.length === 1 && (
                              <span className="px-3 pb-1 pt-1.5 text-xs leading-snug text-white/45">Phim này chỉ có 1 phiên bản trên {sourceLabel(currentSource).toLowerCase()}.</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <button data-player-menu onClick={(e) => { e.stopPropagation(); setShowEpisodes(!showEpisodes); setShowSettings(false); setShowLangMenu(false); }} className={`${CTRL} ${showEpisodes ? 'bg-white/15 text-white' : ''}`} aria-label="Danh sách tập" title="Danh sách tập">
                      <EpisodesIcon className="text-[24px]" />
                    </button>

                    <div className="relative" data-player-menu>
                      <button onClick={(e) => { e.stopPropagation(); setShowSettings(!showSettings); setShowEpisodes(false); setShowLangMenu(false); }} className={`${CTRL} ${showSettings ? 'bg-white/15 text-white' : ''}`} aria-label="Tốc độ và ánh sáng nền" title="Tốc độ và ánh sáng nền">
                        {playbackRate !== 1
                          ? <span className="text-sm font-semibold tabular-nums">{playbackRate}x</span>
                          : <SpeedIcon className="text-[24px]" />}
                      </button>
                      {showSettings && (
                        <div className={MENU}>
                          <span className="px-3 pb-1.5 pt-1 text-xs text-white/50">Tốc độ</span>
                          {SPEED_OPTIONS.map((rate) => (
                            <button
                              key={rate}
                              onClick={(e) => { e.stopPropagation(); changeSpeed(rate); }}
                              className={`flex h-10 items-center justify-between rounded-lg px-3 text-left text-sm transition-colors ${playbackRate === rate ? 'bg-white/10 font-medium text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'}`}
                            >
                              {rate === 1 ? 'Bình thường' : `${rate}x`}
                              {playbackRate === rate && <span className="material-symbols-outlined text-[18px]">check</span>}
                            </button>
                          ))}
                          <div className="mx-2 my-1 h-px bg-white/10" />
                          <button
                            onClick={(e) => { e.stopPropagation(); toggleAmbient(); }}
                            role="switch"
                            aria-checked={ambientOn}
                            className="flex h-10 items-center justify-between rounded-lg px-3 text-left text-sm text-white/75 transition-colors hover:bg-white/10 hover:text-white"
                            title="Quầng sáng quanh khung phim đổi màu theo cảnh (không áp dụng khi toàn màn hình)"
                          >
                            Ánh sáng nền
                            <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${ambientOn ? 'bg-brand' : 'bg-white/20'}`}>
                              <span className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white transition-transform ${ambientOn ? 'translate-x-4' : 'translate-x-0'}`} />
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    {pipSupported && (
                      <button
                        onClick={(e) => { e.stopPropagation(); togglePip(); }}
                        className={`${CTRL} hidden sm:flex ${isPip ? 'bg-white/15 text-white' : ''}`}
                        aria-label={isPip ? "Thoát hình trong hình" : "Hình trong hình"}
                        title="Hình trong hình (I): phim nổi trong cửa sổ nhỏ khi làm việc khác"
                      >
                        <span className="material-symbols-outlined text-[24px]">{isPip ? "picture_in_picture_off" : "picture_in_picture_alt"}</span>
                      </button>
                    )}

                    <button onClick={(e) => { e.stopPropagation(); toggleFullscreen(); }} className={CTRL} aria-label={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"} title="Toàn màn hình (F)">
                      {isFullscreen ? <ExitFullscreenIcon className="text-[24px]" /> : <FullscreenIcon className="text-[24px]" />}
                    </button>
                  </div>
                </div>
              </div>

              {/* THÔNG BÁO TỰ ĐỘNG BỎ QUA QUẢNG CÁO (không có nút xem lại: quảng cáo cờ bạc) */}
              {adNotice && (
                <div className="absolute top-4 md:top-6 left-1/2 -translate-x-1/2 z-50 bg-black/90 backdrop-blur-2xl border border-white/60 text-white px-4 py-2 rounded-full flex items-center gap-2 text-xs md:text-sm font-semibold animate-in fade-in slide-in-from-top-4 duration-300 pointer-events-none">
                  <span className="material-symbols-outlined text-[18px] md:text-[20px] text-white animate-pulse">bolt</span>
                  <span>{adNotice.msg}</span>
                </div>
              )}

              {/* CHỮ NỔI KHI DÙNG PHÍM TẮT (âm lượng, tốc độ) */}
              {osd && (
                <div className="pointer-events-none absolute left-1/2 top-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-2xl bg-black/70 px-5 py-3 text-base font-semibold text-white">
                  <span className="material-symbols-outlined text-[24px]">{osd.icon}</span>
                  <span className="tabular-nums">{osd.text}</span>
                </div>
              )}

              {/* ĐANG XEM Ở CỬA SỔ NHỎ (PiP) */}
              {isPip && (
                <button
                  onClick={(e) => { e.stopPropagation(); togglePip(); }}
                  className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/85 text-white/80 transition-colors hover:text-white"
                >
                  <span className="material-symbols-outlined text-[48px]">picture_in_picture_alt</span>
                  <span className="text-sm">Đang phát ở cửa sổ nhỏ. Bấm để đưa phim về đây</span>
                </button>
              )}

              {/* NÚT TẬP TIẾP THEO (ĐƯA RA NGOÀI ĐỂ KHÔNG BỊ BOTTOM BAR CHE MẤT, CHỈ HIỆN Ở 5 PHÚT CUỐI) */}
              {!isAutoNexting && nextEpisode && duration > 0 && (duration - currentTime <= 300) && (
                <button 
                  onClick={(e) => { e.stopPropagation(); handleSwitchEpisode(nextEpisode); }} 
                  className={`absolute bottom-20 right-3 z-40 flex h-10 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-semibold text-black transition-[opacity,transform] hover:scale-105 md:bottom-24 md:right-6 ${showControls || !isPlaying ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
                >
                  <NextIcon className="text-[18px]" />
                  Tập tiếp theo
                </button>
              )}

              {/* NÚT BỎ QUA MỞ ĐẦU (+85s): tập dài hơn 10 phút, 5 phút đầu, hiện ~12 giây. Tắt được trong Cài đặt */}
              {showSkipIntro && !isAutoNexting && !showRecommendations && (
                <button
                  onClick={(e) => { e.stopPropagation(); dismissSkipIntro(); handleSkip(85); handleUserActivity(); }}
                  className="absolute bottom-20 right-3 z-40 flex h-10 items-center gap-1.5 rounded-full border border-white/25 bg-black/70 px-4 text-sm font-semibold text-white backdrop-blur-md transition-[background-color,transform] hover:scale-105 hover:bg-black/85 md:bottom-24 md:right-6"
                  title="Tua tới 85 giây"
                >
                  Bỏ qua mở đầu
                  <span className="material-symbols-outlined text-[18px]">fast_forward</span>
                </button>
              )}
            </>
          )}
        </div>

      </div>

        {/* --- THANH "CONTROL CENTER" --- */}
        {/* ĐANG PHÁT: chọn MÁY CHỦ (nơi lấy phim) và TRÌNH PHÁT (cách phát) — phiên bản Vietsub / Lồng tiếng
            chọn ở nút phụ đề trong trình phát.
            - Trình phát chính: trình phát của web (m3u8): tự bỏ quảng cáo, nhớ chỗ đang xem, ánh sáng nền, phím tắt
            - Trình phát phụ: trình phát nhúng của máy chủ (embed): dùng khi trình phát chính không chạy
            Máy chủ 2, 3 chỉ có trình phát phụ. */}
        <div id="player-control-center" className="relative z-10 mt-4 rounded-2xl border border-line bg-card/80 p-4 md:mt-6">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-cat-2/15 text-cat-2" aria-hidden="true">
              <span className="material-symbols-outlined text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>dns</span>
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-white">
                Đang phát: {sourceLabel(currentSource)}
                <span className="font-normal text-white/55">
                  {" · "}{serverList[activeServerIdx]?.version || serverList[activeServerIdx]?.server_name || "Vietsub"}
                  {" · "}{useIframe ? "Trình phát phụ" : "Trình phát chính"}
                </span>
              </p>
              <p className={`mt-0.5 text-xs ${failoverNote ? "text-amber-300/90" : "text-white/55"}`}>
                {failoverNote || (useIframe
                  ? "Trình phát nhúng của máy chủ: không tự bỏ quảng cáo, không nhớ chỗ đang xem."
                  : "Tự bỏ qua quảng cáo và nhớ chỗ đang xem. Phim giật hoặc không chạy thì đổi máy chủ hoặc trình phát.")}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2.5">
            {availableSources.length > 1 && (
              <>
                <span className="text-xs text-white/50">Máy chủ</span>
                <div className="scrollbar-clean flex max-w-full gap-1 justify-self-start overflow-x-auto rounded-xl bg-white/[0.04] p-1" role="tablist" aria-label="Máy chủ">
                  {availableSources.map((src) => (
                    <button
                      key={src.id}
                      role="tab"
                      aria-selected={currentSource === src.id}
                      onClick={() => { if (src.id !== currentSource) leaveMainPlayer(); switchSource(src.id); }}
                      className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-sm transition-colors ${currentSource === src.id ? "bg-white/10 font-medium text-white" : "text-white/65 hover:text-white"}`}
                    >
                      {src.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Trình phát phụ không có nút phiên bản / danh sách tập trong khung phim -> chọn ở đây */}
            {useIframe && versionsOfCurrent.length > 1 && (
              <>
                <span className="text-xs text-white/50">Phiên bản</span>
                <div className="scrollbar-clean flex max-w-full gap-1 justify-self-start overflow-x-auto rounded-xl bg-white/[0.04] p-1" role="tablist" aria-label="Phiên bản">
                  {versionsOfCurrent.map(({ sv, idx }) => (
                    <button
                      key={idx}
                      role="tab"
                      aria-selected={activeServerIdx === idx}
                      onClick={() => handleSwitchLanguage(idx)}
                      className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-sm transition-colors ${activeServerIdx === idx ? "bg-white/10 font-medium text-white" : "text-white/65 hover:text-white"}`}
                    >
                      {sv.version || sv.server_name}
                    </button>
                  ))}
                </div>
              </>
            )}

            {useIframe && currentEpisodes.length > 1 && (
              <>
                <span className="self-start pt-2.5 text-xs text-white/50">Tập</span>
                <div className="scrollbar-clean flex max-h-32 max-w-full flex-wrap gap-1 overflow-y-auto rounded-xl bg-white/[0.04] p-1">
                  {currentEpisodes.map((ep) => (
                    <button
                      key={ep.slug || ep.name}
                      onClick={() => handleSwitchEpisode(ep)}
                      aria-current={ep.name === currentEpName ? "true" : undefined}
                      className={`h-9 min-w-[3.25rem] shrink-0 whitespace-nowrap rounded-lg px-3 text-sm tabular-nums transition-colors ${ep.name === currentEpName ? "bg-brand font-medium text-white" : "text-white/70 hover:bg-white/10 hover:text-white"}`}
                    >
                      {String(ep.name).replace(/tập/gi, "").replace(/:/g, "").trim() || ep.name}
                    </button>
                  ))}
                </div>
              </>
            )}

            <span className="text-xs text-white/50">Trình phát</span>
            <div className="flex gap-1 justify-self-start rounded-xl bg-white/[0.04] p-1" role="tablist" aria-label="Trình phát">
              {[
                { id: "main", label: "Chính", active: !useIframe, available: !!currentVideo },
                { id: "embed", label: "Phụ", active: useIframe, available: !!currentEmbed },
              ].map((mode) => (
                <button
                  key={mode.id}
                  role="tab"
                  aria-selected={mode.active}
                  disabled={!mode.available}
                  title={mode.available ? undefined : "Máy chủ này không có trình phát này"}
                  onClick={() => {
                    if (mode.active || !mode.available) return;
                    leaveMainPlayer();
                    setFailoverNote("");
                    setUseIframe(mode.id === "embed");
                  }}
                  className={`h-9 shrink-0 whitespace-nowrap rounded-lg px-3.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${mode.active ? "bg-white/10 font-medium text-white" : "text-white/65 enabled:hover:text-white"}`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* --- BÌNH LUẬN NATIVE --- */}
        <div className="relative z-10 mt-4 md:mt-8">
          <CommentSection movieId={currentSlug} movieName={currentMovieName} />
        </div>

      </div>
    </main>
  );
}
