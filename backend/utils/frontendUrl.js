/**
 * frontendUrl.js
 * Chuẩn hóa URL website công khai dùng cho mọi liên kết trong Email và mã QR hợp đồng.
 * - Luôn ưu tiên tên miền chính https://caohienstudio.vn thay vì tên miền phụ *.onrender.com.
 * - Giữ nguyên http://localhost:5173 khi chạy phát triển local.
 */

const PUBLIC_FRONTEND_URL = "https://caohienstudio.vn";
const LOCAL_FRONTEND_URL = "http://localhost:5173";

const isOnRenderUrl = (rawUrl = "") => {
  const value = String(rawUrl || "").trim();
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return /\.onrender\.com$/i.test(parsed.hostname);
  } catch {
    return /onrender\.com/i.test(value);
  }
};

const resolveFrontendUrl = (fallback = null) => {
  const raw = String(process.env.FRONTEND_URL || "").trim().replace(/\/+$/, "");

  if (raw) {
    if (isOnRenderUrl(raw)) {
      return PUBLIC_FRONTEND_URL;
    }
    return raw;
  }

  if (fallback) {
    return String(fallback).trim().replace(/\/+$/, "");
  }

  if (process.env.RENDER || process.env.NODE_ENV === "production") {
    return PUBLIC_FRONTEND_URL;
  }

  return LOCAL_FRONTEND_URL;
};

module.exports = {
  PUBLIC_FRONTEND_URL,
  LOCAL_FRONTEND_URL,
  isOnRenderUrl,
  resolveFrontendUrl,
};
