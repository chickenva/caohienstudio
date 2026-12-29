const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const Booking = require("../models/Booking");
const Service = require("../models/Service");
const User = require("../models/User");
const Payment = require("../models/Payment");
const OTP = require("../models/OTP");
const Holiday = require("../models/Holiday");
const WebsiteImage = require("../models/WebsiteImage");

const emailSender = require("../services/emailSender");
const contractTemplateService = require("../services/contractTemplateService");
const authController = require("../controllers/authController");

const origSendMail = emailSender.sendMail;
const origSendOtpEmail = emailSender.sendOtpEmail;
const origGeneratePdf = contractTemplateService.generateBookingContractPdf;
const origUploadPdf = contractTemplateService.uploadBookingContractPdf;

let sentEmails = [];
let sentOtpEmails = [];
let generatedPdfDocs = [];

emailSender.sendMail = async (payload) => {
  sentEmails.push(payload);
  return { id: `full-cov-mail-${sentEmails.length}` };
};
emailSender.sendOtpEmail = async (...args) => {
  sentOtpEmails.push(args);
  return { id: `full-cov-otp-${sentOtpEmails.length}` };
};
contractTemplateService.generateBookingContractPdf = async (booking, overrides = {}) => {
  generatedPdfDocs.push({
    status: booking.status,
    total_amount: booking.total_amount,
    deposit_amount: booking.deposit_amount,
    paid_amount: booking.paid_amount,
    reschedule_surcharge_amount: booking.reschedule_surcharge_amount,
    overrides,
  });
  return { buffer: Buffer.from("%PDF-1.4 full-coverage-mock") };
};
contractTemplateService.uploadBookingContractPdf = async (buf, code) => ({
  secure_url: `https://res.cloudinary.com/demo/raw/upload/fc_${code}.dat`,
});

const mailServicePath = require.resolve("../services/mailService");
const controllerPath = require.resolve("../controllers/bookingController");
delete require.cache[mailServicePath];
delete require.cache[controllerPath];
const bookingController = require("../controllers/bookingController");

test.after(() => {
  emailSender.sendMail = origSendMail;
  emailSender.sendOtpEmail = origSendOtpEmail;
  contractTemplateService.generateBookingContractPdf = origGeneratePdf;
  contractTemplateService.uploadBookingContractPdf = origUploadPdf;
  delete require.cache[mailServicePath];
  delete require.cache[controllerPath];
});

