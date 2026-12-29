/**
 * AuthSessionWatcher.jsx
 * Tự động đăng xuất khi JWT hết hạn:
 *  - Hẹn giờ đúng thời điểm `exp` của token đang lưu.
 *  - Kiểm tra lại khi tab được focus / hiển thị lại (máy ngủ, setTimeout bị trễ).
 *  - Đồng bộ giữa các tab qua sự kiện `storage`.
 *  - Nhận sự kiện AUTH_LOGOUT_EVENT (từ interceptor 401) → thông báo và chuyển về trang đăng nhập.
 */
import { useEffect, useRef } from "react";
import { message } from "antd";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AUTH_LOGOUT_EVENT,
  clearAuthSession,
  getTokenExpiryMs,
  installAuthInterceptor,
  isTokenExpired,
} from "../utils/authSession";

installAuthInterceptor();

// setTimeout giới hạn ~24.8 ngày; token 1 ngày nên an toàn, vẫn chặn trên để phòng hờ.
const MAX_TIMEOUT_MS = 2147483647;

// Các trang yêu cầu đăng nhập — bị đẩy về /login khi phiên hết hạn.
const PROTECTED_PREFIXES = ["/admin", "/customer"];

const AuthSessionWatcher = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const locationRef = useRef(location);
  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  // Lắng nghe sự kiện đăng xuất toàn cục
  useEffect(() => {
    const handleLogout = (event) => {
      const reason = event?.detail?.reason;
      if (reason === "manual") return;

      // "external" = tab khác đã đăng xuất → không báo hết hạn, chỉ rời trang cần đăng nhập.
      if (reason !== "external") {
        message.warning({
          key: "auth-session-expired",
          content: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        });
      }

      const { pathname, search } = locationRef.current;
      const isProtected = PROTECTED_PREFIXES.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      );
      if (isProtected || pathname.startsWith("/booking/confirm")) {
        const returnTo = pathname.startsWith("/admin") ? undefined : `${pathname}${search}`;
        navigate("/login", { replace: true, state: returnTo ? { returnTo } : undefined });
      }
      // Trang công khai: giữ nguyên trang; CustomerLayout nghe cùng sự kiện để làm mới header.
    };

    window.addEventListener(AUTH_LOGOUT_EVENT, handleLogout);
    return () => window.removeEventListener(AUTH_LOGOUT_EVENT, handleLogout);
  }, [navigate]);

  // Hẹn giờ theo exp của token; chạy lại mỗi khi đổi trang (bắt kịp lần đăng nhập mới).
  useEffect(() => {
    let timerId = null;

    const checkAndSchedule = () => {
      if (timerId) clearTimeout(timerId);
      const token = localStorage.getItem("token");
      if (!token) return;

      if (isTokenExpired(token)) {
        clearAuthSession("expired");
        return;
      }
      const expiryMs = getTokenExpiryMs(token);
      if (expiryMs === null) return;
      const delay = Math.min(Math.max(expiryMs - Date.now(), 0) + 500, MAX_TIMEOUT_MS);
      timerId = setTimeout(checkAndSchedule, delay);
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") checkAndSchedule();
    };
    const handleStorage = (event) => {
      if (event.key !== "token" && event.key !== null) return;
      if (!localStorage.getItem("token")) {
        window.dispatchEvent(new CustomEvent(AUTH_LOGOUT_EVENT, { detail: { reason: "external" } }));
        return;
      }
      checkAndSchedule();
    };

    checkAndSchedule();
    window.addEventListener("focus", checkAndSchedule);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("storage", handleStorage);
    return () => {
      if (timerId) clearTimeout(timerId);
      window.removeEventListener("focus", checkAndSchedule);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("storage", handleStorage);
    };
  }, [location.pathname]);

  return null;
};

export default AuthSessionWatcher;
