const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const Booking = require("../models/Booking");
const Service = require("../models/Service");
const User = require("../models/User");
const Payment = require("../models/Payment");
const WebsiteImage = require("../models/WebsiteImage");
const SiteLock = require("../models/SiteLock");

const emailSender = require("../services/emailSender");
const contractTemplateService = require("../services/contractTemplateService");
const { verifyAdmin } = require("../middleware/authMiddleware");

const origSendMail = emailSender.sendMail;
const origGeneratePdf = contractTemplateService.generateBookingContractPdf;
const origUploadPdf = contractTemplateService.uploadBookingContractPdf;

let sentEmails = [];
let generatedPdfBookings = [];
let uploadedPdfCount = 0;

emailSender.sendMail = async (payload) => {
  sentEmails.push(payload);
  return { id: `reschedule-mail-${sentEmails.length}` };
};
contractTemplateService.generateBookingContractPdf = async (booking, overrides = {}) => {
  generatedPdfBookings.push({
    start_time: booking.start_time,
    end_time: booking.end_time,
    shooting_session: booking.shooting_session,
    location: booking.location,
    total_amount: booking.total_amount,
    deposit_amount: booking.deposit_amount,
    contract_note: booking.contract_note,
    overrides,
  });
  return { buffer: Buffer.from("%PDF-1.4 rescheduled-mock") };
};
contractTemplateService.uploadBookingContractPdf = async (buf, code) => {
  uploadedPdfCount += 1;
  return {
    secure_url: `https://res.cloudinary.com/demo/raw/upload/contract_${code}_v${uploadedPdfCount}.dat`,
  };
};

const mailServicePath = require.resolve("../services/mailService");
const controllerPath = require.resolve("../controllers/bookingController");
delete require.cache[mailServicePath];
delete require.cache[controllerPath];
const bookingController = require("../controllers/bookingController");