const createMockRes = () => ({
  statusCode: 200,
  body: null,
  headers: {},
  set(key, value) {
    this.headers[String(key).toLowerCase()] = value;
    return this;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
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

const makeQuery = (value) => {
  const chain = {
    populate() { return chain; },
    select() { return chain; },
    sort() { return chain; },
    distinct() { return Promise.resolve(Array.isArray(value) ? value : []); },
    lean() { return Promise.resolve(value); },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
  };
  return chain;
};

const oid = () => new mongoose.Types.ObjectId().toString();

test("FC1 (Guest đặt lịch đầy đủ): OUTDOOR có phụ thu OSRM/tham khảo, QUOTE_REQUIRED (>250km) và toàn bộ ca chặn đầu vào", async () => {
  sentEmails = [];
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.ADMIN_EMAIL = "admin@caohienstudio.vn";

  const mainSvcId = oid();
  const savedDocs = [];
  let activeBookingHit = null;
  let serviceActive = true;

  const restore = stubMethods([
    [OTP, "findOne", async (q) => (q.otp === "2468" ? { _id: oid(), email: q.email, otp: q.otp } : null)],
    [OTP, "deleteMany", async () => ({ deletedCount: 1 })],
    [User, "findOne", () => makeQuery(null)], // Guest mới hoàn toàn, chưa có tài khoản
    [Booking, "findOne", async () => activeBookingHit],
    [Service, "find", async () => (serviceActive ? [{ _id: mainSvcId, name: "Gói Cưới Ngoại Cảnh", base_price: 6000000, is_active: true }] : [])],
    [Holiday, "find", () => makeQuery([])],
    [Booking.prototype, "save", async function saveMock() {
      this._id = oid();
      savedDocs.push(this.toObject());
      return this;
    }],
    [Booking, "findById", () => {
      const latest = savedDocs[savedDocs.length - 1];
      return makeQuery({
        ...latest,
        service_id: { _id: mainSvcId, name: "Gói Cưới Ngoại Cảnh", base_price: 6000000 },
        original_service_ids: [{ _id: mainSvcId, name: "Gói Cưới Ngoại Cảnh", base_price: 6000000 }],
        extra_service_ids: [],
      });
    }],
  ]);

  try {
    // 1. OUTDOOR thiếu địa điểm -> 400
    const resNoLoc = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-10",
          shooting_type: "OUTDOOR",
          location: "   ",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resNoLoc,
    );
    assert.equal(resNoLoc.statusCode, 400);

    // 2. Sai định dạng SĐT / Email / Sai OTP -> 400
    const resBadPhone = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-10",
          shooting_type: "STUDIO",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "12345",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resBadPhone,
    );
    assert.equal(resBadPhone.statusCode, 400);

    const resWrongOtp = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-10",
          shooting_type: "STUDIO",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "0000",
        },
      },
      resWrongOtp,
    );
    assert.equal(resWrongOtp.statusCode, 400);

    // 3. Đang có đơn chờ xử lý -> 400 HAS_PENDING_BOOKING
    activeBookingHit = { _id: oid(), status: "REQUESTED" };
    const resDup = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-10",
          shooting_type: "STUDIO",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resDup,
    );
    assert.equal(resDup.statusCode, 400);
    assert.equal(resDup.body.code, "HAS_PENDING_BOOKING");
    activeBookingHit = null;

    // 4. Dịch vụ đã ngừng cung cấp -> 404
    serviceActive = false;
    const resInactiveSvc = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-10",
          shooting_type: "STUDIO",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resInactiveSvc,
    );
    assert.equal(resInactiveSvc.statusCode, 404);
    serviceActive = true;

    // 5. Ngày chụp quá khứ -> 400
    const resPast = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2020-05-01",
          shooting_type: "STUDIO",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resPast,
    );
    assert.equal(resPast.statusCode, 400);

    // 6. Guest gửi travel_estimate bị lệch phụ thu -> 409 TRAVEL_ESTIMATE_CHANGED
    const resMismatch = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-15",
          shooting_type: "OUTDOOR",
          location: "Bến Ninh Kiều, Cần Thơ",
          destination_id: "can-tho",
          travel_estimate: { requiresQuote: false, surchargeAmount: 300000, distanceKm: 110 },
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resMismatch,
    );
    assert.equal(resMismatch.statusCode, 409);
    assert.equal(resMismatch.body.code, "TRAVEL_ESTIMATE_CHANGED");

    // 7. Guest mới hoàn toàn đặt OUTDOOR Cần Thơ (800k phụ thu) -> 201 + 2 email (Khách + Admin)
    const resOutdoor = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-15",
          shooting_type: "OUTDOOR",
          location: "  Bến Ninh Kiều, Cần Thơ  ",
          destination_id: "can-tho",
          note: "Chụp ngoại cảnh sáng sớm",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resOutdoor,
    );
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(resOutdoor.statusCode, 201);
    const outdoorDoc = savedDocs[savedDocs.length - 1];
    assert.equal(outdoorDoc.customer_id, null, "Guest mới chưa có tài khoản phải lưu customer_id = null");
    assert.equal(outdoorDoc.location, "Bến Ninh Kiều, Cần Thơ");
    assert.equal(outdoorDoc.travel_surcharge_amount, 800000);
    assert.equal(outdoorDoc.travel_surcharge_status, "ESTIMATED");
    assert.equal(outdoorDoc.total_amount, 6800000);
    assert.equal(outdoorDoc.deposit_amount, 2040000);
    assert.equal(sentEmails.length, 2);
    assert.ok(sentEmails.some((m) => m.to === "huy@example.com" && /\/track-booking\?code=/.test(m.html)));
    assert.ok(sentEmails.some((m) => m.to === "admin@caohienstudio.vn"));

    // 8. Guest đặt OUTDOOR Đà Lạt (>250km -> QUOTE_REQUIRED) -> phụ thu 0đ, chưa cộng vào tổng
    const resQuote = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-10-20",
          shooting_type: "OUTDOOR",
          location: "Đồi chè Cầu Đất, Đà Lạt",
          destination_id: "lam-dong-da-lat",
          customer_name: "Nguyễn Quốc Huy",
          customer_phone: "0909123456",
          customer_email: "huy@example.com",
          guest_otp: "2468",
        },
      },
      resQuote,
    );
    assert.equal(resQuote.statusCode, 201);
    const quoteDoc = savedDocs[savedDocs.length - 1];
    assert.equal(quoteDoc.travel_surcharge_status, "QUOTE_REQUIRED");
    assert.equal(quoteDoc.travel_surcharge_amount, 0);
    assert.equal(quoteDoc.total_amount, 6000000);
  } finally {
    restore();
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  }
});

