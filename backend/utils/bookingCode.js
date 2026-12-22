/**
 * bookingCode.js
 * Chuẩn hóa mã đơn đặt lịch dùng thống nhất trên toàn hệ thống (Backend, Email, Hợp đồng PDF, User & Admin):
 * luôn lấy 8 ký tự cuối viết hoa của Booking._id (hiển thị dạng #XXXXXXXX).
 */
const BOOKING_CODE_LENGTH = 8;

const formatBookingCode = (bookingOrId) => {
  if (!bookingOrId) return "";
  if (typeof bookingOrId === "object") {
    if (bookingOrId.booking_code) {
      return String(bookingOrId.booking_code).replace(/^#/, "").trim().toUpperCase();
    }
    if ("_id" in bookingOrId) {
      return String(bookingOrId._id || "").trim().slice(-BOOKING_CODE_LENGTH).toUpperCase();
    }
  }
  return String(bookingOrId).trim().slice(-BOOKING_CODE_LENGTH).toUpperCase();
};

const formatBookingCodeWithHash = (bookingOrId) => {
  const code = formatBookingCode(bookingOrId);
  return code ? `#${code}` : "";
};

module.exports = {
  BOOKING_CODE_LENGTH,
  formatBookingCode,
  formatBookingCodeWithHash,
};
