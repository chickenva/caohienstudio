const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");

const Booking = require("../models/Booking");
const Service = require("../models/Service");
const User = require("../models/User");
const Payment = require("../models/Payment");
const OTP = require("../models/OTP");
const Holiday = require("../models/Holiday");
const WebsiteImage = require("../models/WebsiteImage");
const SiteLock = require("../models/SiteLock");
const ContractTemplate = require("../models/ContractTemplate");

const contractTemplateService = require("../services/contractTemplateService");
const mailService = require("../services/mailService");
const authController = require("../controllers/authController");

const origGeneratePdf = contractTemplateService.generateBookingContractPdf;
const origUploadPdf = contractTemplateService.uploadBookingContractPdf;

let generatePdfCalls = [];
let uploadPdfCalls = [];

contractTemplateService.generateBookingContractPdf = async (booking, overrides = {}) => {
  generatePdfCalls.push({ booking, overrides });
  return { buffer: Buffer.from("%PDF-1.4 e2e-mock") };
};
contractTemplateService.uploadBookingContractPdf = async (buffer, bookingCode) => {
  uploadPdfCalls.push({ buffer, bookingCode });
  return {
    secure_url: `https://res.cloudinary.com/demo/raw/upload/contract_${bookingCode}_${uploadPdfCalls.length}.dat`,
  };
};

const controllerPath = require.resolve("../controllers/bookingController");
delete require.cache[controllerPath];
const bookingController = require("../controllers/bookingController");

test.after(() => {
  contractTemplateService.generateBookingContractPdf = origGeneratePdf;
  contractTemplateService.uploadBookingContractPdf = origUploadPdf;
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
    populate() {
      return chain;
    },
    select() {
      return chain;
    },
    sort() {
      return chain;
    },
    distinct() {
      return Promise.resolve(Array.isArray(value) ? value : []);
    },
    lean() {
      return Promise.resolve(value);
    },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    },
  };
  return chain;
};

const oid = () => new mongoose.Types.ObjectId().toString();

test("TC1: Khách đã đăng nhập gửi yêu cầu đặt lịch STUDIO lưu chuẩn ghi chú (trim), giá, cọc và gửi mail báo Admin", async () => {
  const customerId = oid();
  const mainSvcId = oid();
  const addonSvcId = oid();
  const savedBookingId = oid();

  let savedDoc = null;
  let adminEmailArgs = null;

  const restore = stubMethods([
    [User, "findById", () => makeQuery({
      _id: customerId,
      full_name: "Nguyễn Minh Khang",
      email: "khang@example.com",
      phone: "0909111222",
      role: "CUSTOMER",
      is_active: true,
    })],
    [Booking, "findOne", async () => null],
    [Service, "find", async (query) => {
      const ids = query._id.$in;
      return ids.map((id) => ({
        _id: id,
        name: id === mainSvcId ? "Gói Cưới Studio" : "Gói In Album 30x30",
        base_price: id === mainSvcId ? 4000000 : 1200000,
        is_active: true,
      }));
    }],
    [Holiday, "find", () => makeQuery([])],
    [Booking.prototype, "save", async function saveMock() {
      this._id = savedBookingId;
      savedDoc = this.toObject();
      return this;
    }],
    [Booking, "findById", () => makeQuery({
      ...savedDoc,
      _id: savedBookingId,
      service_id: { _id: mainSvcId, name: "Gói Cưới Studio", base_price: 4000000 },
      original_service_ids: [{ _id: mainSvcId, name: "Gói Cưới Studio", base_price: 4000000 }],
      extra_service_ids: [{ _id: addonSvcId, name: "Gói In Album 30x30", base_price: 1200000 }],
    })],
    [mailService, "sendBookingSuccessEmail", async () => ({ sent: true })],
    [mailService, "sendBookingSuccessToAdminEmail", async (booking, customer) => {
      adminEmailArgs = { booking, customer };
    }],
  ]);

  try {
    const res = createMockRes();
    await bookingController.createBookingRequest(
      {
        user: { id: customerId, role: "CUSTOMER" },
        body: {
          service_id: mainSvcId,
          original_service_ids: [mainSvcId],
          extra_service_ids: [addonSvcId],
          shoot_date: "2027-02-15",
          shooting_type: "STUDIO",
          note: "  Muốn chụp thêm 2 bộ áo dài cùng ba mẹ  ",
        },
      },
      res,
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.status, "REQUESTED");
    assert.match(res.body.booking_code, /^CHS\d{6}\d{3,}$/);
    assert.equal(res.body.booking_code, savedDoc.booking_code);
    assert.equal(savedDoc.note, "Muốn chụp thêm 2 bộ áo dài cùng ba mẹ");
    assert.equal(savedDoc.location, "Cao Hiển Studio");
    assert.equal(savedDoc.travel_surcharge_amount, 0);
    assert.equal(savedDoc.total_amount, 5200000);
    assert.equal(savedDoc.deposit_amount, 1560000);
    assert.equal(savedDoc.deposit_percent, 30);
    assert.ok(adminEmailArgs);
    assert.equal(adminEmailArgs.booking.note, "Muốn chụp thêm 2 bộ áo dài cùng ba mẹ");
    assert.equal(adminEmailArgs.customer.email, "khang@example.com");
  } finally {
    restore();
  }
});

