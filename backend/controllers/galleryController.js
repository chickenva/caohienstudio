/**
 * galleryController.js
 * Quản lý album ảnh công khai (PublicGallery) liên kết với Google Drive.
 * Hỗ trợ ảnh bìa động từ Drive, cache phía server và hiển thị nhiều kích thước ảnh.
 */
const mongoose           = require("mongoose");
const PublicGallery      = require("../models/PublicGallery");
const Category           = require("../models/Category");
const googleDriveService = require("../services/googleDriveService");
const { resolveFrontendUrl, PUBLIC_FRONTEND_URL } = require("../utils/frontendUrl");

// Header cache cho public endpoint — cache 60s, stale-while-revalidate 5 phút
const PUBLIC_CACHE_HEADER = "public, max-age=60, stale-while-revalidate=300";

const DEFAULT_STUDIO_TITLE = "Cao Hiển Studio | Chụp Ảnh Cưới & Phóng Sự Cưới Vĩnh Long";
const DEFAULT_STUDIO_DESC =
  "Studio chụp ảnh cưới, phóng sự cưới và quay phim chuyên nghiệp tại Vĩnh Long. Phục vụ khu vực Vĩnh Long, Bến Tre và các tỉnh lân cận.";

const CATEGORY_FALLBACK_LABELS = {
  WEDDING: "Ảnh cưới",
  PORTRAIT: "Chân dung",
  EVENT: "Sự kiện",
  GRADUATION: "Kỷ yếu",
};

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const isLocalHost = (host = "") => /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(host).trim());

const resolveFrontendBaseUrl = () =>
  resolveFrontendUrl(PUBLIC_FRONTEND_URL);

const resolveBackendBaseUrl = (req) => {
  if (process.env.BACKEND_URL) {
    return String(process.env.BACKEND_URL).trim().replace(/\/api\/?$/, "").replace(/\/+$/, "");
  }
  const forwardedHost = req?.get?.("x-forwarded-host") || req?.get?.("host") || "localhost:5000";
  const rawProto = (req?.get?.("x-forwarded-proto") || req?.protocol || "https").split(",")[0].trim();
  const proto = isLocalHost(forwardedHost) ? rawProto : "https";
  return `${proto}://${forwardedHost}`;
};

const resolveShareSelfUrl = (req, backendBase, frontendBase, fallbackPath) => {
  const originalUrl = req?.originalUrl || fallbackPath;
  const reqPath = req?.path || originalUrl.split("?")[0];
  const forwardedHost = req?.get?.("x-forwarded-host") || "";

  // Khi truy cập qua đường dẫn đẹp /album/:id (được Render Static Site rewrite từ caohienstudio.vn/album/*),
  // luôn đặt og:url theo tên miền chính caohienstudio.vn để Facebook hiển thị CAOHIENSTUDIO.VN.
  if (reqPath.startsWith("/album/")) {
    if (forwardedHost && !/onrender\.com$/i.test(forwardedHost) && !isLocalHost(forwardedHost)) {
      return `https://${forwardedHost}${originalUrl}`;
    }
    return `${frontendBase}${originalUrl}`;
  }

  const host = forwardedHost || req?.get?.("host");
  if (host) {
    const rawProto = (req?.get?.("x-forwarded-proto") || req?.protocol || "https").split(",")[0].trim();
    const proto = isLocalHost(host) ? rawProto : "https";
    return `${proto}://${host}${originalUrl}`;
  }
  return `${backendBase}${fallbackPath}`;
};

/**
 * Chuẩn hóa URL ảnh bìa của album thành ảnh OG an toàn cho bot Facebook / Zalo:
 * - Ảnh Google Drive / googleusercontent → đi qua backend proxy JPEG 1200px (tránh lỗi 403/referrer)
 * - Ảnh Cloudinary → ép JPEG nén tối ưu 1200px (f_jpg,q_auto,w_1200,c_limit)
 * - Ảnh relative (/public/...) → gắn domain backend
 * - Trống → fallback về og-image.jpg mặc định của website
 */
