/**
 * bookingController.js
 * Xử lý toàn bộ luồng đặt lịch chụp của studio:
 *  - Customer: tạo yêu cầu đặt lịch, xem đơn và hợp đồng.
 *  - Admin: tạo đơn hộ, gửi hợp đồng PDF, xác nhận đã nhận cọc (tiền mặt/CK), cập nhật trạng thái, phân công thợ.
 *
 * LUỒNG TRẠNG THÁI CHUẨN (4+1):
 *  REQUESTED → WAITING_PAYMENT → CONFIRMED → COMPLETED
 *  Tại mọi bước trước COMPLETED đều có thể chuyển sang CANCELED.
 *  Tiến độ thực tế của đơn CONFIRMED (UPCOMING / SHOOTING / AWAITING_SETTLEMENT)
 *  được tính tự động (derived state) theo start_time và end_time.
 *
 * Thanh toán: Thủ công (tiền mặt hoặc chuyển khoản). Không dùng cổng thanh toán.
 * Admin xác nhận đã nhận cọc qua API /confirm-deposit → booking chuyển CONFIRMED.
 * Admin xác nhận hoàn tất & tất toán qua PUT /:id/status (COMPLETED) → tự tạo Payment phần còn lại.
 *
 * LEGACY (backward-compat): CONTRACT_SENT, IN_PROGRESS, PENDING, DEPOSITED chỉ giữ để đọc & chuyển tiếp dữ liệu cũ.
 */
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const Service = require("../models/Service");
const Payment = require("../models/Payment");
const User = require("../models/User");
const OTP = require("../models/OTP");
const WebsiteImage = require("../models/WebsiteImage");
const Holiday = require("../models/Holiday");

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const moment = require("moment");
const bcrypt = require("bcryptjs");
const mailService = require("../services/mailService");
const { sendOtpEmail } = require("../services/emailSender");
const { generateQrDataUrl } = require("../utils/qrCode");
const {
  LEGACY_SHORT_CODE_REGEX,
  OBJECT_ID_REGEX,
  generateNextBookingCode,
  normalizeBookingCodeInput,
  isValidBookingCodeInput,
  formatBookingCode,
  formatBookingCodeWithHash,
  formatTransferContent,
} = require("../utils/bookingCode");
const { resolveFrontendUrl } = require("../utils/frontendUrl");
const {
  generateBookingContractPdf,
  uploadBookingContractPdf,
  resolveContractTemplateSelection,
  formatShootingSessionForContract,
} = require("../services/contractTemplateService");
const { calculateTravelEstimate, STUDIO_ORIGIN } = require("../utils/travelPricing");

// Trạng thái hợp lệ trong luồng chuẩn 4+1 (kèm legacy để tương thích dữ liệu cũ)
const BOOKING_STATUSES = [
  "REQUESTED",
  "WAITING_PAYMENT",
  "CONFIRMED",
  "COMPLETED",
  "CANCELED",
  // Legacy
  "CONTRACT_SENT",
  "IN_PROGRESS",
  "PENDING",
  "DEPOSITED",
];

// Quy tắc chuyển trạng thái hợp lệ (admin dùng updateBookingStatus)
const VALID_TRANSITIONS = {
  REQUESTED: ["WAITING_PAYMENT", "CANCELED"],
  WAITING_PAYMENT: ["CANCELED"], // Chuyển sang CONFIRMED qua API /confirm-deposit
  CONFIRMED: ["COMPLETED", "CANCELED"],
  COMPLETED: [],
  CANCELED: [],
  // Legacy (tương thích đơn cũ trong DB)
  CONTRACT_SENT: ["REQUESTED", "WAITING_PAYMENT", "CANCELED"],
  IN_PROGRESS: ["COMPLETED", "CANCELED"],
  PENDING: ["CONFIRMED", "CANCELED"],
  DEPOSITED: ["CONFIRMED", "COMPLETED", "CANCELED"],
};

// Tính tiến độ thời gian thực (derived state) cho đơn đã chốt lịch (CONFIRMED)
const computeSchedulePhase = (booking) => {
  if (!booking || !["CONFIRMED", "IN_PROGRESS", "DEPOSITED"].includes(booking.status)) {
    return null;
  }
  if (!booking.start_time) return null;
  const now = Date.now();
  const startMs = new Date(booking.start_time).getTime();
  const endMs = booking.end_time ? new Date(booking.end_time).getTime() : startMs;
  if (Number.isNaN(startMs)) return null;
  if (now < startMs) return "UPCOMING";
  if (now <= endMs) return "SHOOTING";
  return "AWAITING_SETTLEMENT";
};


// ==========================================
// COMMON HELPERS
// ==========================================

// Lấy id user hiện tại từ token, hỗ trợ cả id và _id.
const getCurrentUserId = (req) => req.user?._id || req.user?.id;

// Tạo email tạm cho khách chưa có email khi admin tạo đơn hộ.
const generateGuestEmailFromPhone = (phone) => {
  const cleanPhone = String(phone || "")
    .replace(/\s/g, "")
    .replace(/[^\d]/g, "");

  return `guest_${cleanPhone || Date.now()}@caohienstudio.local`;
};

// Chuẩn hóa thông tin khách cho cả tài khoản đã liên kết và khách đặt không cần tài khoản.
const getBookingCustomer = (booking) => {
  const account = booking?.customer_id;
  return {
    full_name: booking?.customer_full_name || account?.full_name || "Khách hàng",
    email: booking?.customer_email || account?.email || "",
    phone: booking?.customer_phone || account?.phone || "",
  };
};

// Tạo URL API truy cập/tải PDF hợp đồng qua backend (tránh lỗi 401 ACL khi truy cập trực tiếp raw URL trên Cloudinary).
const buildContractPdfApiUrl = (req, booking, { download = false } = {}) => {
  if (!booking?._id || !booking?.contract_token) return null;
  const configuredBackendUrl = process.env.BACKEND_URL
    || (req ? `${req.protocol}://${req.get("host")}` : "http://localhost:5000");
  const baseUrl = String(configuredBackendUrl).replace(/\/+$/, "");
  const apiPrefix = baseUrl.endsWith("/api") ? baseUrl : `${baseUrl}/api`;
  const versionTag = booking.updatedAt ? new Date(booking.updatedAt).getTime() : Date.now();
  return `${apiPrefix}/bookings/contract/${booking._id}/pdf?token=${encodeURIComponent(booking.contract_token)}&v=${versionTag}${download ? "&download=1" : ""}`;
};

// Lấy tổng giá trị đơn, ưu tiên total_amount của booking, fallback sang giá service.
const getTotalAmount = (booking) => {
  const bookingTotal = Number(booking?.total_amount || 0);
  const servicePrice = Number(booking?.service_id?.base_price || 0);

  if (bookingTotal > 0) return bookingTotal;
  if (servicePrice > 0) return servicePrice;
  return 0;
};

// Tính text trạng thái thanh toán hiển thị cho customer.
const getPaymentStatusText = ({ booking, totalAmount, paidAmount }) => {
  const total = Number(totalAmount || 0);
  const paid = Number(paidAmount || 0);

  if (booking.status === "CANCELED") return "Chưa thanh toán";
  if (booking.status === "COMPLETED") return "Đã tất toán";
  if (paid <= 0) return "Chưa thanh toán";
  if (total > 0 && paid >= total) return "Đã tất toán";

  return "Đã thanh toán";
};

// Tính tổng tiền đã thanh toán, còn lại và payment gần nhất của 1 booking.
const buildBookingPaymentSummary = async (booking) => {
  const payments = await Payment.find({
    reference_id: booking._id,
    reference_type: "BOOKING",
  }).sort({ createdAt: -1 });

  const totalAmount = getTotalAmount(booking);

  const successPaidAmount = payments
    .filter((payment) => payment.status === "SUCCESS")
    .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

  // Đơn hoàn thành được xem là đã tất toán để hiển thị rõ ràng cho customer.
  const paidAmount =
    booking.status === "COMPLETED" && totalAmount > 0
      ? Math.max(successPaidAmount, totalAmount)
      : successPaidAmount;

  const remainingAmount = Math.max(totalAmount - paidAmount, 0);
  const latestPayment = payments[0] || null;

  return {
    payments,
    latest_payment: latestPayment,
    total_amount: totalAmount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    payment_status_text: getPaymentStatusText({
      booking,
      totalAmount,
      paidAmount,
    }),
  };
};

// Chuẩn hóa booking trả về frontend, kèm thông tin thanh toán tổng hợp.
const buildBookingResponse = async (booking, options = {}) => {
  const bookingObj =
    typeof booking.toObject === "function" ? booking.toObject() : booking;

  const paymentSummary = await buildBookingPaymentSummary(booking);

  const result = {
    ...bookingObj,
    booking_code: formatBookingCode(bookingObj),
    schedule_phase: computeSchedulePhase(bookingObj),
    total_amount: paymentSummary.total_amount,
    paid_amount: paymentSummary.paid_amount,
    remaining_amount: paymentSummary.remaining_amount,
    payment_status_text: paymentSummary.payment_status_text,
    latest_payment: paymentSummary.latest_payment,
  };

  if (options.includePayments) {
    result.payments = paymentSummary.payments;
  }

  return result;
};

// Gắn số tiền đã thanh toán thực tế (paid_amount) vào object booking khi sinh PDF cho đơn CONFIRMED / COMPLETED
// để PDF luôn hiển thị đúng khoản đã cọc/đã thu và số tiền còn lại khớp 100% với bảng Payment.
const attachActualPaidForContract = async (booking) => {
  if (!booking || !["CONFIRMED", "COMPLETED"].includes(booking.status)) return booking;
  const paymentSummary = await buildBookingPaymentSummary(booking);
  const plain = typeof booking.toObject === "function" ? booking.toObject() : { ...booking };
  return {
    ...plain,
    paid_amount: paymentSummary.paid_amount,
  };
};

const VALID_RESCHEDULE_REASON_TYPES = ["NONE", "WEATHER_FORCE_MAJEURE", "CUSTOMER_REQUEST"];
const VALID_ADJUSTMENT_TYPES = new Set([
  "SERVICE_ADDED",
  "SERVICE_REMOVED",
  "LOCATION_CHANGED",
  "TRAVEL_SURCHARGE",
  "SCHEDULE_CHANGED",
  "RESCHEDULE_SURCHARGE",
  "TOTAL_ADJUSTED",
  "CONTRACT_NOTE",
]);

const sanitizeAdjustmentsInput = (items) => {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item.label === "string" && item.label.trim())
    .slice(0, 15)
    .map((item) => ({
      type: VALID_ADJUSTMENT_TYPES.has(item.type) ? item.type : "TOTAL_ADJUSTED",
      label: String(item.label).trim(),
      detail: String(item.detail ?? "").trim(),
      before: String(item.before ?? "").trim(),
      after: String(item.after ?? "").trim(),
      amount_delta: Number.isFinite(Number(item.amount_delta)) ? Number(item.amount_delta) : 0,
    }));
};

// Chuyển các đơn PENDING quá hạn sang CANCELED và payment PENDING sang EXPIRED.
// (Chỉ dùng cho luồng legacy PENDING)
const markExpiredPendingBookings = async (customerId = null) => {
  const query = {
    status: "PENDING",
    $or: [
      { expires_at: { $lte: new Date() } },
      { expires_at: null },
      { expires_at: { $exists: false } },
    ],
  };

  if (customerId) {
    query.customer_id = customerId;
  }

  const expiredBookingIds = await Booking.find(query).distinct("_id");

  if (expiredBookingIds.length === 0) return;

  await Booking.updateMany(
    { _id: { $in: expiredBookingIds } },
    { status: "CANCELED" },
  );

  await Payment.updateMany(
    {
      reference_type: "BOOKING",
      reference_id: { $in: expiredBookingIds },
      status: "PENDING",
    },
    { status: "EXPIRED" },
  );
};

// ==========================================
// SESSION-BASED & TIMETABLE SCHEDULING HELPERS
// ==========================================

const STUDIO_LOCATION = "Cao Hiển Studio";

const VALID_SHOOTING_SESSIONS = ["MORNING", "AFTERNOON", "EVENING", "FULL_DAY", "CUSTOM"];

// Map buổi chụp sang giờ bắt đầu/kết thúc mặc định (giờ địa phương VN, UTC+7)
const SESSION_TIME_MAP = {
  MORNING: { startHour: 8, startMin: 0, endHour: 12, endMin: 0 },
  AFTERNOON: { startHour: 13, startMin: 0, endHour: 17, endMin: 0 },
  EVENING: { startHour: 17, startMin: 30, endHour: 21, endMin: 30 },
  FULL_DAY: { startHour: 8, startMin: 0, endHour: 17, endMin: 0 },
  CUSTOM: { startHour: 8, startMin: 0, endHour: 12, endMin: 0 },
};

// Các buổi bị trùng nhau theo logic conflict truyền thống
const SESSION_CONFLICT_MAP = {
  MORNING: ["MORNING", "FULL_DAY"],
  AFTERNOON: ["AFTERNOON", "FULL_DAY"],
  EVENING: ["EVENING"],
  FULL_DAY: ["MORNING", "AFTERNOON", "FULL_DAY"],
  CUSTOM: [],
};

// Parse chuỗi giờ "HH:mm" thành { hour, minute }
const parseTimeHHmm = (timeStr) => {
  if (!timeStr || typeof timeStr !== "string") return null;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
};

// Tính start_time và end_time từ ngày chụp + buổi chụp + giờ tùy chỉnh (nếu có)
const getSessionTimes = (shootDateStr, session, customStartStr = null, customEndStr = null) => {
  const effectiveSession = session || "MORNING";
  const times = SESSION_TIME_MAP[effectiveSession];
  if (!times) throw new Error(`Buổi chụp không hợp lệ: ${session}`);

  const parsedStart = parseTimeHHmm(customStartStr);
  const parsedEnd = parseTimeHHmm(customEndStr);

  const startHour = parsedStart ? parsedStart.hour : times.startHour;
  const startMin = parsedStart ? parsedStart.minute : times.startMin;
  const endHour = parsedEnd ? parsedEnd.hour : times.endHour;
  const endMin = parsedEnd ? parsedEnd.minute : times.endMin;

  const startDate = moment.utc(shootDateStr).utcOffset(7, true)
    .hour(startHour).minute(startMin).second(0).millisecond(0)
    .utc().toDate();
  let endDate = moment.utc(shootDateStr).utcOffset(7, true)
    .hour(endHour).minute(endMin).second(0).millisecond(0)
    .utc().toDate();

  if (endDate <= startDate) {
    throw new Error("Giờ kết thúc phải lớn hơn giờ bắt đầu.");
  }

  const isCustom =
    effectiveSession === "CUSTOM" ||
    startHour !== times.startHour ||
    startMin !== times.startMin ||
    endHour !== times.endHour ||
    endMin !== times.endMin;

  return { startDate, endDate, isCustom };
};

// Gợi ý thời gian cộng thêm (phút) cho việc di chuyển của đơn ngoại cảnh dựa trên cự ly OSRM
const getSuggestedTravelBufferMinutes = (distanceKm, shootingType) => {
  if (shootingType !== "OUTDOOR") return 0;
  const km = Number(distanceKm || 0);
  if (!Number.isFinite(km) || km <= 15) return 0;
  if (km <= 40) return 60;   // +1h
  if (km <= 80) return 120;  // +2h
  if (km <= 130) return 180; // +3h (VD: TP.HCM, Cần Thơ...)
  if (km <= 200) return 240; // +4h
  return 300;                // +5h
};

// Trạng thái booking còn hiệu lực (chiếm lịch)
const ACTIVE_STATUSES_FOR_CONFLICT = [
  "REQUESTED",
  "CONTRACT_SENT",
  "WAITING_PAYMENT",
  "CONFIRMED",
  "IN_PROGRESS",
  "DEPOSITED",
];

// Kiểm tra một ngày (YYYY-MM-DD) có rơi vào ngày nghỉ tạm đóng cửa (is_closed: true) của Studio không
const findClosedHolidayForDate = async (shootDateStr) => {
  const closedHolidays = await Holiday.find({ is_active: true, is_closed: true }).lean();
  const targetMmDd = shootDateStr.slice(5);
  return closedHolidays.find((holiday) => {
    if (!holiday.start_date || !holiday.end_date) return false;
    if (holiday.is_recurring_yearly) {
      const startMmDd = String(holiday.start_date).slice(5);
      const endMmDd = String(holiday.end_date).slice(5);
      if (startMmDd <= endMmDd) {
        return targetMmDd >= startMmDd && targetMmDd <= endMmDd;
      }
      // Khoảng lặp qua giao thừa (VD: 12-30 → 01-02)
      return targetMmDd >= startMmDd || targetMmDd <= endMmDd;
    }
    return shootDateStr >= holiday.start_date && shootDateStr <= holiday.end_date;
  }) || null;
};

// Query dùng chung: chỉ các đơn chưa hủy/chưa hoàn thành mới chiếm lịch.
const activeStatusQuery = {
  $or: ACTIVE_STATUSES_FOR_CONFLICT.map(s => ({ status: s }))
};

// Kiểm tra xung đột khung giờ thực tế [startDate, endDate] trong cùng ngày
const findTimeOverlapConflicts = async ({ shootDateStr, startDate, endDate, shootingType, excludeBookingId }) => {
  const query = {
    ...buildDateQuery(shootDateStr),
    ...activeStatusQuery,
    start_time: { $lt: endDate },
    end_time: { $gt: startDate },
  };
  if (shootingType) query.shooting_type = shootingType;
  if (excludeBookingId) query._id = { $ne: excludeBookingId };
  return Booking.find(query)
    .populate("service_id", "name")
    .populate("customer_id", "full_name phone")
    .sort({ start_time: 1 });
};

// Kiểm tra trùng lịch STUDIO theo buổi
// Chỉ check đơn STUDIO cùng ngày có session conflict
const findStudioSessionConflict = async ({ shootDateStr, session, excludeBookingId }) => {
  const conflictSessions = SESSION_CONFLICT_MAP[session];
  if (!conflictSessions || conflictSessions.length === 0) return null;

  const query = {
    shooting_type: "STUDIO",
    shooting_session: { $in: conflictSessions },
    ...buildDateQuery(shootDateStr),
    ...activeStatusQuery,
  };
  if (excludeBookingId) query._id = { $ne: excludeBookingId };
  return Booking.findOne(query).populate("service_id", "name");
};

// Kiểm tra trùng lịch OUTDOOR theo buổi
const findOutdoorSessionConflict = async ({ shootDateStr, session, excludeBookingId }) => {
  const conflictSessions = SESSION_CONFLICT_MAP[session];
  if (!conflictSessions || conflictSessions.length === 0) return null;

  const query = {
    shooting_type: "OUTDOOR",
    shooting_session: { $in: conflictSessions },
    ...buildDateQuery(shootDateStr),
    ...activeStatusQuery,
  };
  if (excludeBookingId) query._id = { $ne: excludeBookingId };
  return Booking.findOne(query).populate("service_id", "name");
};

// Helper: build query theo ngày chụp (dựa vào start_time trong UTC)
const buildDateQuery = (shootDateStr) => {
  // shootDate là YYYY-MM-DD VN time → range UTC
  const dayStart = moment.utc(shootDateStr).utcOffset(7, true).startOf("day").utc().toDate();
  const dayEnd = moment.utc(shootDateStr).utcOffset(7, true).endOf("day").utc().toDate();
  return {
    start_time: { $gte: dayStart, $lte: dayEnd },
  };
};




// Tạo payload lỗi khi có xung đột lịch.
const sendConflictResponse = (res, conflictBooking, message) => {
  return res.status(409).json({
    message,
    conflict: {
      booking_id: conflictBooking._id,
      start_time: conflictBooking.start_time,
      end_time: conflictBooking.end_time,
      shooting_type: conflictBooking.shooting_type,
      shooting_session: conflictBooking.shooting_session,
      service: conflictBooking.service_id?.name,
    },
  });
};


// ==========================================
// CUSTOMER FUNCTIONS — LUỒNG MỚI
// ==========================================