test("TC2: Khách vãng lai đặt lịch với OTP đúng tự liên kết về tài khoản CUSTOMER có sẵn cùng email", async () => {
  const existingCustomerId = oid();
  const mainSvcId = oid();
  const savedBookingId = oid();
  let savedDoc = null;
  let deletedOtpEmail = null;

  const restore = stubMethods([
    [OTP, "findOne", async (query) => (query.email === "lan@example.com" && query.otp === "4567" ? { _id: "otp1" } : null)],
    [User, "findOne", () => makeQuery({ _id: existingCustomerId })],
    [Booking, "findOne", async () => null],
    [Service, "find", async () => [{ _id: mainSvcId, name: "Gói Chân Dung", base_price: 2000000, is_active: true }]],
    [Holiday, "find", () => makeQuery([])],
    [Booking.prototype, "save", async function saveMock() {
      this._id = savedBookingId;
      savedDoc = this.toObject();
      return this;
    }],
    [OTP, "deleteMany", async (q) => {
      deletedOtpEmail = q.email;
      return { deletedCount: 1 };
    }],
    [Booking, "findById", () => makeQuery(savedDoc)],
    [mailService, "sendBookingSuccessEmail", async () => ({ sent: true })],
    [mailService, "sendBookingSuccessToAdminEmail", async () => ({ sent: true })],
  ]);

  try {
    // Thiếu OTP bị từ chối
    const resNoOtp = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-02-20",
          shooting_type: "STUDIO",
          customer_name: "Trần Lan",
          customer_phone: "0912345678",
          customer_email: "lan@example.com",
        },
      },
      resNoOtp,
    );
    assert.equal(resNoOtp.statusCode, 400);

    // Có OTP hợp lệ -> tự động liên kết customer_id với tài khoản CUSTOMER trùng email
    const resOk = createMockRes();
    await bookingController.createBookingRequest(
      {
        body: {
          service_id: mainSvcId,
          shoot_date: "2027-02-20",
          shooting_type: "STUDIO",
          customer_name: "Trần Lan",
          customer_phone: "0912345678",
          customer_email: "  LAN@Example.com ",
          guest_otp: "4567",
          note: "Khách đặt nhanh không cần đăng nhập",
        },
      },
      resOk,
    );

    assert.equal(resOk.statusCode, 201);
    assert.equal(String(savedDoc.customer_id), existingCustomerId);
    assert.equal(savedDoc.customer_email, "lan@example.com");
    assert.equal(savedDoc.note, "Khách đặt nhanh không cần đăng nhập");
    assert.equal(deletedOtpEmail, "lan@example.com");
  } finally {
    restore();
  }
});