const resolveGalleryOgImage = (coverUrl, backendBase, frontendBase) => {
  const fallback = {
    url: `${frontendBase}/og-image.jpg`,
    width: 1024,
    height: 381,
    type: "image/jpeg",
  };
  const trimmed = String(coverUrl || "").trim();
  if (!trimmed) return fallback;

  if (/drive\.google\.com|googleusercontent\.com/i.test(trimmed)) {
    const fileId = googleDriveService.extractDriveFileId(trimmed);
    if (fileId) {
      return {
        url: `${backendBase}/api/upload/drive-proxy/${encodeURIComponent(fileId)}?sz=w1200`,
        width: 1200,
        height: 800,
        type: null,
      };
    }
  }

  if (/^https?:\/\/res\.cloudinary\.com\/.+\/image\/upload\//i.test(trimmed)) {
    const httpsUrl = trimmed.replace(/^http:\/\//i, "https://");
    const transformed = /\/image\/upload\/[^/]*f_jpg/i.test(httpsUrl)
      ? httpsUrl
      : httpsUrl.replace("/image/upload/", "/image/upload/f_jpg,q_auto,w_1200,h_630,c_fill,g_auto/");
    return {
      url: transformed,
      width: 1200,
      height: 630,
      type: "image/jpeg",
    };
  }

  if (trimmed.startsWith("/")) {
    return { url: `${backendBase}${trimmed}`, width: 1200, height: 800, type: null };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { url: trimmed, width: 1200, height: 800, type: null };
  }

  return fallback;
};

const resolveGalleryOgImageUrl = (coverUrl, backendBase, frontendBase) =>
  resolveGalleryOgImage(coverUrl, backendBase, frontendBase).url;

// ==========================================
// HELPER FUNCTIONS
// ==========================================

/**
 * Tách folderId từ link Google Drive hoặc trả lại ID nếu admin nhập trực tiếp.
 * Hỗ trợ 2 dạng: /folders/<id> và ?id=<id>.
 * @param {string} input - Link Drive hoặc ID thuần
 * @returns {string}
 */
const extractDriveFolderId = (input = "") => {
  if (!input) return "";

  // ID thuần, không phải link Drive
  if (!input.includes("drive.google.com")) {
    return input.trim();
  }

  const folderMatch = input.match(/\/folders\/([^?]+)/);
  if (folderMatch?.[1]) return folderMatch[1].trim();

  const idMatch = input.match(/[?&]id=([^&]+)/);
  if (idMatch?.[1]) return idMatch[1].trim();

  return "";
};

/**
 * Chuẩn hóa link ảnh Drive về URL có kích thước phù hợp để frontend hiển thị ổn định.
 * @param {string} url - URL ảnh thô
 * @param {string} size - Kích thước mong muốn (ví dụ: "s1800")
 */
const normalizeStoredImage = (url, size = "s1800") => {
  if (!url) return "";
  return googleDriveService.normalizeDriveImageUrl(url, size);
};

/**
 * Tạo bộ URL ảnh bìa ở nhiều kích thước (thumbnail, grid, cover, preview)
 * từ coverImage đã lưu hoặc ảnh đầu tiên trong folder Drive.
 * @param {string} coverImage - URL ảnh bìa đã lưu trong DB
 * @param {Array}  images     - Danh sách ảnh từ Drive (fallback)
 */
const buildCoverPayload = (coverImage, images = []) => {
  const firstImage     = images[0] || {};
  const normalizedCover = normalizeStoredImage(coverImage, "s1800");
  const bestCover =
    normalizedCover ||
    firstImage.coverUrl ||
    firstImage.imageUrl ||
    firstImage.gridUrl  ||
    firstImage.thumbnailLink ||
    "";

  return {
    coverImage:      normalizeStoredImage(bestCover, "s1800") || bestCover,
    coverThumbUrl:   normalizeStoredImage(bestCover, "s480")  || firstImage.thumbUrl  || firstImage.gridUrl  || bestCover,
    coverGridUrl:    normalizeStoredImage(bestCover, "s1200") || firstImage.gridUrl   || firstImage.coverUrl || bestCover,
    coverPreviewUrl: normalizeStoredImage(bestCover, "s2560") || firstImage.previewUrl || firstImage.coverUrl || bestCover,
  };
};

/**
 * Chuyển gallery document (Mongoose) thành plain object và gắn thêm dữ liệu ảnh bìa.
 */
const toGalleryObject = (gallery, images = []) => {
  const galleryObject = gallery.toObject ? gallery.toObject() : { ...gallery };
  return {
    ...galleryObject,
    ...buildCoverPayload(galleryObject.coverImage, images),
  };
};

/**
 * Tự lấy ảnh đầu tiên từ Drive làm cover nếu album chưa có coverImage lưu sẵn.
 * Fallback về object không có cover nếu Drive lỗi.
 */
const resolveGalleryCover = async (gallery) => {
  const galleryObject = gallery.toObject ? gallery.toObject() : { ...gallery };

  if (normalizeStoredImage(galleryObject.coverImage)) {
    return toGalleryObject(galleryObject);
  }

  try {
    const images = await googleDriveService.listImagesInFolder(galleryObject.drive_folder_id);
    return toGalleryObject(galleryObject, images);
  } catch (error) {
    console.error(`Resolve gallery cover error for gallery ${galleryObject._id}:`, error.message);
    return toGalleryObject(galleryObject);
  }
};

/**
 * Bổ sung ảnh bìa cho danh sách album, chạy song song để tối ưu tốc độ.
 */
const hydrateGalleryList = async (galleries) => {
  return Promise.all(galleries.map((gallery) => resolveGalleryCover(gallery)));
};

/**
 * Lấy URL ảnh bìa cuối cùng từ Drive khi admin tạo/cập nhật album.
 * Nếu có coverImage đã chuẩn hóa → dùng ngay; nếu không → lấy từ ảnh đầu tiên trong folder.
 */
const getCoverFromDrive = async (gallery) => {
  const normalizedCover = normalizeStoredImage(gallery.coverImage, "s1800");

  if (normalizedCover) return normalizedCover;

  if (!gallery.drive_folder_id) return "";

  try {
    const images = await googleDriveService.listImagesInFolder(gallery.drive_folder_id);
    if (images.length === 0) return "";
    return images[0].coverUrl || images[0].imageUrl || images[0].gridUrl || "";
  } catch (error) {
    console.error(`Get cover from Drive error for gallery ${gallery._id}:`, error.message);
    return "";
  }
};

// ==========================================
// PUBLIC ENDPOINTS
// ==========================================

/**
 * [GET] /api/galleries?category=...
 * Lấy danh sách album đang hiển thị (is_active = true), có thể lọc theo danh mục.
 */
exports.getAllGalleries = async (req, res) => {
  try {
    const { category } = req.query;
    const query = { is_active: true };

    if (category && category !== "ALL") {
      query.category = category;
    }

    const galleries = await PublicGallery.find(query)
      .populate("service_ids",     "name base_price")
      .sort({ featured: -1, order: 1, createdAt: -1 });

    const hydratedGalleries = await hydrateGalleryList(galleries);

    res.set("Cache-Control", PUBLIC_CACHE_HEADER);
    res.status(200).json(hydratedGalleries);
  } catch (error) {
    console.error("Get galleries error:", error);
    res.status(500).json({ message: "Lỗi lấy danh sách thư viện", error: error.message });
  }
};

/**
 * [GET] /api/galleries/:id
 * Lấy chi tiết album và toàn bộ danh sách ảnh từ Google Drive.
 */
exports.getGalleryById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }
    const gallery = await PublicGallery.findById(req.params.id)
      .populate("service_ids", "name base_price thumbnail");

    if (!gallery || !gallery.is_active) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }

    const images = await googleDriveService.listImagesInFolder(gallery.drive_folder_id);

    res.set("Cache-Control", PUBLIC_CACHE_HEADER);
    res.status(200).json({
      gallery: toGalleryObject(gallery, images),
      images,
    });
  } catch (error) {
    console.error("Get gallery detail error:", error);
    res.status(500).json({ message: "Lỗi lấy chi tiết album", error: error.message });
  }
};

