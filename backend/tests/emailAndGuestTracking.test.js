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

const emailSender = require("../services/emailSender");
const contractTemplateService = require("../services/contractTemplateService");

const origSendMail = emailSender.sendMail;
const origSendOtpEmail = emailSender.sendOtpEmail;
const origGeneratePdf = contractTemplateService.generateBookingContractPdf;
const origUploadPdf = contractTemplateService.uploadBookingContractPdf;

let sentEmails = [];
let sentOtpEmails = [];

emailSender.sendMail = async (payload) => {
  sentEmails.push(payload);
  return { id: `mock-mail-${sentEmails.length}` };
};
emailSender.sendOtpEmail = async (...args) => {
  sentOtpEmails.push(args);
  return { id: `mock-otp-${sentOtpEmails.length}` };
};
contractTemplateService.generateBookingContractPdf = async () => ({
  buffer: Buffer.from("%PDF-1.4 email-flow-mock"),
});
contractTemplateService.uploadBookingContractPdf = async (buf, code) => ({
  secure_url: `https://res.cloudinary.com/demo/raw/upload/contract_${code}.dat`,
});

const mailServicePath = require.resolve("../services/mailService");
const controllerPath = require.resolve("../controllers/bookingController");
delete require.cache[mailServicePath];
delete require.cache[controllerPath];
const mailService = require("../services/mailService");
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
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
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

test("mailService helpers: lọc email nội bộ @caohienstudio.local, escape HTML XSS và gắn QR inline CID", () => {
  const { isDeliverableEmail, escapeHtml, buildInlineQrAttachment } = mailService._helpers;

  assert.equal(isDeliverableEmail("khach@gmail.com"), true);
  assert.equal(isDeliverableEmail("guest_0909123456@caohienstudio.local"), false);
  assert.equal(isDeliverableEmail(""), false);
  assert.equal(isDeliverableEmail("khong-hop-le"), false);

  assert.equal(escapeHtml('<script>alert("xss")</script>'), "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");

  const qr = buildInlineQrAttachment("data:image/png;base64,iVBORw0KGgo=", "ABCDEF12");
  assert.equal(qr.content_id, "contract-qr");
  assert.equal(qr.content_type, "image/png");
  assert.equal(qr.filename, "qr-hop-dong-ABCDEF12.png");
  assert.equal(qr.content, "iVBORw0KGgo=");
  assert.equal(buildInlineQrAttachment("not-a-data-url", "ABCDEF12"), null);
});

test("Email Flow 1: User/Guest gửi yêu cầu đặt lịch gửi song song 2 email (Khách có link tra cứu + Admin có chi tiết đơn)", async () => {
  sentEmails = [];
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.ADMIN_EMAIL = "studio-admin@example.com";

  const customerId = oid();
  const mainSvcId = oid();
  const bookingId = oid();
  let savedDoc = null;

  const restore = stubMethods([
    [User, "findById", () => makeQuery({
      _id: customerId,
      full_name: "Nguyễn Gia Hân",
      email: "han@example.com",
      phone: "0909111333",
      role: "CUSTOMER",
      is_active: true,
    })],
    [Booking, "findOne", async () => null],
    [Service, "find", async () => [{ _id: mainSvcId, name: "Gói Cưới Truyền Thống", base_price: 5000000, is_active: true }]],
    [Holiday, "find", () => makeQuery([])],
    [Booking.prototype, "save", async function saveMock() {
      this._id = bookingId;
      savedDoc = this.toObject();
      return this;
    }],
    [Booking, "findById", () => makeQuery({
      ...savedDoc,
      _id: bookingId,
      service_id: { _id: mainSvcId, name: "Gói Cưới Truyền Thống", base_price: 5000000 },
      original_service_ids: [{ _id: mainSvcId, name: "Gói Cưới Truyền Thống", base_price: 5000000 }],
      extra_service_ids: [],
    })],
  ]);

  try {
    const res = createMockRes();
    await bookingController.createBookingRequest(
      {
        user: { id: customerId, role: "CUSTOMER" },
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-07-20",
          shooting_type: "STUDIO",
          note: "Chụp cùng gia đình",
        },
      },
      res,
    );
    // Chờ Promise.allSettled fire-and-forget hoàn tất microtask
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(res.statusCode, 201);
    assert.equal(sentEmails.length, 2);
    const customerMail = sentEmails.find((m) => m.to === "han@example.com");
    const adminMail = sentEmails.find((m) => m.to === "studio-admin@example.com");
    assert.ok(customerMail, "Phải gửi email xác nhận yêu cầu đặt lịch cho khách");
    assert.ok(adminMail, "Phải gửi email thông báo đơn mới cho Admin");
    assert.match(customerMail.subject, /Gửi yêu cầu đặt lịch thành công/);
    assert.match(customerMail.html, /\/track-booking\?code=/);
    assert.match(customerMail.html, /Chụp cùng gia đình/);
    assert.match(adminMail.subject, /Yêu cầu đặt lịch mới/);
    assert.match(adminMail.html, /\/admin\/orders\//);
  } finally {
    restore();
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  }
});