test.after(() => {
  emailSender.sendMail = origSendMail;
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

const createConfirmedBooking = (overrides = {}) => {
  const bookingId = overrides._id || oid();
  const customerId = overrides.customer_id !== undefined ? overrides.customer_id : oid();
  const mainSvcId = oid();
  return {
    _id: bookingId,
    customer_id: customerId,
    customer_full_name: "Nguyễn Thùy Linh",
    customer_email: "linh@example.com",
    customer_phone: "0909222333",
    service_id: { _id: mainSvcId, name: "Gói Cưới Studio", base_price: 5000000 },
    original_service_ids: [{ _id: mainSvcId, name: "Gói Cưới Studio", base_price: 5000000 }],
    extra_service_ids: [],
    assigned_staff_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    // 10/09/2027 08:00 - 12:00 giờ VN
    start_time: new Date("2027-09-10T01:00:00.000Z"),
    end_time: new Date("2027-09-10T05:00:00.000Z"),
    is_custom_schedule_time: false,
    use_custom_time_on_contract: false,
    schedule_note: "",
    location: "Cao Hiển Studio",
    travel_distance_km: 0,
    travel_surcharge_amount: 0,
    travel_surcharge_status: "NOT_APPLICABLE",
    total_amount: 5000000,
    deposit_percent: 30,
    deposit_amount: 1500000,
    status: "CONFIRMED",
    note: "Khách đặt chụp cưới",
    contract_note: "Giao ảnh gốc sau 3 ngày",
    contract_token: "tok-confirmed-keep-same",
    contract_file_url: "https://res.cloudinary.com/demo/raw/upload/contract_initial.dat",
    updatedAt: new Date("2027-09-01T00:00:00.000Z"),
    createdAt: new Date("2027-09-01T00:00:00.000Z"),
    async save() {
      this.updatedAt = new Date();
      return this;
    },
    toObject() {
      return { ...this };
    },
    ...overrides,
  };
};

test("TC-R1 (Phía Khách hàng): Chặn User & Guest tự hủy đơn đã CONFIRMED và chặn Customer gọi API dời lịch của Admin (403)", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "reschedule-role-secret";

  const booking = createConfirmedBooking();
  const guestToken = jwt.sign(
    { scope: "GUEST_TRACKING", email: "linh@example.com" },
    process.env.JWT_SECRET,
    { expiresIn: "15m" },
  );
  const customerJwt = jwt.sign(
    { id: String(booking.customer_id), role: "CUSTOMER" },
    process.env.JWT_SECRET,
    { expiresIn: "1h" },
  );

  const restore = stubMethods([
    [Booking, "findOne", () => makeQuery(booking)],
    [Booking, "findById", () => makeQuery(booking)],
    [SiteLock, "findOne", async () => ({ isLocked: false })],
    [User, "findById", () => makeQuery({
      _id: booking.customer_id,
      email: "linh@example.com",
      full_name: "Nguyễn Thùy Linh",
      role: "CUSTOMER",
      is_active: true,
    })],
  ]);

  try {
    // 1. User đã đăng nhập không được tự hủy đơn CONFIRMED
    const resUserCancel = createMockRes();
    await bookingController.cancelMyBooking(
      { user: { id: String(booking.customer_id), role: "CUSTOMER" }, params: { id: booking._id } },
      resUserCancel,
    );
    assert.equal(resUserCancel.statusCode, 400);

    // 2. Guest không được gửi OTP hủy hay tự hủy đơn CONFIRMED
    const resGuestOtp = createMockRes();
    await bookingController.guestSendLookupOtp(
      { body: { booking_id: booking._id } },
      resGuestOtp,
    );
    assert.equal(resGuestOtp.statusCode, 400);

    const resGuestCancel = createMockRes();
    await bookingController.guestCancelBooking(
      { body: { booking_id: booking._id, guest_session_token: guestToken } },
      resGuestCancel,
    );
    assert.equal(resGuestCancel.statusCode, 400);

    // 3. Customer cố gọi route Admin (reschedule / info / schedule) bị middleware verifyAdmin chặn 403
    let nextCalled = false;
    const resAdminGuard = createMockRes();
    await verifyAdmin(
      { header: (name) => (name === "Authorization" ? `Bearer ${customerJwt}` : null) },
      resAdminGuard,
      () => { nextCalled = true; },
    );
    assert.equal(nextCalled, false);
    assert.equal(resAdminGuard.statusCode, 403);
    assert.equal(booking.status, "CONFIRMED");
  } finally {
    restore();
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test("TC-R2 (Phía Studio + Khách hàng — AdminOrderDetail): Dời ngày + đổi sang Ngoại cảnh tăng phụ thu, bảo toàn cọc 1.5tr, tái phát hành PDF, gửi mail diff và đồng bộ về Khách", async () => {
  sentEmails = [];
  generatedPdfBookings = [];
  uploadedPdfCount = 0;

  const booking = createConfirmedBooking();
  const payments = [{ _id: oid(), status: "SUCCESS", amount: 1500000, payment_method: "TRANSFER", paid_at: new Date("2027-09-01T02:00:00.000Z") }];

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "findOne", () => makeQuery(booking)],
    [Booking, "find", (q) => (q?.status === "PENDING" ? makeQuery([]) : makeQuery([booking]))],
    [User, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery(payments)],
    [WebsiteImage, "findOne", async () => ({ imageUrl: "https://res.cloudinary.com/demo/image/upload/qr.png" })],
  ]);

  try {
    // Bước 1: Admin sửa ngày + đổi sang Ngoại cảnh Cần Thơ (+800k phụ thu -> Tổng 5.800.000đ), không truyền deposit_amount
    const resUpdate = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: booking._id },
        body: {
          shoot_date: "2027-09-18",
          shooting_type: "OUTDOOR",
          shooting_session: "AFTERNOON",
          location: "Bến Ninh Kiều, Cần Thơ",
          travel_distance_km: 120,
          travel_surcharge_amount: 800000,
          travel_surcharge_status: "ESTIMATED",
          total_amount: 5800000,
          note: "Khách xin dời lịch từ 10/09 sang 18/09 và đổi chụp ngoại cảnh",
          contract_note: "Dời lịch lần 1 theo yêu cầu khách; phụ thu ngoại cảnh Cần Thơ 800.000đ",
          skip_contract_sync: true,
        },
      },
      resUpdate,
    );

    assert.equal(resUpdate.statusCode, 200);
    assert.equal(booking.status, "CONFIRMED", "Trạng thái phải giữ nguyên CONFIRMED");
    assert.equal(booking.total_amount, 5800000);
    assert.equal(booking.deposit_amount, 1500000, "Phải bảo toàn khoản cọc 1.500.000đ khách đã đóng!");
    assert.equal(booking.deposit_percent, 26, "Tỷ lệ cọc hiển thị đồng bộ theo 1.5tr / 5.8tr = 26%");

    // Bước 2: Sinh lại PDF & Gửi email cập nhật hợp đồng (không đổi contract_token, không đòi cọc lại)
    const resGen = createMockRes();
    await bookingController.generateContractPdfFromTemplate(
      { params: { id: booking._id }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resGen,
    );
    assert.equal(resGen.statusCode, 200);
    assert.equal(generatedPdfBookings.length, 1);
    assert.equal(generatedPdfBookings[0].deposit_amount, 1500000);
    assert.equal(generatedPdfBookings[0].total_amount, 5800000);

    const resSend = createMockRes();
    await bookingController.sendContract(
      {
        params: { id: booking._id },
        body: {
          contract_file_url: resGen.body.contract_file_url,
          changes: [
            { label: "Ngày chụp", before: "10/09/2027", after: "18/09/2027" },
            { label: "Buổi / Giờ chụp", before: "Buổi sáng (08:00 – 12:00)", after: "Buổi chiều (13:00 – 17:00)" },
            { label: "Địa điểm", before: "Cao Hiển Studio", after: "Bến Ninh Kiều, Cần Thơ" },
            { label: "Tổng giá trị", before: "5.000.000đ", after: "5.800.000đ" },
          ],
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resSend,
    );

    assert.equal(resSend.statusCode, 200);
    assert.equal(booking.status, "CONFIRMED");
    assert.equal(booking.contract_token, "tok-confirmed-keep-same", "Không làm hỏng link hợp đồng cũ của khách");
    assert.equal(resSend.body.email_notification.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, "linh@example.com");
    assert.match(sentEmails[0].subject, /Cập nhật thông tin đơn đặt lịch & Hợp đồng mới/);
    assert.match(sentEmails[0].html, /10\/09\/2027/);
    assert.match(sentEmails[0].html, /18\/09\/2027/);
    assert.match(sentEmails[0].html, /Bến Ninh Kiều, Cần Thơ/);
    assert.match(sentEmails[0].html, /4\.300\.000/); // Còn lại mới = 5.8tr - 1.5tr = 4.3tr
    assert.match(sentEmails[0].html, /cid:contract-qr/);
    assert.doesNotMatch(sentEmails[0].html, /Hướng Dẫn Thanh Toán Tiền Cọc/);

    // Bước 3: Phía Khách hàng đã đăng nhập mở xem chi tiết đơn -> đồng bộ hoàn toàn
    const resCustomerView = createMockRes();
    await bookingController.getBookingDetail(
      { user: { id: String(booking.customer_id), role: "CUSTOMER" }, params: { id: booking._id } },
      resCustomerView,
    );
    assert.equal(resCustomerView.statusCode, 200);
    assert.equal(resCustomerView.body.booking.status, "CONFIRMED");
    assert.equal(resCustomerView.body.booking.location, "Bến Ninh Kiều, Cần Thơ");
    assert.equal(resCustomerView.body.booking.paid_amount, 1500000);
    assert.equal(resCustomerView.body.booking.remaining_amount, 4300000);
    assert.equal(resCustomerView.body.booking.travel_surcharge_amount, 800000);
    assert.match(resCustomerView.body.booking.contract_note, /Dời lịch lần 1/);

    // Bước 4: Phía Guest tra cứu đơn & mở trang xem hợp đồng bằng token -> đồng bộ hoàn toàn
    const resGuestView = createMockRes();
    await bookingController.guestLookupBooking(
      { body: { booking_code: booking._id.slice(-8).toUpperCase(), contact: "linh@example.com" } },
      resGuestView,
    );
    assert.equal(resGuestView.statusCode, 200);
    assert.equal(resGuestView.body.booking.can_cancel, false);
    assert.equal(resGuestView.body.booking.remaining_amount, 4300000);
    assert.ok(resGuestView.body.booking.contract_review_path);

    const resContract = createMockRes();
    await bookingController.getContractByToken(
      {
        params: { bookingId: booking._id },
        query: { token: booking.contract_token },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resContract,
    );
    assert.equal(resContract.statusCode, 200);
    assert.equal(resContract.body.already_confirmed, true);
    assert.equal(resContract.body.booking.location, "Bến Ninh Kiều, Cần Thơ");
  } finally {
    restore();
  }
});

test("TC-R3 (Phía Studio — Thời khóa biểu): Dời lịch đơn CONFIRMED báo cảnh báo overlaps nếu trùng ca & chỉ gửi mail khi bật notify_customer", async () => {
  sentEmails = [];
  generatedPdfBookings = [];

  const booking = createConfirmedBooking();
  const collidingBooking = {
    _id: oid(),
    customer_full_name: "Khách Chụp Đã Có Sẵn",
    shooting_type: "STUDIO",
    start_time: new Date("2027-09-20T06:00:00.000Z"), // 13:00 VN
    end_time: new Date("2027-09-20T10:00:00.000Z"),   // 17:00 VN
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "find", () => makeQuery([collidingBooking])],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 1500000 }])],
  ]);

  try {
    // 1. Dời ngày sang 20/09/2027 Chiều (trùng giờ với collidingBooking) và bật notify_customer = true
    const res = createMockRes();
    await bookingController.updateBookingSchedule(
      {
        params: { id: booking._id },
        body: {
          shoot_date: "2027-09-20",
          shooting_session: "AFTERNOON",
          custom_start_time: "13:00",
          custom_end_time: "17:00",
          schedule_note: "Khách xin dời sang chiều 20/09 — xếp ekip 2",
          use_custom_time_on_contract: false,
          notify_customer: true,
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(booking.status, "CONFIRMED");
    assert.equal(res.body.overlaps.length, 1, "Phải cảnh báo trùng khung giờ với đơn đã có");
    assert.equal(res.body.overlaps[0].customer_name, "Khách Chụp Đã Có Sẵn");
    assert.equal(generatedPdfBookings.length, 1, "Phải đồng bộ lại file PDF hợp đồng");
    assert.equal(res.body.email_notification.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].html, /10\/09\/2027/);
    assert.match(sentEmails[0].html, /20\/09\/2027/);
    assert.match(sentEmails[0].html, /Buổi chiều \(13:00 - 17:00\)/);
    assert.ok(
      Array.isArray(booking.post_confirm_adjustments) &&
        booking.post_confirm_adjustments.some((a) => a.type === "SCHEDULE_CHANGED"),
      "Chỉnh lịch đơn CONFIRMED từ Thời khóa biểu phải ghi SCHEDULE_CHANGED vào post_confirm_adjustments",
    );
  } finally {
    restore();
  }
});