/**
 * [GET] /api/galleries/admin/:id
 * Admin lấy chi tiết album theo ID (bao gồm cả album đang ẩn is_active = false).
 */
exports.getGalleryByIdAdmin = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }
    const gallery = await PublicGallery.findById(req.params.id)
      .populate("service_ids", "name base_price thumbnail");

    if (!gallery) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }

    let images = [];
    if (gallery.drive_folder_id) {
      try {
        images = await googleDriveService.listImagesInFolder(gallery.drive_folder_id);
      } catch (driveErr) {
        console.warn(`Admin get gallery ${gallery._id} Drive fallback:`, driveErr.message);
      }
    }

    res.status(200).json({
      gallery: toGalleryObject(gallery, images),
      images,
    });
  } catch (error) {
    console.error("Get gallery detail admin error:", error);
    res.status(500).json({ message: "Lỗi lấy chi tiết album", error: error.message });
  }
};

// ==========================================
// ADMIN ENDPOINTS
// ==========================================

/**
 * [GET] /api/galleries/admin/all
 * Admin lấy tất cả album, kể cả album đã ẩn (is_active = false).
 */
exports.getAllGalleriesAdmin = async (req, res) => {
  try {
    const { category } = req.query;
    const query = {};

    if (category && category !== "ALL") {
      query.category = category;
    }

    const galleries = await PublicGallery.find(query)
      .populate("service_ids",     "name base_price")
      .sort({ featured: -1, order: 1, createdAt: -1 });

    const hydratedGalleries = await hydrateGalleryList(galleries);

    res.status(200).json(hydratedGalleries);
  } catch (error) {
    console.error("Get all galleries admin error:", error);
    res.status(500).json({ message: "Lỗi lấy danh sách thư viện", error: error.message });
  }
};