test("FC2 (Guest hủy đơn WAITING_PAYMENT bằng OTP trực tiếp): Kiểm thử gửi OTP, sai OTP, token hết hạn và hủy thành công kèm 2 mail", async () => {
  sentEmails = [];
  sentOtpEmails = [];
  const prevSecret = process.env.JWT_SECRET;
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.JWT_SECRET = "fc2-guest-otp-secret";
  process.env.ADMIN_EMAIL = "admin@caohienstudio.vn";

  const bookingId = oid();
  let savedOtp = "";
  let failedPendingPayments = false;
  const mockBooking = {
    _id: bookingId,
    customer_id: null,
    customer_full_name: "Lê Ngọc Ánh",
    customer_email: "anh@example.com",
    customer_phone: "0977111222",
    service_id: { _id: oid(), name: "Gói Studio Cơ Bản", base_price: 3000000 },
    original_service_ids: [{ _id: oid(), name: "Gói Studio Cơ Bản", base_price: 3000000 }],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    start_time: new Date("2027-11-01T01:00:00.000Z"),
    end_time: new Date("2027-11-01T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 3000000,
    deposit_percent: 30,
    deposit_amount: 900000,
    status: "WAITING_PAYMENT",
    contract_token: "tok-guest-wait",
    async save() { return this; },
    toObject() { return { ...this }; },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Payment, "find", () => makeQuery([])],
    [Payment, "updateMany", async (filter, update) => {
      if (filter.status === "PENDING" && update.status === "FAILED") failedPendingPayments = true;
      return { modifiedCount: 1 };
    }],
    [OTP.prototype, "save", async function saveOtpMock() {
      savedOtp = this.otp;
      this._id = oid();
      return this;
    }],
    [OTP, "deleteMany", async () => ({ deletedCount: 1 })],
    [OTP, "findOne", async (q) => (q.email === "anh@example.com" && q.otp === savedOtp ? { _id: "otp1" } : null)],
  ]);

  try {
    // 1. Gửi OTP hủy đơn WAITING_PAYMENT
    const resSendOtp = createMockRes();
    await bookingController.guestSendLookupOtp({ body: { booking_id: bookingId } }, resSendOtp);
    assert.equal(resSendOtp.statusCode, 200);
    assert.equal(resSendOtp.body.masked_email, "an***h@example.com");
    assert.match(savedOtp, /^\d{4}$/);

    // 2. Nhập sai OTP -> 400
    const resWrongOtp = createMockRes();
    await bookingController.guestCancelBooking(
      { body: { booking_id: bookingId, otp: "9999" } },
      resWrongOtp,
    );
    assert.equal(resWrongOtp.statusCode, 400);
    assert.equal(mockBooking.status, "WAITING_PAYMENT");

    // 3. Token phiên đã hết hạn -> 401 GUEST_SESSION_EXPIRED
    const expiredToken = jwt.sign(
      { scope: "GUEST_TRACKING", email: "anh@example.com" },
      process.env.JWT_SECRET,
      { expiresIn: -10 },
    );
    const resExpired = createMockRes();
    await bookingController.guestCancelBooking(
      { body: { booking_id: bookingId, guest_session_token: expiredToken } },
      resExpired,
    );
    assert.equal(resExpired.statusCode, 401);
    assert.equal(resExpired.body.code, "GUEST_SESSION_EXPIRED");

    // 4. Nhập đúng OTP -> hủy thành công, chuyển payment PENDING -> FAILED, gửi 2 email
    const resOk = createMockRes();
    await bookingController.guestCancelBooking(
      { body: { booking_id: bookingId, otp: savedOtp, reason: "Chưa sắp xếp được thời gian" } },
      resOk,
    );
    assert.equal(resOk.statusCode, 200);
    assert.equal(mockBooking.status, "CANCELED");
    assert.equal(failedPendingPayments, true);
    assert.equal(sentEmails.length, 2);
    assert.ok(sentEmails.some((m) => m.to === "anh@example.com"));
    assert.ok(sentEmails.some((m) => m.to === "admin@caohienstudio.vn"));
  } finally {
    restore();
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  }
});