test("TC3: Đăng nhập tài khoản CUSTOMER tự động liên kết các đơn vãng lai cũ cùng email", async () => {
  const userId = oid();
  const passwordHash = await bcrypt.hash("Customer@123", 4);
  let linkedQuery = null;
  let linkedUpdate = null;
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "test-jwt-secret-key";

  const restore = stubMethods([
    [SiteLock, "findOne", async () => ({ isLocked: false })],
    [User, "findOne", async () => ({
      _id: userId,
      full_name: "Lê Thu Hà",
      email: "ha@example.com",
      phone: "0909888777",
      role: "CUSTOMER",
      is_active: true,
      password_hash: passwordHash,
    })],
    [Booking, "updateMany", async (filter, update) => {
      linkedQuery = filter;
      linkedUpdate = update;
      return { modifiedCount: 1 };
    }],
  ]);

  try {
    const res = createMockRes();
    await authController.login(
      { body: { email: "ha@example.com", password: "Customer@123" } },
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.token);
    assert.deepEqual(linkedQuery, { customer_id: null, customer_email: "ha@example.com" });
    assert.deepEqual(linkedUpdate, { $set: { customer_id: userId } });
  } finally {
    restore();
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
});

test("TC4: Phân quyền Role chặt chẽ — chặn Admin & Super Admin gọi endpoint khách hàng (403) và chặn khách xem chéo đơn (404)", async () => {
  const customerA = oid();
  const bookingOfB = oid();

  const restore = stubMethods([
    [Booking, "find", () => makeQuery([])],
    [Booking, "findOne", () => makeQuery(null)],
  ]);

  try {
    // Super Admin (không có ObjectId hợp lệ) gọi getMyBookings / getBookingDetail / checkPaymentStatus / cancelMyBooking
    for (const fnName of ["getMyBookings", "getBookingDetail", "checkPaymentStatus", "cancelMyBooking"]) {
      const resSuper = createMockRes();
      await bookingController[fnName](
        { user: { isSuperAdmin: true, role: "ADMIN" }, params: { id: bookingOfB } },
        resSuper,
      );
      assert.equal(resSuper.statusCode, 403, `${fnName} phải trả 403 cho Super Admin`);
      assert.equal(resSuper.body.code, "ADMIN_NOT_ALLOWED");

      const resAdmin = createMockRes();
      await bookingController[fnName](
        { user: { id: oid(), role: "ADMIN" }, params: { id: bookingOfB } },
        resAdmin,
      );
      assert.equal(resAdmin.statusCode, 403, `${fnName} phải trả 403 cho Admin`);
    }

    // Customer A cố xem chi tiết đơn của Customer B -> 404
    const resCrossView = createMockRes();
    await bookingController.getBookingDetail(
      { user: { id: customerA, role: "CUSTOMER" }, params: { id: bookingOfB } },
      resCrossView,
    );
    assert.equal(resCrossView.statusCode, 404);
  } finally {
    restore();
  }
});

test("TC5: Admin chỉnh sửa toàn bộ các trường đơn hàng — đồng bộ ghi chú, tỷ lệ cọc thực tế và tự sinh lại PDF khi đã có hợp đồng", async () => {
  generatePdfCalls = [];
  uploadPdfCalls = [];

  const bookingId = oid();
  const mainSvcId = oid();
  const addonSvcId = oid();
  const mockBooking = {
    _id: bookingId,
    status: "WAITING_PAYMENT",
    service_id: mainSvcId,
    original_service_ids: [mainSvcId],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    start_time: new Date("2027-03-10T01:00:00.000Z"),
    end_time: new Date("2027-03-10T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 5000000,
    deposit_percent: 30,
    deposit_amount: 1500000,
    note: "Ghi chú cũ",
    contract_note: "",
    contract_token: "tok-existing-123",
    contract_file_url: "https://res.cloudinary.com/demo/raw/upload/old.dat",
    async save() {
      return this;
    },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Service, "find", async (query) => {
      const ids = query._id.$in;
      return ids.map((id) => ({
        _id: id,
        name: id === mainSvcId ? "Gói Cưới Phóng Sự" : "Gói Thêm Flycam",
        base_price: id === mainSvcId ? 7000000 : 1500000,
      }));
    }],
    [ContractTemplate, "find", () => makeQuery([])],
  ]);

  try {
    // Email sai định dạng bị chặn 400
    const resBadEmail = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: bookingId },
        body: { customer_email: "khong-phai-email" },
      },
      resBadEmail,
    );
    assert.equal(resBadEmail.statusCode, 400);

    // Chỉnh sửa đầy đủ trường (OUTDOOR + cự ly + giờ tùy chỉnh + cọc 40% + ghi chú đơn + điều khoản HĐ + email rỗng)
    const resOk = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: bookingId },
        body: {
          customer_full_name: "  Phạm Quốc Bảo  ",
          customer_phone: " 0987654321 ",
          customer_email: "",
          service_ids: [mainSvcId],
          extra_service_ids: [addonSvcId],
          shoot_date: "2027-03-15",
          shooting_type: "OUTDOOR",
          shooting_session: "AFTERNOON",
          custom_start_time: "13:00",
          custom_end_time: "19:30",
          schedule_note: "  Cộng 2.5h đi lại Cần Thơ  ",
          use_custom_time_on_contract: false,
          location: "Bến Ninh Kiều, Cần Thơ",
          travel_distance_km: 120,
          travel_surcharge_amount: 800000,
          travel_surcharge_status: "ESTIMATED",
          total_amount: 10000000,
          deposit_amount: 4000000,
          note: "  Khách muốn chụp lúc hoàng hôn  ",
          contract_note: "  Tặng 1 ảnh ép gỗ 60x90  ",
          skip_contract_sync: false,
        },
      },
      resOk,
    );

    assert.equal(resOk.statusCode, 200);
    assert.equal(mockBooking.customer_full_name, "Phạm Quốc Bảo");
    assert.equal(mockBooking.customer_phone, "0987654321");
    assert.equal(mockBooking.customer_email, "");
    assert.equal(mockBooking.shooting_type, "OUTDOOR");
    assert.equal(mockBooking.shooting_session, "AFTERNOON");
    assert.equal(mockBooking.is_custom_schedule_time, true);
    assert.equal(mockBooking.use_custom_time_on_contract, false);
    assert.equal(mockBooking.schedule_note, "Cộng 2.5h đi lại Cần Thơ");
    assert.equal(mockBooking.travel_distance_km, 120);
    assert.equal(mockBooking.travel_surcharge_amount, 800000);
    assert.equal(mockBooking.total_amount, 10000000);
    assert.equal(mockBooking.deposit_amount, 4000000);
    assert.equal(mockBooking.deposit_percent, 40);
    assert.equal(mockBooking.note, "Khách muốn chụp lúc hoàng hôn");
    assert.equal(mockBooking.contract_note, "Tặng 1 ảnh ép gỗ 60x90");

    // Khi skip_contract_sync = false và đơn đã có hợp đồng -> tự đồng bộ PDF lên Cloudinary
    assert.equal(generatePdfCalls.length, 1);
    assert.equal(uploadPdfCalls.length, 1);
    assert.match(mockBooking.contract_file_url, /res\.cloudinary\.com\/demo\/raw\/upload\/contract_/);
  } finally {
    restore();
  }
});