test("Email Flow 2: Admin gửi hợp đồng (sendContract) gửi email kèm QR inline CID, và không đòi cọc lại nếu đơn đã CONFIRMED", async () => {
  sentEmails = [];
  const bookingId = oid();
  const mockBooking = {
    _id: bookingId,
    status: "REQUESTED",
    customer_full_name: "Lê Minh Quân",
    customer_email: "quan@example.com",
    customer_phone: "0912345678",
    service_id: { _id: "s1", name: "Gói Phóng Sự", base_price: 7000000 },
    original_service_ids: [{ _id: "s1", name: "Gói Phóng Sự", base_price: 7000000 }],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    start_time: new Date("2027-08-01T01:00:00.000Z"),
    end_time: new Date("2027-08-01T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 7000000,
    deposit_percent: 30,
    deposit_amount: 2100000,
    contract_file_url: "https://res.cloudinary.com/demo/raw/upload/contract.dat",
    contract_token: null,
    updatedAt: new Date(),
    async save() { return this; },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 2100000 }])],
  ]);

  try {
    // Lần 1: REQUESTED -> WAITING_PAYMENT -> gửi mail hợp đồng + hướng dẫn đặt cọc + QR inline
    const resFirst = createMockRes();
    await bookingController.sendContract(
      { params: { id: bookingId }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resFirst,
    );
    assert.equal(resFirst.statusCode, 200);
    assert.equal(resFirst.body.email_notification.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].subject, /Hợp đồng & Hướng dẫn đặt cọc/);
    assert.match(sentEmails[0].html, /cid:contract-qr/);
    assert.equal(sentEmails[0].attachments.length, 1);
    assert.equal(sentEmails[0].attachments[0].content_id, "contract-qr");
    assert.match(sentEmails[0].html, /Hướng Dẫn Thanh Toán Tiền Cọc/);

    // Lần 2: Đơn đã CONFIRMED -> cập nhật thông tin & hợp đồng -> gửi mail cập nhật kèm diff + tài chính Đã cọc/Còn lại mới
    sentEmails = [];
    mockBooking.status = "CONFIRMED";
    mockBooking.total_amount = 8500000;
    const resUpdate = createMockRes();
    await bookingController.sendContract(
      {
        params: { id: bookingId },
        body: {
          changes: [
            { label: "Ngày chụp", before: "01/08/2027", after: "05/08/2027" },
            { label: "Tổng giá trị", before: "7.000.000đ", after: "8.500.000đ" },
          ],
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resUpdate,
    );
    assert.equal(resUpdate.statusCode, 200);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].subject, /Cập nhật thông tin đơn đặt lịch & Hợp đồng mới/);
    assert.match(sentEmails[0].html, /Nội Dung Vừa Thay Đổi/);
    assert.match(sentEmails[0].html, /01\/08\/2027/);
    assert.match(sentEmails[0].html, /05\/08\/2027/);
    assert.match(sentEmails[0].html, /Tài Chính Sau Cập Nhật/);
    assert.match(sentEmails[0].html, /cid:contract-qr/);
    assert.doesNotMatch(sentEmails[0].html, /Hướng Dẫn Thanh Toán Tiền Cọc/);
  } finally {
    restore();
  }
});