test("TC-R4 (Phía Studio — API rescheduleBooking): Dời lịch đơn CONFIRMED do Khách hoặc do Studio gửi email cập nhật có lý do + QR + hợp đồng mới", async () => {
  sentEmails = [];
  generatedPdfBookings = [];

  const booking = createConfirmedBooking();
  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 1500000 }])],
  ]);

  try {
    // Trường hợp Studio chủ động thỏa thuận dời lịch với khách (VD: bão / thời tiết xấu)
    const res = createMockRes();
    await bookingController.rescheduleBooking(
      {
        params: { id: booking._id },
        body: {
          shoot_date: "2027-09-25",
          shooting_session: "FULL_DAY",
          location: "Cao Hiển Studio - Cơ sở chính",
          note: "Dời lịch theo thỏa thuận do dự báo mưa bão ngày 10/09",
          contract_note: "Miễn phí dời lịch do thời tiết bất khả kháng",
          reschedule_reason: "Thời tiết mưa bão, hai bên thống nhất dời sang 25/09/2027",
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(booking.status, "CONFIRMED");
    assert.equal(booking.shooting_session, "FULL_DAY");
    assert.equal(booking.location, "Cao Hiển Studio - Cơ sở chính");
    assert.equal(generatedPdfBookings.length, 1);
    assert.match(res.body.qr_code, /^data:image\/png;base64,/);
    assert.equal(res.body.email_notification.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].subject, /Cập nhật thông tin đơn đặt lịch & Hợp đồng mới/);
    assert.match(sentEmails[0].html, /Thời tiết mưa bão/);
    assert.match(sentEmails[0].html, /Miễn phí dời lịch do thời tiết bất khả kháng/);
    assert.match(sentEmails[0].html, /25\/09\/2027/);
    assert.match(sentEmails[0].html, /cid:contract-qr/);
  } finally {
    restore();
  }
});