// Customer gửi yêu cầu đặt lịch theo buổi (MORNING/AFTERNOON/FULL_DAY).
// Booking được tạo trạng thái REQUESTED, admin sẽ xử lý sau.
exports.createBookingRequest = async (req, res) => {
  try {
    // Guard: admin không được tạo đơn qua luồng khách hàng
    if (req.user?.isSuperAdmin || req.user?.role === "ADMIN") {
      return res.status(403).json({
        message:
          "Tài khoản quản trị không thể đặt lịch qua luồng khách hàng. Vui lòng dùng chức năng 'Tạo đơn đặt hộ' trong trang quản lý.",
        code: "ADMIN_NOT_ALLOWED",
      });
    }

    const {
      service_id,
      original_service_ids,
      extra_service_ids,
      shoot_date,       // YYYY-MM-DD (VN time)
      shooting_type,    // "STUDIO" | "OUTDOOR"
      shooting_session, // Tùy chọn; studio sẽ chốt sau khi liên hệ khách.
      location,
      destination_id,
      destination_coordinates,
      travel_estimate,
      note,
      customer_name,
      customer_phone,
      customer_email,
      guest_otp,
    } = req.body;

    // Validate bắt buộc
    if (!service_id) {
      return res.status(400).json({ message: "Thiếu gói dịch vụ" });
    }
    if (!shoot_date) {
      return res.status(400).json({ message: "Thiếu ngày chụp (shoot_date)" });
    }
    if (!shooting_type || !["STUDIO", "OUTDOOR"].includes(shooting_type)) {
      return res.status(400).json({ message: "Hình thức chụp không hợp lệ. Chọn STUDIO hoặc OUTDOOR." });
    }
    if (shooting_type === "OUTDOOR" && !String(location || "").trim()) {
      return res.status(400).json({ message: "Vui lòng nhập địa điểm chụp ngoại cảnh." });
    }
    if (shooting_session && !VALID_SHOOTING_SESSIONS.includes(shooting_session)) {
      return res.status(400).json({ message: "Buổi chụp không hợp lệ." });
    }
    const customerId = getCurrentUserId(req);

    let accountCustomer = null;
    let guestCustomer = null;
    if (customerId) {
      accountCustomer = await User.findById(customerId).select("full_name email phone role is_active");
      if (accountCustomer?.role === "ADMIN") {
        return res.status(403).json({
          message:
            "Tài khoản quản trị không thể đặt lịch qua luồng khách hàng. Vui lòng dùng chức năng 'Tạo đơn đặt hộ' trong trang quản lý.",
          code: "ADMIN_NOT_ALLOWED",
        });
      }
      if (!accountCustomer || accountCustomer.role !== "CUSTOMER" || !accountCustomer.is_active) {
        return res.status(401).json({ message: "Tài khoản không hợp lệ hoặc đã bị khóa." });
      }
    } else {
      const normalizedEmail = String(customer_email || "").trim().toLowerCase();
      const normalizedName = String(customer_name || "").trim();
      const normalizedPhone = String(customer_phone || "").trim();
      if (!normalizedName || !normalizedPhone || !normalizedEmail || !guest_otp) {
        return res.status(400).json({ message: "Vui lòng nhập họ tên, số điện thoại, email và xác minh email bằng OTP." });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ message: "Email không hợp lệ." });
      }
      if (!/^0[0-9]{9,10}$/.test(normalizedPhone)) {
        return res.status(400).json({ message: "Số điện thoại cần bắt đầu bằng 0 và có 10–11 chữ số." });
      }
      const otpRecord = await OTP.findOne({
        email: normalizedEmail,
        otp: String(guest_otp).trim(),
        createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
      });
      if (!otpRecord) {
        return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn. Vui lòng xác minh lại email." });
      }
      guestCustomer = {
        full_name: normalizedName,
        email: normalizedEmail,
        phone: normalizedPhone,
      };
      // Nếu email đã xác thực OTP khớp tài khoản CUSTOMER có sẵn, tự liên kết đơn để khách xem được khi đăng nhập
      const existingCustomer = await User.findOne({
        email: normalizedEmail,
        role: "CUSTOMER",
        is_active: true,
      }).select("_id");
      if (existingCustomer) {
        guestCustomer.linkedCustomerId = existingCustomer._id;
      }
    }

    // Kiểm tra đơn đang xử lý
    const resolvedCustomerId = customerId || guestCustomer?.linkedCustomerId || null;
    const customerBookingFilter = resolvedCustomerId
      ? {
          $or: [
            { customer_id: resolvedCustomerId },
            { customer_email: (accountCustomer?.email || guestCustomer?.email || "").toLowerCase() },
          ],
        }
      : { customer_email: guestCustomer.email };
    const activeBooking = await Booking.findOne({
      ...customerBookingFilter,
      status: { $in: ["REQUESTED", "CONTRACT_SENT", "WAITING_PAYMENT", "CONFIRMED", "IN_PROGRESS", "PENDING", "DEPOSITED"] },
    });

    if (activeBooking) {
      return res.status(400).json({
        message: `Bạn đang có một đơn đặt lịch (mã: ${formatBookingCodeWithHash(activeBooking)}) đang được xử lý. Vui lòng hoàn thành hoặc hủy đơn cũ trước khi đặt lịch mới.`,
        code: "HAS_PENDING_BOOKING",
        booking_id: activeBooking._id,
        booking_code: formatBookingCode(activeBooking),
      });
    }

    // original_service_ids contains every selected main package; service_id is the primary one.
    // Keep the primary first and normalize duplicates before validating/pricing.
    const requestedMainIds = Array.isArray(original_service_ids) && original_service_ids.length > 0
      ? original_service_ids
      : [service_id];
    const mainServiceIds = [...new Set([service_id, ...requestedMainIds].map((id) => String(id || "")).filter(Boolean))];
    const foundMainServices = await Service.find({
      _id: { $in: mainServiceIds },
      is_active: true,
    });
    if (foundMainServices.length !== mainServiceIds.length) {
      return res.status(404).json({ message: "Một hoặc nhiều gói dịch vụ chính không hợp lệ hoặc đã ngừng cung cấp" });
    }
    const mainServiceById = new Map(foundMainServices.map((item) => [String(item._id), item]));
    const mainServices = mainServiceIds.map((id) => mainServiceById.get(id));
    const service = mainServices[0];

    // Validate gói đi kèm
    let validatedAddonIds = [];
    let addonTotalPrice = 0;

    // Older clients also placed secondary main packages in extra_service_ids.
    // Ignore those duplicates so the field and stored data contain add-ons only.
    const mainServiceIdSet = new Set(mainServiceIds);
    const requestedAddonIds = Array.isArray(extra_service_ids)
      ? [...new Set(extra_service_ids.map((id) => String(id || "")).filter((id) => id && !mainServiceIdSet.has(id)))]
      : [];
    if (requestedAddonIds.length > 0) {
      const addonServices = await Service.find({
        _id: { $in: requestedAddonIds },
        is_active: true,
      });

      if (addonServices.length !== requestedAddonIds.length) {
        return res.status(400).json({ message: "Một hoặc nhiều gói đi kèm không hợp lệ" });
      }

      const addonServiceById = new Map(addonServices.map((item) => [String(item._id), item]));
      validatedAddonIds = requestedAddonIds.map((id) => addonServiceById.get(id)._id);
      addonTotalPrice = addonServices.reduce((sum, s) => sum + Number(s.base_price || 0), 0);
    }

    // Nếu khách chưa chốt buổi, lưu ngày đề xuất theo trọn ngày; ngày/giờ cụ thể
    // sẽ được studio cập nhật sau khi trao đổi với khách.
    let startDate, endDate;
    try {
      const parsedShootDate = moment.utc(shoot_date, "YYYY-MM-DD", true);
      if (!parsedShootDate.isValid()) {
        return res.status(400).json({ message: "Ngày chụp không hợp lệ." });
      }
      const requestedDay = moment.utc(shoot_date, "YYYY-MM-DD").utcOffset(7, true);
      if (requestedDay.isBefore(moment().utcOffset(7).startOf("day"))) {
        return res.status(400).json({ message: "Không thể đặt lịch trong quá khứ" });
      }
      const closedHoliday = await findClosedHolidayForDate(shoot_date);
      if (closedHoliday) {
        return res.status(400).json({
          message: `Studio tạm nghỉ vào ngày này (${closedHoliday.name}). Vui lòng chọn ngày khác.`,
          code: "STUDIO_CLOSED_HOLIDAY",
        });
      }
      if (shooting_session) {
        const times = getSessionTimes(shoot_date, shooting_session);
        startDate = times.startDate;
        endDate = times.endDate;
      } else {
        // Mặc định xếp tạm vào khung giờ sáng 08:00 - 12:00 trên Thời khóa biểu để Admin nhìn thấy ngay và gọi tư vấn chốt giờ
        startDate = requestedDay.clone().hour(8).minute(0).second(0).millisecond(0).utc().toDate();
        endDate = requestedDay.clone().hour(12).minute(0).second(0).millisecond(0).utc().toDate();
      }
    } catch (e) {
      return res.status(400).json({ message: e.message });
    }

    // Kiểm tra ngày không trong quá khứ
    if (shooting_session && startDate < new Date()) {
      return res.status(400).json({ message: "Không thể đặt lịch trong quá khứ" });
    }

    // Chỉ giữ kiểm tra xung đột cho các request legacy có buổi chụp.
    if (shooting_session && shooting_type === "STUDIO") {
      const conflict = await findStudioSessionConflict({ shootDateStr: shoot_date, session: shooting_session });
      if (conflict) {
        return sendConflictResponse(res, conflict,
          `Studio đã có lịch buổi ${shooting_session === "MORNING" ? "sáng" : shooting_session === "AFTERNOON" ? "chiều" : "cả ngày"} trong ngày này.`);
      }
    } else if (shooting_session && shooting_type === "OUTDOOR") {
      const conflict = await findOutdoorSessionConflict({ shootDateStr: shoot_date, session: shooting_session });
      if (conflict) {
        return sendConflictResponse(res, conflict,
          `Ekip ngoại cảnh đã có lịch buổi ${shooting_session === "MORNING" ? "sáng" : shooting_session === "AFTERNOON" ? "chiều" : "cả ngày"} trong ngày này.`);
      }
    }

    let travelEstimate = {
      destinationId: "",
      distanceKm: null,
      surchargeAmount: 0,
      surchargeText: "Không áp dụng",
      requiresQuote: false,
      status: "NOT_APPLICABLE",
      source: "",
    };
    if (shooting_type === "OUTDOOR") {
      try {
        travelEstimate = await calculateTravelEstimate({
          destinationId: destination_id || "ben-tre",
          destinationCoordinates: destination_coordinates,
          hasCustomLocation: Boolean(String(location || "").trim()),
        });
      } catch (estimateError) {
        return res.status(400).json({ message: estimateError.message || "Khu vực chụp không hợp lệ." });
      }

      if (travel_estimate) {
        const quoteStateChanged = Boolean(travel_estimate.requiresQuote) !== Boolean(travelEstimate.requiresQuote);
        const surchargeChanged = !travelEstimate.requiresQuote &&
          Number(travel_estimate.surchargeAmount || 0) !== Number(travelEstimate.surchargeAmount || 0);
        const distanceChanged = travel_estimate.distanceKm != null && travelEstimate.distanceKm != null &&
          Number(travel_estimate.distanceKm) !== Number(travelEstimate.distanceKm);
        if (quoteStateChanged || surchargeChanged || distanceChanged) {
          return res.status(409).json({
            code: "TRAVEL_ESTIMATE_CHANGED",
            message: "Tuyến đường hoặc phụ thu vừa thay đổi. Vui lòng kiểm tra lại mức mới trước khi gửi yêu cầu.",
            travel_estimate: travelEstimate,
          });
        }
      }
    }

    const travelSurchargeAmount = travelEstimate.requiresQuote ? 0 : Number(travelEstimate.surchargeAmount || 0);
    const mainServiceTotal = mainServices.reduce((sum, item) => sum + Number(item.base_price || 0), 0);
    const totalAmount = mainServiceTotal + addonTotalPrice + travelSurchargeAmount;
    const depositPercent = 30;
    const depositAmount = Math.round((totalAmount * depositPercent) / 100);
    const finalLocation = shooting_type === "STUDIO" ? STUDIO_LOCATION : String(location || "").trim();

    const generatedBookingCode = await generateNextBookingCode();

    const newBooking = new Booking({
      booking_code: generatedBookingCode,
      customer_id: resolvedCustomerId,
      customer_full_name: accountCustomer?.full_name || guestCustomer?.full_name,
      customer_email: accountCustomer?.email || guestCustomer?.email,
      customer_phone: accountCustomer?.phone || guestCustomer?.phone,
      service_id: service._id,
      original_service_ids: mainServices.map((item) => item._id),
      extra_service_ids: validatedAddonIds,
      shooting_type,
      shooting_session,
      start_time: startDate,
      end_time: endDate,
      location: finalLocation,
      travel_destination_id: shooting_type === "OUTDOOR" ? (destination_id || "ben-tre") : "",
      travel_distance_km: travelEstimate.distanceKm,
      travel_surcharge_amount: travelSurchargeAmount,
      travel_surcharge_status: shooting_type === "OUTDOOR"
        ? (travelEstimate.requiresQuote ? "QUOTE_REQUIRED" : "ESTIMATED")
        : "NOT_APPLICABLE",
      travel_pricing_source: travelEstimate.source || "",
      travel_origin_label: shooting_type === "OUTDOOR" ? STUDIO_ORIGIN.label : "",
      travel_origin_coordinates: shooting_type === "OUTDOOR"
        ? { lat: STUDIO_ORIGIN.lat, lon: STUDIO_ORIGIN.lon }
        : { lat: null, lon: null },
      travel_destination_coordinates: destination_coordinates || { lat: null, lon: null },
      note: String(note || "").trim(),
      total_amount: totalAmount,
      deposit_percent: depositPercent,
      deposit_amount: depositAmount,
      status: "REQUESTED",
    });

    const booking = await newBooking.save();
    if (guestCustomer?.email) {
      await OTP.deleteMany({ email: guestCustomer.email });
    }

    // 1. Khi khách gửi yêu cầu -> Gửi song song 2 email: xác nhận cho khách & thông báo cho admin
    try {
      const populatedBooking = await Booking.findById(booking._id)
        .populate("customer_id", "full_name email phone")
        .populate("original_service_ids", "name base_price")
        .populate("service_id", "name base_price")
        .populate("extra_service_ids", "name base_price");
      if (populatedBooking) {
        const customerInfo = getBookingCustomer(populatedBooking);
        Promise.allSettled([
          mailService.sendBookingSuccessEmail(populatedBooking, customerInfo),
          mailService.sendBookingSuccessToAdminEmail(populatedBooking, customerInfo),
        ]).catch((err) => console.error("Lỗi gửi email khi khách gửi yêu cầu đặt lịch:", err));
      }
    } catch (mailErr) {
      console.error("Lỗi chuẩn bị email yêu cầu đặt lịch:", mailErr.message);
    }

    return res.status(201).json({
      message: "Yêu cầu đặt lịch đã được gửi thành công. Studio sẽ liên hệ để tư vấn và chốt buổi, giờ chụp.",
      booking_id: booking._id,
      booking_code: formatBookingCode(booking),
      status: booking.status,
      travel_estimate: travelEstimate,
    });
  } catch (error) {
    console.error("Create booking request error:", error);
    return res.status(500).json({
      message: "Lỗi khởi tạo yêu cầu đặt lịch",
      error: error.message,
    });
  }
};

// Báo giá phụ thu để khách xem ngay trong trang đặt lịch.
exports.getTravelEstimate = async (req, res) => {
  try {
    const { destination_id, destination_coordinates, has_custom_location } = req.body || {};
    const estimate = await calculateTravelEstimate({
      destinationId: destination_id,
      destinationCoordinates: destination_coordinates,
      hasCustomLocation: Boolean(has_custom_location),
    });
    return res.json(estimate);
  } catch (error) {
    return res.status(400).json({ message: error.message || "Không thể tính phụ thu di chuyển." });
  }
};

// Customer lấy toàn bộ đơn của chính mình.
exports.getMyBookings = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin || req.user?.role === "ADMIN") {
      return res.status(403).json({
        message: "Tài khoản quản trị vui lòng xem danh sách đơn tại trang Quản lý đơn đặt lịch.",
        code: "ADMIN_NOT_ALLOWED",
      });
    }

    const customerId = getCurrentUserId(req);
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({ message: "Phiên đăng nhập không hợp lệ." });
    }

    // Vẫn xử lý PENDING cũ để backward-compatible
    await markExpiredPendingBookings(customerId);

    const bookings = await Booking.find({ customer_id: customerId })
      .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price")
      .sort({ createdAt: -1 });

    const result = await Promise.all(
      bookings.map((booking) => buildBookingResponse(booking)),
    );

    return res.status(200).json(result);
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi lấy danh sách đơn",
      error: error.message,
    });
  }
};

// Customer xem chi tiết một đơn của chính mình.
exports.getBookingDetail = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin || req.user?.role === "ADMIN") {
      return res.status(403).json({
        message: "Tài khoản quản trị vui lòng xem chi tiết đơn tại trang Quản trị.",
        code: "ADMIN_NOT_ALLOWED",
      });
    }
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }
    const customerId = getCurrentUserId(req);
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({ message: "Phiên đăng nhập không hợp lệ." });
    }

    await markExpiredPendingBookings(customerId);

    const booking = await Booking.findOne({
      _id: req.params.id,
      customer_id: customerId,
    })
      .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price");

    if (!booking) {
      return res.status(404).json({
        message: "Không tìm thấy đơn đặt lịch",
      });
    }

    const result = await buildBookingResponse(booking, {
      includePayments: true,
    });

    return res.status(200).json({
      booking: result,
      payments: result.payments,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi lấy chi tiết đơn",
      error: error.message,
    });
  }
};

// Customer kiểm tra nhanh trạng thái đơn/thanh toán.
exports.checkPaymentStatus = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin || req.user?.role === "ADMIN") {
      return res.status(403).json({
        message: "Tài khoản quản trị không sử dụng endpoint kiểm tra đơn của khách hàng.",
        code: "ADMIN_NOT_ALLOWED",
      });
    }
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }
    const customerId = getCurrentUserId(req);
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({ message: "Phiên đăng nhập không hợp lệ." });
    }

    await markExpiredPendingBookings(customerId);

    const booking = await Booking.findOne({
      _id: req.params.id,
      customer_id: customerId,
    });

    if (!booking) {
      return res.status(404).json({
        message: "Không tìm thấy đơn đặt lịch",
      });
    }

    const result = await buildBookingResponse(booking);

    return res.status(200).json({
      status: result.status,
      payment_status: result.latest_payment?.status || "PENDING",
      payment_status_text: result.payment_status_text,
      total_amount: result.total_amount,
      paid_amount: result.paid_amount,
      remaining_amount: result.remaining_amount,
      expires_at: result.expires_at,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi lấy trạng thái thanh toán",
      error: error.message,
    });
  }
};

// Customer hủy đơn khi còn REQUESTED hoặc đang chờ cọc (bao gồm trạng thái legacy).
exports.cancelMyBooking = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin || req.user?.role === "ADMIN") {
      return res.status(403).json({
        message: "Tài khoản quản trị không thể hủy đơn qua luồng khách hàng.",
        code: "ADMIN_NOT_ALLOWED",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }

    const customerId = getCurrentUserId(req);

    const booking = await Booking.findOne({
      _id: req.params.id,
      customer_id: customerId,
    })
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name phone email");

    if (!booking) {
      return res.status(404).json({
        message: "Không tìm thấy đơn đặt lịch",
      });
    }

    const cancelableStatuses = ["REQUESTED", "WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"];

    if (!cancelableStatuses.includes(booking.status)) {
      return res.status(400).json({
        message: "Chỉ có thể hủy đơn đang ở trạng thái chờ xử lý hoặc đã gửi hợp đồng",
      });
    }

    const previousStatus = booking.status;
    const cancelReason = String(req.body?.reason || req.body?.cancel_reason || "").trim();
    booking.status = "CANCELED";
    booking.cancel_reason = cancelReason;
    await booking.save();

    // Hủy payment nếu có
    await Payment.updateMany(
      {
        reference_id: booking._id,
        reference_type: "BOOKING",
        status: "PENDING",
      },
      { status: "FAILED" },
    );

    // Mục 5: Gửi thông báo hủy về cả Khách hàng và Admin (kèm lý do hủy nếu có)
    const emailNotification = await mailService.sendBookingCanceledEmails(
      booking,
      getBookingCustomer(booking),
      {
        canceledBy: "CUSTOMER",
        previousStatus,
        reason: cancelReason,
      },
    );

    const result = await buildBookingResponse(booking, {
      includePayments: true,
    });

    return res.status(200).json({
      message: "Hủy yêu cầu đặt lịch thành công",
      booking: result,
      email_notification: emailNotification,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi hủy đơn đặt lịch",
      error: error.message,
    });
  }
};

// ==========================================
// HỢP ĐỒNG — CONTRACT
// ==========================================

