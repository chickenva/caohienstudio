/**
 * bookingStatus.js
 * Chuẩn hóa vòng đời trạng thái đơn hàng 4+1 dùng chung cho Admin & Customer:
 *   REQUESTED → WAITING_PAYMENT → CONFIRMED → COMPLETED (+ CANCELED)
 *
 * Kèm hàm tính tiến độ chụp theo thời gian thực (Derived State) cho đơn CONFIRMED:
 *   - UPCOMING            : Chưa đến giờ chụp (Sắp chụp)
 *   - SHOOTING            : Đang trong khung giờ chụp (Đang diễn ra)
 *   - AWAITING_SETTLEMENT : Đã qua giờ chụp, chờ tất toán & bàn giao
 */

export const normalizeBookingStatus = (status) => {
  if (!status) return "REQUESTED";
  if (["CONTRACT_SENT", "PENDING"].includes(status)) return "WAITING_PAYMENT";
  if (["IN_PROGRESS", "DEPOSITED"].includes(status)) return "CONFIRMED";
  if (["EXPIRED", "PAYMENT_FAILED", "CANCELLED"].includes(status)) return "CANCELED";
  return status;
};

export const BOOKING_STATUS_CONFIG = {
  REQUESTED: {
    color: "orange",
    hex: "#fa8c16",
    text: "Yêu cầu mới",
    customerText: "Đã gửi yêu cầu",
    shortText: "Yêu cầu mới",
    border: "#ffa940",
    bg: "#fff7e6",
  },
  WAITING_PAYMENT: {
    color: "gold",
    hex: "#BFA16A",
    text: "Đã gửi HĐ / Chờ cọc",
    customerText: "Đã gửi HĐ / Chờ cọc",
    shortText: "Chờ cọc",
    border: "#ffc53d",
    bg: "#feffe6",
  },
  CONFIRMED: {
    color: "blue",
    hex: "#1677ff",
    text: "Đã chốt lịch",
    customerText: "Đã chốt lịch",
    shortText: "Đã chốt cọc",
    border: "#73d13d",
    bg: "#f6ffed",
  },
  COMPLETED: {
    color: "green",
    hex: "#52c41a",
    text: "Hoàn tất",
    customerText: "Hoàn tất",
    shortText: "Hoàn tất",
    border: "#b7eb8f",
    bg: "#f6ffed",
  },
  CANCELED: {
    color: "red",
    hex: "#ff4d4f",
    text: "Đã hủy",
    customerText: "Đã hủy",
    shortText: "Đã hủy",
    border: "#ff7875",
    bg: "#fff1f0",
  },
};

export const ADMIN_STATUS_OPTIONS = [
  { value: "ALL", label: "Tất cả trạng thái" },
  { value: "REQUESTED", label: "Yêu cầu mới" },
  { value: "WAITING_PAYMENT", label: "Đã gửi HĐ / Chờ cọc" },
  { value: "CONFIRMED", label: "Đã chốt lịch" },
  { value: "COMPLETED", label: "Hoàn tất" },
  { value: "CANCELED", label: "Đã hủy" },
];

export const CUSTOMER_STATUS_OPTIONS = [
  { value: "ALL", label: "Tất cả" },
  { value: "REQUESTED", label: "Đã gửi yêu cầu" },
  { value: "WAITING_PAYMENT", label: "Đã gửi HĐ / Chờ cọc" },
  { value: "CONFIRMED", label: "Đã chốt lịch" },
  { value: "COMPLETED", label: "Hoàn tất" },
  { value: "CANCELED", label: "Đã hủy" },
];

export const getStatusConfig = (status) => {
  const normalized = normalizeBookingStatus(status);
  return (
    BOOKING_STATUS_CONFIG[normalized] || {
      color: "default",
      hex: "#8c8c8c",
      text: status || "Không rõ",
      customerText: status || "Không rõ",
      shortText: status || "Không rõ",
      border: "#d9d9d9",
      bg: "#fafafa",
    }
  );
};

/**
 * Tính tiến độ thực tế theo thời gian cho đơn đã chốt lịch (CONFIRMED).
 * Trả về null nếu đơn không ở trạng thái CONFIRMED hoặc chưa có start_time.
 */
export const getBookingSchedulePhase = (booking) => {
  if (!booking) return null;
  if (normalizeBookingStatus(booking.status) !== "CONFIRMED") return null;
  if (!booking.start_time) return null;

  const now = Date.now();
  const startMs = new Date(booking.start_time).getTime();
  const endMs = booking.end_time ? new Date(booking.end_time).getTime() : startMs;
  if (Number.isNaN(startMs)) return null;

  if (now < startMs) {
    return {
      key: "UPCOMING",
      text: "Sắp chụp",
      customerText: "Sắp diễn ra",
      color: "cyan",
    };
  }
  if (now <= endMs) {
    return {
      key: "SHOOTING",
      text: "Đang diễn ra",
      customerText: "Đang diễn ra",
      color: "processing",
    };
  }
  return {
    key: "AWAITING_SETTLEMENT",
    text: "Đã chụp · Chờ tất toán",
    customerText: "Đã chụp · Chờ bàn giao",
    color: "purple",
  };
};