test("TC-R5 (Ca biên & lỗi): Chặn dời lịch đơn chưa CONFIRMED, ngày quá khứ, sai giờ/ngày, và xử lý mượt khách không có email", async () => {
  sentEmails = [];
  const requestedBooking = createConfirmedBooking({ status: "REQUESTED" });
  const noEmailConfirmed = createConfirmedBooking({
    customer_email: "guest_0909222333@caohienstudio.local",
  });

  let activeDoc = requestedBooking;
  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(activeDoc)],
    [Booking, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 1500000 }])],
  ]);

  try {
    // 1. ID không hợp lệ -> 404
    const resBadId = createMockRes();
    await bookingController.rescheduleBooking({ params: { id: "invalid-id" }, body: {} }, resBadId);
    assert.equal(resBadId.statusCode, 404);

    // 2. Đơn chưa CONFIRMED -> 400 INVALID_STATUS_FOR_RESCHEDULE
    const resNotConfirmed = createMockRes();
    await bookingController.rescheduleBooking(
      { params: { id: requestedBooking._id }, body: { shoot_date: "2027-09-25", shooting_session: "MORNING" } },
      resNotConfirmed,
    );
    assert.equal(resNotConfirmed.statusCode, 400);
    assert.equal(resNotConfirmed.body.code, "INVALID_STATUS_FOR_RESCHEDULE");

    // 3. Chặn dời lịch về quá khứ -> 400 PAST_DATE_NOT_ALLOWED
    activeDoc = noEmailConfirmed;
    const resPast = createMockRes();
    await bookingController.rescheduleBooking(
      { params: { id: noEmailConfirmed._id }, body: { shoot_date: "2020-01-01", shooting_session: "MORNING" } },
      resPast,
    );
    assert.equal(resPast.statusCode, 400);
    assert.equal(resPast.body.code, "PAST_DATE_NOT_ALLOWED");

    // 4. Chặn ngày sai định dạng / giờ kết thúc <= giờ bắt đầu / địa điểm trắng
    const resBadDate = createMockRes();
    await bookingController.rescheduleBooking(
      { params: { id: noEmailConfirmed._id }, body: { shoot_date: "2027-99-99", shooting_session: "MORNING" } },
      resBadDate,
    );
    assert.equal(resBadDate.statusCode, 400);

    const resBadHours = createMockRes();
    await bookingController.rescheduleBooking(
      {
        params: { id: noEmailConfirmed._id },
        body: { shoot_date: "2027-10-01", shooting_session: "CUSTOM", custom_start_time: "15:00", custom_end_time: "12:00" },
      },
      resBadHours,
    );
    assert.equal(resBadHours.statusCode, 400);

    const resEmptyLoc = createMockRes();
    await bookingController.rescheduleBooking(
      { params: { id: noEmailConfirmed._id }, body: { shoot_date: "2027-10-01", shooting_session: "MORNING", location: "   " } },
      resEmptyLoc,
    );
    assert.equal(resEmptyLoc.statusCode, 400);

    // 5. Khách không có email thật (@caohienstudio.local) -> dời lịch vẫn 200 OK, không crash mail, báo NO_VALID_EMAIL
    const resNoEmail = createMockRes();
    await bookingController.rescheduleBooking(
      {
        params: { id: noEmailConfirmed._id },
        body: { shoot_date: "2027-10-05", shooting_session: "AFTERNOON" },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resNoEmail,
    );
    assert.equal(resNoEmail.statusCode, 200);
    assert.equal(resNoEmail.body.email_notification.sent, false);
    assert.equal(resNoEmail.body.email_notification.skipped_reason, "NO_VALID_EMAIL");
    assert.equal(sentEmails.length, 0);
  } finally {
    restore();
  }
});