/**
 * [POST] /api/galleries/admin
 * Admin tạo album mới từ folder Google Drive. Kiểm tra trùng folder.
 */
exports.createGallery = async (req, res) => {
  try {
    const {
      title, description, category, location,
      drive_folder_url, drive_folder_id,
      coverImage, service_ids,
      featured, is_active,
    } = req.body;

    if (!title || !category) {
      return res.status(400).json({ message: "Vui lòng nhập tên album và danh mục" });
    }

    const finalDriveFolderId = drive_folder_id || extractDriveFolderId(drive_folder_url);

    if (!finalDriveFolderId) {
      return res.status(400).json({
        message: "Vui lòng nhập link hoặc ID folder Google Drive",
      });
    }

    // Kiểm tra folder Drive chưa được dùng cho album khác
    const existingGallery = await PublicGallery.findOne({ drive_folder_id: finalDriveFolderId });
    if (existingGallery) {
      return res.status(400).json({
        message: "Folder Google Drive này đã được dùng cho album khác",
      });
    }

    // Xóa cache cũ (nếu có) để lấy ảnh mới nhất
    googleDriveService.clearFolderImageCache(finalDriveFolderId);

    const finalCoverImage = await getCoverFromDrive({
      coverImage,
      drive_folder_id: finalDriveFolderId,
    });

    const newGallery = await PublicGallery.create({
      title, description, category, location,
      drive_folder_id:  finalDriveFolderId,
      drive_folder_url,
      coverImage:       finalCoverImage,
      service_ids:      service_ids     || [],
      featured:         Boolean(featured),
      is_active:        is_active !== undefined ? is_active : true,
    });

    res.status(201).json({ message: "Tạo album thành công", gallery: newGallery });
  } catch (error) {
    console.error("Create gallery error:", error);
    res.status(500).json({ message: "Lỗi tạo album", error: error.message });
  }
};