// Public/Customer xem hợp đồng bằng token. Không cần đăng nhập.
exports.getContractByToken = async (req, res) => {
  try {
    const { bookingId } = req.params;
    const { token } = req.query;

    if (!token) {
      return res.status(400).json({ message: "Thiếu token xác thực hợp đồng" });
    }
    if (!mongoose.Types.ObjectId.isValid(bookingId)) {
      return res.status(404).json({ message: "Hợp đồng không tồn tại hoặc link đã hết hạn" });
    }

    const booking = await Booking.findOne({
      _id: bookingId,
      contract_token: token,
    })
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name phone email");

    if (!booking) {
      return res.status(404).json({ message: "Hợp đồng không tồn tại hoặc link đã hết hạn" });
    }

    if (booking.status === "CANCELED") {
      return res.status(400).json({ message: "Đơn đặt lịch này đã bị hủy" });
    }

    const paymentSummary = await buildBookingPaymentSummary(booking);
    const bookingObj = booking.toObject();
    bookingObj.booking_code = formatBookingCode(bookingObj);
    bookingObj.customer_id = getBookingCustomer(booking);
    bookingObj.total_amount = paymentSummary.total_amount;
    bookingObj.paid_amount = paymentSummary.paid_amount;
    bookingObj.remaining_amount = paymentSummary.remaining_amount;
    bookingObj.payment_status_text = paymentSummary.payment_status_text;
    bookingObj.latest_payment = paymentSummary.latest_payment
      ? {
          payment_method: paymentSummary.latest_payment.payment_method,
          paid_at: paymentSummary.latest_payment.paid_at,
          amount: paymentSummary.latest_payment.amount,
          status: paymentSummary.latest_payment.status,
        }
      : null;
    delete bookingObj.contract_token;

    // Lấy QR thanh toán mặc định của Studio từ DB (do Admin upload trong Cài đặt)
    const qrImage = await WebsiteImage.findOne({ page: "SETTINGS", key: "payment_qr" });
    const paymentQrUrl = qrImage?.imageUrl || process.env.PAYMENT_QR_URL || "";

    // PDF hợp đồng phân phối qua endpoint backend
    const pdfUrl = buildContractPdfApiUrl(req, booking);

    return res.status(200).json({
      booking: bookingObj,
      pdf_url: pdfUrl,
      payment_qr_url: paymentQrUrl,
      already_confirmed: ["CONFIRMED", "IN_PROGRESS", "COMPLETED"].includes(booking.status),
    });
  } catch (error) {
    console.error("Get contract by token error:", error);
    return res.status(500).json({
      message: "Lỗi lấy thông tin hợp đồng",
      error: error.message,
    });
  }
};

// Public PDF delivery through the API ensures browsers receive an inline application/pdf response.
exports.getContractPdfByToken = async (req, res) => {
  try {
    const { bookingId } = req.params;
    const { token, download } = req.query;
    if (!token) return res.status(400).json({ message: "Thiếu token xác thực hợp đồng." });

    if (!mongoose.isValidObjectId(bookingId)) {
      return res.status(400).json({ message: "Mã đơn hàng không hợp lệ." });
    }

    const booking = await Booking.findOne({ _id: bookingId, contract_token: token })
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");
    if (!booking) return res.status(404).json({ message: "Hợp đồng không tồn tại hoặc link đã hết hạn." });
    if (booking.status === "CANCELED") return res.status(400).json({ message: "Đơn đặt lịch này đã bị hủy." });

    let pdfBuffer = null;

    if (booking.contract_file_url && String(booking.contract_file_url).startsWith("http")) {
      try {
        const fileUrl = new URL(booking.contract_file_url);
        if (fileUrl.hostname === "res.cloudinary.com" && !fileUrl.pathname.toLowerCase().endsWith(".pdf")) {
          const fileResponse = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) });
          if (fileResponse.ok) {
            const candidate = Buffer.from(await fileResponse.arrayBuffer());
            if (candidate.length > 4 && candidate.subarray(0, 5).toString("ascii") === "%PDF-") {
              pdfBuffer = candidate;
            }
          }
        }
      } catch (fetchErr) {
        console.warn("[getContractPdfByToken] Không tải được từ Cloudinary, chuyển sang sinh trực tiếp từ template:", fetchErr.message);
      }
    }

    if (!pdfBuffer) {
      const contractDoc = await attachActualPaidForContract(booking);
      const generated = await generateBookingContractPdf(contractDoc);
      pdfBuffer = generated.buffer;
      const bookingCode = formatBookingCode(booking);
      const generatedFileName = booking.contract_original_name || `Hop-dong-${bookingCode}.pdf`;
      uploadBookingContractPdf(pdfBuffer, bookingCode)
        .then(async (uploaded) => {
          if (uploaded?.secure_url) {
            await Booking.updateOne(
              { _id: booking._id },
              {
                $set: {
                  contract_file_url: uploaded.secure_url,
                  contract_original_name: generatedFileName,
                },
              },
            );
          }
        })
        .catch((err) => console.error("[getContractPdfByToken] Lỗi cập nhật lại file hợp đồng lên Cloudinary:", err.message));
    }

    const fileName = String(booking.contract_original_name || `Hop-dong-${formatBookingCode(booking)}.pdf`)
      .replace(/[\r\n"]+/g, "_");
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `${download === "1" ? "attachment" : "inline"}; filename="${fileName}"`);
    res.set("Cache-Control", "private, no-store");
    res.set("X-Content-Type-Options", "nosniff");
    return res.send(pdfBuffer);
  } catch (error) {
    console.error("Get contract PDF by token error:", error);
    return res.status(error.statusCode || 500).json({ message: error.message || "Không thể tải file PDF hợp đồng." });
  }
};

// Khách xác nhận hợp đồng. Chuyển booking sang WAITING_PAYMENT.
// Không tạo link thanh toán — khách thanh toán thủ công (tiền mặt/chuyển khoản).
exports.confirmContract = async (req, res) => {
  try {
    const { id } = req.params;
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({ message: "Thiếu token xác thực hợp đồng" });
    }

    const booking = await Booking.findOne({
      _id: id,
      contract_token: token,
    })
      .populate("customer_id")
      .populate("original_service_ids", "name base_price").populate("service_id", "name")
      .populate("extra_service_ids", "name");

    if (!booking) {
      return res.status(404).json({ message: "Hợp đồng không tồn tại hoặc token không đúng" });
    }

    if (booking.status === "CANCELED") {
      return res.status(400).json({ message: "Đơn đặt lịch này đã bị hủy" });
    }

    // Đã thanh toán và xác nhận trước đó
    if (booking.status === "CONFIRMED") {
      return res.status(200).json({
        message: "Hợp đồng đã được xác nhận và studio đã ghi nhận thanh toán cọc trước đó",
        already_paid: true,
        booking_status: booking.status,
      });
    }

    // Đã xác nhận hợp đồng trước đó, đang chờ admin xác nhận cọc
    if (booking.status === "WAITING_PAYMENT") {
      const totalAmount = getTotalAmount(booking);
      const depositAmount = booking.deposit_amount > 0
        ? booking.deposit_amount
        : Math.round((totalAmount * (booking.deposit_percent || 30)) / 100);

      // Tạo nội dung chuyển khoản gợi ý
      const customerPhone = getBookingCustomer(booking).phone || "";
      const transferContent = formatTransferContent(booking, customerPhone);

      return res.status(200).json({
        message: "Bạn đã xác nhận hợp đồng trước đó. Vui lòng thanh toán tiền cọc để giữ lịch chính thức.",
        already_confirmed: true,
        deposit_amount: depositAmount,
        transfer_content: transferContent,
      });
    }

    if (!["CONTRACT_SENT", "WAITING_PAYMENT"].includes(booking.status)) {
      return res.status(400).json({
        message: `Không thể xác nhận hợp đồng ở trạng thái hiện tại (${booking.status})`,
      });
    }

    // Lấy số tiền cọc (admin đã xác định, mặc định 30%)
    const totalAmount = getTotalAmount(booking);
    const depositAmount = booking.deposit_amount > 0
      ? booking.deposit_amount
      : Math.round((totalAmount * (booking.deposit_percent || 30)) / 100);

    if (depositAmount <= 0) {
      return res.status(400).json({ message: "Số tiền cọc không hợp lệ" });
    }

    // Hạn giữ tạm 24h kể từ khi khách xác nhận hợp đồng
    const holdExpiresAt = moment().add(24, "hours").toDate();

    // Chuẩn hóa cả đơn legacy khi khách mở và xác nhận hợp đồng.
    booking.status = "WAITING_PAYMENT";
    booking.contract_confirmed_at = booking.contract_confirmed_at || new Date();
    booking.deposit_amount = depositAmount;
    booking.hold_expires_at = holdExpiresAt;
    await booking.save();

    // Tạo nội dung chuyển khoản gợi ý cho khách
    const customerPhone = getBookingCustomer(booking).phone || "";
    const transferContent = formatTransferContent(booking, customerPhone);

    return res.status(200).json({
      message: "Xác nhận hợp đồng thành công. Vui lòng thanh toán tiền cọc để giữ lịch.",
      deposit_amount: depositAmount,
      transfer_content: transferContent,
      hold_expires_at: holdExpiresAt,
    });
  } catch (error) {
    console.error("Confirm contract error:", error);
    return res.status(500).json({
      message: "Lỗi xác nhận hợp đồng",
      error: error.message,
    });
  }
};

// ==========================================
// ADMIN FUNCTIONS
// ==========================================

// Admin tạo đơn đặt lịch hộ khách hàng, đồng bộ đầy đủ luồng đặt lịch, phụ thu OSRM, hợp đồng và thanh toán cọc.
exports.createBookingForAdmin = async (req, res) => {
  try {
    const {
      customer_id,
      customer_full_name,
      customer_email,
      customer_phone,
      service_id,
      service_ids,
      original_service_ids,
      extra_service_ids,
      assigned_staff_ids,
      external_staff,
      // Session-based & Timetable fields
      shoot_date,
      shooting_type,
      shooting_session,
      custom_start_time,
      custom_end_time,
      schedule_note,
      use_custom_time_on_contract,
      // Location & 7-tier OSRM travel pricing fields
      location,
      travel_destination_id,
      destination_id,
      travel_destination_coordinates,
      destination_coordinates,
      travel_distance_km,
      travel_surcharge_amount,
      travel_surcharge_status,
      travel_pricing_source,
      // Notes & contract fields
      note,
      contract_note,
      contract_type,
      // Finance & 4+1 status fields
      total_amount,
      deposit_amount,
      paid_amount,
      payment_method,
      payment_note,
      status,
      start_time,
    } = req.body;

    const effectiveShootDate = shoot_date || (start_time ? moment(start_time).utcOffset(7).format("YYYY-MM-DD") : null);
    const effectiveShootingType = shooting_type || "STUDIO";
    const effectiveShootingSession = shooting_session || (start_time && moment(start_time).utcOffset(7).hour() >= 12 ? "AFTERNOON" : "MORNING");

    const requestedMainIds = [
      ...(Array.isArray(service_ids) ? service_ids : []),
      ...(Array.isArray(original_service_ids) ? original_service_ids : []),
      ...(service_id ? [service_id] : []),
    ];
    const adminMainIds = [...new Set(requestedMainIds.map((id) => String(id || "")).filter(Boolean))];

    if (adminMainIds.length === 0) {
      return res.status(400).json({ message: "Vui lòng chọn ít nhất 1 gói dịch vụ chính" });
    }
    if (!effectiveShootDate) {
      return res.status(400).json({ message: "Vui lòng chọn ngày chụp (shoot_date)" });
    }
    if (!["STUDIO", "OUTDOOR"].includes(effectiveShootingType)) {
      return res.status(400).json({ message: "Hình thức chụp không hợp lệ" });
    }
    if (!VALID_SHOOTING_SESSIONS.includes(effectiveShootingSession)) {
      return res.status(400).json({ message: "Buổi chụp không hợp lệ" });
    }
    const trimmedLocation = String(location || "").trim();
    if (effectiveShootingType === "OUTDOOR" && !trimmedLocation) {
      return res.status(400).json({ message: "Vui lòng nhập địa điểm chụp ngoại cảnh" });
    }

    // Tính start/end từ ngày + buổi + giờ tùy chỉnh (nếu có)
    let startDate, endDate, isCustomScheduleTime = false;
    try {
      const parsedShootDate = moment.utc(effectiveShootDate, "YYYY-MM-DD", true);
      if (!parsedShootDate.isValid()) {
        return res.status(400).json({ message: "Ngày chụp không hợp lệ." });
      }
      const times = getSessionTimes(
        effectiveShootDate,
        effectiveShootingSession,
        custom_start_time,
        custom_end_time,
      );
      startDate = times.startDate;
      endDate = times.endDate;
      isCustomScheduleTime = Boolean(times.isCustom);
    } catch (e) {
      return res.status(400).json({ message: e.message });
    }

    await markExpiredPendingBookings();

    let customer = null;
    const normalizedInputName = String(customer_full_name || "").trim();
    const normalizedInputEmail = String(customer_email || "").trim().toLowerCase();
    const normalizedInputPhone = String(customer_phone || "").trim();

    if (normalizedInputEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedInputEmail)) {
      return res.status(400).json({ message: "Email khách hàng không hợp lệ" });
    }

    // Admin chọn customer có sẵn hoặc tạo tài khoản khách tạm.
    if (customer_id) {
      customer = await User.findOne({ _id: customer_id, role: "CUSTOMER" });
      if (!customer) {
        return res.status(404).json({ message: "Không tìm thấy tài khoản khách hàng đã chọn" });
      }
    } else {
      if (!normalizedInputName || (!normalizedInputEmail && !normalizedInputPhone)) {
        return res.status(400).json({
          message: "Vui lòng nhập họ tên và ít nhất email hoặc số điện thoại khách hàng",
        });
      }

      const existedUser = await User.findOne({
        $or: [
          ...(normalizedInputEmail ? [{ email: normalizedInputEmail }] : []),
          ...(normalizedInputPhone ? [{ phone: normalizedInputPhone }] : []),
        ],
      });

      if (existedUser) {
        if (existedUser.role !== "CUSTOMER") {
          return res.status(400).json({
            message: "Email hoặc số điện thoại này đang thuộc tài khoản không phải khách hàng",
          });
        }
        customer = existedUser;
      } else {
        const generatedPassword = crypto.randomBytes(8).toString("hex");
        const password_hash = await bcrypt.hash(generatedPassword, 10);
        const finalEmail = normalizedInputEmail || generateGuestEmailFromPhone(normalizedInputPhone);
        customer = await User.create({
          full_name: normalizedInputName,
          email: finalEmail,
          phone: normalizedInputPhone,
          password_hash,
          role: "CUSTOMER",
          is_active: true,
          // Hồ sơ khách do Admin tạo — chưa phải tài khoản khách tự đăng ký
          is_registered: false,
        });
      }
    }

    const effectiveCustomerEmail = (normalizedInputEmail || customer.email || "").trim().toLowerCase();
    const isRealCustomerEmail = Boolean(effectiveCustomerEmail && !effectiveCustomerEmail.endsWith("@caohienstudio.local"));

    const activeBooking = await Booking.findOne({
      $or: [
        { customer_id: customer._id },
        ...(isRealCustomerEmail ? [{ customer_email: effectiveCustomerEmail }] : []),
      ],
      status: { $in: ["REQUESTED", "CONTRACT_SENT", "WAITING_PAYMENT", "CONFIRMED", "IN_PROGRESS", "PENDING", "DEPOSITED"] },
    });

    if (activeBooking) {
      return res.status(400).json({
        message: `Khách hàng đang có đơn hàng (mã: ${formatBookingCodeWithHash(activeBooking)}) chưa hoàn thành. Vui lòng xử lý đơn đó trước.`,
        code: "HAS_PENDING_BOOKING",
        booking_id: activeBooking._id,
        booking_code: formatBookingCode(activeBooking),
      });
    }

    const adminMainIdSet = new Set(adminMainIds);
    const adminAddonIds = Array.isArray(extra_service_ids)
      ? [...new Set(extra_service_ids.map((id) => String(id || "")).filter((id) => id && !adminMainIdSet.has(id)))]
      : [];

    const foundMainServices = await Service.find({ _id: { $in: adminMainIds } });
    if (foundMainServices.length !== adminMainIds.length) {
      return res.status(404).json({ message: "Một hoặc nhiều gói dịch vụ chính không tồn tại" });
    }
    const mainServiceById = new Map(foundMainServices.map((item) => [String(item._id), item]));
    const orderedMainServices = adminMainIds.map((id) => mainServiceById.get(id));
    const primaryService = orderedMainServices[0];

    const adminAddonServices = adminAddonIds.length > 0
      ? await Service.find({ _id: { $in: adminAddonIds } })
      : [];
    if (adminAddonServices.length !== adminAddonIds.length) {
      return res.status(400).json({ message: "Một hoặc nhiều gói đi kèm không tồn tại" });
    }

    // Đồng bộ phụ thu di chuyển OSRM / 7 bậc giống updateBookingInfo & createBookingRequest
    const rawDestId = String(travel_destination_id || destination_id || "").trim();
    const rawDestCoords = travel_destination_coordinates || destination_coordinates || null;
    const normalizedDestCoords = rawDestCoords && Number.isFinite(Number(rawDestCoords.lat)) && Number.isFinite(Number(rawDestCoords.lon))
      ? { lat: Number(rawDestCoords.lat), lon: Number(rawDestCoords.lon) }
      : { lat: null, lon: null };

    let travelFields = {
      travel_destination_id: "",
      travel_distance_km: 0,
      travel_surcharge_amount: 0,
      travel_surcharge_status: "NOT_APPLICABLE",
      travel_pricing_source: "NOT_APPLICABLE",
      travel_origin_label: "",
      travel_origin_coordinates: { lat: null, lon: null },
      travel_destination_coordinates: { lat: null, lon: null },
    };

    if (effectiveShootingType === "OUTDOOR") {
      let resolvedSurchargeAmount = 0;
      let resolvedDistanceKm =
        travel_distance_km !== undefined && travel_distance_km !== null && travel_distance_km !== ""
          ? Number(travel_distance_km)
          : null;
      let resolvedPricingSource = String(travel_pricing_source || "").trim();
      let resolvedSurchargeStatus = travel_surcharge_status;

      if (travel_surcharge_amount !== undefined && travel_surcharge_amount !== null && travel_surcharge_amount !== "") {
        resolvedSurchargeAmount = Number(travel_surcharge_amount);
        if (!Number.isFinite(resolvedSurchargeAmount) || resolvedSurchargeAmount < 0) {
          return res.status(400).json({ message: "Phụ thu di chuyển không hợp lệ." });
        }
      } else if (rawDestId || (normalizedDestCoords.lat !== null && normalizedDestCoords.lon !== null)) {
        try {
          const estimate = await calculateTravelEstimate({
            destinationId: rawDestId || undefined,
            destinationCoordinates: normalizedDestCoords.lat !== null ? normalizedDestCoords : undefined,
            hasCustomLocation: Boolean(trimmedLocation),
          });
          resolvedSurchargeAmount = estimate.requiresQuote ? 0 : Number(estimate.surchargeAmount || 0);
          if (resolvedDistanceKm === null && estimate.distanceKm !== null) {
            resolvedDistanceKm = estimate.distanceKm;
          }
          if (!resolvedPricingSource) resolvedPricingSource = estimate.source || "";
          if (!resolvedSurchargeStatus) resolvedSurchargeStatus = estimate.status;
        } catch {
          resolvedSurchargeAmount = 0;
        }
      }

      if (resolvedDistanceKm !== null && (!Number.isFinite(resolvedDistanceKm) || resolvedDistanceKm < 0)) {
        return res.status(400).json({ message: "Khoảng cách di chuyển không hợp lệ." });
      }

      if (resolvedSurchargeStatus !== undefined && resolvedSurchargeStatus !== "") {
        if (!["NOT_APPLICABLE", "ESTIMATED", "QUOTE_REQUIRED"].includes(resolvedSurchargeStatus)) {
          return res.status(400).json({ message: "Trạng thái phụ thu di chuyển không hợp lệ." });
        }
        if (resolvedSurchargeStatus === "QUOTE_REQUIRED" || resolvedSurchargeStatus === "NOT_APPLICABLE") {
          resolvedSurchargeAmount = 0;
        }
      } else {
        resolvedSurchargeStatus = resolvedSurchargeAmount > 0 ? "ESTIMATED" : "NOT_APPLICABLE";
      }

      travelFields = {
        travel_destination_id: rawDestId,
        travel_distance_km: resolvedDistanceKm,
        travel_surcharge_amount: resolvedSurchargeAmount,
        travel_surcharge_status: resolvedSurchargeStatus,
        travel_pricing_source: resolvedPricingSource || (resolvedSurchargeAmount > 0 ? "MANUAL_ADMIN" : ""),
        travel_origin_label: STUDIO_ORIGIN.label,
        travel_origin_coordinates: { lat: STUDIO_ORIGIN.lat, lon: STUDIO_ORIGIN.lon },
        travel_destination_coordinates: normalizedDestCoords,
      };
    }

    const servicesTotalAmount =
      orderedMainServices.reduce((sum, item) => sum + Number(item.base_price || 0), 0) +
      adminAddonServices.reduce((sum, item) => sum + Number(item.base_price || 0), 0);
    const calculatedTotalAmount = servicesTotalAmount + Number(travelFields.travel_surcharge_amount || 0);

    const finalTotalAmount = total_amount !== undefined && total_amount !== null && total_amount !== ""
      ? Number(total_amount)
      : calculatedTotalAmount;

    if (!Number.isFinite(finalTotalAmount) || finalTotalAmount < 0) {
      return res.status(400).json({ message: "Tổng tiền không hợp lệ" });
    }

    const defaultDepositPercent = 30;
    const defaultDepositAmount = Math.round((finalTotalAmount * defaultDepositPercent) / 100);
    const hasExplicitDeposit = deposit_amount !== undefined && deposit_amount !== null && deposit_amount !== "";
    const hasExplicitPaid = paid_amount !== undefined && paid_amount !== null && paid_amount !== "";
    const finalDepositAmount = hasExplicitDeposit
      ? Number(deposit_amount)
      : defaultDepositAmount;

    if (!Number.isFinite(finalDepositAmount) || finalDepositAmount < 0) {
      return res.status(400).json({ message: "Tiền cọc quy định không hợp lệ" });
    }
    if (finalDepositAmount > finalTotalAmount) {
      return res.status(400).json({ message: "Tiền cọc quy định không được lớn hơn tổng tiền đơn hàng" });
    }
    const depositPercent = hasExplicitDeposit && finalTotalAmount > 0
      ? Math.min(100, Math.max(0, Math.round((finalDepositAmount / finalTotalAmount) * 100)))
      : defaultDepositPercent;

    const finalLocation = effectiveShootingType === "STUDIO" ? STUDIO_LOCATION : trimmedLocation;
    if (status && !["WAITING_PAYMENT", "CONFIRMED"].includes(status)) {
      return res.status(400).json({
        message: "Trạng thái khởi tạo đơn không hợp lệ. Chọn WAITING_PAYMENT (tạo đơn & gửi hợp đồng) hoặc CONFIRMED (đã thanh toán cọc).",
      });
    }
    const targetStatus = status === "CONFIRMED" ? "CONFIRMED" : "WAITING_PAYMENT";
    const isConfirmed = targetStatus === "CONFIRMED";

    let confirmedPaidAmount = 0;
    let normalizedPaymentMethod = "CASH";
    if (isConfirmed) {
      confirmedPaidAmount = hasExplicitPaid ? Number(paid_amount) : finalDepositAmount;
      if (!Number.isFinite(confirmedPaidAmount) || (finalTotalAmount > 0 && confirmedPaidAmount <= 0)) {
        return res.status(400).json({ message: "Số tiền khách đã thanh toán phải lớn hơn 0 khi chốt lịch (CONFIRMED)" });
      }
      if (payment_method && !["CASH", "TRANSFER", "MANUAL"].includes(payment_method)) {
        return res.status(400).json({ message: "Phương thức thanh toán không hợp lệ. Chọn CASH hoặc TRANSFER." });
      }
      normalizedPaymentMethod = ["CASH", "TRANSFER"].includes(payment_method) ? payment_method : "CASH";
    }

    const contractToken = crypto.randomBytes(24).toString("hex");
    const contractTemplateSelection = await resolveContractTemplateSelection(contract_type);
    const generatedBookingCode = await generateNextBookingCode();
    const now = new Date();

    const bookingPayload = {
      booking_code: generatedBookingCode,
      customer_id: customer._id,
      customer_full_name: normalizedInputName || customer.full_name || "",
      customer_email: effectiveCustomerEmail,
      customer_phone: normalizedInputPhone || customer.phone || "",
      service_id: primaryService._id,
      original_service_ids: orderedMainServices.map((item) => item._id),
      assigned_staff_ids: assigned_staff_ids || [],
      extra_service_ids: adminAddonIds,
      external_staff: external_staff || [],
      shooting_type: effectiveShootingType,
      shooting_session: effectiveShootingSession,
      start_time: startDate,
      end_time: endDate,
      is_custom_schedule_time: isCustomScheduleTime,
      schedule_note: String(schedule_note || "").trim(),
      use_custom_time_on_contract: Boolean(use_custom_time_on_contract || effectiveShootingSession === "CUSTOM"),
      location: finalLocation,
      ...travelFields,
      note: String(note || "").trim(),
      contract_note: String(contract_note || "").trim(),
      total_amount: finalTotalAmount,
      deposit_percent: depositPercent,
      deposit_amount: finalDepositAmount,
      status: targetStatus,
      ...contractTemplateSelection,
      contract_token: contractToken,
      contract_sent_at: now,
      ...(isConfirmed
        ? { contract_confirmed_at: now }
        : { hold_expires_at: moment(now).add(24, "hours").toDate() }),
    };

    const booking = await Booking.create(bookingPayload);
    let payment = null;
    let contractLink = null;
    let qrCodeDataUrl = null;
    let pdfUrl = null;
    let emailNotification = { sent: false, skipped_reason: "NO_VALID_EMAIL" };

    if (isConfirmed && confirmedPaidAmount > 0) {
      const paymentType = finalTotalAmount > 0 && confirmedPaidAmount >= finalTotalAmount ? "FULL" : "DEPOSIT";
      payment = await Payment.create({
        reference_id: booking._id,
        reference_type: "BOOKING",
        amount: confirmedPaidAmount,
        payment_method: normalizedPaymentMethod,
        payment_type: paymentType,
        payment_note: String(payment_note || "").trim() || "Admin ghi nhận thanh toán khi tạo đơn đặt hộ",
        status: "SUCCESS",
        paid_at: now,
      });
    }

    // Sinh PDF hợp đồng, tạo Link + QR và gửi email theo đúng Case 4.1 (WAITING_PAYMENT) hoặc 4.2 (CONFIRMED)
    try {
      const contractBooking = await Booking.findById(booking._id)
        .populate("customer_id", "full_name email phone")
        .populate("original_service_ids", "name base_price")
        .populate("service_id", "name base_price")
        .populate("extra_service_ids", "name base_price");
      const generated = await generateBookingContractPdf(contractBooking);
      const bookingCode = formatBookingCode(booking);
      const uploaded = await uploadBookingContractPdf(generated.buffer, bookingCode);
      booking.contract_file_url = uploaded.secure_url;
      booking.contract_original_name = `Hop-dong-${bookingCode}.pdf`;
      await booking.save();

      const frontendUrl = resolveFrontendUrl();
      contractLink = `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`;
      qrCodeDataUrl = await generateQrDataUrl(contractLink);
      pdfUrl = buildContractPdfApiUrl(req, booking);
      const pdfDownloadUrl = buildContractPdfApiUrl(req, booking, { download: true });

      if (isRealCustomerEmail) {
        if (isConfirmed) {
          emailNotification = await mailService.sendDepositConfirmedEmail(
            contractBooking,
            getBookingCustomer(contractBooking),
            {
              contractLink,
              pdfUrl: pdfDownloadUrl,
              payment_method: normalizedPaymentMethod,
              confirmedAmount: confirmedPaidAmount,
            },
          );
        } else {
          emailNotification = await mailService.sendContractEmail(
            contractBooking,
            getBookingCustomer(contractBooking),
            {
              contractLink,
              pdfUrl: pdfDownloadUrl,
              qrCodeDataUrl,
              isUpdateAfterConfirmed: false,
            },
          );
        }
      }
    } catch (pdfErr) {
      console.error("[createBookingForAdmin] Lỗi sinh PDF / gửi hợp đồng:", pdfErr.message);
    }

    const populatedBooking = await Booking.findById(booking._id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name email phone");

    return res.status(201).json({
      message: isConfirmed
        ? "Tạo đơn & chốt lịch thành công!"
        : "Tạo đơn & gửi hợp đồng thành công!",
      booking: populatedBooking,
      booking_code: formatBookingCode(populatedBooking || booking),
      payment,
      customer,
      contract_link: contractLink,
      qr_code: qrCodeDataUrl,
      pdf_url: pdfUrl,
      email_notification: emailNotification,
    });
  } catch (error) {
    console.error("Admin create booking error:", error);
    return res.status(error.statusCode || 500).json({
      message: error.statusCode ? error.message : "Lỗi tạo đơn đặt hộ",
      error: error.message,
    });
  }
};

