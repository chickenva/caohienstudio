/**
 * imageUtils.js
 * Tiện ích xử lý và chuẩn hóa URL ảnh Google Drive/CDN cho frontend.
 * Hỗ trợ nâng chất lượng ảnh (upgrade size), tải lười (lazy load),
 * phát hiện màu chủ đạo và sinh palette cho thumbnail gallery.
 *
 * Mobile: drive.google.com/thumbnail bị chặn trên trình duyệt in-app
 * (Facebook WebView, Zalo, v.v.). Trên mobile sẽ dùng backend proxy thay thế.
 */
import { API_URL } from "../config/api";

/**
 * Phát hiện thiết bị di động để chuyển sang dùng proxy backend
 * (drive.google.com/thumbnail thường bị chặn trên mobile / in-app browser).
 */
const isMobile = () => {
  if (typeof navigator === "undefined") return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|mobile|CriOS/i.test(
    navigator.userAgent,
  );
};

export const FALLBACK_GALLERY_IMAGE =
  "https://images.unsplash.com/photo-1519741497674-611481863552?q=80&w=1600&auto=format&fit=crop";

const GOOGLE_SIZE_BY_VARIANT = {
  thumb: "s480",
  grid: "s1200",
  cover: "s1800",
  preview: "s2560",
};

const dimensionCache = new Map();

// Nhận diện link CDN googleusercontent để nâng chất lượng ảnh.
const isGoogleUserContentUrl = (url = "") =>
  /googleusercontent\.com/i.test(url);

// Nhận diện link Google Drive bất kỳ (link share/view, open, uc, thumbnail, cdn)
const isGoogleDriveUrl = (url = "") =>
  /drive\.google\.com/i.test(url) || /googleusercontent\.com\/d\//i.test(url);

const isDriveThumbnailUrl = (url = "") =>
  /drive\.google\.com\/thumbnail/i.test(url) || isGoogleDriveUrl(url);

/**
 * Phân biệt ảnh đã upload lên server (Cloudinary, local server, v.v.)
 * với link Google Drive/Photos.
 * Ưu tiên ảnh server khi cả hai đều tồn tại.
 * @param {string} url
 * @returns {boolean}
 */
export const isServerUploadUrl = (url = "") => {
  if (!url) return false;
  const u = url.trim();
  // Nếu là link Google Drive / Photos / googleusercontent → không phải server upload
  if (isGoogleDriveUrl(u) || isGoogleUserContentUrl(u)) return false;
  if (/photos\.google\.com/i.test(u)) return false;
  // Các domain còn lại (Cloudinary, server tự host, Unsplash fallback...) là server upload
  return true;
};

/**
 * Trích folderId từ link folder Google Drive.
 * Hỗ trợ dạng: drive.google.com/drive/folders/FOLDER_ID
 * @param {string} url
 * @returns {string|null}
 */
export const extractGoogleDriveFolderId = (url = "") => {
  if (!url) return null;
  const match = String(url).trim().match(/\/drive\/folders\/([a-zA-Z0-9_-]+)/i);
  return match ? match[1] : null;
};

