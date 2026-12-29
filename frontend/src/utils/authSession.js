/**
 * authSession.js
 * Quản lý phiên đăng nhập phía client: giải mã JWT, kiểm tra hạn token,
 * xóa phiên và phát sự kiện đăng xuất toàn cục khi token hết hạn / bị từ chối (401).
 */
import axios from "axios";

export const AUTH_LOGOUT_EVENT = "auth:logout";

// Giải mã payload JWT (Base64URL) — chỉ để đọc exp/role, không dùng để xác thực.
export const decodeJwtPayload = (token) => {
  try {
    const segment = token?.split(".")?.[1];
    if (!segment) return null;
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
};

// Thời điểm hết hạn của token (ms). Trả về null nếu token không có exp.
export const getTokenExpiryMs = (token) => {
  const payload = decodeJwtPayload(token);
  return payload && Number.isFinite(Number(payload.exp)) ? Number(payload.exp) * 1000 : null;
};

export const isTokenExpired = (token) => {
  if (!token) return true;
  const payload = decodeJwtPayload(token);
  if (!payload) return true;
  const expiryMs = getTokenExpiryMs(token);
  return expiryMs !== null && expiryMs <= Date.now();
};

/**
 * Xóa phiên đăng nhập và thông báo cho toàn ứng dụng.
 * @param {"expired"|"unauthorized"|"manual"} reason
 */
export const clearAuthSession = (reason = "manual") => {
  const hadSession = Boolean(localStorage.getItem("token") || localStorage.getItem("user"));
  localStorage.removeItem("token");
  localStorage.removeItem("user");
  if (hadSession) {
    window.dispatchEvent(new CustomEvent(AUTH_LOGOUT_EVENT, { detail: { reason } }));
  }
};

let interceptorInstalled = false;

// Bắt mọi phản hồi 401 của request có gửi Bearer token → phiên không còn hợp lệ.
export const installAuthInterceptor = () => {
  if (interceptorInstalled) return;
  interceptorInstalled = true;

  axios.interceptors.response.use(
    (response) => response,
    (error) => {
      const status = error?.response?.status;
      const headers = error?.config?.headers || {};
      const authHeader =
        (typeof headers.get === "function" ? headers.get("Authorization") : null) ||
        headers.Authorization ||
        headers.authorization;
      const sentToken = typeof authHeader === "string" ? authHeader.replace(/^Bearer\s+/i, "") : "";

      // Chỉ đăng xuất khi token bị từ chối chính là token đang lưu (tránh xóa phiên mới đăng nhập ở tab khác).
      if (status === 401 && sentToken && sentToken === localStorage.getItem("token")) {
        clearAuthSession(isTokenExpired(sentToken) ? "expired" : "unauthorized");
      }
      return Promise.reject(error);
    },
  );
};