test("TC6: Xem trước hợp đồng PDF là thao tác chỉ đọc (không tự ghi đè Cloudinary) và chặn đơn đã hủy", async () => {
  generatePdfCalls = [];
  uploadPdfCalls = [];

  const bookingId = oid();
  const activeBooking = {
    _id: bookingId,
    status: "WAITING_PAYMENT",
    contract_token: "tok-123",
    contract_file_url: "https://res.cloudinary.com/demo/raw/upload/keep-me.dat",
  };
  const canceledBooking = { _id: bookingId, status: "CANCELED" };

  let currentDoc = activeBooking;
  let updateOneCalled = false;

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(currentDoc)],
    [Booking, "updateOne", async () => {
      updateOneCalled = true;
    }],
  ]);

  try {
    const resPreview = createMockRes();
    await bookingController.previewContractPdfFromTemplate(
      {
        params: { id: bookingId },
        body: { contract_note: "Điều khoản xem trước" },
      },
      resPreview,
    );
    assert.equal(resPreview.statusCode, 200);
    assert.equal(resPreview.headers["content-type"], "application/pdf");
    assert.equal(Buffer.isBuffer(resPreview.body), true);
    assert.equal(generatePdfCalls.length, 1);
    assert.equal(generatePdfCalls[0].overrides.contract_note, "Điều khoản xem trước");
    assert.equal(uploadPdfCalls.length, 0, "Xem trước PDF không được âm thầm upload Cloudinary");
    assert.equal(updateOneCalled, false, "Xem trước PDF không được ghi DB");

    // Đơn đã hủy bị chặn 400
    currentDoc = canceledBooking;
    const resCanceled = createMockRes();
    await bookingController.previewContractPdfFromTemplate(
      { params: { id: bookingId }, body: {} },
      resCanceled,
    );
    assert.equal(resCanceled.statusCode, 400);
  } finally {
    restore();
  }
});