// Admin cập nhật thông tin đơn đặt lịch (trước khi gửi hợp đồng).
// Cho phép sửa: dịch vụ, ngày + buổi chụp, địa điểm, tổng tiền, tiền cọc, ghi chú, nhân sự.
exports.updateBookingInfo = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }
    const {
      service_ids,
      service_id, // backward compat
      extra_service_ids,
      assigned_staff_ids,
      external_staff,
      // Session-based & Timetable fields
      shoot_date,
      shooting_type,
      shooting_session,
      custom_start_time,
      custom_end_time,
      schedule_note,
      use_custom_time_on_contract,
      location,
      note,
      total_amount,
      deposit_amount,
      travel_distance_km,
      travel_surcharge_amount,
      travel_surcharge_status,
      travel_pricing_source,
      travel_destination_id,
      travel_destination_coordinates,
      reschedule_reason_type,
      reschedule_reason_note,
      reschedule_surcharge_amount,
      contract_note,
      contract_type,
      // Thông tin khách hàng
      customer_full_name,
      customer_phone,
      customer_email,
    } = req.body;

    const booking = await Booking.findById(id)
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }

    // Cho phép chỉnh sửa ở các trạng thái chưa hoàn thành / hủy
    const editableStatuses = ["REQUESTED", "CONTRACT_SENT", "WAITING_PAYMENT", "CONFIRMED", "IN_PROGRESS"];
    if (!editableStatuses.includes(booking.status)) {
      return res.status(400).json({
        message: `Không thể chỉnh sửa đơn ở trạng thái "${booking.status}".`,
      });
    }

    // Lưu snapshot trước chỉnh sửa để lập Bảng kê phát sinh chi tiết cho đơn CONFIRMED
    const isConfirmedEdit = booking.status === "CONFIRMED";
    const oldServicesList = [
      ...(booking.original_service_ids?.length ? booking.original_service_ids : (booking.service_id ? [booking.service_id] : [])),
      ...(booking.extra_service_ids || []),
    ].filter(Boolean);
    const oldServicesMap = new Map();
    oldServicesList.forEach((svc) => {
      const sid = String(svc?._id || svc || "");
      if (sid && !oldServicesMap.has(sid)) {
        oldServicesMap.set(sid, {
          name: typeof svc === "object" ? (svc.name || "Gói dịch vụ") : "Gói dịch vụ",
          base_price: typeof svc === "object" ? Number(svc.base_price || 0) : 0,
        });
      }
    });
    const oldDateDisplay = booking.start_time ? moment(booking.start_time).utcOffset(7).format("DD/MM/YYYY") : "";
    const oldSessionDisplay = formatShootingSessionForContract(booking, booking.shooting_session);
    const oldLocation = String(booking.location || "").trim();
    const oldTravelSurcharge = Number(booking.travel_surcharge_amount || 0);
    const oldRescheduleReasonType = booking.reschedule_reason_type || "NONE";
    const oldRescheduleSurcharge = Number(booking.reschedule_surcharge_amount || 0);
    const oldContractNote = String(booking.contract_note || "").trim();

    if (contract_type !== undefined) {
      const requestedType = String(contract_type || "").trim().toLowerCase();
      if (requestedType !== booking.contract_type || !booking.contract_template_id) {
        const selection = await resolveContractTemplateSelection(requestedType);
        booking.contract_type = selection.contract_type;
        booking.contract_template_id = selection.contract_template_id;
      }
    }

    // Cập nhật dịch vụ — tính lại tổng tiền nếu không có total_amount thủ công
    let autoRecalcTotal = false;

    if (service_ids && Array.isArray(service_ids) && service_ids.length > 0) {
      const normalizedMainIds = [...new Set(service_ids.map((item) => String(item || "")).filter(Boolean))];
      const foundServices = await Service.find({ _id: { $in: normalizedMainIds } });
      if (foundServices.length !== normalizedMainIds.length) {
        return res.status(400).json({ message: "Một hoặc nhiều gói dịch vụ chính không hợp lệ" });
      }
      booking.original_service_ids = normalizedMainIds;
      booking.service_id = normalizedMainIds[0];
      autoRecalcTotal = true;
    } else if (service_id && String(service_id) !== String(booking.service_id?._id || booking.service_id)) {
      const service = await Service.findById(service_id);
      if (!service) {
        return res.status(404).json({ message: "Không tìm thấy gói dịch vụ" });
      }
      booking.service_id = service._id;
      booking.original_service_ids = [service._id];
      autoRecalcTotal = true;
    }

    if (extra_service_ids !== undefined) {
      const currentMainIds = new Set((booking.original_service_ids?.length
        ? booking.original_service_ids
        : [booking.service_id]).map((item) => String(item?._id || item || "")));
      const actualAddonIds = Array.isArray(extra_service_ids)
        ? [...new Set(extra_service_ids.map((item) => String(item?._id || item || ""))
          .filter((id) => id && !currentMainIds.has(id)))]
        : [];
      if (actualAddonIds.length > 0) {
        const addonServices = await Service.find({ _id: { $in: actualAddonIds } });
        if (addonServices.length !== actualAddonIds.length) {
          return res.status(400).json({ message: "Một hoặc nhiều gói đi kèm không hợp lệ" });
        }
      }
      booking.extra_service_ids = actualAddonIds;
      autoRecalcTotal = true;
    }

    // Cập nhật ngày + buổi chụp + giờ tùy chỉnh trên Thời khóa biểu
    const oldShootDateStr = booking.start_time
      ? moment(booking.start_time).utcOffset(7).format("YYYY-MM-DD")
      : null;
    const newShootDate = shoot_date || oldShootDateStr;
    const newShootingSession = shooting_session || booking.shooting_session;
    const sessionChanged = Boolean(shooting_session && shooting_session !== booking.shooting_session);
    const hasExplicitCustomTimes = Boolean(custom_start_time && custom_end_time);

    if (newShootDate && newShootingSession) {
      if (!VALID_SHOOTING_SESSIONS.includes(newShootingSession)) {
        return res.status(400).json({ message: "Buổi chụp không hợp lệ." });
      }
      try {
        if (hasExplicitCustomTimes) {
          const times = getSessionTimes(newShootDate, newShootingSession, custom_start_time, custom_end_time);
          booking.start_time = times.startDate;
          booking.end_time = times.endDate;
          booking.is_custom_schedule_time = Boolean(times.isCustom);
        } else if (booking.is_custom_schedule_time && !sessionChanged && booking.start_time && booking.end_time) {
          // Giữ nguyên khung giờ tùy chỉnh trên Thời khóa biểu (VD: đơn ngoại cảnh TPHCM đã cộng giờ đi lại)
          const prevStartStr = moment(booking.start_time).utcOffset(7).format("HH:mm");
          const prevEndStr = moment(booking.end_time).utcOffset(7).format("HH:mm");
          const times = getSessionTimes(newShootDate, newShootingSession, prevStartStr, prevEndStr);
          booking.start_time = times.startDate;
          booking.end_time = times.endDate;
        } else {
          const times = getSessionTimes(newShootDate, newShootingSession);
          booking.start_time = times.startDate;
          booking.end_time = times.endDate;
          booking.is_custom_schedule_time = false;
        }
      } catch (e) {
        return res.status(400).json({ message: e.message });
      }
      booking.shooting_session = newShootingSession;
    } else if (shoot_date) {
      const parsedShootDate = moment.utc(shoot_date, "YYYY-MM-DD", true);
      if (!parsedShootDate.isValid()) {
        return res.status(400).json({ message: "Ngày chụp không hợp lệ." });
      }
      const requestedDay = moment.utc(shoot_date, "YYYY-MM-DD").utcOffset(7, true);
      booking.start_time = requestedDay.clone().hour(8).minute(0).second(0).millisecond(0).utc().toDate();
      booking.end_time = requestedDay.clone().hour(12).minute(0).second(0).millisecond(0).utc().toDate();
    }

    if (schedule_note !== undefined) {
      booking.schedule_note = String(schedule_note || "").trim();
    }
    if (use_custom_time_on_contract !== undefined) {
      booking.use_custom_time_on_contract = Boolean(use_custom_time_on_contract);
    }

    if (shooting_type) {
      booking.shooting_type = shooting_type;
    }

    // Validate và set địa điểm
    if (location !== undefined) {
      booking.location = location;
    }
    if (booking.shooting_type === "STUDIO") {
      booking.location = STUDIO_LOCATION;
      booking.travel_distance_km = 0;
      booking.travel_surcharge_amount = 0;
      booking.travel_surcharge_status = "NOT_APPLICABLE";
      booking.travel_pricing_source = "NOT_APPLICABLE";
    } else if (booking.shooting_type === "OUTDOOR" && !booking.location) {
      return res.status(400).json({ message: "Vui lòng nhập địa điểm ngoại cảnh" });
    }

    if (note !== undefined) booking.note = String(note || "").trim();
    if (contract_note !== undefined) booking.contract_note = String(contract_note || "").trim();

    // Cập nhật thông tin khách hàng
    if (customer_full_name !== undefined) {
      booking.customer_full_name = String(customer_full_name || "").trim();
    }
    if (customer_phone !== undefined) {
      booking.customer_phone = String(customer_phone || "").trim();
    }
    if (customer_email !== undefined) {
      const normalizedEmail = String(customer_email || "").trim().toLowerCase();
      if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ message: "Email khách hàng không hợp lệ." });
      }
      booking.customer_email = normalizedEmail;
    }

    // Cập nhật nhân sự
    if (assigned_staff_ids !== undefined) booking.assigned_staff_ids = assigned_staff_ids;
    if (external_staff !== undefined) booking.external_staff = external_staff;

    if (booking.shooting_type !== "STUDIO") {
      if (travel_distance_km !== undefined) {
        booking.travel_distance_km = travel_distance_km === null ? null : Number(travel_distance_km);
      }
      if (travel_pricing_source !== undefined) {
        booking.travel_pricing_source = travel_pricing_source;
      }
      if (travel_destination_id !== undefined) {
        booking.travel_destination_id = travel_destination_id;
      }
      if (travel_destination_coordinates !== undefined) {
        booking.travel_destination_coordinates = travel_destination_coordinates;
      }

      if (travel_surcharge_amount !== undefined && travel_surcharge_amount !== null) {
        const amount = Number(travel_surcharge_amount);
        if (!Number.isFinite(amount) || amount < 0) {
          return res.status(400).json({ message: "Phụ thu di chuyển không hợp lệ." });
        }
        booking.travel_surcharge_amount = amount;
        if (travel_surcharge_status === undefined) {
          booking.travel_surcharge_status = amount === 0 ? "NOT_APPLICABLE" : "ESTIMATED";
        }
      }
      if (travel_surcharge_status !== undefined) {
        if (!["NOT_APPLICABLE", "ESTIMATED", "QUOTE_REQUIRED"].includes(travel_surcharge_status)) {
          return res.status(400).json({ message: "Trạng thái phụ thu di chuyển không hợp lệ." });
        }
        booking.travel_surcharge_status = travel_surcharge_status;
        if (travel_surcharge_status === "QUOTE_REQUIRED" || travel_surcharge_status === "NOT_APPLICABLE") {
          booking.travel_surcharge_amount = 0;
        }
      } else if (Number(booking.travel_surcharge_amount || 0) > 0 && booking.travel_surcharge_status === "QUOTE_REQUIRED") {
        booking.travel_surcharge_status = "ESTIMATED";
      }
    }

    // Cập nhật lý do dời lịch & phụ thu dời lịch (chỉ tính phụ thu khi CUSTOMER_REQUEST; miễn phí 0đ với Thời tiết/Bất khả kháng/Studio)
    if (reschedule_reason_type !== undefined) {
      const normalizedReasonType = String(reschedule_reason_type || "NONE").trim().toUpperCase();
      if (!VALID_RESCHEDULE_REASON_TYPES.includes(normalizedReasonType)) {
        return res.status(400).json({ message: "Loại lý do dời lịch không hợp lệ." });
      }
      booking.reschedule_reason_type = normalizedReasonType;
      if (normalizedReasonType !== "CUSTOMER_REQUEST") {
        booking.reschedule_surcharge_amount = 0;
      }
      autoRecalcTotal = true;
    }
    if (reschedule_reason_note !== undefined) {
      booking.reschedule_reason_note = String(reschedule_reason_note || "").trim();
    }
    if (reschedule_surcharge_amount !== undefined && reschedule_surcharge_amount !== null) {
      const rAmount = Number(reschedule_surcharge_amount);
      if (!Number.isFinite(rAmount) || rAmount < 0) {
        return res.status(400).json({ message: "Phụ thu dời lịch không hợp lệ." });
      }
      booking.reschedule_surcharge_amount =
        (booking.reschedule_reason_type || "NONE") === "CUSTOMER_REQUEST" ? rAmount : 0;
      autoRecalcTotal = true;
    }

    // Cập nhật tài chính
    const previousTotalAmount = Number(booking.total_amount || 0);
    let newTotalAmount = previousTotalAmount;
    let totalAmountChanged = false;

    if (total_amount !== undefined && total_amount !== null) {
      newTotalAmount = Number(total_amount);
      if (!Number.isFinite(newTotalAmount) || newTotalAmount < 0) {
        return res.status(400).json({ message: "Tổng tiền không hợp lệ" });
      }
      totalAmountChanged = newTotalAmount !== previousTotalAmount;
      autoRecalcTotal = false;
    } else if (autoRecalcTotal) {
      const mainIds = [...new Set([
        ...(booking.original_service_ids || []),
        booking.service_id,
      ].map((item) => String(item?._id || item || "")).filter(Boolean))];
      const mainServices = await Service.find({ _id: { $in: mainIds } });
      const mainPrice = mainServices.reduce((sum, item) => sum + Number(item.base_price || 0), 0);
      let addonPrice = 0;
      if (booking.extra_service_ids && booking.extra_service_ids.length > 0) {
        const addons = await Service.find({ _id: { $in: booking.extra_service_ids } });
        addonPrice = addons.reduce((sum, s) => sum + Number(s.base_price || 0), 0);
      }
      newTotalAmount =
        mainPrice +
        addonPrice +
        Number(booking.travel_surcharge_amount || 0) +
        Number(booking.reschedule_surcharge_amount || 0);
      totalAmountChanged = newTotalAmount !== previousTotalAmount;
    }

    // Chặn hạ tổng tiền thấp hơn số tiền khách đã thanh toán thực tế với đơn CONFIRMED (chính sách cọc không hoàn)
    let confirmedPaidAmount = 0;
    if (isConfirmedEdit) {
      const prePaymentSummary = await buildBookingPaymentSummary(booking);
      confirmedPaidAmount = prePaymentSummary.paid_amount;
      if (confirmedPaidAmount > 0 && newTotalAmount < confirmedPaidAmount) {
        return res.status(400).json({
          message: `Tổng tiền đơn mới (${newTotalAmount.toLocaleString("vi-VN")}đ) không được nhỏ hơn số tiền khách đã thanh toán (${confirmedPaidAmount.toLocaleString("vi-VN")}đ).`,
          code: "TOTAL_LESS_THAN_PAID",
          paid_amount: confirmedPaidAmount,
        });
      }
    }

    booking.total_amount = newTotalAmount;

    // Cập nhật tiền cọc & đồng bộ tỷ lệ cọc (%) thực tế
    // Lưu ý: Với đơn đã CONFIRMED (đã nhận cọc), không tự ghi đè deposit_amount khi tổng tiền thay đổi trừ khi Admin nhập tay.
    if (deposit_amount !== undefined && deposit_amount !== null) {
      const amt = Number(deposit_amount);
      if (!Number.isFinite(amt) || amt < 0) {
        return res.status(400).json({ message: "Tiền cọc không hợp lệ" });
      }
      booking.deposit_amount = amt;
      booking.deposit_percent = newTotalAmount > 0
        ? Math.min(100, Math.max(0, Math.round((amt / newTotalAmount) * 100)))
        : 30;
    } else if (autoRecalcTotal || totalAmountChanged) {
      if (isConfirmedEdit) {
        booking.deposit_percent = newTotalAmount > 0
          ? Math.min(100, Math.max(0, Math.round((Number(booking.deposit_amount || 0) / newTotalAmount) * 100)))
          : 30;
      } else {
        const effectivePct = Number.isFinite(Number(booking.deposit_percent)) ? Number(booking.deposit_percent) : 30;
        booking.deposit_percent = effectivePct;
        booking.deposit_amount = Math.round((newTotalAmount * effectivePct) / 100);
      }
    }
    if (Number(booking.deposit_amount || 0) > Number(booking.total_amount || 0)) {
      return res.status(400).json({ message: "Tiền cọc không được lớn hơn tổng tiền đơn" });
    }

    // Lập Bảng kê phát sinh tự động cho đơn CONFIRMED (thêm/bớt gói, đổi địa điểm, phụ thu di chuyển, dời lịch, phụ thu dời lịch)
    const latestAdjustments = [];
    if (isConfirmedEdit) {
      const nowAdj = new Date();
      const newMainIds = [...new Set([
        ...(booking.original_service_ids || []),
        booking.service_id,
      ].map((item) => String(item?._id || item || "")).filter(Boolean))];
      const newAddonIds = [...new Set(
        (booking.extra_service_ids || []).map((item) => String(item?._id || item || "")).filter((sid) => sid && !newMainIds.includes(sid)),
      )];
      const allNewIds = [...new Set([...newMainIds, ...newAddonIds])];

      let newServicesLookup = new Map(oldServicesMap);
      const unknownNewIds = allNewIds.filter((sid) => !newServicesLookup.has(sid));
      if (unknownNewIds.length > 0) {
        const fetchedSvcs = await Service.find({ _id: { $in: unknownNewIds } }).select("name base_price");
        fetchedSvcs.forEach((s) => {
          newServicesLookup.set(String(s._id), { name: s.name || "Gói dịch vụ", base_price: Number(s.base_price || 0) });
        });
      }

      let trackedMoneyDelta = 0;

      // 1. Gói thêm mới
      allNewIds.forEach((sid) => {
        if (!oldServicesMap.has(sid)) {
          const info = newServicesLookup.get(sid) || { name: "Gói dịch vụ", base_price: 0 };
          trackedMoneyDelta += info.base_price;
          latestAdjustments.push({
            type: "SERVICE_ADDED",
            label: "Thêm gói dịch vụ",
            detail: `+ ${info.name}`,
            before: "",
            after: info.name,
            amount_delta: info.base_price,
            created_at: nowAdj,
          });
        }
      });

      // 2. Gói bớt đi
      oldServicesMap.forEach((info, sid) => {
        if (!allNewIds.includes(sid)) {
          trackedMoneyDelta -= info.base_price;
          latestAdjustments.push({
            type: "SERVICE_REMOVED",
            label: "Bớt gói dịch vụ",
            detail: `- ${info.name}`,
            before: info.name,
            after: "",
            amount_delta: -info.base_price,
            created_at: nowAdj,
          });
        }
      });

      // 3. Dời ngày / buổi chụp
      const newDateDisplay = booking.start_time ? moment(booking.start_time).utcOffset(7).format("DD/MM/YYYY") : "";
      const newSessionDisplay = formatShootingSessionForContract(booking, booking.shooting_session);
      if (oldDateDisplay !== newDateDisplay || oldSessionDisplay !== newSessionDisplay) {
        booking.reschedule_count = Number(booking.reschedule_count || 0) + 1;
        latestAdjustments.push({
          type: "SCHEDULE_CHANGED",
          label: "Dời lịch chụp",
          detail: "",
          before: `${oldDateDisplay} · ${oldSessionDisplay}`,
          after: `${newDateDisplay} · ${newSessionDisplay}`,
          amount_delta: 0,
          created_at: nowAdj,
        });
      }

      // 4. Đổi địa điểm
      const newLocationTrimmed = String(booking.location || "").trim();
      if (oldLocation !== newLocationTrimmed) {
        latestAdjustments.push({
          type: "LOCATION_CHANGED",
          label: "Đổi địa điểm",
          detail: "",
          before: oldLocation || "Chưa có",
          after: newLocationTrimmed || "Chưa có",
          amount_delta: 0,
          created_at: nowAdj,
        });
      }

      // 5. Thay đổi phụ thu di chuyển
      const newTravelSurcharge = Number(booking.travel_surcharge_amount || 0);
      if (oldTravelSurcharge !== newTravelSurcharge) {
        const travelDelta = newTravelSurcharge - oldTravelSurcharge;
        trackedMoneyDelta += travelDelta;
        latestAdjustments.push({
          type: "TRAVEL_SURCHARGE",
          label: "Phụ thu di chuyển",
          detail: "",
          before: `${oldTravelSurcharge.toLocaleString("vi-VN")}đ`,
          after: `${newTravelSurcharge.toLocaleString("vi-VN")}đ`,
          amount_delta: travelDelta,
          created_at: nowAdj,
        });
      }

      // 6. Phụ thu dời lịch / miễn phí do thời tiết - bất khả kháng - Studio
      const newRescheduleReasonType = booking.reschedule_reason_type || "NONE";
      const newRescheduleSurcharge = Number(booking.reschedule_surcharge_amount || 0);
      if (oldRescheduleReasonType !== newRescheduleReasonType || oldRescheduleSurcharge !== newRescheduleSurcharge) {
        const reschedDelta = newRescheduleSurcharge - oldRescheduleSurcharge;
        trackedMoneyDelta += reschedDelta;
        const reasonNotePart = booking.reschedule_reason_note ? ` (${booking.reschedule_reason_note})` : "";
        const detailText =
          newRescheduleReasonType === "WEATHER_FORCE_MAJEURE"
            ? `Miễn phí (0đ) — Thời tiết xấu / Bất khả kháng / Do Studio${reasonNotePart}`
            : newRescheduleReasonType === "CUSTOMER_REQUEST"
              ? `Do khách hàng yêu cầu: ${newRescheduleSurcharge.toLocaleString("vi-VN")}đ${reasonNotePart}`
              : "Không áp dụng (0đ)";
        latestAdjustments.push({
          type: "RESCHEDULE_SURCHARGE",
          label: "Phụ thu dời lịch",
          detail: detailText,
          before: `${oldRescheduleSurcharge.toLocaleString("vi-VN")}đ`,
          after: `${newRescheduleSurcharge.toLocaleString("vi-VN")}đ`,
          amount_delta: reschedDelta,
          created_at: nowAdj,
        });
      }

      // 7. Điều chỉnh tổng tiền thủ công (nếu có phần chênh lệch ngoài các mục trên)
      const totalDelta = newTotalAmount - previousTotalAmount;
      const manualExtraDelta = totalDelta - trackedMoneyDelta;
      if (manualExtraDelta !== 0) {
        latestAdjustments.push({
          type: "TOTAL_ADJUSTED",
          label: "Điều chỉnh tổng đơn",
          detail: manualExtraDelta > 0 ? "Phát sinh điều chỉnh bổ sung" : "Giảm trừ điều chỉnh đơn",
          before: `${previousTotalAmount.toLocaleString("vi-VN")}đ`,
          after: `${newTotalAmount.toLocaleString("vi-VN")}đ`,
          amount_delta: manualExtraDelta,
          created_at: nowAdj,
        });
      }

      // 8. Điều khoản hợp đồng
      const newContractNoteTrimmed = String(booking.contract_note || "").trim();
      if (oldContractNote !== newContractNoteTrimmed) {
        latestAdjustments.push({
          type: "CONTRACT_NOTE",
          label: "Điều khoản hợp đồng",
          detail: "",
          before: oldContractNote || "Không có",
          after: newContractNoteTrimmed || "Không có",
          amount_delta: 0,
          created_at: nowAdj,
        });
      }

      if (latestAdjustments.length > 0) {
        if (!Array.isArray(booking.post_confirm_adjustments)) {
          booking.post_confirm_adjustments = [];
        }
        booking.post_confirm_adjustments.push(...latestAdjustments);
      }
    }

    // Chỉ chặn cứng nếu client truyền cờ strict_conflict_check, còn mặc định cho phép Admin lưu và quản lý trên Thời khóa biểu
    const effectiveShootDate = newShootDate || (
      booking.start_time
        ? moment(booking.start_time).utcOffset(7).format("YYYY-MM-DD")
        : null
    );
    if (req.body?.strict_conflict_check && effectiveShootDate && booking.shooting_type && booking.shooting_session) {
      if (booking.shooting_type === "STUDIO") {
        const conflict = await findStudioSessionConflict({
          shootDateStr: effectiveShootDate,
          session: booking.shooting_session,
          excludeBookingId: booking._id,
        });
        if (conflict) {
          return sendConflictResponse(res, conflict, "Studio đã có lịch buổi này.");
        }
      } else if (booking.shooting_type === "OUTDOOR") {
        const conflict = await findOutdoorSessionConflict({
          shootDateStr: effectiveShootDate,
          session: booking.shooting_session,
          excludeBookingId: booking._id,
        });
        if (conflict) {
          return sendConflictResponse(res, conflict, "Ekip ngoại cảnh đã có lịch buổi này.");
        }
      }
    }



    await booking.save();

    let populatedBooking = await Booking.findById(booking._id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name email phone");

    if (
      !req.body?.skip_contract_sync &&
      (booking.contract_token || booking.contract_file_url || ["WAITING_PAYMENT", "CONTRACT_SENT", "CONFIRMED"].includes(booking.status))
    ) {
      try {
        const contractDoc = await attachActualPaidForContract(populatedBooking);
        const generated = await generateBookingContractPdf(contractDoc);
        const bookingCode = formatBookingCode(booking);
        const uploaded = await uploadBookingContractPdf(generated.buffer, bookingCode);
        const fileName = `Hop-dong-${bookingCode}.pdf`;
        booking.contract_file_url = uploaded.secure_url;
        booking.contract_original_name = fileName;
        await booking.save();
        populatedBooking = await Booking.findById(booking._id)
          .populate("customer_id", "full_name email phone")
          .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
          .populate("extra_service_ids", "name base_price")
          .populate("assigned_staff_ids", "full_name email phone");
      } catch (syncErr) {
        console.warn("[updateBookingInfo] Không thể tự động đồng bộ lại PDF hợp đồng:", syncErr.message);
      }
    }

    const responseBooking = isConfirmedEdit
      ? await buildBookingResponse(populatedBooking, { includePayments: true })
      : populatedBooking;

    return res.status(200).json({
      message: "Cập nhật thông tin đơn thành công",
      booking: responseBooking,
      ...(latestAdjustments.length > 0 ? { latest_adjustments: latestAdjustments } : {}),
    });
  } catch (error) {
    console.error("Update booking info error:", error);
    return res.status(error.statusCode || 500).json({
      message: error.statusCode ? error.message : "Lỗi cập nhật thông tin đơn",
      error: error.message,
    });
  }
};

