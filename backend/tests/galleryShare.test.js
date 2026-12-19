const test = require("node:test");
const assert = require("node:assert/strict");

const PublicGallery = require("../models/PublicGallery");
const Category = require("../models/Category");
const googleDriveService = require("../services/googleDriveService");
const galleryController = require("../controllers/galleryController");

const createMockRes = () => ({
  statusCode: 200,
  headers: {},
  body: null,
  set(obj) {
    Object.entries(obj || {}).forEach(([k, v]) => {
      this.headers[k.toLowerCase()] = v;
    });
    return this;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  send(payload) {
    this.body = payload;
    return this;
  },
});

const stubMethods = (patches) => {
  const originals = patches.map(([obj, key, impl]) => {
    const prev = obj[key];
    obj[key] = impl;
    return [obj, key, prev];
  });
  return () => {
    originals.reverse().forEach(([obj, key, prev]) => {
      obj[key] = prev;
    });
  };
};

test("resolveGalleryOgImageUrl: chuyển đổi chuẩn ảnh Cloudinary, Google Drive/CDN và fallback", () => {
  const backend = "https://caohienstudio-api.onrender.com";
  const frontend = "https://caohienstudio.vn";

  // 1. Cloudinary URL -> ép JPEG 1200x630 thông minh cho Facebook/Zalo
  assert.equal(
    galleryController.resolveGalleryOgImageUrl(
      "https://res.cloudinary.com/demo/image/upload/v12345/caohienstudio/uploads/cover.webp",
      backend,
      frontend,
    ),
    "https://res.cloudinary.com/demo/image/upload/f_jpg,q_auto,w_1200,h_630,c_fill,g_auto/v12345/caohienstudio/uploads/cover.webp",
  );

  // 2. lh3.googleusercontent.com/d/<fileId>=s1800 -> qua backend drive-proxy
  assert.equal(
    galleryController.resolveGalleryOgImageUrl(
      "https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQr/s1800".replace("/s1800", "=s1800"),
      backend,
      frontend,
    ),
    `${backend}/api/upload/drive-proxy/1AbCdEfGhIjKlMnOpQr?sz=w1200`,
  );

  // 3. drive.google.com/thumbnail?id=<fileId>&sz=w1800 -> qua backend drive-proxy
  assert.equal(
    galleryController.resolveGalleryOgImageUrl(
      "https://drive.google.com/thumbnail?id=DriveFile999&sz=w1800",
      backend,
      frontend,
    ),
    `${backend}/api/upload/drive-proxy/DriveFile999?sz=w1200`,
  );

  // 4. Relative path
  assert.equal(
    galleryController.resolveGalleryOgImageUrl("/public/uploads/album.jpg", backend, frontend),
    `${backend}/public/uploads/album.jpg`,
  );

  // 5. Empty -> fallback og-image.jpg
  assert.equal(
    galleryController.resolveGalleryOgImageUrl("", backend, frontend),
    `${frontend}/og-image.jpg`,
  );
});

test("renderGallerySharePage: xuất HTML có thẻ og:image là ảnh nổi bật album và tự chuyển hướng sang trang album", async () => {
  const prevFrontendUrl = process.env.FRONTEND_URL;
  const prevBackendUrl = process.env.BACKEND_URL;
  process.env.FRONTEND_URL = "https://caohienstudio.vn";
  process.env.BACKEND_URL = "https://caohienstudio-api.onrender.com";

  const galleryId = "6abccc623a5e1f37b3e3ea6c";
  const restore = stubMethods([
    [PublicGallery, "findById", async () => ({
      _id: galleryId,
      title: 'Phóng Sự Cưới "An & Bình"',
      description: "Khoảnh khắc hạnh phúc tại Bến Tre & Vĩnh Long",
      category: "phong-su-cuoi",
      location: "Vĩnh Long",
      coverImage: "https://lh3.googleusercontent.com/d/CoverPhotoID123=s1800",
      is_active: true,
    })],
    [Category, "findOne", () => ({
      select: () => ({ lean: async () => ({ name: "Phóng sự cưới" }) }),
    })],
  ]);

  try {
    const res = createMockRes();
    const req = {
      params: { id: galleryId },
      path: `/album/${galleryId}`,
      originalUrl: `/album/${galleryId}?v=1700000000`,
      protocol: "http",
      get(header) {
        const h = header.toLowerCase();
        if (h === "x-forwarded-proto") return "https";
        if (h === "host") return "caohienstudio-api.onrender.com";
        return undefined;
      },
    };

    await galleryController.renderGallerySharePage(req, res);

    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/html/i);
    assert.match(res.body, /<meta property="og:title" content="Phóng Sự Cưới &quot;An &amp; Bình&quot; \| Cao Hiển Studio" \/>/);
    assert.match(
      res.body,
      /<meta property="og:image" content="https:\/\/caohienstudio-api\.onrender\.com\/api\/upload\/drive-proxy\/CoverPhotoID123\?sz=w1200" \/>/,
    );
    assert.match(res.body, /<meta property="og:image:width" content="1200" \/>/);
    assert.match(res.body, /<meta property="og:image:height" content="800" \/>/);
    assert.match(
      res.body,
      /<meta property="og:url" content="https:\/\/caohienstudio\.vn\/album\/6abccc623a5e1f37b3e3ea6c\?v=1700000000" \/>/,
    );
    assert.match(res.body, /window\.location\.replace\("https:\/\/caohienstudio\.vn\/galleries\/6abccc623a5e1f37b3e3ea6c"\)/);
    assert.doesNotMatch(res.body, /Cho Thuê Máy Ảnh/i);
  } finally {
    restore();
    if (prevFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontendUrl;
    if (prevBackendUrl === undefined) delete process.env.BACKEND_URL;
    else process.env.BACKEND_URL = prevBackendUrl;
  }
});

test("renderGallerySharePage: fallback lấy ảnh đầu tiên từ Google Drive khi album chưa có coverImage và ẩn album không hoạt động", async () => {
  const prevFrontendUrl = process.env.FRONTEND_URL;
  const prevBackendUrl = process.env.BACKEND_URL;
  process.env.FRONTEND_URL = "https://caohienstudio.vn";
  process.env.BACKEND_URL = "https://caohienstudio-api.onrender.com";

  const galleryId = "6abccc623a5e1f37b3e3ea6d";
  let findResult = {
    _id: galleryId,
    title: "Album Ngoại Cảnh Cần Thơ",
    description: "",
    category: "WEDDING",
    location: "Cần Thơ",
    drive_folder_id: "folder-abc",
    coverImage: "",
    is_active: true,
  };

  const restore = stubMethods([
    [PublicGallery, "findById", async () => findResult],
    [Category, "findOne", () => ({ select: () => ({ lean: async () => null }) })],
    [googleDriveService, "listImagesInFolder", async () => [
      { id: "FirstImg777", coverUrl: "https://drive.google.com/thumbnail?id=FirstImg777&sz=w1800" },
    ]],
  ]);

  try {
    const req = {
      params: { id: galleryId },
      originalUrl: `/share/galleries/${galleryId}`,
      protocol: "https",
      get: () => "caohienstudio-api.onrender.com",
    };

    const resActive = createMockRes();
    await galleryController.renderGallerySharePage(req, resActive);
    assert.equal(resActive.statusCode, 200);
    assert.match(resActive.body, /drive-proxy\/FirstImg777\?sz=w1200/);

    // Album bị ẩn không lộ tiêu đề/ảnh riêng
    findResult = { ...findResult, is_active: false };
    const resHidden = createMockRes();
    await galleryController.renderGallerySharePage(req, resHidden);
    assert.equal(resHidden.statusCode, 200);
    assert.doesNotMatch(resHidden.body, /Album Ngoại Cảnh Cần Thơ/);
    assert.match(resHidden.body, /https:\/\/caohienstudio\.vn\/og-image\.jpg/);
  } finally {
    restore();
    if (prevFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontendUrl;
    if (prevBackendUrl === undefined) delete process.env.BACKEND_URL;
    else process.env.BACKEND_URL = prevBackendUrl;
  }
});
