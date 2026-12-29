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

export const BOOKING_CODE_PREFIX = "CHS";
export const BOOKING_CODE_LENGTH = 8;
export const LOGICAL_BOOKING_CODE_REGEX = /^CHS\d{6}\d{3,}$/;
export const LEGACY_SHORT_CODE_REGEX = /^[0-9A-F]{8}$/;
export const OBJECT_ID_REGEX = /^[0-9A-F]{24}$/i;

export const normalizeBookingCodeInput = (value) =>
  String(value || "")
    .replace(/[#\s-]+/g, "")
    .trim()
    .toUpperCase();

export const isValidBookingCodeInput = (value) => {
  const normalized = normalizeBookingCodeInput(value);
  if (!normalized) return false;
  return (
    LOGICAL_BOOKING_CODE_REGEX.test(normalized) ||
    LEGACY_SHORT_CODE_REGEX.test(normalized) ||
    OBJECT_ID_REGEX.test(normalized)
  );
};

/**
 * Chuẩn hóa mã đơn đặt lịch thống nhất giữa Khách hàng, Quản trị, Email và Hợp đồng PDF:
 *  - Ưu tiên mã đơn có logic lưu trên booking (VD: CHS261227001 -> hiển thị #CHS261227001).
 *  - Tương thích ngược với đơn cũ chưa có booking_code: lấy 8 ký tự cuối viết hoa của ObjectId.
 */
export const formatBookingCode = (bookingOrId) => {
  if (!bookingOrId) return "";
  if (typeof bookingOrId === "object") {
    if (bookingOrId.booking_code) {
      return String(bookingOrId.booking_code).replace(/^#/, "").trim().toUpperCase();
    }
    if ("_id" in bookingOrId) {
      const rawId = String(bookingOrId._id || "").replace(/^#/, "").trim();
      if (!rawId) return "";
      return OBJECT_ID_REGEX.test(rawId)
        ? rawId.slice(-BOOKING_CODE_LENGTH).toUpperCase()
        : rawId.toUpperCase();
    }
  }
  const raw = String(bookingOrId).replace(/^#/, "").trim();
  if (!raw) return "";
  return OBJECT_ID_REGEX.test(raw)
    ? raw.slice(-BOOKING_CODE_LENGTH).toUpperCase()
    : raw.toUpperCase();
};

export const formatBookingCodeWithHash = (bookingOrId) => {
  const code = formatBookingCode(bookingOrId);
  return code ? `#${code}` : "";
};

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

const CUSTOMER_SESSION_LABELS = {
  MORNING: "Buổi sáng (08:00 – 12:00)",
  AFTERNOON: "Buổi chiều (13:00 – 17:00)",
  EVENING: "Buổi tối (17:30 – 21:30)",
  FULL_DAY: "Cả ngày (08:00 – 17:00)",
  CUSTOM: "Khung giờ tùy chỉnh",
};

const CUSTOMER_SESSION_SHORT_NAMES = {
  MORNING: "Buổi sáng",
  AFTERNOON: "Buổi chiều",
  EVENING: "Buổi tối",
  FULL_DAY: "Cả ngày",
};

const formatVnHHmm = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const vnDate = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const hh = String(vnDate.getUTCHours()).padStart(2, "0");
  const mm = String(vnDate.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
};

/**
 * Định dạng buổi/giờ chụp hiển thị cho khách hàng (đồng bộ với Hợp đồng PDF).
 * Chỉ hiển thị giờ tùy chỉnh khi bật use_custom_time_on_contract hoặc session === "CUSTOM";
 * không làm lộ giờ cộng thêm di chuyển nội bộ của Thời khóa biểu Admin.
 */
export const formatCustomerSessionLabel = (booking) => {
  const session = booking?.shooting_session;
  if (!session) {
    return "Studio sẽ liên hệ để tư vấn và chốt buổi/giờ";
  }
  const startMs = booking?.start_time ? new Date(booking.start_time).getTime() : NaN;
  const endMs = booking?.end_time ? new Date(booking.end_time).getTime() : NaN;
  const hasValidRange = !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs;

  if (hasValidRange && (booking?.use_custom_time_on_contract || session === "CUSTOM")) {
    const range = `${formatVnHHmm(startMs)} – ${formatVnHHmm(endMs)}`;
    const shortName = CUSTOMER_SESSION_SHORT_NAMES[session];
    return shortName ? `${shortName} (${range})` : `Khung giờ riêng (${range})`;
  }

  return CUSTOMER_SESSION_LABELS[session] || session;
};

export const RESCHEDULE_REASON_OPTIONS = [
  { value: "NONE", label: "Không có / Giữ lịch cũ (0đ)" },
  {
    value: "WEATHER_FORCE_MAJEURE",
    label: "Thời tiết xấu / Bất khả kháng / Do Studio — Miễn phụ thu (0đ)",
  },
  {
    value: "CUSTOMER_REQUEST",
    label: "Do khách hàng yêu cầu — Áp dụng phụ thu dời lịch",
  },
];

export const getRescheduleReasonLabel = (reasonType) => {
  if (reasonType === "WEATHER_FORCE_MAJEURE") {
    return "Miễn phí (0đ) — Thời tiết xấu / Bất khả kháng / Do Studio";
  }
  if (reasonType === "CUSTOMER_REQUEST") {
    return "Do khách hàng yêu cầu";
  }
  return "Không áp dụng";
};

export const formatSignedCurrencyDelta = (delta) => {
  const num = Number(delta || 0);
  if (num > 0) return `+${Math.abs(num).toLocaleString("vi-VN")}đ`;
  if (num < 0) return `-${Math.abs(num).toLocaleString("vi-VN")}đ`;
  return "0đ";
};

export const ADJUSTMENT_TYPE_META = {
  SERVICE_ADDED: { color: "green", tag: "Thêm gói" },
  SERVICE_REMOVED: { color: "volcano", tag: "Bớt gói" },
  SCHEDULE_CHANGED: { color: "blue", tag: "Dời lịch" },
  LOCATION_CHANGED: { color: "cyan", tag: "Đổi địa điểm" },
  TRAVEL_SURCHARGE: { color: "orange", tag: "Phụ thu di chuyển" },
  RESCHEDULE_SURCHARGE: { color: "gold", tag: "Phụ thu dời lịch" },
  TOTAL_ADJUSTED: { color: "purple", tag: "Điều chỉnh tổng" },
  CONTRACT_NOTE: { color: "default", tag: "Điều khoản HĐ" },
};

