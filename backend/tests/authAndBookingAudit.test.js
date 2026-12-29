const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");

const User = require("../models/User");
const OTP = require("../models/OTP");
const Booking = require("../models/Booking");
const Holiday = require("../models/Holiday");
const Service = require("../models/Service");

const authController = require("../controllers/authController");
const bookingController = require("../controllers/bookingController");
const {
  formatBookingCode,
  formatBookingCodeWithHash,
  formatTransferContent,
  getVnDateStamp,
  buildLogicalBookingCode,
  generateNextBookingCode,
  normalizeBookingCodeInput,
  isValidBookingCodeInput,
  resetInMemoryBookingCounters,
} = require("../utils/bookingCode");
const { resolveFrontendUrl, isOnRenderUrl, PUBLIC_FRONTEND_URL } = require("../utils/frontendUrl");
const Counter = require("../models/Counter");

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

test("authController.register: từ chối khi thiếu OTP hoặc OTP không hợp lệ", async () => {
  const restore = stubMethods([
    [OTP, "findOne", async () => null],
  ]);

  try {
    const resNoOtp = createMockRes();
    await authController.register(
      {
        body: {
          fullName: "Nguyễn Văn An",
          phone: "0909123456",
          email: "an@example.com",
          password: "Password@123",
        },
      },
      resNoOtp,
    );
    assert.equal(resNoOtp.statusCode, 400);

    const resWrongOtp = createMockRes();
    await authController.register(
      {
        body: {
          fullName: "Nguyễn Văn An",
          phone: "0909123456",
          email: "an@example.com",
          password: "Password@123",
          otp: "9999",
        },
      },
      resWrongOtp,
    );
    assert.equal(resWrongOtp.statusCode, 400);
  } finally {
    restore();
  }
});

test("authController.register: chuẩn hóa email, xác thực OTP và liên kết đơn vãng lai cũ", async () => {
  let createdEmail = null;
  let linkedFilter = null;
  let linkedUpdate = null;
  let deletedOtpEmail = null;

  const restore = stubMethods([
    [OTP, "findOne", async (query) => (query.email === "an@example.com" && query.otp === "1234" ? { _id: "otp1" } : null)],
    [User, "findOne", async () => null],
    [User, "create", async (payload) => {
      createdEmail = payload.email;
      return { _id: "new-user-id", ...payload };
    }],
    [Booking, "updateMany", async (filter, update) => {
      linkedFilter = filter;
      linkedUpdate = update;
      return { modifiedCount: 1 };
    }],
    [OTP, "deleteMany", async (filter) => {
      deletedOtpEmail = filter.email;
      return { deletedCount: 1 };
    }],
  ]);

  try {
    const res = createMockRes();
    await authController.register(
      {
        body: {
          fullName: "Nguyễn Văn An",
          phone: "0909123456",
          email: "  An@Example.COM  ",
          password: "Password@123",
          otp: "1234",
        },
      },
      res,
    );

    assert.equal(res.statusCode, 201);
    assert.equal(createdEmail, "an@example.com");
    assert.deepEqual(linkedFilter, { customer_id: null, customer_email: "an@example.com" });
    assert.deepEqual(linkedUpdate, { $set: { customer_id: "new-user-id" } });
    assert.equal(deletedOtpEmail, "an@example.com");
  } finally {
    restore();
  }
});

test("authController.resetPassword: chặn đặt lại mật khẩu nếu thiếu hoặc sai OTP", async () => {
  let saved = false;
  const mockUser = {
    _id: "u1",
    email: "khach@example.com",
    password_hash: "old-hash",
    async save() {
      saved = true;
    },
  };

  const restore = stubMethods([
    [User, "findOne", async () => mockUser],
    [OTP, "findOne", async () => null],
  ]);

  try {
    const resNoOtp = createMockRes();
    await authController.resetPassword(
      { body: { email: "khach@example.com", newPassword: "NewPassword@1" } },
      resNoOtp,
    );
    assert.equal(resNoOtp.statusCode, 400);
    assert.equal(saved, false);

    const resWrongOtp = createMockRes();
    await authController.resetPassword(
      { body: { email: "khach@example.com", otp: "0000", newPassword: "NewPassword@1" } },
      resWrongOtp,
    );
    assert.equal(resWrongOtp.statusCode, 400);
    assert.equal(saved, false);
  } finally {
    restore();
  }
});