test("FC3 (Customer đã đăng nhập): getMyBookings, checkPaymentStatus, hủy WAITING_PAYMENT, chặn hủy chéo đơn (404) & đơn COMPLETED/CANCELED (400)", async () => {
  sentEmails = [];
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.ADMIN_EMAIL = "admin@caohienstudio.vn";

  const customerA = oid();
  const customerB = oid();
  const bookingId = oid();
  const mockBooking = {
    _id: bookingId,
    customer_id: customerA,
    customer_full_name: "Đỗ Hoàng Long",
    customer_email: "long@example.com",
    customer_phone: "0912000999",
    service_id: { _id: oid(), name: "Gói Cưới Studio", base_price: 5000000 },
    original_service_ids: [{ _id: oid(), name: "Gói Cưới Studio", base_price: 5000000 }],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "AFTERNOON",
    start_time: new Date("2027-11-10T06:00:00.000Z"),
    end_time: new Date("2027-11-10T10:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 5500000,
    deposit_percent: 27,
    deposit_amount: 1500000,
    reschedule_reason_type: "CUSTOMER_REQUEST",
    reschedule_surcharge_amount: 500000,
    post_confirm_adjustments: [{ type: "RESCHEDULE_SURCHARGE", label: "Phụ thu dời lịch", amount_delta: 500000 }],
    status: "CONFIRMED",
    async save() { return this; },
    toObject() { return { ...this }; },
  };

  let paymentsMock = [{ status: "SUCCESS", amount: 1500000, payment_method: "TRANSFER" }];

  const restore = stubMethods([
    [Booking, "find", (q) => (q?.status === "PENDING" ? makeQuery([]) : makeQuery([mockBooking]))],
    [Booking, "findOne", (q) => (String(q.customer_id) === customerA ? makeQuery(mockBooking) : makeQuery(null))],
    [Payment, "find", () => makeQuery(paymentsMock)],
    [Payment, "updateMany", async () => ({ modifiedCount: 1 })],
  ]);

  try {
    // 1. getMyBookings trả đúng số tiền còn lại & bảng kê phát sinh
    const resList = createMockRes();
    await bookingController.getMyBookings({ user: { id: customerA, role: "CUSTOMER" } }, resList);
    assert.equal(resList.statusCode, 200);
    assert.equal(resList.body.length, 1);
    assert.equal(resList.body[0].paid_amount, 1500000);
    assert.equal(resList.body[0].remaining_amount, 4000000);
    assert.equal(resList.body[0].reschedule_surcharge_amount, 500000);
    assert.equal(resList.body[0].post_confirm_adjustments.length, 1);

    // 2. checkPaymentStatus đồng bộ tổng/đã trả/còn lại
    const resPayStatus = createMockRes();
    await bookingController.checkPaymentStatus(
      { user: { id: customerA, role: "CUSTOMER" }, params: { id: bookingId } },
      resPayStatus,
    );
    assert.equal(resPayStatus.statusCode, 200);
    assert.equal(resPayStatus.body.total_amount, 5500000);
    assert.equal(resPayStatus.body.paid_amount, 1500000);
    assert.equal(resPayStatus.body.remaining_amount, 4000000);

    // 3. Customer B cố hủy đơn của Customer A -> 404
    const resCrossCancel = createMockRes();
    await bookingController.cancelMyBooking(
      { user: { id: customerB, role: "CUSTOMER" }, params: { id: bookingId } },
      resCrossCancel,
    );
    assert.equal(resCrossCancel.statusCode, 404);

    // 4. Customer A tự hủy đơn WAITING_PAYMENT -> 200 + gửi 2 email
    mockBooking.status = "WAITING_PAYMENT";
    paymentsMock = [];
    const resCancelWaiting = createMockRes();
    await bookingController.cancelMyBooking(
      { user: { id: customerA, role: "CUSTOMER" }, params: { id: bookingId } },
      resCancelWaiting,
    );
    assert.equal(resCancelWaiting.statusCode, 200);
    assert.equal(mockBooking.status, "CANCELED");
    assert.equal(sentEmails.length, 2);

    // 5. Không thể hủy đơn đã CANCELED hoặc COMPLETED -> 400
    const resCancelCanceled = createMockRes();
    await bookingController.cancelMyBooking(
      { user: { id: customerA, role: "CUSTOMER" }, params: { id: bookingId } },
      resCancelCanceled,
    );
    assert.equal(resCancelCanceled.statusCode, 400);

    mockBooking.status = "COMPLETED";
    const resCancelCompleted = createMockRes();
    await bookingController.cancelMyBooking(
      { user: { id: customerA, role: "CUSTOMER" }, params: { id: bookingId } },
      resCancelCompleted,
    );
    assert.equal(resCancelCompleted.statusCode, 400);
  } finally {
    restore();
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  }
});

test("FC4 (Admin biên trạng thái & tất toán sau phát sinh): Chặn sửa COMPLETED/CANCELED, chặn chuyển trạng thái sai, tất toán đúng phần còn lại mới & không tạo Payment 0đ", async () => {
  const bookingId = oid();
  const createdPayments = [];
  let activePayments = [];

  const mockBooking = {
    _id: bookingId,
    customer_full_name: "Trịnh Minh Khôi",
    customer_email: "khoi@example.com",
    customer_phone: "0909333444",
    service_id: { _id: oid(), name: "Gói Cưới", base_price: 5000000 },
    original_service_ids: [{ _id: oid(), name: "Gói Cưới", base_price: 5000000 }],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    start_time: new Date("2027-11-15T01:00:00.000Z"),
    end_time: new Date("2027-11-15T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 7000000, // Đã tăng từ 5tr lên 7tr sau phát sinh
    deposit_amount: 1500000,
    deposit_percent: 21,
    status: "COMPLETED",
    async save() { return this; },
    toObject() { return { ...this }; },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Payment, "find", () => makeQuery(activePayments)],
    [Payment, "create", async (p) => {
      const rec = { _id: oid(), ...p };
      createdPayments.push(rec);
      activePayments.push(rec);
      return rec;
    }],
    [Payment, "updateMany", async () => ({ modifiedCount: 0 })],
  ]);

  try {
    // 1. Chặn updateBookingInfo trên đơn COMPLETED và CANCELED -> 400
    const resEditCompleted = createMockRes();
    await bookingController.updateBookingInfo({ params: { id: bookingId }, body: { note: "Sửa lậu" } }, resEditCompleted);
    assert.equal(resEditCompleted.statusCode, 400);

    mockBooking.status = "CANCELED";
    const resEditCanceled = createMockRes();
    await bookingController.updateBookingInfo({ params: { id: bookingId }, body: { note: "Sửa lậu" } }, resEditCanceled);
    assert.equal(resEditCanceled.statusCode, 400);

    // 2. Chặn chuyển trạng thái sai quy tắc (INVALID_TRANSITION)
    const resCanceledToConfirmed = createMockRes();
    await bookingController.updateBookingStatus(
      { params: { id: bookingId }, body: { status: "CONFIRMED" } },
      resCanceledToConfirmed,
    );
    assert.equal(resCanceledToConfirmed.statusCode, 400);
    assert.equal(resCanceledToConfirmed.body.code, "INVALID_TRANSITION");

    mockBooking.status = "REQUESTED";
    const resReqToCompleted = createMockRes();
    await bookingController.updateBookingStatus(
      { params: { id: bookingId }, body: { status: "COMPLETED" } },
      resReqToCompleted,
    );
    assert.equal(resReqToCompleted.statusCode, 400);
    assert.equal(resReqToCompleted.body.code, "INVALID_TRANSITION");

    // 3. adminConfirmDeposit chặn sai phương thức & sai trạng thái (đã CONFIRMED)
    mockBooking.status = "CONFIRMED";
    const resDepositBadMethod = createMockRes();
    await bookingController.adminConfirmDeposit(
      { params: { id: bookingId }, body: { payment_method: "BITCOIN", amount: 1500000 } },
      resDepositBadMethod,
    );
    assert.equal(resDepositBadMethod.statusCode, 400);

    const resDepositAlreadyConfirmed = createMockRes();
    await bookingController.adminConfirmDeposit(
      { params: { id: bookingId }, body: { payment_method: "CASH", amount: 1500000 } },
      resDepositAlreadyConfirmed,
    );
    assert.equal(resDepositAlreadyConfirmed.statusCode, 400);
    assert.equal(resDepositAlreadyConfirmed.body.code, "INVALID_STATUS");

    // 4. Hoàn tất đơn CONFIRMED sau khi đã tăng tổng lên 7tr (đã cọc 1.5tr) -> tạo Payment tất toán đúng 5.5tr
    activePayments = [{ _id: oid(), status: "SUCCESS", amount: 1500000, payment_method: "TRANSFER" }];
    const resCompleteWithSurcharge = createMockRes();
    await bookingController.updateBookingStatus(
      { params: { id: bookingId }, body: { status: "COMPLETED", payment_method: "TRANSFER" } },
      resCompleteWithSurcharge,
    );
    assert.equal(resCompleteWithSurcharge.statusCode, 200);
    assert.equal(createdPayments.length, 1);
    assert.equal(createdPayments[0].amount, 5500000, "Phải tạo Payment tất toán đúng 7tr - 1.5tr = 5.5tr");
    assert.equal(resCompleteWithSurcharge.body.paid_amount, 7000000);
    assert.equal(resCompleteWithSurcharge.body.remaining_amount, 0);

    // 5. Hoàn tất đơn CONFIRMED khi khách đã thanh toán đủ 100% trước đó -> KHÔNG tạo thêm Payment 0đ
    mockBooking.status = "CONFIRMED";
    activePayments = [{ _id: oid(), status: "SUCCESS", amount: 7000000, payment_method: "TRANSFER" }];
    const beforeCount = createdPayments.length;
    const resCompletePrepaid = createMockRes();
    await bookingController.updateBookingStatus(
      { params: { id: bookingId }, body: { status: "COMPLETED", payment_method: "CASH" } },
      resCompletePrepaid,
    );
    assert.equal(resCompletePrepaid.statusCode, 200);
    assert.equal(createdPayments.length, beforeCount, "Không được tạo Payment 0đ khi khách đã trả đủ 100%");
    assert.equal(resCompletePrepaid.body.paid_amount, 7000000);
    assert.equal(resCompletePrepaid.body.remaining_amount, 0);
  } finally {
    restore();
  }
});