test("TC-R6 (Đồng bộ lịch công khai): Sau khi dời lịch đơn CONFIRMED, ngày cũ được giải phóng trống và ngày mới hiển thị bận trên getPublicSchedule", async () => {
  const booking = createConfirmedBooking(); // Ban đầu 2027-09-10 MORNING

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "find", () => makeQuery([booking])],
    [Payment, "find", () => makeQuery([{ status: "SUCCESS", amount: 1500000 }])],
  ]);

  try {
    // Trước khi dời lịch: 2027-09-10 có 1 ca, 2027-09-22 trống
    const resBefore = createMockRes();
    await bookingController.getPublicSchedule({ query: { month: "2027-09" } }, resBefore);
    assert.equal(resBefore.statusCode, 200);
    assert.equal(resBefore.body.days["2027-09-10"]?.totalSlots, 1);
    assert.equal(resBefore.body.days["2027-09-22"], undefined);

    // Studio dời lịch sang 2027-09-22 AFTERNOON
    const resMove = createMockRes();
    await bookingController.updateBookingSchedule(
      {
        params: { id: booking._id },
        body: {
          shoot_date: "2027-09-22",
          shooting_session: "AFTERNOON",
          custom_start_time: "13:00",
          custom_end_time: "17:00",
          notify_customer: false,
        },
      },
      resMove,
    );
    assert.equal(resMove.statusCode, 200);

    // Sau khi dời lịch: 2027-09-10 đã trống, 2027-09-22 hiển thị ca mới (is_confirmed: true)
    const resAfter = createMockRes();
    await bookingController.getPublicSchedule({ query: { month: "2027-09" } }, resAfter);
    assert.equal(resAfter.statusCode, 200);
    assert.equal(resAfter.body.days["2027-09-10"], undefined);
    assert.equal(resAfter.body.days["2027-09-22"]?.totalSlots, 1);
    assert.equal(resAfter.body.days["2027-09-22"].slots[0].shooting_session, "AFTERNOON");
    assert.equal(resAfter.body.days["2027-09-22"].slots[0].is_confirmed, true);
  } finally {
    restore();
  }
});