test("authController.changePassword: kiểm tra mật khẩu cũ và cập nhật mật khẩu mới hợp lệ", async () => {
  const initialHash = await bcrypt.hash("OldPass@123", 4);
  const mockUser = {
    _id: "admin1",
    email: "admin1@example.com",
    password_hash: initialHash,
    async save() {
      return this;
    },
  };

  const restore = stubMethods([
    [User, "findById", async () => mockUser],
  ]);

  try {
    // Super Admin không đổi mật khẩu trực tuyến
    const resSuper = createMockRes();
    await authController.changePassword(
      { user: { isSuperAdmin: true }, body: { oldPassword: "a", newPassword: "NewPass@123" } },
      resSuper,
    );
    assert.equal(resSuper.statusCode, 400);

    // Sai mật khẩu cũ
    const resWrongOld = createMockRes();
    await authController.changePassword(
      { user: { id: "admin1" }, body: { oldPassword: "Wrong@123", newPassword: "NewPass@123" } },
      resWrongOld,
    );
    assert.equal(resWrongOld.statusCode, 400);

    // Đúng mật khẩu cũ + mật khẩu mới đạt chuẩn
    const resOk = createMockRes();
    await authController.changePassword(
      { user: { id: "admin1" }, body: { oldPassword: "OldPass@123", newPassword: "NewPass@456" } },
      resOk,
    );
    assert.equal(resOk.statusCode, 200);
    assert.equal(await bcrypt.compare("NewPass@456", mockUser.password_hash), true);
  } finally {
    restore();
  }
});

test("authController.getMe: trả về hồ sơ Super Admin mà không truy vấn DB", async () => {
  let dbQueried = false;
  const restore = stubMethods([
    [User, "findById", () => {
      dbQueried = true;
      throw new Error("Should not query DB for Super Admin");
    }],
  ]);

  try {
    const res = createMockRes();
    await authController.getMe(
      { user: { isSuperAdmin: true, email: "super@caohienstudio.vn", full_name: "Super Admin" } },
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(dbQueried, false);
    assert.equal(res.body.isSuperAdmin, true);
    assert.equal(res.body.role, "ADMIN");
  } finally {
    restore();
  }
});

test("bookingController.createBookingRequest: chặn Admin (403) và chặn ngày Studio tạm nghỉ (400)", async () => {
  const resAdmin = createMockRes();
  await bookingController.createBookingRequest(
    { user: { isSuperAdmin: true, role: "ADMIN" }, body: {} },
    resAdmin,
  );
  assert.equal(resAdmin.statusCode, 403);
  assert.equal(resAdmin.body.code, "ADMIN_NOT_ALLOWED");

  const restore = stubMethods([
    [User, "findById", () => ({
      select: async () => ({
        _id: "cust1",
        full_name: "Khách Test",
        email: "cust@example.com",
        phone: "0909123456",
        role: "CUSTOMER",
        is_active: true,
      }),
    })],
    [Booking, "findOne", async () => null],
    [Service, "find", async () => [{ _id: "svc1", name: "Gói Cưới", base_price: 5000000 }]],
    [Holiday, "find", () => ({
      lean: async () => [{
        name: "Nghỉ Tết Studio",
        start_date: "2027-02-10",
        end_date: "2027-02-15",
        is_recurring_yearly: false,
        is_closed: true,
        is_active: true,
      }],
    })],
  ]);

  try {
    const resHoliday = createMockRes();
    await bookingController.createBookingRequest(
      {
        user: { id: "cust1", role: "CUSTOMER" },
        body: {
          service_id: "svc1",
          shoot_date: "2027-02-12",
          shooting_type: "STUDIO",
        },
      },
      resHoliday,
    );
    assert.equal(resHoliday.statusCode, 400);
    assert.equal(resHoliday.body.code, "STUDIO_CLOSED_HOLIDAY");
  } finally {
    restore();
  }
});

test("bookingController.updateBookingInfo: khóa phụ thu di chuyển về 0 khi chụp STUDIO và chặn cọc > tổng", async () => {
  const validId = "507f1f77bcf86cd799439011";
  const makeBookingDoc = () => ({
    _id: validId,
    status: "REQUESTED",
    service_id: "svc1",
    original_service_ids: ["svc1"],
    extra_service_ids: [],
    shooting_type: "OUTDOOR",
    shooting_session: "MORNING",
    start_time: new Date("2027-03-01T01:00:00.000Z"),
    end_time: new Date("2027-03-01T05:00:00.000Z"),
    location: "Cần Thơ",
    total_amount: 5000000,
    deposit_amount: 1500000,
    deposit_percent: 30,
    travel_surcharge_amount: 800000,
    travel_surcharge_status: "ESTIMATED",
    async save() {
      return this;
    },
  });

  let currentDoc = makeBookingDoc();
  const makePopulateChain = (doc) => {
    const chain = {
      populate() { return chain; },
      then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); },
    };
    return chain;
  };

  const restore = stubMethods([
    [Booking, "findById", () => makePopulateChain(currentDoc)],
  ]);

  try {
    // 1. Đổi sang STUDIO dù client gửi travel_surcharge_amount = 500000 -> vẫn phải bị khóa về 0
    const resStudio = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: validId },
        body: {
          shooting_type: "STUDIO",
          travel_surcharge_amount: 500000,
          total_amount: 5000000,
          deposit_amount: 1500000,
        },
      },
      resStudio,
    );
    assert.equal(resStudio.statusCode, 200);
    assert.equal(currentDoc.travel_surcharge_amount, 0);
    assert.equal(currentDoc.travel_surcharge_status, "NOT_APPLICABLE");
    assert.equal(currentDoc.location, "Cao Hiển Studio");

    // 2. Tiền cọc lớn hơn tổng đơn -> bị từ chối 400
    currentDoc = makeBookingDoc();
    const resBadDeposit = createMockRes();
    await bookingController.updateBookingInfo(
      {
        params: { id: validId },
        body: {
          total_amount: 2000000,
          deposit_amount: 2500000,
        },
      },
      resBadDeposit,
    );
    assert.equal(resBadDeposit.statusCode, 400);
  } finally {
    restore();
  }
});