test("FC5 (Hợp đồng công khai & PDF fallback + confirmContract): Chặn đơn CANCELED và tái tạo PDF kèm paid_amount thực tế", async () => {
  generatedPdfDocs = [];
  const bookingId = oid();
  const token = "tok-fc5-secret";

  const mockBooking = {
    _id: bookingId,
    customer_full_name: "Vũ Thảo Vy",
    customer_phone: "0933888777",
    customer_email: "vy@example.com",
    service_id: { _id: oid(), name: "Gói Studio", base_price: 4000000 },
    original_service_ids: [{ _id: oid(), name: "Gói Studio", base_price: 4000000 }],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    start_time: new Date("2027-11-20T01:00:00.000Z"),
    end_time: new Date("2027-11-20T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 4500000,
    deposit_percent: 27,
    deposit_amount: 1200000,
    reschedule_surcharge_amount: 500000,
    status: "CANCELED",
    contract_token: token,
    contract_file_url: null, // Buộc fallback tái tạo trực tiếp từ template
    async save() { return this; },
    toObject() { return { ...this }; },
  };

  const restore = stubMethods([
    [Booking, "findOne", (q) => (q.contract_token === token ? makeQuery(mockBooking) : makeQuery(null))],
    [Booking, "updateOne", async () => ({ modifiedCount: 1 })],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 4000000 }])],
    [WebsiteImage, "findOne", async () => ({ imageUrl: "https://res.cloudinary.com/demo/image/upload/qr.png" })],
  ]);

  try {
    // 1. Đơn đã CANCELED -> chặn xem hợp đồng & chặn tải PDF (400)
    const resCanceledView = createMockRes();
    await bookingController.getContractByToken({ params: { bookingId }, query: { token } }, resCanceledView);
    assert.equal(resCanceledView.statusCode, 400);

    const resCanceledPdf = createMockRes();
    await bookingController.getContractPdfByToken({ params: { bookingId }, query: { token } }, resCanceledPdf);
    assert.equal(resCanceledPdf.statusCode, 400);

    // 2. Đơn CONFIRMED fallback tái tạo PDF -> gắn paid_amount=4tr, header inline và attachment (download=1)
    mockBooking.status = "CONFIRMED";
    const resInlinePdf = createMockRes();
    await bookingController.getContractPdfByToken({ params: { bookingId }, query: { token } }, resInlinePdf);
    assert.equal(resInlinePdf.statusCode, 200);
    assert.equal(resInlinePdf.headers["content-type"], "application/pdf");
    assert.match(resInlinePdf.headers["content-disposition"], /^inline;/);
    assert.equal(generatedPdfDocs[0].paid_amount, 4000000);

    const resDownloadPdf = createMockRes();
    await bookingController.getContractPdfByToken({ params: { bookingId }, query: { token, download: "1" } }, resDownloadPdf);
    assert.equal(resDownloadPdf.statusCode, 200);
    assert.match(resDownloadPdf.headers["content-disposition"], /^attachment;/);

    // 3. confirmContract: CONFIRMED -> already_paid; CONTRACT_SENT -> WAITING_PAYMENT
    const resConfirmPaid = createMockRes();
    await bookingController.confirmContract({ params: { id: bookingId }, body: { token } }, resConfirmPaid);
    assert.equal(resConfirmPaid.statusCode, 200);
    assert.equal(resConfirmPaid.body.already_paid, true);

    mockBooking.status = "CONTRACT_SENT";
    const resConfirmLegacy = createMockRes();
    await bookingController.confirmContract({ params: { id: bookingId }, body: { token } }, resConfirmLegacy);
    assert.equal(resConfirmLegacy.statusCode, 200);
    assert.equal(mockBooking.status, "WAITING_PAYMENT");
    assert.match(resConfirmLegacy.body.transfer_content, /^CHS /);
  } finally {
    restore();
  }
});