/**
 * [PUT] /api/galleries/admin/:id
 * Admin cập nhật thông tin album, làm mới ảnh bìa nếu folder Drive thay đổi.
 */
exports.updateGallery = async (req, res) => {
  try {
    const {
      title, description, category, location,
      drive_folder_url, drive_folder_id,
      coverImage, service_ids,
      featured, is_active,
    } = req.body;

    const gallery = await PublicGallery.findById(req.params.id);
    if (!gallery) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }

    const previousDriveFolderId = gallery.drive_folder_id;
    const finalDriveFolderId    = drive_folder_id || extractDriveFolderId(drive_folder_url);

    // Nếu đổi folder Drive, kiểm tra folder mới chưa được dùng
    if (finalDriveFolderId && finalDriveFolderId !== gallery.drive_folder_id) {
      const existingGallery = await PublicGallery.findOne({
        drive_folder_id: finalDriveFolderId,
        _id:             { $ne: gallery._id },
      });

      if (existingGallery) {
        return res.status(400).json({
          message: "Folder Google Drive này đã được dùng cho album khác",
        });
      }

      gallery.drive_folder_id = finalDriveFolderId;
    }

    if (title            !== undefined) gallery.title            = title;
    if (description      !== undefined) gallery.description      = description;
    if (category         !== undefined) gallery.category         = category;
    if (location         !== undefined) gallery.location         = location;
    if (drive_folder_url !== undefined) gallery.drive_folder_url = drive_folder_url;

    // Xóa cache của cả folder cũ và mới để đảm bảo ảnh được tải lại
    if (previousDriveFolderId)      googleDriveService.clearFolderImageCache(previousDriveFolderId);
    if (gallery.drive_folder_id)    googleDriveService.clearFolderImageCache(gallery.drive_folder_id);

    const finalCoverImage = await getCoverFromDrive({
      coverImage:      coverImage !== undefined ? coverImage : gallery.coverImage,
      drive_folder_id: gallery.drive_folder_id,
    });
    gallery.coverImage = finalCoverImage;

    if (service_ids     !== undefined) gallery.service_ids     = service_ids     || [];
    if (featured        !== undefined) gallery.featured        = Boolean(featured);
    if (is_active       !== undefined) gallery.is_active       = is_active;

    await gallery.save();

    res.status(200).json({ message: "Cập nhật album thành công", gallery });
  } catch (error) {
    console.error("Update gallery error:", error);
    res.status(500).json({ message: "Lỗi cập nhật album", error: error.message });
  }
};

/**
 * [PATCH] /api/galleries/admin/:id/toggle-active
 * Admin ẩn hoặc hiện album trên website.
 */
exports.toggleGalleryActive = async (req, res) => {
  try {
    const gallery = await PublicGallery.findById(req.params.id);
    if (!gallery) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }

    gallery.is_active = !gallery.is_active;
    await gallery.save();

    res.status(200).json({
      message: gallery.is_active ? "Đã hiển thị album" : "Đã ẩn album",
      gallery,
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi cập nhật trạng thái album", error: error.message });
  }
};

/**
 * [DELETE] /api/galleries/admin/:id
 * Admin xóa album và xóa cache ảnh Drive liên quan.
 */
exports.deleteGallery = async (req, res) => {
  try {
    const gallery = await PublicGallery.findById(req.params.id);
    if (!gallery) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }

    await PublicGallery.findByIdAndDelete(req.params.id);

    if (gallery.drive_folder_id) {
      googleDriveService.clearFolderImageCache(gallery.drive_folder_id);
    }

    res.status(200).json({ message: "Xóa album thành công" });
  } catch (error) {
    res.status(500).json({ message: "Lỗi xóa album", error: error.message });
  }
};