test("bookingController.getPublicSchedule: trả đúng định dạng ngày/ca và không lộ thông tin cá nhân", async () => {
  const sampleBookings = [
    {
      start_time: new Date("2027-05-10T01:00:00.000Z"), // 08:00 VN
      end_time: new Date("2027-05-10T05:00:00.000Z"),   // 12:00 VN
      shooting_type: "STUDIO",
      shooting_session: "MORNING",
      status: "CONFIRMED",
      is_custom_schedule_time: false,
    },
    {
      start_time: new Date("2027-05-10T06:00:00.000Z"), // 13:00 VN
      end_time: new Date("2027-05-10T10:00:00.000Z"),   // 17:00 VN
      shooting_type: "OUTDOOR",
      shooting_session: "AFTERNOON",
      status: "DEPOSITED",
      is_custom_schedule_time: true,
    },
  ];

  const restore = stubMethods([
    [Booking, "find", () => ({
      select() {
        return {
          sort() {
            return {
              lean: async () => sampleBookings,
            };
          },
        };
      },
    })],
  ]);

  try {
    const res = createMockRes();
    await bookingController.getPublicSchedule({ query: { month: "2027-05" } }, res);
    assert.equal(res.statusCode, 200);

    const day = res.body.days["2027-05-10"];
    assert.ok(day);
    assert.equal(day.totalSlots, 2);
    assert.equal(day.studioSlots, 1);
    assert.equal(day.outdoorSlots, 1);
    assert.equal(day.isNearlyFull, true);
    assert.equal(day.slots[0].start_time_label, "08:00");
    assert.equal(day.slots[0].end_time_label, "12:00");
    assert.equal(day.slots[0].shooting_type, "STUDIO");
    assert.equal(day.slots[0].is_confirmed, true);
    assert.equal(day.slots[1].is_confirmed, true);
    assert.equal(day.slots[1].is_extended, true);
    assert.equal("customer_full_name" in day.slots[0], false);
    assert.equal("customer_email" in day.slots[0], false);
  } finally {
    restore();
  }
});