test("FC6 (Thời khóa biểu Admin & Phân công ekip): Phát hiện trùng giờ, gợi ý giờ di chuyển ngoại cảnh và kiểm soát updateBookingStaff", async () => {
  const b1Id = oid();
  const b2Id = oid();
  const staffId = oid();

  const timetableBookings = [
    {
      _id: b1Id,
      customer_full_name: "Khách Ngoại Cảnh 1",
      shooting_type: "OUTDOOR",
      shooting_session: "MORNING",
      // 08:00 - 14:30 VN (kéo dài lấn sang buổi chiều)
      start_time: new Date("2027-12-01T01:00:00.000Z"),
      end_time: new Date("2027-12-01T07:30:00.000Z"),
      travel_distance_km: 120,
      status: "CONFIRMED",
      toObject() { return { ...this }; },
    },
    {
      _id: b2Id,
      customer_full_name: "Khách Studio 2",
      shooting_type: "STUDIO",
      shooting_session: "AFTERNOON",
      // 13:00 - 17:00 VN (trùng khung 13:00 - 14:30 với đơn 1)
      start_time: new Date("2027-12-01T06:00:00.000Z"),
      end_time: new Date("2027-12-01T10:00:00.000Z"),
      travel_distance_km: 0,
      status: "WAITING_PAYMENT",
      toObject() { return { ...this }; },
    },
  ];

  const targetBooking = {
    _id: b1Id,
    status: "CANCELED",
    assigned_staff_ids: [],
    external_staff: [],
    async save() { return this; },
  };

  const restore = stubMethods([
    [Booking, "find", (q) => (q?.status === "PENDING" ? makeQuery([]) : makeQuery(timetableBookings))],
    [Holiday, "find", () => makeQuery([])],
    [Booking, "findById", () => makeQuery(targetBooking)],
    [User, "find", async (q) => (q?._id?.$in?.includes(staffId) ? [{ _id: staffId, is_active: true }] : [])],
  ]);

  try {
    // 1. getAdminTimetable phát hiện lấn ca, trùng giờ và gợi ý buffer ngoại cảnh
    const resTt = createMockRes();
    await bookingController.getAdminTimetable(
      { query: { startDate: "2027-12-01", endDate: "2027-12-07" } },
      resTt,
    );
    assert.equal(resTt.statusCode, 200);
    assert.equal(resTt.body.bookings.length, 2);
    const outdoorRow = resTt.body.bookings.find((b) => String(b._id) === b1Id);
    assert.equal(outdoorRow.spans_into_afternoon, true);
    assert.ok(outdoorRow.suggested_travel_buffer_minutes > 0);
    assert.equal(outdoorRow.overlapping_bookings.length, 1);
    assert.equal(String(outdoorRow.overlapping_bookings[0]._id), b2Id);

    // 2. updateBookingStaff chặn đơn CANCELED (400) và chặn nhân viên không hợp lệ (400)
    const resStaffCanceled = createMockRes();
    await bookingController.updateBookingStaff(
      { params: { id: b1Id }, body: { assigned_staff_ids: [staffId] } },
      resStaffCanceled,
    );
    assert.equal(resStaffCanceled.statusCode, 400);

    targetBooking.status = "CONFIRMED";
    const resInvalidStaff = createMockRes();
    await bookingController.updateBookingStaff(
      { params: { id: b1Id }, body: { assigned_staff_ids: [oid()] } },
      resInvalidStaff,
    );
    assert.equal(resInvalidStaff.statusCode, 400);

    // 3. Phân công thành công cả nhân viên nội bộ + freelancer ngoài
    const resStaffOk = createMockRes();
    await bookingController.updateBookingStaff(
      {
        params: { id: b1Id },
        body: {
          assigned_staff_ids: [staffId],
          external_staff: [{ name: "Thợ Flycam Minh", role: "FLYCAM", phone: "0908111222" }],
        },
      },
      resStaffOk,
    );
    assert.equal(resStaffOk.statusCode, 200);
    assert.deepEqual(targetBooking.assigned_staff_ids, [staffId]);
    assert.equal(targetBooking.external_staff.length, 1);
  } finally {
    restore();
  }
});