test("TC-R7 (Miễn phụ thu dời lịch do Thời tiết/Studio, nhưng vẫn tính phát sinh thêm gói & đổi địa điểm)", async () => {
  const flycamId = oid();
  const mainSvc = { _id: oid(), name: "Gói Cưới Studio", base_price: 5000000 };
  const flycamSvc = { _id: flycamId, name: "Gói thêm Flycam", base_price: 1500000 };
  const booking = createConfirmedBooking({
    service_id: mainSvc,
    original_service_ids: [mainSvc],
    extra_service_ids: [],
    total_amount: 5000000,
    deposit_amount: 1500000,
  });

  const payments = [{ _id: oid(), status: "SUCCESS", amount: 1500000, payment_method: "TRANSFER" }];
  const allServices = [mainSvc, flycamSvc];

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery(payments)],
    [Service, "find", (q) => {
      const ids = (q?._id?.$in || []).map(String);
      return makeQuery(allServices.filter((s) => ids.includes(String(s._id))));
    }],
  ]);

  try {
    const res = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: booking._id },
        body: {
          service_ids: [mainSvc._id],
          extra_service_ids: [flycamId],
          shoot_date: "2027-09-19",
          shooting_type: "OUTDOOR",
          shooting_session: "AFTERNOON",
          location: "Bến Ninh Kiều, Cần Thơ",
          travel_distance_km: 120,
          travel_surcharge_amount: 800000,
          travel_surcharge_status: "ESTIMATED",
          // Dù client gửi nhầm 500.000đ, backend vẫn bắt buộc khóa 0đ vì WEATHER_FORCE_MAJEURE
          reschedule_reason_type: "WEATHER_FORCE_MAJEURE",
          reschedule_reason_note: "Bão số 3 khu vực Bến Tre",
          reschedule_surcharge_amount: 500000,
          skip_contract_sync: true,
        },
      },
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(booking.reschedule_reason_type, "WEATHER_FORCE_MAJEURE");
    assert.equal(booking.reschedule_surcharge_amount, 0, "Phải khóa phụ thu dời lịch về 0đ khi do thời tiết/bất khả kháng/Studio");
    assert.equal(booking.total_amount, 7300000, "Tổng mới = 5tr + 1.5tr (Flycam) + 800k (di chuyển) + 0đ (dời lịch) = 7.3tr");
    assert.equal(booking.deposit_amount, 1500000, "Giữ nguyên tiền cọc 1.5tr");
    assert.equal(booking.reschedule_count, 1);
    assert.equal(res.body.booking.paid_amount, 1500000);
    assert.equal(res.body.booking.remaining_amount, 5800000, "Còn lại mới = 7.3tr - 1.5tr = 5.8tr");

    // Kiểm tra bảng kê phát sinh tách biệt từng hạng mục
    const adjTypes = (booking.post_confirm_adjustments || []).map((a) => a.type);
    assert.ok(adjTypes.includes("SERVICE_ADDED"));
    assert.ok(adjTypes.includes("SCHEDULE_CHANGED"));
    assert.ok(adjTypes.includes("LOCATION_CHANGED"));
    assert.ok(adjTypes.includes("TRAVEL_SURCHARGE"));
    assert.ok(adjTypes.includes("RESCHEDULE_SURCHARGE"));

    const addedItem = booking.post_confirm_adjustments.find((a) => a.type === "SERVICE_ADDED");
    assert.equal(addedItem.amount_delta, 1500000);
    const travelItem = booking.post_confirm_adjustments.find((a) => a.type === "TRAVEL_SURCHARGE");
    assert.equal(travelItem.amount_delta, 800000);
    const reschedItem = booking.post_confirm_adjustments.find((a) => a.type === "RESCHEDULE_SURCHARGE");
    assert.equal(reschedItem.amount_delta, 0);
    assert.match(reschedItem.detail, /Miễn phí \(0đ\)/);

    // Kiểm tra dữ liệu xuất hợp đồng PDF (buildContractData) khớp 100%
    const contractData = contractTemplateService.buildContractData({
      ...booking,
      original_service_ids: [mainSvc],
      extra_service_ids: [flycamSvc],
      paid_amount: 1500000,
    });
    assert.equal(contractData.total_amount, 7300000);
    assert.equal(contractData.deposit_amount, 1500000);
    assert.equal(contractData.remaining_amount, 5800000);
    assert.equal(contractData.reschedule_surcharge, 0);
    assert.match(contractData.services_text, /Gói thêm Flycam/);
    assert.match(contractData.services_text, /Phụ thu di chuyển/);
    assert.doesNotMatch(contractData.services_text, /Phụ thu dời lịch/);
  } finally {
    restore();
  }
});

