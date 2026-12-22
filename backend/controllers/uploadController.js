/**
 * uploadController.js
 * Xử lý tải ảnh trực tiếp từ máy tính lên cloud.
 * Ảnh được upload lên Cloudinary (vĩnh viễn) thay vì lưu trên disk Render (tạm thời).
 */
const cloudinary = require("../config/cloudinary");

/**
 * Upload buffer lên Cloudinary, trả về URL vĩnh viễn.
 * @param {Buffer} buffer - Dữ liệu file từ multer memoryStorage
 * @param {Object} options - Cloudinary upload options
 * @returns {Promise<Object>} Cloudinary upload result
 */
const uploadToCloudinary = (buffer, options = {}) => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(error);
      resolve(result);
    });
    stream.end(buffer);
  });
};

/**
 * Upload 1 file ảnh từ máy → Cloudinary
 */
exports.uploadSingleImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "Vui lòng chọn 1 file ảnh hợp lệ để tải lên!" });
    }

    const result = await uploadToCloudinary(req.file.buffer, {
      folder: "caohienstudio/uploads",
      resource_type: "image",
      // Tự động tối ưu chất lượng và format
      quality: "auto",
      fetch_format: "auto",
    });

    const fileUrl = result.secure_url;

    return res.status(200).json({
      message: "Tải ảnh lên thành công!",
      url: fileUrl,
      filename: result.public_id,
    });
  } catch (error) {
    console.error("Upload image error:", error);
    return res.status(500).json({
      message: "Lỗi khi tải ảnh lên server",
      error: error.message,
    });
  }
};

/**
 * Proxy ảnh Google Drive tốc độ cao & chống lỗi CORS/HTTP 403
 */
exports.proxyDriveImage = async (req, res) => {
  try {
    const fileId = String(req.params.fileId || "").trim();
    const rawSz  = String(req.query.sz || "w2560").trim();
    if (!fileId || !/^[a-zA-Z0-9_-]{5,120}$/.test(fileId)) {
      return res.status(400).send("Invalid File ID");
    }
    const sz = /^[ws]\d{2,4}$/i.test(rawSz) ? rawSz : "w2560";
    const sizeNum = sz.replace(/^[ws]/i, "");

    // Ưu tiên CDN lh3 Google trực tiếp, fallback về Drive thumbnail
    const targetUrl = `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=s${sizeNum}`;
    const fallbackUrl = `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w${sizeNum}`;

    let response = await fetch(targetUrl, {
      signal: AbortSignal.timeout(8000),
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
    });

    if (!response.ok) {
      response = await fetch(fallbackUrl, {
        signal: AbortSignal.timeout(8000),
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
      });
    }

    if (!response.ok) {
      return res.status(404).send("Image not found");
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    res.set({
      "Content-Type": response.headers.get("content-type") || "image/jpeg",
      "Content-Length": String(buffer.length),
      "Cache-Control": "public, max-age=86400, immutable",
      "Access-Control-Allow-Origin": "*",
    });

    return res.send(buffer);
  } catch (error) {
    console.error("Proxy drive image error:", error.message);
    return res.status(500).send("Proxy error");
  }
};