// Trích xuất File ID từ link Google Drive bất kỳ (file/d/ID, open?id=ID, uc?id=ID, thumbnail?id=ID, v.v.)
export const extractGoogleDriveFileId = (input = "") => {
  if (!input || typeof input !== "string") return null;
  const str = input.trim();

  // Bỏ qua nếu là link folder Google Drive (/drive/folders/...)
  if (/\/drive\/folders\//i.test(str)) return null;

  // Pattern 1: /file/d/FILE_ID
  const matchFileD = str.match(/\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (matchFileD && matchFileD[1]) return matchFileD[1];

  // Pattern 2: ?id=FILE_ID hoặc &id=FILE_ID (open?id=, uc?id=, thumbnail?id=)
  const matchIdParam = str.match(/[?&]id=([a-zA-Z0-9_-]+)/i);
  if (matchIdParam && matchIdParam[1]) return matchIdParam[1];

  // Pattern 3: googleusercontent.com/d/FILE_ID
  const matchUserContentD = str.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/i);
  if (matchUserContentD && matchUserContentD[1]) return matchUserContentD[1];

  return null;
};

/**
 * Tạo URL proxy backend cho ảnh Google Drive.
 * Dùng khi trình duyệt di động bị chặn bởi drive.google.com.
 * @param {string} fileId - Google Drive file ID
 * @param {string} size   - Kích thước (ví dụ: "w1200")
 * @returns {string}
 */
export const buildProxyUrl = (fileId, size = "w1200") => {
  if (!fileId) return "";
  return `${API_URL}/upload/drive-proxy/${encodeURIComponent(fileId)}?sz=${size}`;
};

// Đổi size dạng s1800 sang w1800 theo format thumbnail Drive.
const getDriveThumbnailSize = (size = "s1800") =>
  size.startsWith("s") ? `w${size.slice(1)}` : size;

// Nâng kích thước ảnh và chuyển đổi mọi định dạng link Google Drive về URL CDN trực tiếp tốc độ cao.
export const upgradeGoogleImageUrl = (url, size = "s1800") => {
  if (!url) return "";

  const trimmedUrl = String(url).trim();

  // 1. Nếu là link CDN googleusercontent (lh3.googleusercontent.com/...)
  if (isGoogleUserContentUrl(trimmedUrl)) {
    if (/=([swh]\d+[^/?#]*)$/i.test(trimmedUrl)) {
      return trimmedUrl.replace(/=([swh]\d+[^/?#]*)$/i, `=${size}`);
    }
    return trimmedUrl;
  }

  // 2. Nếu là bất kỳ định dạng link Google Drive nào
  if (isGoogleDriveUrl(trimmedUrl)) {
    const fileId = extractGoogleDriveFileId(trimmedUrl);
    if (fileId) {
      // Sử dụng Google CDN Edge trực tiếp: tải cực nhanh, không phụ thuộc session, hỗ trợ hoàn hảo trên mobile
      return `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=${size}`;
    }
  }

  return trimmedUrl;
};


// Chọn URL ảnh phù hợp nhất theo ngữ cảnh thumb/grid/cover/preview.
export const getGalleryImageUrl = (
  item,
  variant = "grid",
  fallback = FALLBACK_GALLERY_IMAGE,
) => {
  const candidatesByVariant = {
    thumb: [
      item?.coverThumbUrl,
      item?.thumbUrl,
      item?.coverGridUrl,
      item?.gridUrl,
      item?.coverImage,
      item?.thumbnailLink,
    ],
    grid: [
      item?.coverGridUrl,
      item?.gridUrl,
      item?.coverImage,
      item?.imageUrl,
      item?.coverUrl,
      item?.thumbnailLink,
    ],
    cover: [
      item?.coverPreviewUrl,
      item?.coverImage,
      item?.coverUrl,
      item?.imageUrl,
      item?.coverGridUrl,
      item?.gridUrl,
      item?.thumbnailLink,
    ],
    preview: [
      item?.coverPreviewUrl,
      item?.previewUrl,
      item?.coverImage,
      item?.coverUrl,
      item?.imageUrl,
      item?.gridUrl,
      item?.thumbnailLink,
    ],
  };

  const candidate = (candidatesByVariant[variant] || candidatesByVariant.grid)
    .find(Boolean);
  const targetSize = GOOGLE_SIZE_BY_VARIANT[variant] || GOOGLE_SIZE_BY_VARIANT.grid;

  return upgradeGoogleImageUrl(candidate || fallback, targetSize);
};

// Tạo srcSet responsive cho ảnh Google/Drive.
export const getGalleryImageSrcSet = (url) => {
  if (!isGoogleUserContentUrl(url) && !isDriveThumbnailUrl(url)) {
    return undefined;
  }

  return [
    `${upgradeGoogleImageUrl(url, "s800")} 800w`,
    `${upgradeGoogleImageUrl(url, "s1200")} 1200w`,
    `${upgradeGoogleImageUrl(url, "s1800")} 1800w`,
    `${upgradeGoogleImageUrl(url, "s2560")} 2560w`,
  ].join(", ");
};

const getBackendBaseUrl = () => {
  return (API_URL || "http://localhost:5000/api").replace(/\/api\/?$/, "");
};

const PUBLIC_SITE_ORIGIN = "https://caohienstudio.vn";

/**
 * Tạo đường dẫn chia sẻ album theo đúng tên miền website (https://caohienstudio.vn/album/:id)
 * đi qua Render Rewrite -> backend /album/:id để trả thẻ Open Graph động (ảnh nổi bật & tiêu đề album).
 * Đính kèm ?v=<updatedAt> để Facebook/Zalo tự lấy lại ảnh mới ngay khi admin đổi ảnh bìa.
 */
export const buildGalleryShareUrl = (galleryOrId) => {
  const id = typeof galleryOrId === "string" ? galleryOrId : galleryOrId?._id;
  if (!id) return "";
  const configuredBase = String(import.meta.env.VITE_SHARE_BASE_URL || "").trim().replace(/\/+$/, "");
  const isLocalBrowser =
    typeof window !== "undefined" &&
    /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
  const browserOrigin =
    typeof window !== "undefined" && !isLocalBrowser ? window.location.origin : "";
  const baseUrl = configuredBase || browserOrigin || PUBLIC_SITE_ORIGIN;
  const updatedAt =
    typeof galleryOrId === "object" && galleryOrId?.updatedAt
      ? new Date(galleryOrId.updatedAt).getTime()
      : null;
  const versionQuery = Number.isFinite(updatedAt) && updatedAt > 0 ? `?v=${updatedAt}` : "";
  return `${baseUrl}/album/${encodeURIComponent(id)}${versionQuery}`;
};

/**
 * Chuẩn hóa và tối ưu URL hình ảnh (Local upload, Server, Google Drive)
 */
export const formatImageUrl = (url, size = "s2560") => {
  if (!url) return "";
  const trimmed = String(url).trim();

  // 1. Google Drive URLs
  if (isGoogleDriveUrl(trimmed) || isGoogleUserContentUrl(trimmed)) {
    return upgradeGoogleImageUrl(trimmed, size);
  }

  // 2. Relative URLs (/public/uploads/...)
  if (trimmed.startsWith("/")) {
    return `${getBackendBaseUrl()}${trimmed}`;
  }

  // 3. Localhost URLs when accessed from non-localhost (e.g. mobile/domain)
  if (trimmed.includes("localhost:5000") || trimmed.includes("127.0.0.1:5000")) {
    const backendBase = getBackendBaseUrl();
    return trimmed.replace(/^http:\/\/(localhost|127\.0\.0\.1):5000/, backendBase);
  }

  return trimmed;
};

// Fallback ảnh nếu ảnh chính lỗi, sử dụng smart proxy & fallback an toàn.
// Khi ảnh Drive lỗi (403/CORS trên mobile), thử qua proxy backend trước khi dùng ảnh fallback.
export const getImageErrorHandler = (fallback = FALLBACK_GALLERY_IMAGE) => (event) => {
  const image = event.currentTarget;
  const currentSrc = image.src || "";

  image.referrerPolicy = "no-referrer";

  if (image.dataset.fallbackApplied === "true") return;

  const fileId = extractGoogleDriveFileId(currentSrc) || extractGoogleDriveFileId(image.dataset.originalUrl);
  if (fileId && !image.dataset.proxyAttempted) {
    image.dataset.proxyAttempted = "true";
    // Xóa srcset để proxy không bị ghi đè bởi srcset vẫn trỏ link Drive cũ
    image.removeAttribute("srcset");
    image.src = buildProxyUrl(fileId, "w1800");
    return;
  }

  image.dataset.fallbackApplied = "true";
  image.src = fallback;
  image.removeAttribute("srcset");
};

// Tải trước một ảnh và lưu kích thước để layout masonry ổn định.
const preloadSingleImage = (url, timeoutMs) => {
  if (!url || typeof window === "undefined") return Promise.resolve();

  return new Promise((resolve) => {
    const image = new window.Image();
    image.referrerPolicy = "no-referrer";
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const timer = window.setTimeout(finish, timeoutMs);

    image.decoding = "async";
    image.fetchPriority = "high";
    image.onload = () => {
      window.clearTimeout(timer);

      dimensionCache.set(url, {
        width: image.naturalWidth || 1,
        height: image.naturalHeight || 1,
      });

      if (image.decode) {
        image.decode().catch(() => {}).finally(finish);
        return;
      }

      finish();
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      finish();
    };
    image.src = url;
  });
};

// Tải trước một nhóm ảnh, giới hạn số lượng để không nghẽn trình duyệt.
export const preloadImages = async (urls, options = {}) => {
  const { limit = 8, timeoutMs = 2800 } = options;
  const uniqueUrls = [...new Set((urls || []).filter(Boolean))].slice(0, limit);

  await Promise.all(uniqueUrls.map((url) => preloadSingleImage(url, timeoutMs)));
};

// Lấy kích thước ảnh có cache để render gallery đúng tỷ lệ.
export const getImageDimensions = (url, timeoutMs = 4200) => {
  if (!url || typeof window === "undefined") {
    return Promise.resolve({ width: 1, height: 1 });
  }

  const cached = dimensionCache.get(url);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const image = new window.Image();
    let settled = false;

    const finish = (dimensions) => {
      if (settled) return;
      settled = true;
      const normalized = dimensions || { width: 1, height: 1 };
      dimensionCache.set(url, normalized);
      resolve(normalized);
    };

    const timer = window.setTimeout(() => finish({ width: 1, height: 1 }), timeoutMs);

    image.onload = () => {
      window.clearTimeout(timer);
      finish({
        width: image.naturalWidth || 1,
        height: image.naturalHeight || 1,
      });
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      finish({ width: 1, height: 1 });
    };
    image.src = url;
  });
};