test("TC-R8 (Phụ thu dời lịch do khách yêu cầu + Thêm/Bớt gói + Email Bảng kê chi tiết + Dòng riêng trên PDF)", async () => {
  sentEmails = [];
  const mainSvc = { _id: oid(), name: "Gói Cưới Studio", base_price: 5000000 };
  const eveningSvc = { _id: oid(), name: "Gói lẻ lễ tối", base_price: 1000000 };
  const flycamSvc = { _id: oid(), name: "Gói thêm Flycam", base_price: 1500000 };

  const booking = createConfirmedBooking({
    service_id: mainSvc,
    original_service_ids: [mainSvc],
    extra_service_ids: [eveningSvc],
    total_amount: 6000000,
    deposit_amount: 1800000,
  });

  const payments = [{ _id: oid(), status: "SUCCESS", amount: 1800000, payment_method: "TRANSFER" }];
  const allServices = [mainSvc, eveningSvc, flycamSvc];

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery(payments)],
    [Service, "find", (q) => {
      const ids = (q?._id?.$in || []).map(String);
      return makeQuery(allServices.filter((s) => ids.includes(String(s._id))));
    }],
  ]);

  try {
    // Khách yêu cầu dời lịch (+500k), bỏ gói lễ tối (-1tr), thêm gói Flycam (+1.5tr) => Tổng 7tr, Còn lại 5.2tr
    const resUpdate = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: booking._id },
        body: {
          service_ids: [mainSvc._id],
          extra_service_ids: [flycamSvc._id],
          shoot_date: "2027-09-26",
          shooting_type: "STUDIO",
          shooting_session: "MORNING",
          location: "Cao Hiển Studio",
          reschedule_reason_type: "CUSTOMER_REQUEST",
          reschedule_reason_note: "Khách đổi ngày đãi tiệc sang cuối tuần sau",
          reschedule_surcharge_amount: 500000,
          skip_contract_sync: true,
        },
      },
      resUpdate,
    );

    assert.equal(resUpdate.statusCode, 200);
    assert.equal(booking.reschedule_reason_type, "CUSTOMER_REQUEST");
    assert.equal(booking.reschedule_surcharge_amount, 500000);
    assert.equal(booking.total_amount, 7000000);
    assert.equal(resUpdate.body.booking.paid_amount, 1800000);
    assert.equal(resUpdate.body.booking.remaining_amount, 5200000);

    const adjs = resUpdate.body.latest_adjustments || [];
    assert.ok(adjs.some((a) => a.type === "SERVICE_ADDED" && a.amount_delta === 1500000));
    assert.ok(adjs.some((a) => a.type === "SERVICE_REMOVED" && a.amount_delta === -1000000));
    assert.ok(adjs.some((a) => a.type === "RESCHEDULE_SURCHARGE" && a.amount_delta === 500000));

    // Gửi email hợp đồng cập nhật kèm bảng kê phát sinh
    const resSend = createMockRes();
    await bookingController.sendContract(
      {
        params: { id: booking._id },
        body: {
          contract_file_url: booking.contract_file_url,
          adjustments: adjs,
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resSend,
    );

    assert.equal(resSend.statusCode, 200);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].html, /Bảng Kê Phát Sinh &amp; Thay Đổi Chi Tiết|Bảng Kê Phát Sinh & Thay Đổi Chi Tiết/);
    assert.match(sentEmails[0].html, /Gói thêm Flycam/);
    assert.match(sentEmails[0].html, /Gói lẻ lễ tối/);
    assert.match(sentEmails[0].html, /Phụ thu dời lịch/);
    assert.match(sentEmails[0].html, /5\.200\.000/);

    // Kiểm tra dòng riêng "Phụ thu dời lịch" trên PDF
    const contractData = contractTemplateService.buildContractData({
      ...booking,
      original_service_ids: [mainSvc],
      extra_service_ids: [flycamSvc],
      paid_amount: 1800000,
    });
    assert.equal(contractData.reschedule_surcharge, 500000);
    assert.equal(contractData.total_amount, 7000000);
    assert.equal(contractData.deposit_amount, 1800000);
    assert.equal(contractData.remaining_amount, 5200000);
    assert.match(contractData.services_text, /Phụ thu dời lịch: 500\.000đ/);
  } finally {
    restore();
  }
});