test("Email Flow 6: updateBookingSchedule cho đơn CONFIRMED chỉ gửi mail cập nhật + hợp đồng mới khi bật notify_customer", async () => {
  sentEmails = [];
  const bookingId = oid();
  const mockBooking = {
    _id: bookingId,
    status: "CONFIRMED",
    customer_full_name: "Ngô Minh Trí",
    customer_email: "tri@example.com",
    customer_phone: "0909555444",
    service_id: { _id: "s1", name: "Gói Cưới Phóng Sự", base_price: 7000000 },
    original_service_ids: [{ _id: "s1", name: "Gói Cưới Phóng Sự", base_price: 7000000 }],
    extra_service_ids: [],
    shooting_type: "OUTDOOR",
    shooting_session: "MORNING",
    start_time: new Date("2027-08-12T01:00:00.000Z"),
    end_time: new Date("2027-08-12T05:00:00.000Z"),
    use_custom_time_on_contract: false,
    location: "TP.HCM",
    total_amount: 7500000,
    deposit_percent: 30,
    deposit_amount: 2250000,
    contract_token: "tok-sched-123",
    contract_file_url: "https://res.cloudinary.com/demo/raw/upload/old.dat",
    updatedAt: new Date(),
    async save() { return this; },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Booking, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 2250000 }])],
  ]);

  try {
    // 1. Chỉ cộng giờ đi lại nội bộ (notify_customer = false) -> KHÔNG gửi email cho khách
    const resSilent = createMockRes();
    await bookingController.updateBookingSchedule(
      {
        params: { id: bookingId },
        body: {
          shoot_date: "2027-08-12",
          shooting_session: "MORNING",
          custom_start_time: "08:00",
          custom_end_time: "15:00",
          schedule_note: "Cộng +3h đi lại nội bộ",
          use_custom_time_on_contract: false,
          notify_customer: false,
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resSilent,
    );
    assert.equal(resSilent.statusCode, 200);
    assert.equal(sentEmails.length, 0);

    // 2. Chốt đổi ngày + buổi chụp với khách (notify_customer = true) -> gửi email cập nhật kèm diff & QR hợp đồng mới
    const resNotify = createMockRes();
    await bookingController.updateBookingSchedule(
      {
        params: { id: bookingId },
        body: {
          shoot_date: "2027-08-20",
          shooting_session: "AFTERNOON",
          custom_start_time: "13:00",
          custom_end_time: "17:00",
          use_custom_time_on_contract: false,
          notify_customer: true,
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resNotify,
    );
    assert.equal(resNotify.statusCode, 200);
    assert.equal(resNotify.body.email_notification?.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, "tri@example.com");
    assert.match(sentEmails[0].subject, /Cập nhật thông tin đơn đặt lịch & Hợp đồng mới/);
    assert.match(sentEmails[0].html, /12\/08\/2027/);
    assert.match(sentEmails[0].html, /20\/08\/2027/);
    assert.match(sentEmails[0].html, /cid:contract-qr/);
  } finally {
    restore();
  }
});

test("Email Flow 3 & 5: Xác nhận cọc gửi mail chi tiết (hỗ trợ đủ 100%); Admin hủy hoặc User hủy đều gửi đủ 2 mail (Khách + Admin)", async () => {
  sentEmails = [];
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.ADMIN_EMAIL = "studio-admin@example.com";

  const customerId = oid();
  const bookingId = oid();
  const mockBooking = {
    _id: bookingId,
    customer_id: customerId,
    customer_full_name: "Phạm Bảo Ngọc",
    customer_email: "ngoc@example.com",
    customer_phone: "0933222111",
    service_id: { _id: "s1", name: "Gói Ngoại Cảnh", base_price: 8000000 },
    original_service_ids: [{ _id: "s1", name: "Gói Ngoại Cảnh", base_price: 8000000 }],
    extra_service_ids: [{ _id: "a1", name: "Gói Thêm Flycam", base_price: 1500000 }],
    shooting_type: "OUTDOOR",
    shooting_session: "AFTERNOON",
    start_time: new Date("2027-08-10T06:00:00.000Z"),
    end_time: new Date("2027-08-10T10:00:00.000Z"),
    location: "Cần Thơ",
    travel_distance_km: 120,
    travel_surcharge_amount: 800000,
    travel_surcharge_status: "ESTIMATED",
    total_amount: 10300000,
    deposit_percent: 30,
    deposit_amount: 3090000,
    note: "Chụp hoàng hôn",
    contract_note: "Tặng 1 ảnh ép gỗ",
    contract_token: "tok-123",
    status: "WAITING_PAYMENT",
    updatedAt: new Date(),
    async save() { return this; },
    toObject() { return { ...this }; },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Booking, "findOne", () => makeQuery(mockBooking)],
    [Payment, "create", async (p) => ({ _id: oid(), ...p })],
    [Payment, "find", () => makeQuery([])],
    [Payment, "updateMany", async () => ({ modifiedCount: 0 })],
  ]);

  try {
    // Mục 3: Admin xác nhận cọc đủ 100% -> gửi mail chi tiết hiển thị đã thanh toán đủ 100%
    const resDeposit = createMockRes();
    await bookingController.adminConfirmDeposit(
      {
        params: { id: bookingId },
        body: { payment_method: "TRANSFER", amount: 10300000 },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resDeposit,
    );
    assert.equal(resDeposit.statusCode, 200);
    assert.equal(resDeposit.body.email_notification.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].html, /Gói Ngoại Cảnh/);
    assert.match(sentEmails[0].html, /Gói Thêm Flycam/);
    assert.match(sentEmails[0].html, /Tặng 1 ảnh ép gỗ/);
    assert.match(sentEmails[0].html, /thanh toán đủ 100%/);

    // Mục 5a: Admin hủy đơn -> gửi 2 mail (Khách + Admin)
    sentEmails = [];
    const resAdminCancel = createMockRes();
    await bookingController.updateBookingStatus(
      { params: { id: bookingId }, body: { status: "CANCELED", cancel_reason: "Khách báo hoãn cưới" } },
      resAdminCancel,
    );
    assert.equal(resAdminCancel.statusCode, 200);
    assert.equal(sentEmails.length, 2);
    const custAdminCancelMail = sentEmails.find((m) => m.to === "ngoc@example.com");
    const admAdminCancelMail = sentEmails.find((m) => m.to === "studio-admin@example.com");
    assert.ok(custAdminCancelMail && admAdminCancelMail);
    assert.match(admAdminCancelMail.html, /Quản trị viên hủy đơn/);
    assert.match(custAdminCancelMail.html, /Khách báo hoãn cưới/);

    // Mục 5b: Khách tự hủy yêu cầu (kèm lý do không bắt buộc) -> gửi 2 mail (Khách + Admin, ưu tiên CONTACT_RECEIVER_EMAIL)
    sentEmails = [];
    const prevContactReceiver = process.env.CONTACT_RECEIVER_EMAIL;
    const prevFrontendUrl = process.env.FRONTEND_URL;
    process.env.CONTACT_RECEIVER_EMAIL = "studio-inbox@caohienstudio.vn";
    process.env.FRONTEND_URL = "https://caohienstudio.onrender.com";
    mockBooking.status = "REQUESTED";
    try {
      const resUserCancel = createMockRes();
      await bookingController.cancelMyBooking(
        {
          user: { id: customerId, role: "CUSTOMER" },
          params: { id: bookingId },
          body: { reason: "Gia đình đổi sang tháng sau" },
        },
        resUserCancel,
      );
      assert.equal(resUserCancel.statusCode, 200);
      assert.equal(mockBooking.cancel_reason, "Gia đình đổi sang tháng sau");
      assert.equal(sentEmails.length, 2);
      const custSelfCancelMail = sentEmails.find((m) => m.to === "ngoc@example.com");
      const admSelfCancelMail = sentEmails.find((m) => m.to === "studio-inbox@caohienstudio.vn");
      assert.ok(custSelfCancelMail && admSelfCancelMail);
      assert.match(custSelfCancelMail.subject, /Hủy yêu cầu đặt lịch thành công/);
      assert.match(custSelfCancelMail.html, /Gia đình đổi sang tháng sau/);
      assert.match(custSelfCancelMail.html, /https:\/\/caohienstudio\.vn\/booking/);
      assert.doesNotMatch(custSelfCancelMail.html, /\.onrender\.com/);
      assert.match(admSelfCancelMail.html, /Khách hàng tự hủy trên website/);
      assert.match(admSelfCancelMail.html, /Gia đình đổi sang tháng sau/);
      assert.match(admSelfCancelMail.html, /https:\/\/caohienstudio\.vn\/admin\/orders\//);
      assert.doesNotMatch(admSelfCancelMail.html, /\.onrender\.com/);
    } finally {
      if (prevContactReceiver === undefined) delete process.env.CONTACT_RECEIVER_EMAIL;
      else process.env.CONTACT_RECEIVER_EMAIL = prevContactReceiver;
      if (prevFrontendUrl === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = prevFrontendUrl;
    }
  } finally {
    restore();
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  }
});

test("Guest Tracking & Self-Cancel: tra cứu theo Mã đơn + Email/SĐT, tra cứu theo Email+OTP và hủy đơn an toàn kèm 2 mail thông báo", async () => {
  sentEmails = [];
  sentOtpEmails = [];
  const prevSecret = process.env.JWT_SECRET;
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.JWT_SECRET = "guest-tracking-test-secret";
  process.env.ADMIN_EMAIL = "studio-admin@example.com";

  const bookingId = oid();
  const bookingCode = "CHS261227001";
  const mockGuestBooking = {
    _id: bookingId,
    booking_code: bookingCode,
    customer_id: null,
    customer_full_name: "Trần Thanh Tùng",
    customer_email: "tung@example.com",
    customer_phone: "0988111222",
    service_id: { _id: "s1", name: "Gói Chân Dung", base_price: 2500000 },
    original_service_ids: [{ _id: "s1", name: "Gói Chân Dung", base_price: 2500000 }],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: null,
    start_time: new Date("2027-09-01T01:00:00.000Z"),
    end_time: new Date("2027-09-01T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    note: "Chụp phong cách tối giản",
    contract_note: "",
    total_amount: 2500000,
    deposit_percent: 30,
    deposit_amount: 750000,
    status: "REQUESTED",
    contract_token: null,
    createdAt: new Date(),
    async save() { return this; },
    toObject() { return { ...this }; },
  };

  let savedOtpCode = "";

  const restore = stubMethods([
    [User, "find", () => makeQuery([])],
    [Booking, "find", (query) => {
      if (query?.status === "PENDING") return makeQuery([]);
      if (query?.customer_email === "khongco@example.com") return makeQuery([]);
      return makeQuery([mockGuestBooking]);
    }],
    [Booking, "findById", () => makeQuery(mockGuestBooking)],
    [Payment, "find", () => makeQuery([])],
    [Payment, "updateMany", async () => ({ modifiedCount: 0 })],
    [OTP.prototype, "save", async function saveOtpMock() {
      savedOtpCode = this.otp;
      this._id = oid();
      return this;
    }],
    [OTP, "deleteMany", async () => ({ deletedCount: 1 })],
    [OTP, "findOne", async (query) => {
      if (query.email === "tung@example.com" && query.otp === savedOtpCode) {
        return { _id: "otp-valid", email: query.email, otp: query.otp };
      }
      return null;
    }],
  ]);

  try {
    // 1. Tra cứu nhanh chỉ bằng Mã đơn (không yêu cầu email/SĐT) — hỗ trợ cả dấu #, chữ thường và dấu gạch ngang
    const resQuickCodeOnly = createMockRes();
    await bookingController.guestLookupBooking(
      { body: { booking_code: `#${bookingCode}` } },
      resQuickCodeOnly,
    );
    assert.equal(resQuickCodeOnly.statusCode, 200);
    assert.equal(resQuickCodeOnly.body.booking.booking_code, bookingCode);
    assert.equal(resQuickCodeOnly.body.booking.can_cancel, true);
    assert.equal(resQuickCodeOnly.body.booking.note, "Chụp phong cách tối giản");
    assert.equal(resQuickCodeOnly.body.booking.customer_masked_email, "tu***g@example.com");

    // 2. Tra cứu bằng mã nhập chữ thường có gạch ngang vẫn hoạt động
    const resQuickFormatted = createMockRes();
    await bookingController.guestLookupBooking(
      { body: { booking_code: "chs-261227-001" } },
      resQuickFormatted,
    );
    assert.equal(resQuickFormatted.statusCode, 200);
    assert.equal(resQuickFormatted.body.booking.booking_code, bookingCode);

    // 3. Tra cứu sai mã đơn -> 404; mã sai định dạng -> 400
    const resNotFound = createMockRes();
    await bookingController.guestLookupBooking(
      { body: { booking_code: "CHS261227999" } },
      resNotFound,
    );
    assert.equal(resNotFound.statusCode, 404);

    const resInvalidCode = createMockRes();
    await bookingController.guestLookupBooking(
      { body: { booking_code: "123" } },
      resInvalidCode,
    );
    assert.equal(resInvalidCode.statusCode, 400);

    // 4. Gửi OTP tra cứu theo email (chặn email chưa có đơn -> 404, cho qua email có đơn -> 200)
    const resOtpNone = createMockRes();
    await bookingController.guestSendLookupOtp(
      { body: { email: "khongco@example.com" } },
      resOtpNone,
    );
    assert.equal(resOtpNone.statusCode, 404);

    const resOtpOk = createMockRes();
    await bookingController.guestSendLookupOtp(
      { body: { email: "tung@example.com" } },
      resOtpOk,
    );
    assert.equal(resOtpOk.statusCode, 200);
    assert.match(savedOtpCode, /^\d{4}$/);
    assert.equal(sentOtpEmails.length, 1);

    // 5. Xác thực OTP -> lấy danh sách đơn + guest_session_token
    const resByEmail = createMockRes();
    await bookingController.guestLookupBookingsByEmail(
      { body: { email: "tung@example.com", otp: savedOtpCode } },
      resByEmail,
    );
    assert.equal(resByEmail.statusCode, 200);
    assert.equal(resByEmail.body.bookings.length, 1);
    assert.ok(resByEmail.body.guest_session_token);

    // 6. Chặn token sai email (403)
    const wrongEmailToken = jwt.sign(
      { scope: "GUEST_TRACKING", email: "other@example.com" },
      process.env.JWT_SECRET,
      { expiresIn: "15m" },
    );
    const resWrongToken = createMockRes();
    await bookingController.guestCancelBooking(
      { body: { booking_id: bookingId, guest_session_token: wrongEmailToken } },
      resWrongToken,
    );
    assert.equal(resWrongToken.statusCode, 403);

    // 7. Hủy yêu cầu đặt lịch hợp lệ bằng guest_session_token -> đổi sang CANCELED + gửi 2 mail (Khách + Admin)
    const resCancelOk = createMockRes();
    await bookingController.guestCancelBooking(
      {
        body: {
          booking_id: bookingId,
          guest_session_token: resByEmail.body.guest_session_token,
          reason: "Đổi lịch sang tuần sau",
        },
      },
      resCancelOk,
    );
    assert.equal(resCancelOk.statusCode, 200);
    assert.equal(mockGuestBooking.status, "CANCELED");
    assert.equal(resCancelOk.body.booking.can_cancel, false);
    assert.equal(sentEmails.length, 2);
    assert.ok(sentEmails.some((m) => m.to === "tung@example.com"));
    assert.ok(sentEmails.some((m) => m.to === "studio-admin@example.com"));

    // 8. Chặn hủy lại đơn đã hủy (400)
    const resCancelAgain = createMockRes();
    await bookingController.guestCancelBooking(
      {
        body: {
          booking_id: bookingId,
          guest_session_token: resByEmail.body.guest_session_token,
        },
      },
      resCancelAgain,
    );
    assert.equal(resCancelAgain.statusCode, 400);
  } finally {
    restore();
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
    if (prevAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = prevAdminEmail;
  }
});
