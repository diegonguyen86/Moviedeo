// =====================================================================
// NGUỒN APP CHO SIDESTORE / ALTSTORE (định dạng "AltSource")
// Người dùng iPhone thêm 1 lần link này vào SideStore:
//   https://phimhayquatroi.vercel.app/api/altsource
// -> SideStore hiện app, tự báo khi có bản mới, tự gia hạn 7 ngày.
// Bản mới lấy từ GitHub release có tag "ios-vX.Y.Z" (kèm tệp .ipa) — giống /api/releases.
// =====================================================================
const GITHUB_REPO = "diegonguyen86/Moviedeo";
const SITE = "https://phimhayquatroi.vercel.app";
const BUNDLE_ID = "com.duykhojj.moviedeo";

const GH_HEADERS = { Accept: "application/vnd.github.v3+json", "User-Agent": "Moviedeo-App" };

const parseVersion = (tag) => tag.replace(/^ios-v/, "").split(".").map((n) => parseInt(n, 10) || 0);
const compareDesc = (a, b) => {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return 0;
};

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  // Giữ 5 phút trên CDN để không vượt giới hạn gọi GitHub
  res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate");

  const versions = [];
  try {
    const tagsRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/tags?per_page=100`, { headers: GH_HEADERS });
    if (!tagsRes.ok) throw new Error(`GitHub ${tagsRes.status}`);
    const tags = (await tagsRes.json())
      .map((t) => t.name || "")
      .filter((n) => n.startsWith("ios-v"))
      .sort(compareDesc)
      .slice(0, 3); // vài bản gần nhất, MỚI NHẤT ĐỨNG ĐẦU (SideStore lấy bản đầu tiên)

    for (const tag of tags) {
      const r = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${tag}`, { headers: GH_HEADERS });
      if (!r.ok) continue;
      const rel = await r.json();
      if (rel.draft || rel.prerelease) continue;
      const ipa = (rel.assets || []).find((a) => a.name.endsWith(".ipa"));
      if (!ipa) continue;
      const version = tag.replace(/^ios-v/, "");
      versions.push({
        version,
        buildVersion: "1", // CFBundleVersion của bản build Codemagic
        date: rel.published_at || ipa.updated_at,
        localizedDescription: rel.body || `Phiên bản ${version}`,
        downloadURL: ipa.browser_download_url,
        size: ipa.size,
        minOSVersion: "15.1",
      });
    }
  } catch (e) {
    console.error("altsource:", e);
  }

  res.status(200).json({
    name: "Phim Hay Quá Trời",
    identifier: "com.duykhojj.moviedeo.source",
    subtitle: "App xem phim cho iPhone",
    description: "Nguồn cài app Phim Hay Quá Trời. Thêm một lần, SideStore sẽ tự báo khi có bản mới.",
    iconURL: `${SITE}/icon.png`,
    website: SITE,
    tintColor: "#E50914",
    apps: [
      {
        name: "Phim Hay Quá Trời",
        bundleIdentifier: BUNDLE_ID,
        developerName: "Phim Hay Quá Trời",
        subtitle: "Xem phim mượt, tải về xem offline",
        localizedDescription: "Xem phim, lưu chỗ đang xem đồng bộ với web và TV, tải phim về xem khi không có mạng.",
        iconURL: `${SITE}/icon.png`,
        tintColor: "#E50914",
        category: "entertainment",
        versions,
        // Phải khớp ĐÚNG với tệp .ipa, nếu không SideStore từ chối cài
        appPermissions: {
          entitlements: [],
          privacy: {
            NSMicrophoneUsageDescription: "Allow PhimHayQuTri to access your microphone",
          },
        },
      },
    ],
    news: [],
  });
}