// Admin lấy danh sách toàn bộ đơn đặt lịch.
exports.getAllBookingsForAdmin = async (req, res) => {
  try {
    await markExpiredPendingBookings();

    const { status } = req.query;
    const query = {};

    if (status && status !== "ALL") {
      if (status === "WAITING_PAYMENT") {
        query.status = { $in: ["WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"] };
      } else if (status === "CONFIRMED") {
        query.status = { $in: ["CONFIRMED", "IN_PROGRESS", "DEPOSITED"] };
      } else {
        query.status = status;
      }
    }

    const bookings = await Booking.find(query)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price category allow_addon")
      .populate("assigned_staff_ids", "full_name email phone")
      .sort({ createdAt: -1 });

    const result = await Promise.all(
      bookings.map((booking) => buildBookingResponse(booking)),
    );

    return res.status(200).json(result);
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi lấy danh sách đơn đặt lịch",
      error: error.message,
    });
  }
};

// Admin cập nhật trạng thái đơn đặt lịch.
exports.updateBookingStatus = async (req, res) => {
  try {
    const { status, payment_method, payment_note } = req.body;

    if (!BOOKING_STATUSES.includes(status)) {
      return res.status(400).json({
        message: "Trạng thái đơn không hợp lệ",
      });
    }

    const booking = await Booking.findById(req.params.id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price").populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price");

    if (!booking) {
      return res.status(404).json({
        message: "Không tìm thấy đơn đặt lịch",
      });
    }

    // Validate transition rules
    const allowedNextStatuses = VALID_TRANSITIONS[booking.status] || [];
    if (!allowedNextStatuses.includes(status)) {
      return res.status(400).json({
        message: `Không thể chuyển trạng thái từ "${booking.status}" sang "${status}". Chuyển trạng thái hợp lệ: ${allowedNextStatuses.join(", ") || "Không có"}.`,
        code: "INVALID_TRANSITION",
      });
    }

    // Tính số tiền còn lại TRƯỚC khi đổi status sang COMPLETED để ghi nhận Payment tất toán chính xác.
    const previousStatus = booking.status;
    let preCompleteRemaining = 0;
    if (status === "COMPLETED") {
      if (payment_method && !["CASH", "TRANSFER", "MANUAL"].includes(payment_method)) {
        return res.status(400).json({
          message: "Phương thức tất toán không hợp lệ. Chọn CASH hoặc TRANSFER.",
        });
      }
      const preSummary = await buildBookingPaymentSummary(booking);
      preCompleteRemaining = preSummary.remaining_amount;
    }

    booking.status = status;

    const adminCancelReason = String(req.body?.cancel_reason || req.body?.reason || "").trim();
    if (status === "CANCELED") {
      if (adminCancelReason) {
        booking.cancel_reason = adminCancelReason;
      }
      await Payment.updateMany(
        {
          reference_id: booking._id,
          reference_type: "BOOKING",
          status: "PENDING",
        },
        { status: "FAILED" },
      );
    }

    await booking.save();

    // Nếu admin hoàn tất đơn và vẫn còn công nợ, tạo bản ghi Payment tất toán để doanh thu thực nhận khớp 100%.
    if (status === "COMPLETED" && preCompleteRemaining > 0) {
      await Payment.create({
        reference_id: booking._id,
        reference_type: "BOOKING",
        amount: preCompleteRemaining,
        payment_method: ["CASH", "TRANSFER"].includes(payment_method) ? payment_method : "CASH",
        payment_type: "FULL",
        payment_note: String(payment_note || "").trim() || "Tất toán khi hoàn tất đơn",
        status: "SUCCESS",
        paid_at: new Date(),
      });
    }

    // Gửi email thông báo theo trạng thái mới
    if (["CONFIRMED", "COMPLETED", "CANCELED"].includes(status)) {
      if (status === "CONFIRMED") {
        const frontendUrl = resolveFrontendUrl();
        const contractLink = booking.contract_token
          ? `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`
          : null;
        const pdfUrl = buildContractPdfApiUrl(req, booking, { download: true });
        await mailService.sendDepositConfirmedEmail(booking, getBookingCustomer(booking), {
          contractLink,
          pdfUrl,
          payment_method: "MANUAL",
          confirmedAmount: booking.deposit_amount || 0,
        });
      } else if (status === "CANCELED") {
        // Mục 5: Admin hủy đơn -> gửi thông báo cho cả Khách và Admin
        await mailService.sendBookingCanceledEmails(booking, getBookingCustomer(booking), {
          canceledBy: "ADMIN",
          previousStatus,
          reason: adminCancelReason,
        });
      } else {
        await mailService.sendStatusChangeEmail(booking, getBookingCustomer(booking));
      }
    }

    const result = await buildBookingResponse(booking, {
      includePayments: true,
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("Update booking status error:", error);

    return res.status(500).json({
      message: "Lỗi cập nhật trạng thái đơn",
      error: error.message,
    });
  }
};



// ==========================================
// STUDIO BUSY SLOTS — cho customer booking mới
// ==========================================

// Lấy danh sách booking chiếm lịch studio theo ngày.
exports.getStudioBusySlots = async (req, res) => {
  try {
    const { date, type = "STUDIO", excludeBookingId } = req.query;

    if (!date) {
      return res.status(400).json({ message: "Thiếu tham số date" });
    }

    const normalizedType = type === "OUTDOOR" ? "OUTDOOR" : type === "ALL" ? null : "STUDIO";

    const baseQuery = {
      ...(normalizedType ? { shooting_type: normalizedType } : {}),
      ...buildDateQuery(date),
      ...activeStatusQuery,
    };

    // Loại trừ đơn hiện tại (dùng cho admin dời lịch — tránh đơn tự block chính nó)
    if (excludeBookingId) {
      baseQuery._id = { $ne: excludeBookingId };
    }

    const bookings = await Booking.find(baseQuery)
      .populate("service_id", "name")
      .select("start_time end_time service_id shooting_type shooting_session status is_custom_schedule_time");

    return res.status(200).json(bookings);
  } catch (error) {
    console.error("Get busy slots error:", error);
    return res.status(500).json({
      message: "Lỗi lấy thông tin lịch bận",
      error: error.message,
    });
  }
};

// ==========================================

// Admin cập nhật ekip phụ trách cho booking.
exports.updateBookingStaff = async (req, res) => {
  try {
    const { id } = req.params;
    const { assigned_staff_ids, external_staff } = req.body;

    const booking = await Booking.findById(id);

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn hàng" });
    }

    if (["CANCELED"].includes(booking.status)) {
      return res.status(400).json({
        message: "Không thể phân ekip cho đơn đã hủy",
      });
    }

    if (assigned_staff_ids !== undefined) {
      if (Array.isArray(assigned_staff_ids) && assigned_staff_ids.length > 0) {
        const validStaff = await User.find({
          _id: { $in: assigned_staff_ids },
          is_active: true,
        });

        if (validStaff.length !== assigned_staff_ids.length) {
          return res.status(400).json({
            message: "Một hoặc nhiều nhân viên không hợp lệ",
          });
        }
      }

      booking.assigned_staff_ids = assigned_staff_ids;
    }

    if (external_staff !== undefined) {
      booking.external_staff = external_staff;
    }

    await booking.save();

    const populatedBooking = await Booking.findById(booking._id)
      .populate("assigned_staff_ids", "full_name email phone");

    return res.status(200).json({
      message: "Cập nhật ekip phụ trách thành công",
      booking: populatedBooking,
    });
  } catch (error) {
    console.error("Update booking staff error:", error);
    return res.status(500).json({
      message: "Lỗi cập nhật ekip",
      error: error.message,
    });
  }
};

// ==========================================
// ADMIN — XÁC NHẬN ĐÃ NHẬN CỌC (CASH/TRANSFER)
// ==========================================

/**
 * Admin xác nhận đã nhận tiền cọc từ khách (tiền mặt hoặc chuyển khoản).
 * Quy trình:
 *  1. Kiểm tra đơn hợp lệ (đang WAITING_PAYMENT).
 *  2. Tạo Payment SUCCESS với phương thức CASH hoặc TRANSFER.
 *  3. Chuyển booking sang CONFIRMED.
 *  4. Gửi email xác nhận đơn chính thức cho khách.
 */
exports.adminConfirmDeposit = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      payment_method, // "CASH" hoặc "TRANSFER"
      amount,         // Số tiền đã nhận (mặc định = deposit_amount)
      payment_note,   // Ghi chú đối soát (vd: "Khách gửi bill qua Zalo")
      transaction_id, // Mã giao dịch ngân hàng (nếu có - legacy)
      bill_image_url, // URL ảnh bill thanh toán (nếu có)
    } = req.body;

    // Chỉ chấp nhận phương thức thủ công
    if (!payment_method || !["CASH", "TRANSFER"].includes(payment_method)) {
      return res.status(400).json({
        message: "Phương thức thanh toán không hợp lệ. Chọn CASH hoặc TRANSFER.",
      });
    }

    const booking = await Booking.findById(id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }

    // Cho phép xác nhận cọc cho các đơn ở trạng thái CONTRACT_SENT, WAITING_PAYMENT hoặc REQUESTED
    if (!["CONTRACT_SENT", "WAITING_PAYMENT", "REQUESTED"].includes(booking.status)) {
      return res.status(400).json({
        message: `Không thể xác nhận cọc cho đơn ở trạng thái "${booking.status}".`,
        code: "INVALID_STATUS",
      });
    }

    const totalAmount = getTotalAmount(booking);
    const depositAmount = booking.deposit_amount > 0
      ? booking.deposit_amount
      : Math.round((totalAmount * (booking.deposit_percent || 30)) / 100);

    // Số tiền admin xác nhận — mặc định bằng deposit_amount
    const confirmedAmount = (amount !== undefined && amount !== null)
      ? Number(amount)
      : depositAmount;

    if (isNaN(confirmedAmount) || confirmedAmount <= 0) {
      return res.status(400).json({ message: "Số tiền xác nhận không hợp lệ" });
    }

    const now = new Date();

    // Tạo Payment SUCCESS — admin ghi nhận đã nhận tiền
    const payment = await Payment.create({
      reference_id: booking._id,
      reference_type: "BOOKING",
      amount: confirmedAmount,
      payment_method,        // CASH hoặc TRANSFER
      payment_type: "DEPOSIT",
      status: "SUCCESS",
      paid_at: now,
      payment_note: payment_note || "",
      transaction_id: transaction_id || "",
      bill_image_url: bill_image_url || "",
    });

    // Chuyển booking sang CONFIRMED — lịch được giữ chính thức
    booking.status = "CONFIRMED";
    booking.hold_expires_at = null; // Không còn hết hạn khi đã CONFIRMED
    if (bill_image_url) {
      booking.deposit_bill_url = bill_image_url;
    }
    await booking.save();

    // Gửi email xác nhận đặt lịch chính thức cho khách
    const frontendUrl = resolveFrontendUrl();
    const contractLink = booking.contract_token
      ? `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`
      : null;
    const pdfUrl = buildContractPdfApiUrl(req, booking, { download: true });

    const emailNotification = await mailService.sendDepositConfirmedEmail(
      booking,
      getBookingCustomer(booking),
      {
        contractLink,
        pdfUrl,
        payment_method,
        confirmedAmount,
      },
    );

    return res.status(200).json({
      message: "Xác nhận nhận cọc thành công. Đơn đặt lịch đã chuyển sang CONFIRMED.",
      booking_id: booking._id,
      payment_id: payment._id,
      payment_method,
      confirmed_amount: confirmedAmount,
      email_notification: emailNotification,
    });
  } catch (error) {
    console.error("Admin confirm deposit error:", error);
    return res.status(500).json({
      message: "Lỗi xác nhận nhận cọc",
      error: error.message,
    });
  }
};