test("TC7: buildContractData & formatShootingSessionForContract ẩn email nội bộ, ẩn giờ di chuyển nội bộ và hỗ trợ cọc 0đ", () => {
  const { buildContractData, formatShootingSessionForContract } = contractTemplateService;
  const bookingBase = {
    _id: oid(),
    customer_full_name: "Nguyễn Thị Hoa",
    customer_phone: "0901234567",
    customer_email: "guest_0901234567@caohienstudio.local",
    service_id: { _id: "s1", name: "Gói Phóng Sự Cưới", base_price: 6000000 },
    original_service_ids: [{ _id: "s1", name: "Gói Phóng Sự Cưới", base_price: 6000000 }],
    extra_service_ids: [{ _id: "a1", name: "Gói Thêm Flycam", base_price: 1500000 }],
    shooting_type: "OUTDOOR",
    shooting_session: "AFTERNOON",
    // 13:00 - 20:00 giờ VN (đã cộng +3h đi lại trên Thời khóa biểu)
    start_time: new Date("2027-04-10T06:00:00.000Z"),
    end_time: new Date("2027-04-10T13:00:00.000Z"),
    use_custom_time_on_contract: false,
    location: "Cần Thơ",
    travel_surcharge_amount: 800000,
    travel_surcharge_status: "ESTIMATED",
    total_amount: 8300000,
    deposit_amount: 0,
    deposit_percent: 0,
    contract_note: "Giao ảnh gốc trong 3 ngày",
  };

  // Tắt use_custom_time_on_contract -> KHÔNG lộ giờ đi lại 13:00 - 20:00
  const dataDefaultTime = buildContractData(bookingBase);
  assert.equal(dataDefaultTime.customer_email, "");
  assert.equal(dataDefaultTime.shooting_session, "Buổi chiều (13:00 - 17:00)");
  assert.equal(dataDefaultTime.deposit_amount, 0);
  assert.equal(dataDefaultTime.remaining_amount, 8300000);
  assert.equal(dataDefaultTime.contract_note, "Giao ảnh gốc trong 3 ngày");

  // Bật use_custom_time_on_contract -> in giờ tùy chỉnh
  const customTimeLabel = formatShootingSessionForContract(
    { ...bookingBase, use_custom_time_on_contract: true },
    "AFTERNOON",
  );
  assert.equal(customTimeLabel, "Buổi chiều (13:00 - 20:00)");

  // Override xóa trắng contract_note
  const clearedNoteData = buildContractData(bookingBase, { contract_note: "" });
  assert.equal(clearedNoteData.contract_note, "");

  // Chặn nếu đơn đang QUOTE_REQUIRED
  assert.throws(
    () => buildContractData({ ...bookingBase, travel_surcharge_status: "QUOTE_REQUIRED" }),
    /báo phí di chuyển riêng/,
  );
});