test("FC7 (Liên hoàn Guest -> Admin -> Dời lịch phụ thu -> Guest đăng ký kế thừa -> Customer xem -> Hoàn tất)", async () => {
  sentEmails = [];
  const mainSvcId = oid();
  const addonSvcId = oid();
  const bookingId = oid();
  const newCustomerId = oid();
  const payments = [];
  let savedBookingDoc = null;

  const mainSvc = { _id: mainSvcId, name: "Gói Cưới Truyền Thống", base_price: 5000000, is_active: true };
  const addonSvc = { _id: addonSvcId, name: "Gói Thêm Flycam", base_price: 1500000, is_active: true };

  const restore = stubMethods([
    [OTP, "findOne", async (q) => (q.otp === "7788" ? { _id: oid(), email: q.email } : null)],
    [OTP, "deleteMany", async () => ({ deletedCount: 1 })],
    [User, "findOne", () => makeQuery(null)],
    [User, "create", async (payload) => ({ _id: newCustomerId, ...payload })],
    [Holiday, "find", () => makeQuery([])],
    [Service, "find", (q) => {
      const ids = (q?._id?.$in || []).map(String);
      return makeQuery([mainSvc, addonSvc].filter((s) => ids.includes(String(s._id))));
    }],
    [Booking.prototype, "save", async function saveNewMock() {
      this._id = bookingId;
      savedBookingDoc = {
        ...this.toObject(),
        service_id: mainSvc,
        original_service_ids: [mainSvc],
        extra_service_ids: [],
        async save() { return this; },
        toObject() { return { ...this }; },
      };
      return this;
    }],
    [Booking, "findById", () => makeQuery(savedBookingDoc)],
    [Booking, "findOne", (q) => {
      if (!savedBookingDoc) return makeQuery(null);
      if (q?.status?.$in) return makeQuery(null); // Chưa có đơn trùng lúc đặt mới
      if (q?.customer_id && String(q.customer_id) !== String(savedBookingDoc.customer_id)) return makeQuery(null);
      if (q?.contract_token && q.contract_token !== savedBookingDoc.contract_token) return makeQuery(null);
      return makeQuery(savedBookingDoc);
    }],
    [Booking, "find", () => makeQuery([])],
    [Booking, "updateMany", async (filter, update) => {
      if (savedBookingDoc && filter.customer_email === savedBookingDoc.customer_email && savedBookingDoc.customer_id === null) {
        savedBookingDoc.customer_id = update.$set.customer_id;
        return { modifiedCount: 1 };
      }
      return { modifiedCount: 0 };
    }],
    [Payment, "create", async (p) => {
      const rec = { _id: oid(), ...p };
      payments.push(rec);
      return rec;
    }],
    [Payment, "find", () => makeQuery(payments)],
    [WebsiteImage, "findOne", async () => ({ imageUrl: "https://res.cloudinary.com/demo/image/upload/qr.png" })],
  ]);

  try {
    // 1. Guest đặt lịch STUDIO (5.000.000đ)
    const resReq = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-12-10",
          shooting_type: "STUDIO",
          note: "Chụp gói truyền thống",
          customer_name: "Phan Minh Châu",
          customer_phone: "0909666777",
          customer_email: "chau@example.com",
          guest_otp: "7788",
        },
      },
      resReq,
    );
    assert.equal(resReq.statusCode, 201);
    assert.equal(savedBookingDoc.customer_id, null);
    assert.equal(savedBookingDoc.status, "REQUESTED");

    // 2. Admin chốt buổi & gửi hợp đồng -> WAITING_PAYMENT
    savedBookingDoc.shooting_session = "MORNING";
    savedBookingDoc.contract_file_url = "https://res.cloudinary.com/demo/raw/upload/fc7.dat";
    const resSend = createMockRes();
    await bookingController.sendContract(
      { params: { id: bookingId }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resSend,
    );
    assert.equal(resSend.statusCode, 200);
    assert.equal(savedBookingDoc.status, "WAITING_PAYMENT");

    // 3. Admin xác nhận đã nhận cọc 1.500.000đ -> CONFIRMED
    const resDep = createMockRes();
    await bookingController.adminConfirmDeposit(
      { params: { id: bookingId }, body: { payment_method: "TRANSFER", amount: 1500000 }, protocol: "http", get: () => "localhost:5000" },
      resDep,
    );
    assert.equal(resDep.statusCode, 200);
    assert.equal(savedBookingDoc.status, "CONFIRMED");

    // 4. Khách đòi dời lịch (+500k phụ thu dời lịch) + thêm gói Flycam (+1.5tr) => Tổng 7.000.000đ, Còn lại 5.500.000đ
    const resEdit = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: bookingId },
        body: {
          service_ids: [mainSvcId],
          extra_service_ids: [addonSvcId],
          shoot_date: "2027-12-18",
          shooting_type: "STUDIO",
          shooting_session: "AFTERNOON",
          reschedule_reason_type: "CUSTOMER_REQUEST",
          reschedule_reason_note: "Khách đổi lịch cưới",
          reschedule_surcharge_amount: 500000,
          skip_contract_sync: true,
        },
      },
      resEdit,
    );
    assert.equal(resEdit.statusCode, 200);
    assert.equal(savedBookingDoc.total_amount, 7000000);
    assert.equal(resEdit.body.booking.remaining_amount, 5500000);

    // 5. Guest đăng ký tài khoản mới cùng email -> tự động kế thừa đơn cũ
    const resReg = createMockRes();
    await authController.register(
      {
        body: {
          fullName: "Phan Minh Châu",
          phone: "0909666777",
          email: "chau@example.com",
          password: "Password@123",
          otp: "7788",
        },
      },
      resReg,
    );
    assert.equal(resReg.statusCode, 201);
    assert.equal(String(savedBookingDoc.customer_id), newCustomerId);

    // 6. Xem đơn dưới vai trò Customer & xem ContractReview đều đồng bộ 100%
    const resCust = createMockRes();
    await bookingController.getBookingDetail(
      { user: { id: newCustomerId, role: "CUSTOMER" }, params: { id: bookingId } },
      resCust,
    );
    assert.equal(resCust.statusCode, 200);
    assert.equal(resCust.body.booking.total_amount, 7000000);
    assert.equal(resCust.body.booking.paid_amount, 1500000);
    assert.equal(resCust.body.booking.remaining_amount, 5500000);
    assert.equal(resCust.body.booking.reschedule_surcharge_amount, 500000);

    const resContract = createMockRes();
    await bookingController.getContractByToken(
      { params: { bookingId }, query: { token: savedBookingDoc.contract_token }, protocol: "http", get: () => "localhost:5000" },
      resContract,
    );
    assert.equal(resContract.statusCode, 200);
    assert.equal(resContract.body.booking.remaining_amount, 5500000);

    // 7. Admin hoàn tất & tất toán -> tự tạo Payment 5.500.000đ -> tổng thực thu 7.000.000đ, còn lại 0đ
    const resDone = createMockRes();
    await bookingController.updateBookingStatus(
      { params: { id: bookingId }, body: { status: "COMPLETED", payment_method: "CASH" } },
      resDone,
    );
    assert.equal(resDone.statusCode, 200);
    assert.equal(resDone.body.status, "COMPLETED");
    assert.equal(resDone.body.paid_amount, 7000000);
    assert.equal(resDone.body.remaining_amount, 0);
    assert.equal(payments.length, 2);
    assert.equal(payments[1].amount, 5500000);
  } finally {
    restore();
  }
});