// Alias không còn dùng — giữ để tránh vỡ import cũ nếu có
// exports.createVnpayPayment đã được xóa, đổi sang createBookingRequest

// ==========================================
// ADMIN — DỜI LỊCH ĐƠN CONFIRMED
// ==========================================

/**
 * Admin dời lịch/địa điểm cho đơn đã CONFIRMED (khách đã xác nhận HĐ và thanh toán cọc).
 * Chỉ được sửa: shoot_date, shooting_session, location, note, contract_note.
 * Không sửa: service, total_amount, deposit_amount, payment, trạng thái đơn.
 * Kiểm tra conflict lịch như cũ, loại trừ chính đơn đang sửa.
 * Regenerate PDF hợp đồng với thông tin mới.
 * Trạng thái đơn vẫn giữ CONFIRMED sau khi cập nhật.
 */
exports.rescheduleBooking = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }
    const {
      shoot_date,
      shooting_session,
      location,
      note,
      contract_note,
      reschedule_reason,
      reschedule_reason_type,
      reschedule_reason_note,
      reschedule_surcharge_amount,
    } = req.body;

    const booking = await Booking.findById(id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name email");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }

    // Chỉ cho phép dời lịch đơn CONFIRMED
    if (booking.status !== "CONFIRMED") {
      return res.status(400).json({
        message: `Chỉ có thể dời lịch đơn ở trạng thái CONFIRMED. Đơn hiện tại: "${booking.status}".`,
        code: "INVALID_STATUS_FOR_RESCHEDULE",
      });
    }

    // Dùng ngày/buổi mới nếu có, không thì giữ nguyên
    const effectiveShootDate = shoot_date || moment(booking.start_time).utcOffset(7).format("YYYY-MM-DD");
    if (!moment.utc(effectiveShootDate, "YYYY-MM-DD", true).isValid()) {
      return res.status(400).json({ message: "Ngày chụp không hợp lệ." });
    }
    const effectiveSession = shooting_session || booking.shooting_session;
    const { custom_start_time, custom_end_time, schedule_note, use_custom_time_on_contract } = req.body;

    // Validate buổi chụp
    if (!VALID_SHOOTING_SESSIONS.includes(effectiveSession)) {
      return res.status(400).json({ message: "Buổi chụp không hợp lệ." });
    }

    // Tính lại start_time/end_time
    let startDate, endDate, isCustomScheduleTime = false;
    try {
      const times = getSessionTimes(effectiveShootDate, effectiveSession, custom_start_time, custom_end_time);
      startDate = times.startDate;
      endDate = times.endDate;
      isCustomScheduleTime = Boolean(times.isCustom);
    } catch (e) {
      return res.status(400).json({ message: e.message });
    }

    // Chặn dời lịch về ngày đã qua
    if (startDate < new Date()) {
      return res.status(400).json({
        message: "Không thể dời lịch về ngày đã qua. Vui lòng chọn ngày trong tương lai.",
        code: "PAST_DATE_NOT_ALLOWED",
      });
    }

    // Lưu thông tin lịch cũ trước khi cập nhật (dùng để tổng hợp bảng kê phát sinh cho email thông báo)
    const oldDateDisplay = moment(booking.start_time).utcOffset(7).format("DD/MM/YYYY");
    const oldSessionDisplay = formatShootingSessionForContract(booking, booking.shooting_session);
    const oldLocation = booking.location || "";
    const oldContractNote = String(booking.contract_note || "").trim();
    const oldRescheduleReasonType = booking.reschedule_reason_type || "NONE";
    const oldRescheduleSurcharge = Number(booking.reschedule_surcharge_amount || 0);

    // Phân loại lý do dời lịch & tính phụ thu dời lịch (Thời tiết/Bất khả kháng/Studio -> 0đ; Do khách -> phụ thu Admin nhập)
    const normalizedReasonType = reschedule_reason_type
      ? String(reschedule_reason_type).trim().toUpperCase()
      : (oldRescheduleReasonType !== "NONE" ? oldRescheduleReasonType : "WEATHER_FORCE_MAJEURE");
    if (!VALID_RESCHEDULE_REASON_TYPES.includes(normalizedReasonType)) {
      return res.status(400).json({ message: "Loại lý do dời lịch không hợp lệ." });
    }

    let nextRescheduleSurcharge = oldRescheduleSurcharge;
    if (normalizedReasonType !== "CUSTOMER_REQUEST") {
      nextRescheduleSurcharge = 0;
    } else if (reschedule_surcharge_amount !== undefined && reschedule_surcharge_amount !== null) {
      const parsedSurcharge = Number(reschedule_surcharge_amount);
      if (!Number.isFinite(parsedSurcharge) || parsedSurcharge < 0) {
        return res.status(400).json({ message: "Phụ thu dời lịch không hợp lệ." });
      }
      nextRescheduleSurcharge = parsedSurcharge;
    }

    const rescheduleDelta = nextRescheduleSurcharge - oldRescheduleSurcharge;
    const nextTotalAmount = Number(booking.total_amount || 0) + rescheduleDelta;

    const paymentSummary = await buildBookingPaymentSummary(booking);
    if (paymentSummary.paid_amount > 0 && nextTotalAmount < paymentSummary.paid_amount) {
      return res.status(400).json({
        message: `Tổng tiền đơn mới (${nextTotalAmount.toLocaleString("vi-VN")}đ) không được nhỏ hơn số tiền khách đã thanh toán (${paymentSummary.paid_amount.toLocaleString("vi-VN")}đ).`,
        code: "TOTAL_LESS_THAN_PAID",
        paid_amount: paymentSummary.paid_amount,
      });
    }

    // Cập nhật lịch
    booking.start_time = startDate;
    booking.end_time = endDate;
    booking.shooting_session = effectiveSession;
    booking.is_custom_schedule_time = isCustomScheduleTime;
    if (schedule_note !== undefined) booking.schedule_note = String(schedule_note || "").trim();
    if (use_custom_time_on_contract !== undefined) booking.use_custom_time_on_contract = Boolean(use_custom_time_on_contract);

    // Cập nhật địa điểm — cho phép sửa cho cả STUDIO và OUTDOOR khi dời lịch
    if (location !== undefined) {
      if (!location || !location.trim()) {
        return res.status(400).json({ message: "Vui lòng nhập địa điểm chụp" });
      }
      booking.location = location.trim();
    }

    // Cập nhật lý do & phụ thu dời lịch + tổng tiền mới (bảo toàn tiền cọc đã thanh toán)
    booking.reschedule_reason_type = normalizedReasonType;
    const effectiveReasonNote = String(reschedule_reason_note ?? reschedule_reason ?? booking.reschedule_reason_note ?? "").trim();
    booking.reschedule_reason_note = effectiveReasonNote;
    booking.reschedule_surcharge_amount = nextRescheduleSurcharge;
    booking.total_amount = nextTotalAmount;
    booking.deposit_percent = nextTotalAmount > 0
      ? Math.min(100, Math.max(0, Math.round((Number(booking.deposit_amount || 0) / nextTotalAmount) * 100)))
      : 30;

    // Cập nhật ghi chú nếu có
    if (note !== undefined) booking.note = String(note || "").trim();
    if (contract_note !== undefined) booking.contract_note = String(contract_note || "").trim();

    // Đảm bảo có contract_token (nếu chưa có thì tạo mới)
    if (!booking.contract_token) {
      booking.contract_token = crypto.randomBytes(32).toString("hex");
    }

    // Tổng hợp bảng kê phát sinh khi dời lịch
    const nowAdj = new Date();
    const newDateDisplay = moment(booking.start_time).utcOffset(7).format("DD/MM/YYYY");
    const newSessionDisplay = formatShootingSessionForContract(booking, booking.shooting_session);
    const newLocation = booking.location || "";
    const newContractNote = String(booking.contract_note || "").trim();
    const adjustments = [];

    if (oldDateDisplay !== newDateDisplay || oldSessionDisplay !== newSessionDisplay) {
      booking.reschedule_count = Number(booking.reschedule_count || 0) + 1;
      adjustments.push({
        type: "SCHEDULE_CHANGED",
        label: "Dời lịch chụp",
        detail: "",
        before: `${oldDateDisplay} · ${oldSessionDisplay}`,
        after: `${newDateDisplay} · ${newSessionDisplay}`,
        amount_delta: 0,
        created_at: nowAdj,
      });
    }
    if (oldLocation !== newLocation) {
      adjustments.push({
        type: "LOCATION_CHANGED",
        label: "Đổi địa điểm",
        detail: "",
        before: oldLocation || "Chưa có",
        after: newLocation || "Chưa có",
        amount_delta: 0,
        created_at: nowAdj,
      });
    }
    const reasonNotePart = effectiveReasonNote ? ` (${effectiveReasonNote})` : "";
    adjustments.push({
      type: "RESCHEDULE_SURCHARGE",
      label: "Phụ thu dời lịch",
      detail:
        normalizedReasonType === "WEATHER_FORCE_MAJEURE"
          ? `Miễn phí (0đ) — Thời tiết xấu / Bất khả kháng / Do Studio${reasonNotePart}`
          : normalizedReasonType === "CUSTOMER_REQUEST"
            ? `Do khách hàng yêu cầu: ${nextRescheduleSurcharge.toLocaleString("vi-VN")}đ${reasonNotePart}`
            : "Không áp dụng (0đ)",
      before: `${oldRescheduleSurcharge.toLocaleString("vi-VN")}đ`,
      after: `${nextRescheduleSurcharge.toLocaleString("vi-VN")}đ`,
      amount_delta: rescheduleDelta,
      created_at: nowAdj,
    });
    if (oldContractNote !== newContractNote) {
      adjustments.push({
        type: "CONTRACT_NOTE",
        label: "Điều khoản hợp đồng",
        detail: "",
        before: oldContractNote || "Không có",
        after: newContractNote || "Không có",
        amount_delta: 0,
        created_at: nowAdj,
      });
    }

    if (!Array.isArray(booking.post_confirm_adjustments)) {
      booking.post_confirm_adjustments = [];
    }
    booking.post_confirm_adjustments.push(...adjustments);

    // Trạng thái VẪN GIỮ CONFIRMED — không đổi
    await booking.save();

    const frontendUrl = resolveFrontendUrl();
    const contractLink = `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`;

    // Sinh lại QR code
    const qrCodeDataUrl = await generateQrDataUrl(contractLink);

    // Sinh lại PDF từ template hiện hành để đồng nhất nội dung hợp đồng (gắn paid_amount thực tế).
    try {
      const contractBooking = await Booking.findById(booking._id)
        .populate("customer_id", "full_name email phone")
        .populate("original_service_ids", "name base_price")
        .populate("service_id", "name base_price")
        .populate("extra_service_ids", "name base_price");
      const contractDoc = await attachActualPaidForContract(contractBooking);
      const generated = await generateBookingContractPdf(contractDoc);
      const bookingCode = formatBookingCode(booking);
      const uploaded = await uploadBookingContractPdf(generated.buffer, bookingCode);
      booking.contract_file_url = uploaded.secure_url;
      booking.contract_original_name = `Hop-dong-${bookingCode}.pdf`;
      await booking.save();
    } catch (pdfErr) {
      console.error("[rescheduleBooking] Lỗi sinh PDF:", pdfErr.message);
    }

    const pdfUrl = buildContractPdfApiUrl(req, booking);
    const pdfDownloadUrl = buildContractPdfApiUrl(req, booking, { download: true });

    const populatedBooking = await Booking.findById(booking._id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name email");

    const emailNotification = await mailService.sendBookingUpdatedContractEmail(
      populatedBooking || booking,
      getBookingCustomer(populatedBooking || booking),
      {
        contractLink,
        pdfUrl: pdfDownloadUrl,
        qrCodeDataUrl,
        paidAmount: paymentSummary.paid_amount,
        adjustments,
      },
    );

    const overlaps = await findTimeOverlapConflicts({
      shootDateStr: effectiveShootDate,
      startDate: booking.start_time,
      endDate: booking.end_time,
      excludeBookingId: booking._id,
    });

    return res.status(200).json({
      message: "Cập nhật lịch thành công. File hợp đồng PDF đã được tạo lại.",
      booking: populatedBooking,
      contract_link: contractLink,
      qr_code: qrCodeDataUrl,
      pdf_url: pdfUrl,
      email_notification: emailNotification,
      overlaps: overlaps.map((item) => ({
        _id: item._id,
        booking_code: formatBookingCode(item),
        customer_name: item.customer_full_name || item.customer_id?.full_name || "Khách hàng",
        shooting_type: item.shooting_type,
        start_time_str: moment(item.start_time).utcOffset(7).format("HH:mm"),
        end_time_str: moment(item.end_time).utcOffset(7).format("HH:mm"),
      })),
    });
  } catch (error) {
    console.error("Reschedule booking error:", error);
    return res.status(500).json({
      message: "Lỗi cập nhật lịch đơn",
      error: error.message,
    });
  }
};

// ==========================================
// ADMIN — XUẤT VÀ GỬI HỢP ĐỒNG TỪ TEMPLATE
// ==========================================

/**
 * Admin tạo PDF từ template DOCX/XLSX đã điền bằng thông tin của booking.
 * Chỉ lưu file vào booking; chưa đổi trạng thái đơn sang WAITING_PAYMENT.
 */
exports.generateContractPdfFromTemplate = async (req, res) => {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }
    if (!["REQUESTED", "CONTRACT_SENT", "WAITING_PAYMENT", "CONFIRMED"].includes(booking.status)) {
      return res.status(400).json({
        message: `Chỉ có thể tạo hợp đồng cho đơn ở trạng thái REQUESTED, WAITING_PAYMENT hoặc CONFIRMED. Đơn hiện tại: "${booking.status}".`,
      });
    }

    const contractDoc = await attachActualPaidForContract(booking);
    const generated = await generateBookingContractPdf(contractDoc, req.body || {});
    const bookingCode = formatBookingCode(booking);
    const uploaded = await uploadBookingContractPdf(generated.buffer, bookingCode);
    const fileName = `Hop-dong-${bookingCode}.pdf`;
    booking.contract_file_url = uploaded.secure_url;
    booking.contract_original_name = fileName;
    await booking.save();

    return res.status(200).json({
      message: "Đã tạo PDF hợp đồng từ dữ liệu đơn đặt lịch.",
      pdf_url: booking.contract_token ? buildContractPdfApiUrl(req, booking) : uploaded.secure_url,
      contract_file_url: uploaded.secure_url,
      contract_original_name: fileName,
      booking_id: booking._id,
    });
  } catch (error) {
    console.error("Generate contract PDF from template error:", error);
    return res.status(error.statusCode || 500).json({
      message: error.message || "Không thể tạo PDF hợp đồng",
    });
  }
};

exports.previewContractPdfFromTemplate = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");
    if (!booking) return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    if (!["REQUESTED", "CONTRACT_SENT", "WAITING_PAYMENT", "CONFIRMED", "IN_PROGRESS"].includes(booking.status)) {
      return res.status(400).json({ message: "Đơn không ở trạng thái có thể xem trước hợp đồng." });
    }
    const contractDoc = await attachActualPaidForContract(booking);
    const generated = await generateBookingContractPdf(contractDoc, req.body || {});

    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", "inline; filename=contract-preview.pdf");
    return res.send(generated.buffer);
  } catch (error) {
    console.error("Preview contract PDF error:", error);
    return res.status(error.statusCode || 500).json({ message: error.message || "Không thể xem trước hợp đồng" });
  }
};

/**
 * [POST] /api/bookings/admin/preview-draft-contract-pdf
 * Admin xem trước hợp đồng PDF ngay trên trang Tạo đơn đặt hộ trước khi lưu vào DB.
 * Không ghi DB và không upload Cloudinary.
 */