test("TC8: Tạo PDF hợp đồng -> Gửi hợp đồng + QR -> Xem lại getContractInfo (đồng bộ tên sửa & nhiều gói chính)", async () => {
  generatePdfCalls = [];
  uploadPdfCalls = [];

  const bookingId = oid();
  const mockBooking = {
    _id: bookingId,
    status: "REQUESTED",
    customer_id: { _id: oid(), full_name: "Tên Tài Khoản Cũ", email: "old@example.com", phone: "0900000000" },
    customer_full_name: "Tên Khách Đã Sửa Trên Đơn",
    customer_phone: "0911222333",
    customer_email: "new@example.com",
    service_id: { _id: "s1", name: "Gói Truyền Thống", base_price: 5000000 },
    original_service_ids: [
      { _id: "s1", name: "Gói Truyền Thống", base_price: 5000000 },
      { _id: "s2", name: "Gói Quay Phóng Sự", base_price: 6000000 },
    ],
    extra_service_ids: [],
    shooting_type: "STUDIO",
    shooting_session: null,
    contract_file_url: null,
    contract_token: null,
    updatedAt: new Date(),
    async save() {
      return this;
    },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Payment, "find", () => makeQuery([])],
    [mailService, "sendContractEmail", async () => ({ sent: true, recipient: "new@example.com" })],
    [mailService, "sendBookingUpdatedContractEmail", async () => ({ sent: true, recipient: "new@example.com" })],
  ]);

  try {
    // Bước 1: Generate PDF
    const resGen = createMockRes();
    await bookingController.generateContractPdfFromTemplate(
      { params: { id: bookingId }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resGen,
    );
    assert.equal(resGen.statusCode, 200);
    assert.ok(mockBooking.contract_file_url);
    assert.equal(mockBooking.status, "REQUESTED");

    // Bước 2: Chặn sendContract nếu chưa chốt shooting_session
    const resNoSession = createMockRes();
    await bookingController.sendContract(
      { params: { id: bookingId }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resNoSession,
    );
    assert.equal(resNoSession.statusCode, 400);

    // Bước 3: Đã chốt buổi -> sendContract chuyển sang WAITING_PAYMENT + sinh token + link + QR
    mockBooking.shooting_session = "MORNING";
    const resSend = createMockRes();
    await bookingController.sendContract(
      { params: { id: bookingId }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resSend,
    );
    assert.equal(resSend.statusCode, 200);
    assert.equal(mockBooking.status, "WAITING_PAYMENT");
    assert.ok(mockBooking.contract_token);
    assert.match(resSend.body.contract_link, new RegExp(`/contract-review/${bookingId}\\?token=`));
    assert.match(resSend.body.qr_code, /^data:image\/png;base64,/);

    // Bước 4: Xem lại getContractInfo ưu tiên customer_full_name đã sửa & ghép đủ tên các gói chính
    const resInfo = createMockRes();
    await bookingController.getContractInfo(
      { params: { id: bookingId }, protocol: "http", get: () => "localhost:5000" },
      resInfo,
    );
    assert.equal(resInfo.statusCode, 200);
    assert.equal(resInfo.body.customer_name, "Tên Khách Đã Sửa Trên Đơn");
    assert.equal(resInfo.body.service_name, "Gói Truyền Thống, Gói Quay Phóng Sự");

    // Bước 5: Nếu đơn đã CONFIRMED và gửi cập nhật lại hợp đồng -> vẫn giữ nguyên CONFIRMED
    mockBooking.status = "CONFIRMED";
    const resResend = createMockRes();
    await bookingController.sendContract(
      { params: { id: bookingId }, body: {}, protocol: "http", get: () => "localhost:5000" },
      resResend,
    );
    assert.equal(resResend.statusCode, 200);
    assert.equal(mockBooking.status, "CONFIRMED");
  } finally {
    restore();
  }
});

test("TC9: Khách xem đơn (getBookingDetail) & xem hợp đồng công khai (getContractByToken) trả đủ thông tin và ẩn contract_token nhạy cảm", async () => {
  const customerId = oid();
  const bookingId = oid();
  const secretToken = "super-secret-contract-token";

  const mockDoc = {
    _id: bookingId,
    customer_id: customerId,
    customer_full_name: "Võ Hoàng Nam",
    customer_phone: "0933444555",
    customer_email: "nam@example.com",
    status: "WAITING_PAYMENT",
    shooting_type: "OUTDOOR",
    shooting_session: "MORNING",
    start_time: new Date("2027-05-01T01:00:00.000Z"),
    end_time: new Date("2027-05-01T05:00:00.000Z"),
    location: "TP. Mỹ Tho, Tiền Giang",
    travel_distance_km: 18,
    travel_surcharge_amount: 0,
    total_amount: 6000000,
    deposit_percent: 30,
    deposit_amount: 1800000,
    note: "Ghi chú từ khách",
    contract_note: "Điều khoản tặng 2 ảnh để bàn",
    contract_token: secretToken,
    updatedAt: new Date(),
    toObject() {
      return { ...this };
    },
  };

  const restore = stubMethods([
    [Booking, "find", () => makeQuery([])],
    [Booking, "findOne", (query) => {
      if (query.contract_token && query.contract_token !== secretToken) return makeQuery(null);
      return makeQuery(mockDoc);
    }],
    [Payment, "find", () => makeQuery([])],
    [WebsiteImage, "findOne", async () => ({ imageUrl: "https://res.cloudinary.com/demo/image/upload/qr.png" })],
  ]);

  try {
    // Khách đăng nhập xem chi tiết đơn
    const resDetail = createMockRes();
    await bookingController.getBookingDetail(
      { user: { id: customerId, role: "CUSTOMER" }, params: { id: bookingId } },
      resDetail,
    );
    assert.equal(resDetail.statusCode, 200);
    assert.equal(resDetail.body.booking.note, "Ghi chú từ khách");
    assert.equal(resDetail.body.booking.contract_note, "Điều khoản tặng 2 ảnh để bàn");
    assert.equal(resDetail.body.booking.remaining_amount, 6000000);
    assert.equal(resDetail.body.booking.booking_code, bookingId.slice(-8).toUpperCase());

    // Khách mở link hợp đồng với token đúng -> nhận dữ liệu, không bị lộ contract_token trong body
    const resContract = createMockRes();
    await bookingController.getContractByToken(
      {
        params: { bookingId },
        query: { token: secretToken },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resContract,
    );
    assert.equal(resContract.statusCode, 200);
    assert.equal(resContract.body.booking.contract_token, undefined);
    assert.equal(resContract.body.payment_qr_url, "https://res.cloudinary.com/demo/image/upload/qr.png");
    assert.match(resContract.body.pdf_url, new RegExp(`/api/bookings/contract/${bookingId}/pdf\\?token=`));

    // Token sai -> 404
    const resBadToken = createMockRes();
    await bookingController.getContractByToken(
      { params: { bookingId }, query: { token: "wrong-token" } },
      resBadToken,
    );
    assert.equal(resBadToken.statusCode, 404);
  } finally {
    restore();
  }
});

test("TC10: Vòng đời hoàn chỉnh — Xác nhận cọc (CONFIRMED) -> Chặn khách hủy -> Hoàn tất & tự tất toán phần còn lại (COMPLETED)", async () => {
  const customerId = oid();
  const bookingId = oid();
  const createdPayments = [];

  const mockBooking = {
    _id: bookingId,
    customer_id: customerId,
    customer_full_name: "Đặng Minh Thư",
    customer_email: "thu@example.com",
    customer_phone: "0944555666",
    status: "WAITING_PAYMENT",
    shooting_type: "STUDIO",
    shooting_session: "MORNING",
    start_time: new Date("2027-06-01T01:00:00.000Z"),
    end_time: new Date("2027-06-01T05:00:00.000Z"),
    location: "Cao Hiển Studio",
    total_amount: 5000000,
    deposit_percent: 30,
    deposit_amount: 1500000,
    contract_token: "tok-lifecycle",
    updatedAt: new Date(),
    async save() {
      return this;
    },
    toObject() {
      return { ...this };
    },
  };

  const restore = stubMethods([
    [Booking, "findById", () => makeQuery(mockBooking)],
    [Booking, "findOne", () => makeQuery(mockBooking)],
    [Payment, "create", async (payload) => {
      const rec = { _id: oid(), ...payload };
      createdPayments.push(rec);
      return rec;
    }],
    [Payment, "find", () => makeQuery(createdPayments)],
    [Payment, "updateMany", async () => ({ modifiedCount: 0 })],
    [mailService, "sendDepositConfirmedEmail", async () => {}],
    [mailService, "sendStatusChangeEmail", async () => {}],
  ]);

  try {
    // 1. Admin xác nhận đã nhận cọc 1.500.000đ qua chuyển khoản
    const resDeposit = createMockRes();
    await bookingController.adminConfirmDeposit(
      {
        params: { id: bookingId },
        body: {
          payment_method: "TRANSFER",
          amount: 1500000,
          payment_note: "Khách chuyển khoản VCB",
          bill_image_url: "https://res.cloudinary.com/demo/image/upload/bill.jpg",
        },
        protocol: "http",
        get: () => "localhost:5000",
      },
      resDeposit,
    );
    assert.equal(resDeposit.statusCode, 200);
    assert.equal(mockBooking.status, "CONFIRMED");
    assert.equal(mockBooking.deposit_bill_url, "https://res.cloudinary.com/demo/image/upload/bill.jpg");
    assert.equal(createdPayments.length, 1);
    assert.equal(createdPayments[0].amount, 1500000);
    assert.equal(createdPayments[0].payment_type, "DEPOSIT");

    // 2. Đơn đã CONFIRMED -> khách tự hủy phải bị chặn (400)
    const resCustomerCancel = createMockRes();
    await bookingController.cancelMyBooking(
      { user: { id: customerId, role: "CUSTOMER" }, params: { id: bookingId } },
      resCustomerCancel,
    );
    assert.equal(resCustomerCancel.statusCode, 400);

    // 3. Admin bấm Hoàn tất & Tất toán -> tự tạo Payment phần còn lại 3.500.000đ
    const resComplete = createMockRes();
    await bookingController.updateBookingStatus(
      {
        params: { id: bookingId },
        body: {
          status: "COMPLETED",
          payment_method: "CASH",
          payment_note: "Khách thanh toán nốt khi nhận ảnh",
        },
      },
      resComplete,
    );
    assert.equal(resComplete.statusCode, 200);
    assert.equal(mockBooking.status, "COMPLETED");
    assert.equal(createdPayments.length, 2);
    assert.equal(createdPayments[1].amount, 3500000);
    assert.equal(createdPayments[1].payment_method, "CASH");
    assert.equal(createdPayments[1].payment_type, "FULL");
    assert.equal(resComplete.body.paid_amount, 5000000);
    assert.equal(resComplete.body.remaining_amount, 0);
    assert.equal(resComplete.body.payment_status_text, "Đã tất toán");
  } finally {
    restore();
  }
});