/**
 * [PUT] /api/galleries/admin/reorder
 * Admin cập nhật thứ tự hiển thị hàng loạt bằng bulkWrite.
 * @param {Array} items - Mảng { _id, order }
 */
exports.reorderGalleries = async (req, res) => {
  try {
    const { items } = req.body;

    if (!Array.isArray(items)) {
      return res.status(400).json({ message: "Dữ liệu không hợp lệ" });
    }

    const bulkOps = items.map((item) => ({
      updateOne: {
        filter: { _id: item._id },
        update: { order: item.order },
      },
    }));

    if (bulkOps.length > 0) {
      await PublicGallery.bulkWrite(bulkOps);
    }

    res.status(200).json({ message: "Cập nhật thứ tự thành công" });
  } catch (error) {
    res.status(500).json({ message: "Lỗi cập nhật thứ tự", error: error.message });
  }
};

/**
 * [POST] /api/galleries/admin/:id/refresh-images
 * Admin xóa cache ảnh Drive của một album để cập nhật ảnh mới nhất
 * khi đã thao tác trực tiếp trên Google Drive (thêm/xóa ảnh).
 */
exports.refreshGalleryImages = async (req, res) => {
  try {
    const gallery = await PublicGallery.findById(req.params.id);
    if (!gallery) {
      return res.status(404).json({ message: "Không tìm thấy album" });
    }

    if (!gallery.drive_folder_id) {
      return res.status(400).json({ message: "Album chưa liên kết folder Google Drive" });
    }

    // Xóa cache server-side để lần truy cập tiếp theo sẽ lấy ảnh mới từ Drive
    googleDriveService.clearFolderImageCache(gallery.drive_folder_id);

    // Lấy lại danh sách ảnh mới nhất từ Drive (force refresh)
    const images = await googleDriveService.listImagesInFolder(
      gallery.drive_folder_id,
      { forceRefresh: true },
    );

    // Cập nhật lại coverImage nếu ảnh bìa cũ không còn
    const updatedCover = await getCoverFromDrive({
      coverImage:      gallery.coverImage,
      drive_folder_id: gallery.drive_folder_id,
    });

    if (updatedCover !== gallery.coverImage) {
      gallery.coverImage = updatedCover;
      await gallery.save();
    }

    res.status(200).json({
      message: `Đã làm mới ${images.length} ảnh từ Google Drive`,
      imageCount: images.length,
      gallery: toGalleryObject(gallery, images),
    });
  } catch (error) {
    console.error("Refresh gallery images error:", error);
    res.status(500).json({ message: "Lỗi làm mới ảnh từ Drive", error: error.message });
  }
};

/**
 * [GET] /share/galleries/:id  (và alias /api/galleries/:id/share)
 * Trả về HTML có sẵn thẻ Open Graph động (ảnh nổi bật, tiêu đề, mô tả của album)
 * cho các crawler mạng xã hội (Facebook, Zalo, Messenger, Telegram...),
 * đồng thời chuyển hướng tức thì trình duyệt người dùng thật sang trang album React.
 */