exports.previewDraftContractPdf = async (req, res) => {
  try {
    const {
      customer_full_name,
      customer_email,
      customer_phone,
      service_id,
      service_ids,
      original_service_ids,
      extra_service_ids,
      shoot_date,
      shooting_type,
      shooting_session,
      custom_start_time,
      custom_end_time,
      use_custom_time_on_contract,
      location,
      travel_surcharge_amount,
      travel_surcharge_status,
      total_amount,
      deposit_amount,
      contract_note,
      contract_type,
    } = req.body || {};

    const requestedMainIds = [
      ...(Array.isArray(service_ids) ? service_ids : []),
      ...(Array.isArray(original_service_ids) ? original_service_ids : []),
      ...(service_id ? [service_id] : []),
    ];
    const mainIds = [...new Set(requestedMainIds.map((id) => String(id || "")).filter(Boolean))];
    if (mainIds.length === 0) {
      return res.status(400).json({ message: "Vui lòng chọn ít nhất 1 gói dịch vụ chính để xem trước hợp đồng." });
    }
    if (!shoot_date || !moment.utc(shoot_date, "YYYY-MM-DD", true).isValid()) {
      return res.status(400).json({ message: "Vui lòng chọn ngày chụp hợp lệ để xem trước hợp đồng." });
    }

    const effectiveShootingType = shooting_type === "OUTDOOR" ? "OUTDOOR" : "STUDIO";
    const effectiveSession = VALID_SHOOTING_SESSIONS.includes(shooting_session) ? shooting_session : "MORNING";

    let startDate, endDate;
    try {
      const times = getSessionTimes(shoot_date, effectiveSession, custom_start_time, custom_end_time);
      startDate = times.startDate;
      endDate = times.endDate;
    } catch (e) {
      return res.status(400).json({ message: e.message });
    }

    const mainIdSet = new Set(mainIds);
    const addonIds = Array.isArray(extra_service_ids)
      ? [...new Set(extra_service_ids.map((id) => String(id || "")).filter((id) => id && !mainIdSet.has(id)))]
      : [];

    const foundMainServices = await Service.find({ _id: { $in: mainIds } }).select("name base_price").lean();
    if (foundMainServices.length !== mainIds.length) {
      return res.status(404).json({ message: "Một hoặc nhiều gói dịch vụ chính không tồn tại." });
    }
    const mainById = new Map(foundMainServices.map((s) => [String(s._id), s]));
    const orderedMainServices = mainIds.map((id) => mainById.get(id));

    const foundAddonServices = addonIds.length > 0
      ? await Service.find({ _id: { $in: addonIds } }).select("name base_price").lean()
      : [];
    if (foundAddonServices.length !== addonIds.length) {
      return res.status(400).json({ message: "Một hoặc nhiều gói đi kèm không tồn tại." });
    }

    const travelSurcharge = effectiveShootingType === "STUDIO"
      ? 0
      : Math.max(0, Number(travel_surcharge_amount || 0));
    const travelStatus = effectiveShootingType === "STUDIO" || travelSurcharge === 0
      ? "NOT_APPLICABLE"
      : (["NOT_APPLICABLE", "ESTIMATED", "QUOTE_REQUIRED"].includes(travel_surcharge_status)
        ? travel_surcharge_status
        : "ESTIMATED");

    const servicesTotal =
      orderedMainServices.reduce((sum, s) => sum + Number(s.base_price || 0), 0) +
      foundAddonServices.reduce((sum, s) => sum + Number(s.base_price || 0), 0);
    const computedTotal = servicesTotal + travelSurcharge;
    const finalTotal = total_amount !== undefined && total_amount !== null && total_amount !== ""
      ? Number(total_amount)
      : computedTotal;
    if (!Number.isFinite(finalTotal) || finalTotal < 0) {
      return res.status(400).json({ message: "Tổng tiền không hợp lệ." });
    }

    const finalDeposit = deposit_amount !== undefined && deposit_amount !== null && deposit_amount !== ""
      ? Number(deposit_amount)
      : Math.round((finalTotal * 30) / 100);
    if (!Number.isFinite(finalDeposit) || finalDeposit < 0 || finalDeposit > finalTotal) {
      return res.status(400).json({ message: "Tiền cọc không hợp lệ hoặc lớn hơn tổng giá trị đơn." });
    }

    const templateSelection = await resolveContractTemplateSelection(contract_type);
    const draftBooking = {
      _id: "BAN-NHAP",
      customer_full_name: String(customer_full_name || "").trim(),
      customer_email: String(customer_email || "").trim().toLowerCase(),
      customer_phone: String(customer_phone || "").trim(),
      service_id: orderedMainServices[0],
      original_service_ids: orderedMainServices,
      extra_service_ids: foundAddonServices,
      shooting_type: effectiveShootingType,
      shooting_session: effectiveSession,
      start_time: startDate,
      end_time: endDate,
      use_custom_time_on_contract: Boolean(use_custom_time_on_contract || effectiveSession === "CUSTOM"),
      location: effectiveShootingType === "STUDIO" ? STUDIO_LOCATION : String(location || "").trim(),
      travel_surcharge_amount: travelSurcharge,
      travel_surcharge_status: travelStatus,
      total_amount: finalTotal,
      deposit_percent: 30,
      deposit_amount: finalDeposit,
      contract_note: String(contract_note || "").trim(),
      contract_sent_at: new Date(),
      ...templateSelection,
    };

    const generated = await generateBookingContractPdf(draftBooking);
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", "inline; filename=contract-draft-preview.pdf");
    return res.send(generated.buffer);
  } catch (error) {
    console.error("Preview draft contract PDF error:", error);
    return res.status(error.statusCode || 500).json({
      message: error.message || "Không thể xem trước hợp đồng",
    });
  }
};

exports.getBookingForContractEditor = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");
    if (!booking) return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    if (!["REQUESTED", "WAITING_PAYMENT", "CONTRACT_SENT", "CONFIRMED"].includes(booking.status)) {
      return res.status(400).json({ message: "Đơn không ở trạng thái có thể chỉnh sửa hợp đồng." });
    }
    const enriched = await buildBookingResponse(booking, { includePayments: true });
    return res.json(enriched);
  } catch (error) {
    return res.status(500).json({ message: "Không thể tải dữ liệu hợp đồng", error: error.message });
  }
};

/**
 * Admin tạo đơn / gửi hợp đồng cho khách (REQUESTED / WAITING_PAYMENT -> WAITING_PAYMENT).
 * Nhận PDF vừa sinh từ template, tạo token, link/QR và tự động gửi email hợp đồng (kèm QR inline) cho khách.
 */
exports.sendContract = async (req, res) => {
  try {
    const { id } = req.params;
    const { contract_file_url, contract_original_name, changes, adjustments } = req.body || {};

    const booking = await Booking.findById(id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name base_price")
      .populate("extra_service_ids", "name base_price");
    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }

    if (!contract_file_url && !booking.contract_file_url) {
      return res.status(400).json({ message: "Hãy tạo PDF từ template hợp đồng trước khi tạo link/QR." });
    }

    if (!booking.shooting_type || !booking.shooting_session) {
      return res.status(400).json({
        message: "Vui lòng cập nhật hình thức, buổi và giờ chụp sau khi tư vấn với khách trước khi tạo hợp đồng.",
      });
    }

    if (!["REQUESTED", "WAITING_PAYMENT", "CONTRACT_SENT", "CONFIRMED"].includes(booking.status)) {
      return res.status(400).json({
        message: `Chỉ có thể tạo hợp đồng cho đơn ở trạng thái REQUESTED, WAITING_PAYMENT hoặc CONFIRMED. Đơn hiện tại: "${booking.status}".`
      });
    }

    const wasAlreadyConfirmed = booking.status === "CONFIRMED";

    if (contract_file_url) {
      booking.contract_file_url = contract_file_url;
    }
    if (contract_original_name) {
      booking.contract_original_name = contract_original_name;
    }

    if (!booking.contract_token) {
      booking.contract_token = crypto.randomBytes(24).toString("hex");
    }

    if (!wasAlreadyConfirmed) {
      booking.status = "WAITING_PAYMENT";
      booking.hold_expires_at = moment().add(24, "hours").toDate();
    }
    booking.contract_sent_at = booking.contract_sent_at || new Date();
    await booking.save();

    const frontendUrl = resolveFrontendUrl();
    const contractLink = `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`;
    const qrCodeDataUrl = await generateQrDataUrl(contractLink);
    const pdfUrl = buildContractPdfApiUrl(req, booking);
    const pdfDownloadUrl = buildContractPdfApiUrl(req, booking, { download: true });

    // Mục 2: Nếu đơn chưa CONFIRMED -> gửi email hợp đồng & hướng dẫn đặt cọc.
    // Nếu đơn đã CONFIRMED -> gửi email thông báo cập nhật đơn & hợp đồng mới (kèm tóm tắt thay đổi + số tiền còn lại mới).
    let emailNotification;
    if (wasAlreadyConfirmed) {
      const paymentSummary = await buildBookingPaymentSummary(booking);
      const safeChanges = Array.isArray(changes)
        ? changes
            .filter((item) => item && typeof item.label === "string")
            .slice(0, 12)
            .map((item) => ({
              label: String(item.label).trim(),
              before: String(item.before ?? "").trim(),
              after: String(item.after ?? "").trim(),
            }))
        : [];
      const safeAdjustments = sanitizeAdjustmentsInput(adjustments);
      emailNotification = await mailService.sendBookingUpdatedContractEmail(
        booking,
        getBookingCustomer(booking),
        {
          contractLink,
          pdfUrl: pdfDownloadUrl,
          qrCodeDataUrl,
          paidAmount: paymentSummary.paid_amount,
          changes: safeChanges,
          adjustments: safeAdjustments,
        },
      );
    } else {
      emailNotification = await mailService.sendContractEmail(
        booking,
        getBookingCustomer(booking),
        {
          contractLink,
          pdfUrl: pdfDownloadUrl,
          qrCodeDataUrl,
          isUpdateAfterConfirmed: false,
        },
      );
    }

    return res.status(200).json({
      message: "Tạo hợp đồng thành công!",
      contract_link: contractLink,
      qr_code: qrCodeDataUrl,
      pdf_url: pdfUrl,
      email_notification: emailNotification,
      booking,
    });
  } catch (error) {
    console.error("Send contract error:", error);
    return res.status(500).json({
      message: "Lỗi tạo hợp đồng",
      error: error.message,
    });
  }
};

// ==========================================
// ADMIN — XEM LẠI QR/LINK HĐ
// ==========================================

/**
 * Admin xem lại QR/link hợp đồng của một đơn đã có contract_token.
 */
exports.getContractInfo = async (req, res) => {
  try {
    const { id } = req.params;

    const booking = await Booking.findById(id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name")
      .populate("service_id", "name");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch" });
    }

    if (!booking.contract_token) {
      return res.status(400).json({
        message: "Đơn này chưa có hợp đồng. Hãy bấm tạo hợp đồng trước.",
        code: "NO_CONTRACT_TOKEN",
      });
    }

    const frontendUrl = resolveFrontendUrl();
    const contractLink = `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`;
    const pdfUrl = buildContractPdfApiUrl(req, booking);

    const qrCodeDataUrl = await generateQrDataUrl(contractLink);
    const mainNames = Array.isArray(booking.original_service_ids) && booking.original_service_ids.length > 0
      ? booking.original_service_ids.map((s) => s?.name).filter(Boolean)
      : (booking.service_id?.name ? [booking.service_id.name] : []);

    return res.status(200).json({
      booking_id: booking._id,
      customer_name: getBookingCustomer(booking).full_name,
      service_name: mainNames.join(", "),
      status: booking.status,
      contract_link: contractLink,
      qr_code: qrCodeDataUrl,
      pdf_url: pdfUrl,
    });
  } catch (error) {
    console.error("Get contract info error:", error);
    return res.status(500).json({
      message: "Lỗi lấy thông tin hợp đồng",
      error: error.message,
    });
  }
};

// ==========================================
// THỜI KHÓA BIỂU ADMIN & ĐỒNG BỘ LỊCH KHÁCH HÀNG
// ==========================================

/**
 * GET /api/bookings/admin/timetable?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&shooting_type=ALL
 * Trả về danh sách các đơn đặt lịch trong tuần/tháng kèm gợi ý thời gian di chuyển,
 * phát hiện xung đột khung giờ và danh sách ngày nghỉ/lễ của Studio.
 */
exports.getAdminTimetable = async (req, res) => {
  try {
    await markExpiredPendingBookings();

    const { startDate, endDate, shooting_type = "ALL", include_canceled = "false" } = req.query;

    const startMoment = startDate
      ? moment.utc(startDate, "YYYY-MM-DD").utcOffset(7, true).startOf("day")
      : moment().utcOffset(7).startOf("isoWeek");
    const endMoment = endDate
      ? moment.utc(endDate, "YYYY-MM-DD").utcOffset(7, true).endOf("day")
      : startMoment.clone().add(6, "days").endOf("day");

    if (!startMoment.isValid() || !endMoment.isValid()) {
      return res.status(400).json({ message: "Khoảng thời gian truy vấn không hợp lệ." });
    }

    const query = {
      start_time: {
        $gte: startMoment.clone().utc().toDate(),
        $lte: endMoment.clone().utc().toDate(),
      },
    };

    if (include_canceled !== "true") {
      query.status = { $ne: "CANCELED" };
    }
    if (shooting_type && ["STUDIO", "OUTDOOR"].includes(shooting_type)) {
      query.shooting_type = shooting_type;
    }

    const [bookings, holidays] = await Promise.all([
      Booking.find(query)
        .populate("customer_id", "full_name email phone")
        .populate("original_service_ids", "name base_price")
        .populate("service_id", "name thumbnail base_price")
        .populate("extra_service_ids", "name base_price category allow_addon")
        .populate("assigned_staff_ids", "full_name email phone")
        .sort({ start_time: 1 }),
      Holiday.find({ is_active: true }).lean(),
    ]);

    const enrichedBookings = bookings.map((b) => {
      const obj = typeof b.toObject === "function" ? b.toObject() : b;
      const startLocal = moment(obj.start_time).utcOffset(7);
      const endLocalRaw = moment(obj.end_time).utcOffset(7);
      // Nếu đơn cũ có end_time <= start_time (do chưa chọn buổi), hiển thị tạm 4 giờ để dễ quản lý trên thời khóa biểu
      const endLocal = endLocalRaw.valueOf() > startLocal.valueOf()
        ? endLocalRaw
        : startLocal.clone().add(4, "hours");

      const dateStr = startLocal.format("YYYY-MM-DD");
      const startTimeStr = startLocal.format("HH:mm");
      const endTimeStr = endLocal.format("HH:mm");
      const durationMinutes = Math.max(30, Math.round((endLocal.valueOf() - startLocal.valueOf()) / 60000));

      const suggestedTravelBufferMinutes = getSuggestedTravelBufferMinutes(obj.travel_distance_km, obj.shooting_type);
      const baseSessionEndHour = SESSION_TIME_MAP[obj.shooting_session || "MORNING"]?.endHour || 12;
      const baseSessionEndMin = SESSION_TIME_MAP[obj.shooting_session || "MORNING"]?.endMin || 0;
      const suggestedEndMoment = startLocal.clone()
        .hour(baseSessionEndHour)
        .minute(baseSessionEndMin)
        .add(suggestedTravelBufferMinutes, "minutes");

      // Kiểm tra xem giờ kết thúc có lấn sang ca sau không (VD: đơn buổi sáng nhưng kết thúc sau 13:00)
      const spansIntoAfternoon =
        obj.shooting_session === "MORNING" &&
        (endLocal.hour() > 13 || (endLocal.hour() === 13 && endLocal.minute() > 0));
      const spansIntoEvening =
        (obj.shooting_session === "MORNING" || obj.shooting_session === "AFTERNOON") &&
        (endLocal.hour() > 17 || (endLocal.hour() === 17 && endLocal.minute() > 30));

      return {
        ...obj,
        booking_code: formatBookingCode(obj),
        shoot_date_str: dateStr,
        start_time_str: startTimeStr,
        end_time_str: endTimeStr,
        duration_minutes: durationMinutes,
        suggested_travel_buffer_minutes: suggestedTravelBufferMinutes,
        suggested_end_time_str: suggestedTravelBufferMinutes > 0 ? suggestedEndMoment.format("HH:mm") : null,
        spans_into_afternoon: spansIntoAfternoon,
        spans_into_evening: spansIntoEvening,
        _start_ms: startLocal.valueOf(),
        _end_ms: endLocal.valueOf(),
      };
    });

    // Phát hiện xung đột khung giờ giữa các đơn chưa hủy trong cùng một ngày
    for (let i = 0; i < enrichedBookings.length; i++) {
      const a = enrichedBookings[i];
      a.overlapping_bookings = [];
      if (a.status === "CANCELED") continue;
      for (let j = 0; j < enrichedBookings.length; j++) {
        if (i === j) continue;
        const b = enrichedBookings[j];
        if (b.status === "CANCELED" || a.shoot_date_str !== b.shoot_date_str) continue;
        if (a._start_ms < b._end_ms && a._end_ms > b._start_ms) {
          a.overlapping_bookings.push({
            _id: b._id,
            booking_code: formatBookingCode(b),
            customer_name: b.customer_full_name || b.customer_id?.full_name || "Khách hàng",
            shooting_type: b.shooting_type,
            start_time_str: b.start_time_str,
            end_time_str: b.end_time_str,
            same_shooting_type: a.shooting_type === b.shooting_type,
          });
        }
      }
    }

    return res.status(200).json({
      startDate: startMoment.format("YYYY-MM-DD"),
      endDate: endMoment.format("YYYY-MM-DD"),
      bookings: enrichedBookings,
      holidays,
    });
  } catch (error) {
    console.error("Get admin timetable error:", error);
    return res.status(500).json({
      message: "Không thể tải dữ liệu thời khóa biểu",
      error: error.message,
    });
  }
};

/**
 * PUT /api/bookings/:id/schedule
 * Admin tùy chỉnh nhanh ngày chụp, buổi chụp, giờ bắt đầu và giờ kết thúc dự kiến
 * của đơn hàng ngay trên Thời khóa biểu (VD: cộng thêm thời gian đi lại ngoại cảnh TP.HCM).
 */
exports.updateBookingSchedule = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      shoot_date,
      shooting_session,
      custom_start_time,
      custom_end_time,
      schedule_note,
      use_custom_time_on_contract,
      shooting_type,
      location,
      notify_customer,
    } = req.body || {};

    const booking = await Booking.findById(id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price")
      .populate("assigned_staff_ids", "full_name email phone");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch." });
    }
    if (booking.status === "CANCELED") {
      return res.status(400).json({ message: "Không thể chỉnh lịch cho đơn đã hủy." });
    }

    const effectiveShootDate = shoot_date || moment(booking.start_time).utcOffset(7).format("YYYY-MM-DD");
    if (!moment.utc(effectiveShootDate, "YYYY-MM-DD", true).isValid()) {
      return res.status(400).json({ message: "Ngày chụp không hợp lệ." });
    }
    const effectiveSession = shooting_session || booking.shooting_session || "MORNING";

    if (!VALID_SHOOTING_SESSIONS.includes(effectiveSession)) {
      return res.status(400).json({ message: "Buổi chụp không hợp lệ." });
    }

    let times;
    try {
      times = getSessionTimes(effectiveShootDate, effectiveSession, custom_start_time, custom_end_time);
    } catch (e) {
      return res.status(400).json({ message: e.message });
    }

    const oldDateStr = moment(booking.start_time).utcOffset(7).format("YYYY-MM-DD");
    const oldDateDisplay = moment(booking.start_time).utcOffset(7).format("DD/MM/YYYY");
    const oldSession = booking.shooting_session;
    const oldSessionDisplay = formatShootingSessionForContract(booking, booking.shooting_session);
    const oldLocationDisplay = booking.location || "";
    const oldUseCustomContract = Boolean(booking.use_custom_time_on_contract);

    booking.start_time = times.startDate;
    booking.end_time = times.endDate;
    booking.shooting_session = effectiveSession;
    booking.is_custom_schedule_time = Boolean(times.isCustom);

    if (schedule_note !== undefined) {
      booking.schedule_note = String(schedule_note || "").trim();
    }
    if (use_custom_time_on_contract !== undefined) {
      booking.use_custom_time_on_contract = Boolean(use_custom_time_on_contract);
    }
    if (shooting_type && ["STUDIO", "OUTDOOR"].includes(shooting_type)) {
      booking.shooting_type = shooting_type;
      if (shooting_type === "STUDIO") {
        booking.location = STUDIO_LOCATION;
      }
    }
    if (location !== undefined && booking.shooting_type === "OUTDOOR") {
      booking.location = String(location || "").trim();
    }

    const shouldNotifyConfirmedUpdate = Boolean(notify_customer) && booking.status === "CONFIRMED";
    if (shouldNotifyConfirmedUpdate && !booking.contract_token) {
      booking.contract_token = crypto.randomBytes(24).toString("hex");
    }

    const newDateDisplay = moment(booking.start_time).utcOffset(7).format("DD/MM/YYYY");
    const newSessionDisplay = formatShootingSessionForContract(booking, booking.shooting_session);
    const newLocationDisplay = booking.location || "";
    const scheduleAdjustments = [];
    if (booking.status === "CONFIRMED") {
      const nowAdj = new Date();
      if (oldDateDisplay !== newDateDisplay || oldSessionDisplay !== newSessionDisplay) {
        booking.reschedule_count = Number(booking.reschedule_count || 0) + 1;
        scheduleAdjustments.push({
          type: "SCHEDULE_CHANGED",
          label: "Dời lịch chụp",
          detail: "",
          before: `${oldDateDisplay} · ${oldSessionDisplay}`,
          after: `${newDateDisplay} · ${newSessionDisplay}`,
          amount_delta: 0,
          created_at: nowAdj,
        });
      }
      if (oldLocationDisplay !== newLocationDisplay) {
        scheduleAdjustments.push({
          type: "LOCATION_CHANGED",
          label: "Đổi địa điểm",
          detail: "",
          before: oldLocationDisplay || "Chưa có",
          after: newLocationDisplay || "Chưa có",
          amount_delta: 0,
          created_at: nowAdj,
        });
      }
      if (scheduleAdjustments.length > 0) {
        if (!Array.isArray(booking.post_confirm_adjustments)) {
          booking.post_confirm_adjustments = [];
        }
        booking.post_confirm_adjustments.push(...scheduleAdjustments);
      }
    }

    await booking.save();

    // Nếu thay đổi có ảnh hưởng tới nội dung Hợp đồng (ngày chụp, buổi chụp, hoặc bật/tắt hiển thị giờ cụ thể trên HĐ)
    // hoặc Admin yêu cầu gửi lại hợp đồng cho đơn CONFIRMED -> tự động đồng bộ lại file PDF hợp đồng
    const contractAffected =
      oldDateStr !== effectiveShootDate ||
      oldSession !== effectiveSession ||
      oldUseCustomContract !== Boolean(booking.use_custom_time_on_contract) ||
      Boolean(booking.use_custom_time_on_contract);

    if (
      (contractAffected || shouldNotifyConfirmedUpdate) &&
      (booking.contract_token || booking.contract_file_url || ["WAITING_PAYMENT", "CONTRACT_SENT", "CONFIRMED"].includes(booking.status))
    ) {
      try {
        const contractDoc = await attachActualPaidForContract(booking);
        const generated = await generateBookingContractPdf(contractDoc);
        const bookingCode = formatBookingCode(booking);
        const uploaded = await uploadBookingContractPdf(generated.buffer, bookingCode);
        booking.contract_file_url = uploaded.secure_url;
        booking.contract_original_name = `Hop-dong-${bookingCode}.pdf`;
        await booking.save();
      } catch (syncErr) {
        console.warn("[updateBookingSchedule] Không thể đồng bộ PDF hợp đồng:", syncErr.message);
      }
    }

    let emailNotification = null;
    if (shouldNotifyConfirmedUpdate) {
      const scheduleChanges = [];
      if (oldDateDisplay !== newDateDisplay) {
        scheduleChanges.push({ label: "Ngày chụp", before: oldDateDisplay, after: newDateDisplay });
      }
      if (oldSessionDisplay !== newSessionDisplay) {
        scheduleChanges.push({ label: "Buổi / Giờ chụp", before: oldSessionDisplay, after: newSessionDisplay });
      }
      if (oldLocationDisplay !== newLocationDisplay) {
        scheduleChanges.push({ label: "Địa điểm", before: oldLocationDisplay, after: newLocationDisplay });
      }

      const frontendUrl = resolveFrontendUrl();
      const contractLink = `${frontendUrl}/contract-review/${booking._id}?token=${booking.contract_token}`;
      const qrCodeDataUrl = await generateQrDataUrl(contractLink);
      const pdfDownloadUrl = buildContractPdfApiUrl(req, booking, { download: true });
      const paymentSummary = await buildBookingPaymentSummary(booking);

      emailNotification = await mailService.sendBookingUpdatedContractEmail(
        booking,
        getBookingCustomer(booking),
        {
          contractLink,
          pdfUrl: pdfDownloadUrl,
          qrCodeDataUrl,
          paidAmount: paymentSummary.paid_amount,
          changes: scheduleChanges,
          adjustments: scheduleAdjustments,
        },
      );
    }

    const overlaps = await findTimeOverlapConflicts({
      shootDateStr: effectiveShootDate,
      startDate: booking.start_time,
      endDate: booking.end_time,
      excludeBookingId: booking._id,
    });

    return res.status(200).json({
      message: "Đã cập nhật thời gian trên Thời khóa biểu thành công.",
      booking,
      ...(emailNotification ? { email_notification: emailNotification } : {}),
      overlaps: overlaps.map((item) => ({
        _id: item._id,
        booking_code: formatBookingCode(item),
        customer_name: item.customer_full_name || item.customer_id?.full_name || "Khách hàng",
        shooting_type: item.shooting_type,
        start_time_str: moment(item.start_time).utcOffset(7).format("HH:mm"),
        end_time_str: moment(item.end_time).utcOffset(7).format("HH:mm"),
      })),
    });
  } catch (error) {
    console.error("Update booking schedule error:", error);
    return res.status(500).json({
      message: "Lỗi cập nhật thời khóa biểu",
      error: error.message,
    });
  }
};

