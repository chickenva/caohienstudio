const test = require("node:test");
const assert = require("node:assert/strict");

const Booking = require("../models/Booking");
const Service = require("../models/Service");
const User = require("../models/User");
const Payment = require("../models/Payment");
const ContractTemplate = require("../models/ContractTemplate");
const contractTemplateService = require("../services/contractTemplateService");

const origGeneratePdf = contractTemplateService.generateBookingContractPdf;
const origUploadPdf = contractTemplateService.uploadBookingContractPdf;

let lastGeneratedDraftBooking = null;
contractTemplateService.generateBookingContractPdf = async (booking) => {
  lastGeneratedDraftBooking = booking;
  return { buffer: Buffer.from("%PDF-1.4 mock") };
};
contractTemplateService.uploadBookingContractPdf = async () => ({
  secure_url: "https://res.cloudinary.com/demo/raw/upload/mock-contract.pdf",
});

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
    sort() {
      return chain;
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

test("createBookingForAdmin: từ chối khi thiếu gói chính hoặc thiếu địa điểm ngoại cảnh", async () => {
  const resNoSvc = createMockRes();
  await bookingController.createBookingForAdmin(
    { body: { shoot_date: "2026-12-25", shooting_type: "STUDIO", shooting_session: "MORNING" } },
    resNoSvc,
  );
  assert.equal(resNoSvc.statusCode, 400);

  const resNoLoc = createMockRes();
  await bookingController.createBookingForAdmin(
    {
      body: {
        service_ids: ["svc1"],
        shoot_date: "2026-12-25",
        shooting_type: "OUTDOOR",
        shooting_session: "MORNING",
        location: "   ",
      },
    },
    resNoLoc,
  );
  assert.equal(resNoLoc.statusCode, 400);
});

test("createBookingForAdmin: Case 4.1 tạo đơn STUDIO ở trạng thái WAITING_PAYMENT khóa phụ thu 0đ, không tạo Payment, sinh link/QR và gửi email hợp đồng", async () => {
  let createdBookingPayload = null;
  let paymentCreated = false;
  let contractEmailCalled = false;

  const mailService = require("../services/mailService");
  const restore = stubMethods([
    [Booking, "find", () => ({ distinct: async () => [] })],
    [User, "findOne", async () => ({
      _id: "cust1",
      full_name: "Nguyễn Văn A",
      email: "a@example.com",
      phone: "0909123456",
      role: "CUSTOMER",
    })],
    [Booking, "findOne", async () => null],
    [Service, "find", async (query) => {
      const ids = query._id.$in;
      return ids.map((id) => ({ _id: id, name: `Gói ${id}`, base_price: id === "main1" ? 5000000 : 1000000 }));
    }],
    [ContractTemplate, "find", () => makeQuery([])],
    [Booking, "create", async (payload) => {
      createdBookingPayload = payload;
      return {
        _id: "bk1234567890",
        ...payload,
        async save() {
          return this;
        },
      };
    }],
    [Booking, "findById", () => makeQuery({ _id: "bk1234567890", ...createdBookingPayload })],
    [Payment, "create", async () => {
      paymentCreated = true;
      return {};
    }],
    [mailService, "sendContractEmail", async () => {
      contractEmailCalled = true;
      return { sent: true, recipient: "a@example.com" };
    }],
  ]);

  try {
    const res = createMockRes();
    await bookingController.createBookingForAdmin(
      {
        protocol: "http",
        get: () => "localhost:5000",
        body: {
          customer_id: "cust1",
          service_ids: ["main1"],
          extra_service_ids: ["addon1"],
          shoot_date: "2026-12-25",
          shooting_type: "STUDIO",
          shooting_session: "MORNING",
          location: "Địa chỉ bất kỳ sẽ bị khóa về Studio",
          travel_surcharge_amount: 500000,
          contract_note: "Giao file chỉnh sửa trong 5 ngày",
          note: "Khách đặt qua hotline",
          status: "WAITING_PAYMENT",
        },
      },
      res,
    );

    assert.equal(res.statusCode, 201);
    assert.equal(paymentCreated, false);
    assert.equal(createdBookingPayload.location, "Cao Hiển Studio");
    assert.equal(createdBookingPayload.travel_surcharge_amount, 0);
    assert.equal(createdBookingPayload.travel_surcharge_status, "NOT_APPLICABLE");
    assert.equal(createdBookingPayload.travel_distance_km, 0);
    assert.equal(createdBookingPayload.total_amount, 6000000);
    assert.equal(createdBookingPayload.deposit_amount, 1800000);
    assert.equal(createdBookingPayload.contract_note, "Giao file chỉnh sửa trong 5 ngày");
    assert.equal(createdBookingPayload.status, "WAITING_PAYMENT");
    assert.ok(createdBookingPayload.contract_token);
    assert.match(res.body.contract_link, /\/contract-review\/bk1234567890\?token=/);
    assert.match(res.body.qr_code, /^data:image\/png;base64,/);
    assert.equal(contractEmailCalled, true);
    assert.equal(res.body.email_notification?.sent, true);
  } finally {
    restore();
  }
});

test("createBookingForAdmin: tạo đơn OUTDOOR ở trạng thái CONFIRMED lưu đầy đủ phụ thu OSRM, Payment TRANSFER và trả link/QR hợp đồng", async () => {
  let createdBookingPayload = null;
  let createdPaymentPayload = null;

  const restore = stubMethods([
    [Booking, "find", () => ({ distinct: async () => [] })],
    [User, "findOne", async () => ({
      _id: "cust2",
      full_name: "Trần Thị B",
      email: "guest_0912345678@caohienstudio.local",
      phone: "0912345678",
      role: "CUSTOMER",
    })],
    [Booking, "findOne", async () => null],
    [Service, "find", async (query) => {
      const ids = query._id.$in;
      return ids.map((id) => ({ _id: id, name: `Gói ${id}`, base_price: 8000000 }));
    }],
    [ContractTemplate, "find", () => makeQuery([])],
    [Booking, "create", async (payload) => {
      createdBookingPayload = payload;
      return {
        _id: "bk9999999999",
        ...payload,
        async save() {
          return this;
        },
      };
    }],
    [Booking, "findById", () => makeQuery({ _id: "bk9999999999", ...createdBookingPayload })],
    [Payment, "create", async (payload) => {
      createdPaymentPayload = payload;
      return { _id: "pay1", ...payload };
    }],
  ]);

  try {
    const res = createMockRes();
    await bookingController.createBookingForAdmin(
      {
        protocol: "http",
        get: () => "localhost:5000",
        body: {
          customer_id: "cust2",
          service_ids: ["main1"],
          shoot_date: "2026-12-26",
          shooting_type: "OUTDOOR",
          shooting_session: "AFTERNOON",
          custom_start_time: "13:00",
          custom_end_time: "19:00",
          schedule_note: "Ngoại cảnh TP.HCM (+2h đi lại)",
          use_custom_time_on_contract: false,
          location: "Nhà thờ Đức Bà, TP.HCM",
          travel_destination_id: "ho-chi-minh",
          travel_destination_coordinates: { lat: 10.7798, lon: 106.6990 },
          travel_distance_km: 85,
          travel_surcharge_amount: 500000,
          travel_pricing_source: "OSRM_ROUTE",
          contract_note: "Phụ thu di chuyển TP.HCM 500.000đ",
          status: "CONFIRMED",
          payment_method: "TRANSFER",
          paid_amount: 2550000,
          payment_note: "Khách chuyển khoản VCB",
        },
      },
      res,
    );

    assert.equal(res.statusCode, 201);
    assert.equal(createdBookingPayload.travel_destination_id, "ho-chi-minh");
    assert.equal(createdBookingPayload.travel_distance_km, 85);
    assert.equal(createdBookingPayload.travel_surcharge_amount, 500000);
    assert.equal(createdBookingPayload.travel_surcharge_status, "ESTIMATED");
    assert.equal(createdBookingPayload.travel_pricing_source, "OSRM_ROUTE");
    assert.equal(createdBookingPayload.total_amount, 8500000);
    assert.equal(createdBookingPayload.deposit_amount, 2550000);
    assert.equal(createdBookingPayload.is_custom_schedule_time, true);
    assert.equal(createdBookingPayload.use_custom_time_on_contract, false);
    assert.ok(createdBookingPayload.contract_token);

    assert.ok(createdPaymentPayload);
    assert.equal(createdPaymentPayload.amount, 2550000);
    assert.equal(createdPaymentPayload.payment_method, "TRANSFER");
    assert.equal(createdPaymentPayload.payment_type, "DEPOSIT");
    assert.equal(createdPaymentPayload.payment_note, "Khách chuyển khoản VCB");

    assert.match(res.body.contract_link, /\/contract-review\/bk9999999999\?token=/);
    assert.match(res.body.qr_code, /^data:image\/png;base64,/);
    assert.match(res.body.pdf_url, /\/api\/bookings\/contract\/bk9999999999\/pdf\?token=/);
  } finally {
    restore();
  }
});

test("createBookingForAdmin: từ chối nếu deposit_amount > total_amount hoặc payment_method không hợp lệ", async () => {
  const restore = stubMethods([
    [Booking, "find", () => ({ distinct: async () => [] })],
    [User, "findOne", async () => ({
      _id: "cust3",
      full_name: "Lê Văn C",
      email: "c@example.com",
      phone: "0988777666",
      role: "CUSTOMER",
    })],
    [Booking, "findOne", async () => null],
    [Service, "find", async (query) => query._id.$in.map((id) => ({ _id: id, name: "Gói", base_price: 2000000 }))],
  ]);

  try {
    const resBadDeposit = createMockRes();
    await bookingController.createBookingForAdmin(
      {
        body: {
          customer_id: "cust3",
          service_ids: ["main1"],
          shoot_date: "2026-12-28",
          shooting_type: "STUDIO",
          shooting_session: "MORNING",
          total_amount: 2000000,
          deposit_amount: 2500000,
          status: "WAITING_PAYMENT",
        },
      },
      resBadDeposit,
    );
    assert.equal(resBadDeposit.statusCode, 400);

    const resBadStatus = createMockRes();
    await bookingController.createBookingForAdmin(
      {
        body: {
          customer_id: "cust3",
          service_ids: ["main1"],
          shoot_date: "2026-12-28",
          shooting_type: "STUDIO",
          shooting_session: "MORNING",
          total_amount: 2000000,
          deposit_amount: 600000,
          status: "REQUESTED",
        },
      },
      resBadStatus,
    );
    assert.equal(resBadStatus.statusCode, 400);

    const resBadMethod = createMockRes();
    await bookingController.createBookingForAdmin(
      {
        body: {
          customer_id: "cust3",
          service_ids: ["main1"],
          shoot_date: "2026-12-28",
          shooting_type: "STUDIO",
          shooting_session: "MORNING",
          total_amount: 2000000,
          deposit_amount: 600000,
          paid_amount: 600000,
          payment_method: "CRYPTO",
          status: "CONFIRMED",
        },
      },
      resBadMethod,
    );
    assert.equal(resBadMethod.statusCode, 400);
  } finally {
    restore();
  }
});

test("previewDraftContractPdf: trả về file PDF từ dữ liệu nháp mà không tạo Booking hay Payment trong DB", async () => {
  let dbWriteAttempted = false;
  lastGeneratedDraftBooking = null;

  const restore = stubMethods([
    [Service, "find", (query) => {
      const ids = query._id.$in;
      const docs = ids.map((id) => ({
        _id: id,
        name: id === "main1" ? "Gói Cưới Phóng Sự" : "Gói Thêm Flycam",
        base_price: id === "main1" ? 7000000 : 1500000,
      }));
      return {
        select() {
          return { lean: async () => docs };
        },
      };
    }],
    [ContractTemplate, "find", () => makeQuery([])],
    [Booking, "create", async () => {
      dbWriteAttempted = true;
      return {};
    }],
    [Payment, "create", async () => {
      dbWriteAttempted = true;
      return {};
    }],
  ]);

  try {
    const resInvalid = createMockRes();
    await bookingController.previewDraftContractPdf(
      { body: { shoot_date: "2026-12-29", shooting_type: "STUDIO" } },
      resInvalid,
    );
    assert.equal(resInvalid.statusCode, 400);

    const resOk = createMockRes();
    await bookingController.previewDraftContractPdf(
      {
        body: {
          customer_full_name: "Phạm Thị D",
          customer_phone: "0901234567",
          customer_email: "d@example.com",
          service_ids: ["main1"],
          extra_service_ids: ["addon1"],
          shoot_date: "2026-12-29",
          shooting_type: "OUTDOOR",
          shooting_session: "MORNING",
          custom_start_time: "07:30",
          custom_end_time: "12:30",
          use_custom_time_on_contract: true,
          location: "Bến Ninh Kiều, Cần Thơ",
          travel_surcharge_amount: 800000,
          contract_note: "Hỗ trợ xuất ảnh nhanh trong 3 ngày",
        },
      },
      resOk,
    );

    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.headers["content-type"], "application/pdf");
    assert.equal(Buffer.isBuffer(resOk.body), true);
    assert.equal(dbWriteAttempted, false);
    assert.ok(lastGeneratedDraftBooking);
    assert.equal(lastGeneratedDraftBooking.total_amount, 9300000);
    assert.equal(lastGeneratedDraftBooking.deposit_amount, 2790000);
    assert.equal(lastGeneratedDraftBooking.travel_surcharge_amount, 800000);
    assert.equal(lastGeneratedDraftBooking.contract_note, "Hỗ trợ xuất ảnh nhanh trong 3 ngày");
  } finally {
    restore();
  }
});