test("bookingCode: sinh mã đơn logic theo ngày VN + STT và tương thích ngược đơn cũ", async () => {
  const sampleId = "679a8f12c34b567890abcdef";
  assert.equal(formatBookingCode(sampleId), "90ABCDEF");
  assert.equal(formatBookingCodeWithHash(sampleId), "#90ABCDEF");
  assert.equal(formatBookingCode({ _id: sampleId }), "90ABCDEF");
  assert.equal(formatBookingCode({ _id: sampleId, booking_code: "#ab12cd34" }), "AB12CD34");
  assert.equal(formatBookingCode("CHS261227001"), "CHS261227001");
  assert.equal(formatBookingCodeWithHash("#chs261227001"), "#CHS261227001");
  assert.equal(formatBookingCode(""), "");
  assert.equal(formatBookingCodeWithHash(null), "");

  // Kiểm tra hàm định dạng ngày VN (UTC+7) + STT theo ngày
  // 2026-12-26T17:30:00Z = 2026-12-27 00:30 giờ Việt Nam (UTC+7)
  assert.equal(getVnDateStamp(new Date("2026-12-26T17:30:00.000Z")), "261227");
  assert.equal(buildLogicalBookingCode("261227", 1), "CHS261227001");
  assert.equal(buildLogicalBookingCode("261227", 12), "CHS261227012");
  assert.equal(buildLogicalBookingCode("261227", 1234), "CHS2612271234");

  // Không lặp prefix CHS trong nội dung chuyển khoản
  assert.equal(formatTransferContent("CHS261227001", "0909123456"), "CHS261227001 0909123456");
  assert.equal(formatTransferContent(sampleId, "0909123456"), "CHS 90ABCDEF 0909123456");

  // Validate và chuẩn hóa mã đơn nhập vào
  assert.equal(normalizeBookingCodeInput(" #chs-261227-001 "), "CHS261227001");
  assert.equal(isValidBookingCodeInput("#CHS261227001"), true);
  assert.equal(isValidBookingCodeInput("90ABCDEF"), true);
  assert.equal(isValidBookingCodeInput(sampleId), true);
  assert.equal(isValidBookingCodeInput("ABC"), false);

  // Tự tăng STT theo ngày thông qua Counter atomic
  resetInMemoryBookingCounters();
  const seqMap = new Map();
  const restore = stubMethods([
    [Counter, "findOneAndUpdate", async (filter) => {
      const next = (seqMap.get(filter._id) || 0) + 1;
      seqMap.set(filter._id, next);
      return { _id: filter._id, seq: next };
    }],
  ]);
  try {
    const code1 = await generateNextBookingCode(new Date("2026-12-27T02:00:00.000Z"));
    const code2 = await generateNextBookingCode(new Date("2026-12-27T03:00:00.000Z"));
    const codeNextDay = await generateNextBookingCode(new Date("2026-12-28T02:00:00.000Z"));
    assert.equal(code1, "CHS261227001");
    assert.equal(code2, "CHS261227002");
    assert.equal(codeNextDay, "CHS261228001");
  } finally {
    restore();
  }
});

test("frontendUrl: luôn chuẩn hóa domain *.onrender.com về tên miền chính caohienstudio.vn", () => {
  const prevFrontendUrl = process.env.FRONTEND_URL;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevRender = process.env.RENDER;

  try {
    assert.equal(isOnRenderUrl("https://caohienstudio.onrender.com"), true);
    assert.equal(isOnRenderUrl("https://caohienstudio.vn"), false);

    process.env.FRONTEND_URL = "https://caohienstudio.onrender.com/";
    assert.equal(resolveFrontendUrl(), PUBLIC_FRONTEND_URL);

    process.env.FRONTEND_URL = "https://caohienstudio.vn/";
    assert.equal(resolveFrontendUrl(), "https://caohienstudio.vn");

    process.env.FRONTEND_URL = "http://localhost:5173/";
    assert.equal(resolveFrontendUrl(), "http://localhost:5173");

    delete process.env.FRONTEND_URL;
    process.env.NODE_ENV = "production";
    assert.equal(resolveFrontendUrl(), PUBLIC_FRONTEND_URL);
  } finally {
    if (prevFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontendUrl;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = prevRender;
  }
});