/**
 * GET /api/bookings/public-schedule?month=YYYY-MM
 * API Public an toàn cho trang Đặt lịch khách hàng:
 * Trả về các khung giờ đã có lịch theo từng ngày trong tháng (đã đồng bộ với giờ kết thúc dự kiến trên Thời khóa biểu Admin),
 * không lộ thông tin cá nhân của khách hàng.
 */
exports.getPublicSchedule = async (req, res) => {
  try {
    const { month, startDate, endDate } = req.query;

    let startMoment, endMoment;
    if (month && /^\d{4}-\d{2}$/.test(String(month).trim())) {
      startMoment = moment.utc(`${month}-01`, "YYYY-MM-DD").utcOffset(7, true).startOf("month").subtract(7, "days");
      endMoment = moment.utc(`${month}-01`, "YYYY-MM-DD").utcOffset(7, true).endOf("month").add(7, "days");
    } else if (startDate && endDate) {
      startMoment = moment.utc(startDate, "YYYY-MM-DD").utcOffset(7, true).startOf("day");
      endMoment = moment.utc(endDate, "YYYY-MM-DD").utcOffset(7, true).endOf("day");
    } else {
      startMoment = moment().utcOffset(7).startOf("month").subtract(7, "days");
      endMoment = moment().utcOffset(7).endOf("month").add(7, "days");
    }

    const bookings = await Booking.find({
      start_time: {
        $gte: startMoment.clone().utc().toDate(),
        $lte: endMoment.clone().utc().toDate(),
      },
      ...activeStatusQuery,
    })
      .select("start_time end_time shooting_type shooting_session status is_custom_schedule_time")
      .sort({ start_time: 1 })
      .lean();

    const days = {};
    bookings.forEach((b) => {
      const startLocal = moment(b.start_time).utcOffset(7);
      const endLocalRaw = moment(b.end_time).utcOffset(7);
      const endLocal = endLocalRaw.valueOf() > startLocal.valueOf()
        ? endLocalRaw
        : startLocal.clone().add(4, "hours");

      const dateKey = startLocal.format("YYYY-MM-DD");
      if (!days[dateKey]) {
        days[dateKey] = {
          date: dateKey,
          totalSlots: 0,
          studioSlots: 0,
          outdoorSlots: 0,
          slots: [],
        };
      }

      days[dateKey].totalSlots += 1;
      if (b.shooting_type === "STUDIO") days[dateKey].studioSlots += 1;
      if (b.shooting_type === "OUTDOOR") days[dateKey].outdoorSlots += 1;
      days[dateKey].isNearlyFull = days[dateKey].totalSlots >= 2;

      days[dateKey].slots.push({
        start_time_label: startLocal.format("HH:mm"),
        end_time_label: endLocal.format("HH:mm"),
        shooting_type: b.shooting_type || "STUDIO",
        shooting_session: b.shooting_session || "MORNING",
        status: b.status,
        is_confirmed: ["CONFIRMED", "IN_PROGRESS", "DEPOSITED"].includes(b.status),
        is_extended: Boolean(b.is_custom_schedule_time),
      });
    });

    return res.status(200).json({ days });
  } catch (error) {
    console.error("Get public schedule error:", error);
    return res.status(500).json({
      message: "Không thể tải thông tin lịch chụp",
      error: error.message,
    });
  }
};

// ==========================================
// GUEST ORDER TRACKING & SELF-CANCEL
// ==========================================

const GUEST_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GUEST_CANCELABLE_STATUSES = ["REQUESTED", "WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"];

const isDeliverableGuestEmail = (email) => {
  const normalized = String(email || "").trim().toLowerCase();
  return Boolean(
    normalized &&
    GUEST_EMAIL_REGEX.test(normalized) &&
    !normalized.endsWith("@caohienstudio.local"),
  );
};

const maskGuestEmail = (email) => {
  if (!isDeliverableGuestEmail(email)) return "";
  const [local, domain] = String(email).trim().toLowerCase().split("@");
  if (local.length <= 2) return `${local[0] || "*"}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
};

const buildGuestBookingPayload = async (booking) => {
  const summary = await buildBookingResponse(booking, { includePayments: true });
  const customer = getBookingCustomer(booking);
  const hasDeliverableEmail = isDeliverableGuestEmail(customer.email);
  const canCancel = GUEST_CANCELABLE_STATUSES.includes(summary.status);
  const contractReviewPath =
    summary.contract_token && summary.status !== "CANCELED"
      ? `/contract-review/${summary._id}?token=${encodeURIComponent(summary.contract_token)}`
      : null;

  return {
    _id: summary._id,
    booking_code: summary.booking_code,
    customer_full_name: customer.full_name,
    customer_masked_email: maskGuestEmail(customer.email),
    has_deliverable_email: hasDeliverableEmail,
    service_id: summary.service_id,
    original_service_ids: summary.original_service_ids,
    extra_service_ids: summary.extra_service_ids,
    shooting_type: summary.shooting_type,
    shooting_session: summary.shooting_session,
    start_time: summary.start_time,
    end_time: summary.end_time,
    use_custom_time_on_contract: Boolean(summary.use_custom_time_on_contract),
    location: summary.location,
    travel_distance_km: summary.travel_distance_km,
    travel_surcharge_amount: summary.travel_surcharge_amount,
    travel_surcharge_status: summary.travel_surcharge_status,
    reschedule_reason_type: summary.reschedule_reason_type || "NONE",
    reschedule_reason_note: summary.reschedule_reason_note || "",
    reschedule_surcharge_amount: Number(summary.reschedule_surcharge_amount || 0),
    reschedule_count: Number(summary.reschedule_count || 0),
    post_confirm_adjustments: Array.isArray(summary.post_confirm_adjustments)
      ? summary.post_confirm_adjustments
      : [],
    note: summary.note || "",
    contract_note: summary.contract_note || "",
    total_amount: summary.total_amount,
    deposit_percent: summary.deposit_percent,
    deposit_amount: summary.deposit_amount,
    paid_amount: summary.paid_amount,
    remaining_amount: summary.remaining_amount,
    payment_status_text: summary.payment_status_text,
    latest_payment: summary.latest_payment
      ? {
          payment_method: summary.latest_payment.payment_method,
          paid_at: summary.latest_payment.paid_at,
          amount: summary.latest_payment.amount,
          status: summary.latest_payment.status,
        }
      : null,
    status: summary.status,
    schedule_phase: summary.schedule_phase,
    can_cancel: canCancel,
    contract_review_path: contractReviewPath,
    createdAt: summary.createdAt,
  };
};

const findBookingsByEmail = async (normalizedEmail) => {
  const matchedUsers = await User.find({ email: normalizedEmail }).select("_id").lean();
  const userIds = matchedUsers.map((u) => u._id);
  const filter = userIds.length > 0
    ? { $or: [{ customer_email: normalizedEmail }, { customer_id: { $in: userIds } }] }
    : { customer_email: normalizedEmail };

  return Booking.find(filter)
    .populate("customer_id", "full_name email phone")
    .populate("original_service_ids", "name base_price")
    .populate("service_id", "name thumbnail base_price")
    .populate("extra_service_ids", "name base_price")
    .sort({ createdAt: -1 });
};

const findBookingByCode = async (normalizedCode) => {
  const populateBookingQuery = (q) =>
    q
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price");

  // 1. Tra cứu trực tiếp theo mã đơn có logic đã lưu trong DB (indexed)
  const exactMatches = await populateBookingQuery(
    Booking.find({ booking_code: normalizedCode }),
  ).sort({ createdAt: -1 });
  const exactMatched = (Array.isArray(exactMatches) ? exactMatches : []).find(
    (b) =>
      formatBookingCode(b) === normalizedCode ||
      String(b._id || "").toUpperCase() === normalizedCode,
  );
  if (exactMatched) return exactMatched;

  // 2. Fallback nếu khách nhập đầy đủ 24 ký tự ObjectId
  if (OBJECT_ID_REGEX.test(normalizedCode)) {
    const byId = await populateBookingQuery(Booking.findById(normalizedCode));
    if (byId) return byId;
  }

  // 3. Fallback tương thích ngược cho các đơn cũ chưa có trường booking_code (8 ký tự cuối _id)
  if (LEGACY_SHORT_CODE_REGEX.test(normalizedCode)) {
    const legacyCandidates = await populateBookingQuery(
      Booking.find({
        $or: [
          { booking_code: { $exists: false } },
          { booking_code: "" },
          { booking_code: null },
        ],
      }),
    ).sort({ createdAt: -1 });
    return (
      (Array.isArray(legacyCandidates) ? legacyCandidates : []).find(
        (b) =>
          formatBookingCode(b) === normalizedCode ||
          String(b._id || "").toUpperCase() === normalizedCode,
      ) || null
    );
  }

  return null;
};

/**
 * [POST] /api/bookings/guest/lookup
 * Tra cứu nhanh đơn đặt lịch bằng Mã đơn (không yêu cầu email/SĐT).
 * Hỗ trợ cả mã đơn mới có logic (#CHS261227001) và mã cũ 8 ký tự cuối _id.
 */
exports.guestLookupBooking = async (req, res) => {
  try {
    const rawCode = normalizeBookingCodeInput(req.body?.booking_code);

    if (!isValidBookingCodeInput(rawCode)) {
      return res.status(400).json({
        message: "Mã đơn không hợp lệ. Vui lòng nhập đúng mã đơn đặt lịch (VD: CHS261227001).",
      });
    }

    await markExpiredPendingBookings();

    const matched = await findBookingByCode(rawCode);

    if (!matched) {
      return res.status(404).json({
        message: "Không tìm thấy đơn đặt lịch khớp với mã đơn đã nhập.",
      });
    }

    const payload = await buildGuestBookingPayload(matched);
    return res.status(200).json({ booking: payload });
  } catch (error) {
    console.error("Guest lookup booking error:", error);
    return res.status(500).json({
      message: "Không thể tra cứu đơn đặt lịch. Vui lòng thử lại sau.",
      error: error.message,
    });
  }
};

/**
 * [POST] /api/bookings/guest/send-otp
 * Gửi mã OTP 4 chữ số qua email cho Guest để tra cứu danh sách đơn theo email hoặc xác nhận hủy đơn.
 */
exports.guestSendLookupOtp = async (req, res) => {
  try {
    const { booking_id } = req.body || {};
    let targetEmail = String(req.body?.email || "").trim().toLowerCase();

    if (booking_id) {
      if (!mongoose.Types.ObjectId.isValid(booking_id)) {
        return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch." });
      }
      const booking = await Booking.findById(booking_id).populate("customer_id", "email");
      if (!booking) {
        return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch." });
      }
      if (!GUEST_CANCELABLE_STATUSES.includes(booking.status)) {
        return res.status(400).json({
          message: "Chỉ có thể hủy đơn đang ở trạng thái chờ xử lý hoặc đã gửi hợp đồng.",
        });
      }
      const customerEmail = getBookingCustomer(booking).email;
      if (!isDeliverableGuestEmail(customerEmail)) {
        return res.status(400).json({
          message: "Đơn này chưa có email hợp lệ để xác thực OTP. Vui lòng liên hệ Hotline 0979 7676 02 để được hỗ trợ hủy.",
        });
      }
      targetEmail = customerEmail.trim().toLowerCase();
    } else {
      if (!isDeliverableGuestEmail(targetEmail)) {
        return res.status(400).json({ message: "Vui lòng nhập địa chỉ email hợp lệ." });
      }
      const existingBookings = await findBookingsByEmail(targetEmail);
      if (!existingBookings.length) {
        return res.status(404).json({
          message: "Không tìm thấy đơn đặt lịch nào gắn với email này.",
        });
      }
    }

    const otpCode = Math.floor(1000 + Math.random() * 9000).toString();
    const otpRecord = await new OTP({ email: targetEmail, otp: otpCode }).save();

    try {
      await sendOtpEmail(
        targetEmail,
        booking_id
          ? "Mã OTP xác nhận hủy yêu cầu đặt lịch - Cao Hiển Studio"
          : "Mã OTP tra cứu đơn đặt lịch - Cao Hiển Studio",
        booking_id
          ? "Sử dụng mã xác thực dưới đây để xác nhận hủy yêu cầu đặt lịch của bạn tại Cao Hiển Studio."
          : "Sử dụng mã xác thực dưới đây để tra cứu và theo dõi đơn đặt lịch của bạn tại Cao Hiển Studio.",
        otpCode,
      );
    } catch (mailError) {
      try {
        await OTP.deleteOne({ _id: otpRecord._id });
      } catch (cleanupError) {
        console.error("Không thể xóa OTP chưa gửi được:", cleanupError.message);
      }
      return res.status(mailError.statusCode || 502).json({
        message: mailError.publicMessage || "Không thể gửi mã OTP. Vui lòng thử lại sau.",
      });
    }

    try {
      await OTP.deleteMany({ email: targetEmail, _id: { $ne: otpRecord._id } });
    } catch (cleanupError) {
      console.error("Không thể dọn OTP cũ:", cleanupError.message);
    }

    return res.status(200).json({
      message: "Mã OTP đã được gửi đến email của bạn.",
      masked_email: maskGuestEmail(targetEmail),
    });
  } catch (error) {
    console.error("Guest send lookup OTP error:", error);
    return res.status(500).json({
      message: "Không thể gửi mã OTP. Vui lòng thử lại sau.",
      error: error.message,
    });
  }
};

/**
 * [POST] /api/bookings/guest/lookup-by-email
 * Xác thực OTP và trả về toàn bộ danh sách đơn hàng gắn với email + guest_session_token (15 phút).
 */
exports.guestLookupBookingsByEmail = async (req, res) => {
  try {
    const normalizedEmail = String(req.body?.email || "").trim().toLowerCase();
    const otp = String(req.body?.otp || "").trim();

    if (!isDeliverableGuestEmail(normalizedEmail)) {
      return res.status(400).json({ message: "Email không hợp lệ." });
    }
    if (!otp || !/^\d{4}$/.test(otp)) {
      return res.status(400).json({ message: "Vui lòng nhập mã OTP gồm 4 chữ số." });
    }

    const otpRecord = await OTP.findOne({
      email: normalizedEmail,
      otp,
      createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
    });
    if (!otpRecord) {
      return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn." });
    }

    await OTP.deleteMany({ email: normalizedEmail });
    await markExpiredPendingBookings();

    const bookings = await findBookingsByEmail(normalizedEmail);
    const payloads = await Promise.all(bookings.map((b) => buildGuestBookingPayload(b)));

    const guestSessionToken = jwt.sign(
      { scope: "GUEST_TRACKING", email: normalizedEmail },
      process.env.JWT_SECRET,
      { expiresIn: "15m" },
    );

    return res.status(200).json({
      bookings: payloads,
      guest_session_token: guestSessionToken,
      email: normalizedEmail,
    });
  } catch (error) {
    console.error("Guest lookup by email error:", error);
    return res.status(500).json({
      message: "Không thể tra cứu danh sách đơn đặt lịch.",
      error: error.message,
    });
  }
};

/**
 * [POST] /api/bookings/guest/cancel
 * Guest tự hủy yêu cầu đặt lịch (REQUESTED / WAITING_PAYMENT) sau khi xác thực OTP hoặc guest_session_token.
 * Sau khi hủy sẽ gửi thông báo cho cả Khách và Admin (Mục 5).
 */
exports.guestCancelBooking = async (req, res) => {
  try {
    const { booking_id, otp, guest_session_token, reason } = req.body || {};

    if (!booking_id || !mongoose.Types.ObjectId.isValid(booking_id)) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch." });
    }

    const booking = await Booking.findById(booking_id)
      .populate("customer_id", "full_name email phone")
      .populate("original_service_ids", "name base_price")
      .populate("service_id", "name thumbnail base_price")
      .populate("extra_service_ids", "name base_price");

    if (!booking) {
      return res.status(404).json({ message: "Không tìm thấy đơn đặt lịch." });
    }

    const customer = getBookingCustomer(booking);
    const bookingEmail = String(customer.email || "").trim().toLowerCase();
    if (!isDeliverableGuestEmail(bookingEmail)) {
      return res.status(400).json({
        message: "Đơn này chưa có email xác thực. Vui lòng liên hệ Hotline 0979 7676 02 để được hỗ trợ hủy.",
      });
    }

    let verifiedEmail = "";
    if (guest_session_token) {
      try {
        const decoded = jwt.verify(String(guest_session_token), process.env.JWT_SECRET);
        if (decoded?.scope === "GUEST_TRACKING" && decoded?.email) {
          verifiedEmail = String(decoded.email).trim().toLowerCase();
        }
      } catch {
        return res.status(401).json({
          message: "Phiên xác thực đã hết hạn. Vui lòng xác thực lại bằng mã OTP.",
          code: "GUEST_SESSION_EXPIRED",
        });
      }
    } else if (otp) {
      const trimmedOtp = String(otp).trim();
      const otpRecord = await OTP.findOne({
        email: bookingEmail,
        otp: trimmedOtp,
        createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
      });
      if (!otpRecord) {
        return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn." });
      }
      verifiedEmail = bookingEmail;
      await OTP.deleteMany({ email: bookingEmail });
    } else {
      return res.status(400).json({
        message: "Vui lòng xác thực mã OTP gửi về email để hủy yêu cầu đặt lịch.",
      });
    }

    if (verifiedEmail !== bookingEmail) {
      return res.status(403).json({ message: "Email xác thực không khớp với đơn đặt lịch này." });
    }

    if (!GUEST_CANCELABLE_STATUSES.includes(booking.status)) {
      return res.status(400).json({
        message: "Chỉ có thể hủy đơn đang ở trạng thái chờ xử lý hoặc đã gửi hợp đồng (chưa đặt cọc).",
      });
    }

    const previousStatus = booking.status;
    const cancelReason = String(reason || "").trim();
    booking.status = "CANCELED";
    booking.cancel_reason = cancelReason;
    await booking.save();

    await Payment.updateMany(
      {
        reference_id: booking._id,
        reference_type: "BOOKING",
        status: "PENDING",
      },
      { status: "FAILED" },
    );

    // Mục 5: Gửi thông báo hủy về cả Khách hàng và Admin
    await mailService.sendBookingCanceledEmails(booking, customer, {
      canceledBy: "CUSTOMER",
      previousStatus,
      reason: cancelReason,
    });

    const payload = await buildGuestBookingPayload(booking);
    return res.status(200).json({
      message: "Hủy yêu cầu đặt lịch thành công!",
      booking: payload,
    });
  } catch (error) {
    console.error("Guest cancel booking error:", error);
    return res.status(500).json({
      message: "Không thể hủy yêu cầu đặt lịch. Vui lòng thử lại sau.",
      error: error.message,
    });
  }
};