test("TC-R9 (Chặn tổng mới < đã thanh toán & Khách đã trả 100% sau đó phát sinh phụ thu dời lịch)", async () => {
  sentEmails = [];
  const booking = createConfirmedBooking({
    total_amount: 5000000,
    deposit_amount: 1500000,
  });

  // Case A: Khách đã thanh toán 3.000.000đ -> Admin giảm tổng xuống 2.500.000đ -> Chặn 400 TOTAL_LESS_THAN_PAID
  let activePayments = [{ _id: oid(), status: "SUCCESS", amount: 3000000, payment_method: "TRANSFER" }];
  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "findOne", () => makeQuery(booking)],
    [Booking, "find", (q) => (q?.status === "PENDING" ? makeQuery([]) : makeQuery([booking]))],
    [User, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery(activePayments)],
    [WebsiteImage, "findOne", async () => ({ imageUrl: "https://res.cloudinary.com/demo/image/upload/qr.png" })],
  ]);

  try {
    const resTooLow = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: booking._id },
        body: { total_amount: 2500000, skip_contract_sync: true },
      },
      resTooLow,
    );
    assert.equal(resTooLow.statusCode, 400);
    assert.equal(resTooLow.body.code, "TOTAL_LESS_THAN_PAID");
    assert.equal(resTooLow.body.paid_amount, 3000000);
    assert.equal(booking.total_amount, 5000000, "Không được ghi đè tổng tiền khi bị chặn");

    // Case B: Khách đã thanh toán đủ 100% (5.000.000đ) trước đó, nay dời lịch do khách (+500k)
    activePayments = [{ _id: oid(), status: "SUCCESS", amount: 5000000, payment_method: "TRANSFER" }];
    const resResched = createMockRes();
    await bookingController.rescheduleBooking(
      {
        params: { id: booking._id },
        body: {
          shoot_date: "2027-09-28",
          shooting_session: "AFTERNOON",
          reschedule_reason_type: "CUSTOMER_REQUEST",
          reschedule_reason_note: "Khách xin dời ngày cá nhân",
          reschedule_surcharge_amount: 500000,
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resResched,
    );
    assert.equal(resResched.statusCode, 200);
    assert.equal(booking.total_amount, 5500000);
    assert.equal(booking.reschedule_surcharge_amount, 500000);

    // PDF phải lấy thực trả 5.000.000đ (không phải 1.500.000đ cọc ban đầu) -> Còn lại = 500.000đ
    const contractData = contractTemplateService.buildContractData({
      ...booking,
      paid_amount: 5000000,
    });
    assert.equal(contractData.total_amount, 5500000);
    assert.equal(contractData.deposit_amount, 5000000);
    assert.equal(contractData.remaining_amount, 500000);

    // Customer & Guest đều nhận đúng paid_amount=5tr, remaining_amount=500k và bảng kê phát sinh
    const resCustomer = createMockRes();
    await bookingController.getBookingDetail(
      { user: { id: String(booking.customer_id), role: "CUSTOMER" }, params: { id: booking._id } },
      resCustomer,
    );
    assert.equal(resCustomer.statusCode, 200);
    assert.equal(resCustomer.body.booking.paid_amount, 5000000);
    assert.equal(resCustomer.body.booking.remaining_amount, 500000);
    assert.equal(resCustomer.body.booking.reschedule_surcharge_amount, 500000);
    assert.ok(resCustomer.body.booking.post_confirm_adjustments.length >= 2);

    const resGuest = createMockRes();
    await bookingController.guestLookupBooking(
      { body: { booking_code: booking._id.slice(-8).toUpperCase(), contact: "linh@example.com" } },
      resGuest,
    );
    assert.equal(resGuest.statusCode, 200);
    assert.equal(resGuest.body.booking.paid_amount, 5000000);
    assert.equal(resGuest.body.booking.remaining_amount, 500000);
    assert.equal(resGuest.body.booking.reschedule_reason_type, "CUSTOMER_REQUEST");
    assert.ok(resGuest.body.booking.post_confirm_adjustments.length >= 2);

    // Trang xem hợp đồng công khai (ContractReview / getContractByToken) cũng phải đồng bộ 100% paid_amount, remaining_amount & post_confirm_adjustments
    const resContractReview = createMockRes();
    await bookingController.getContractByToken(
      {
        params: { bookingId: booking._id },
        query: { token: booking.contract_token },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resContractReview,
    );
    assert.equal(resContractReview.statusCode, 200);
    assert.equal(resContractReview.body.booking.total_amount, 5500000);
    assert.equal(resContractReview.body.booking.paid_amount, 5000000);
    assert.equal(resContractReview.body.booking.remaining_amount, 500000);
    assert.equal(resContractReview.body.booking.reschedule_surcharge_amount, 500000);
    assert.ok(resContractReview.body.booking.post_confirm_adjustments.length >= 2);
  } finally {
    restore();
  }
});

test("TC-R10 (rescheduleBooking với WEATHER_FORCE_MAJEURE): Khóa phụ thu 0đ, giữ nguyên tổng tiền và ghi bảng kê miễn phí", async () => {
  sentEmails = [];
  const booking = createConfirmedBooking({ total_amount: 5000000, deposit_amount: 1500000 });

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(booking)],
    [Booking, "find", () => makeQuery([])],
    [Payment, "find", () => makeQuery([{ _id: oid(), status: "SUCCESS", amount: 1500000 }])],
  ]);

  try {
    const res = createMockRes();
    await bookingController.rescheduleBooking(
      {
        params: { id: booking._id },
        body: {
          shoot_date: "2027-09-29",
          shooting_session: "MORNING",
          reschedule_reason_type: "WEATHER_FORCE_MAJEURE",
          reschedule_reason_note: "Áp thấp nhiệt đới mưa lớn",
          reschedule_surcharge_amount: 400000, // Phải bị bỏ qua về 0đ
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(booking.reschedule_reason_type, "WEATHER_FORCE_MAJEURE");
    assert.equal(booking.reschedule_surcharge_amount, 0);
    assert.equal(booking.total_amount, 5000000);
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].html, /Miễn phí \(0/);
    assert.match(sentEmails[0].html, /Áp thấp nhiệt đới mưa lớn/);
  } finally {
    restore();
  }
});