exports.renderGallerySharePage = async (req, res) => {
  const backendBase = resolveBackendBaseUrl(req);
  const frontendBase = resolveFrontendBaseUrl();
  const rawId = String(req.params.id || "").trim();
  const shareUrl = resolveShareSelfUrl(req, backendBase, frontendBase, `/album/${encodeURIComponent(rawId)}`);

  let pageTitle = DEFAULT_STUDIO_TITLE;
  let description = DEFAULT_STUDIO_DESC;
  let ogImageMeta = {
    url: `${frontendBase}/og-image.jpg`,
    width: 1024,
    height: 381,
    type: "image/jpeg",
  };
  let imageAlt = "Cao Hiển Studio";
  let targetUrl = `${frontendBase}/galleries`;
  let ogType = "website";

  try {
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      const gallery = await PublicGallery.findById(rawId);
      if (gallery && gallery.is_active) {
        let timerId;
        const hydrated = await Promise.race([
          resolveGalleryCover(gallery),
          new Promise((resolve) => {
            timerId = setTimeout(() => resolve(toGalleryObject(gallery)), 4500);
          }),
        ]).finally(() => {
          if (timerId) clearTimeout(timerId);
        });
        const categoryDoc = gallery.category
          ? await Category.findOne({ slug: gallery.category, type: "GALLERY" }).select("name").lean()
          : null;
        const categoryName =
          categoryDoc?.name ||
          CATEGORY_FALLBACK_LABELS[gallery.category] ||
          gallery.category ||
          "Album ảnh";

        pageTitle = `${gallery.title} | Cao Hiển Studio`;
        const rawDesc = String(gallery.description || "").trim();
        description = rawDesc
          ? (rawDesc.length > 220 ? `${rawDesc.slice(0, 217)}...` : rawDesc)
          : `Album ${categoryName}${gallery.location ? ` tại ${gallery.location}` : ""} – Thực hiện bởi Cao Hiển Studio. Chụp ảnh cưới & phóng sự cưới chuyên nghiệp tại Vĩnh Long, Bến Tre.`;

        const bestCover = hydrated.coverImage || hydrated.coverGridUrl || hydrated.coverPreviewUrl || "";
        ogImageMeta = resolveGalleryOgImage(bestCover, backendBase, frontendBase);
        imageAlt = gallery.title;
        targetUrl = `${frontendBase}/galleries/${gallery._id}`;
        ogType = "article";
      }
    }
  } catch (error) {
    console.error("Render gallery share page error:", error.message);
  }

  const ogImage = ogImageMeta.url;
  const ogImageTypeTag = ogImageMeta.type
    ? `\n  <meta property="og:image:type" content="${escapeHtml(ogImageMeta.type)}" />`
    : "";
  const safeTargetJson = JSON.stringify(targetUrl).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}" />

  <meta property="og:type" content="${ogType}" />
  <meta property="og:locale" content="vi_VN" />
  <meta property="og:site_name" content="Cao Hiển Studio" />
  <meta property="og:url" content="${escapeHtml(shareUrl)}" />
  <meta property="og:title" content="${escapeHtml(pageTitle)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <meta property="og:image:secure_url" content="${escapeHtml(ogImage)}" />
  <meta property="og:image:width" content="${ogImageMeta.width}" />
  <meta property="og:image:height" content="${ogImageMeta.height}" />${ogImageTypeTag}
  <meta property="og:image:alt" content="${escapeHtml(imageAlt)}" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(pageTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />

  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FAF7F2; color: #2F2F2F; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 520px; width: 100%; background: #fff; border: 1px solid #E8DED2; border-radius: 12px; overflow: hidden; box-shadow: 0 12px 32px rgba(0,0,0,0.06); text-align: center; }
    .card img { width: 100%; max-height: 320px; object-fit: cover; display: block; background: #f2ece2; }
    .body { padding: 24px; }
    h1 { margin: 0 0 10px; font-size: 20px; font-weight: 600; color: #1F1F1F; }
    p { margin: 0 0 20px; font-size: 14px; color: #666; line-height: 1.6; }
    a.btn { display: inline-block; background: #BFA16A; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 600; font-size: 14px; }
  </style>
  <script>window.location.replace(${safeTargetJson});</script>
</head>
<body>
  <div class="card">
    <img src="${escapeHtml(ogImage)}" alt="${escapeHtml(imageAlt)}" />
    <div class="body">
      <h1>${escapeHtml(pageTitle)}</h1>
      <p>${escapeHtml(description)}</p>
      <a class="btn" href="${escapeHtml(targetUrl)}">Xem trọn bộ album tại Cao Hiển Studio</a>
    </div>
  </div>
</body>
</html>`;

  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    Vary: "Host, X-Forwarded-Host",
  });
  return res.status(200).send(html);
};

exports.resolveGalleryOgImageUrl = resolveGalleryOgImageUrl;


