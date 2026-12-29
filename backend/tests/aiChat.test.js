const test = require("node:test");
const assert = require("node:assert/strict");

const Service = require("../models/Service");
const PublicGallery = require("../models/PublicGallery");
const Category = require("../models/Category");
const Holiday = require("../models/Holiday");
const Banner = require("../models/Banner");
const aiChatController = require("../controllers/aiChatController");

const {
  buildTravelSurchargeText,
  sanitizeChatHistory,
  getStudioContext,
  buildSystemPrompt,
  resetRateLimit,
} = aiChatController._helpers;

const makeQuery = (value) => {
  const chain = {
    populate() { return chain; },
    sort() { return chain; },
    lean() { return Promise.resolve(value); },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
  };
  return chain;
};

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

test("aiChat: buildTravelSurchargeText đồng bộ đủ 7 bậc phụ thu di chuyển từ travelPricing.js", () => {
  const text = buildTravelSurchargeText();

  assert.match(text, /\*\*Chụp tại Studio \(Cao Hiển Studio\)\*\*: Miễn phí phụ thu di chuyển \(0đ\)/);
  assert.match(text, /Trung tâm Bến Tre/);
  assert.match(text, /0 – 30 km.*Miễn phí \(0đ\).*Bến Tre/);
  assert.match(text, /31 – 70 km.*300\.000đ.*Trà Vinh/);
  assert.match(text, /71 – 100 km.*500\.000đ.*TP\.HCM/);
  assert.match(text, /101 – 150 km.*800\.000đ.*Cần Thơ/);
  assert.match(text, /151 – 200 km.*1\.200\.000đ.*Vũng Tàu/);
  assert.match(text, /201 – 250 km.*1\.500\.000đ.*Cà Mau/);
  assert.match(text, /Trên 250 km.*Báo phí riêng.*Đà Lạt/);
});

test("aiChat: sanitizeChatHistory loại lỗi, đảm bảo bắt đầu bằng user và không kết thúc bằng user treo", () => {
  const cleaned = sanitizeChatHistory([
    { role: "assistant", content: "Lời chào mở đầu" },
    { role: "user", content: "Chào studio" },
    { role: "error", content: "Lỗi mạng" },
    { role: "user", content: "Hỏi giá chụp cưới" },
    { role: "assistant", content: "Gói truyền thống từ 5 triệu" },
    { role: "user", content: "Tin nhắn bị lỗi chưa có phản hồi" },
  ]);

  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].role, "user");
  assert.match(cleaned[0].parts[0].text, /Chào studio\nHỏi giá chụp cưới/);
  assert.equal(cleaned[1].role, "model");
  assert.equal(cleaned[1].parts[0].text, "Gói truyền thống từ 5 triệu");

  assert.deepEqual(sanitizeChatHistory([]), []);
  assert.deepEqual(sanitizeChatHistory(null), []);
  assert.deepEqual(sanitizeChatHistory([{ role: "user", content: "Chỉ có user" }]), []);
});

test("aiChat: getStudioContext tổng hợp Dịch vụ, Danh mục, Album, Ngày lễ/nghỉ và Banner ưu đãi", async () => {
  const fixedNow = new Date("2026-08-15T03:00:00.000Z"); // 15/08/2026 10:00 VN

  const restore = stubMethods([
    [Service, "find", () => makeQuery([
      {
        _id: "s1",
        name: "Chụp Phóng Sự Cưới Full",
        category: "cuoi-phong-su",
        base_price: 8500000,
        booking_mode: "SINGLE_DAY",
        allow_addon: false,
        features: ["2 thợ chụp phóng sự", "Giao file chỉnh màu qua Google Drive"],
      },
      {
        _id: "s2",
        name: "Gói Thêm Flycam",
        category: "OTHER",
        base_price: 2000000,
        booking_mode: "SINGLE_DAY",
        allow_addon: true,
        features: ["Quay flycam 4K"],
      },
      {
        _id: "s3",
        name: "Chụp Cưới Ngoại Cảnh 2 Ngày",
        category: "COMBO",
        base_price: 16000000,
        booking_mode: "MULTI_DAY",
        allow_addon: false,
        features: ["Chụp ngoại cảnh 2 ngày"],
      },
    ])],
    [PublicGallery, "find", () => makeQuery([
      {
        _id: "g1",
        title: "Minh & Lan — Bến Tre",
        category: "cuoi-ngoai-canh",
        location: "Bến Tre",
        featured: true,
        service_ids: [{ name: "Chụp Phóng Sự Cưới Full" }],
        description: "Album phóng sự ngày cưới ấm áp",
      },
    ])],
    [Category, "find", () => makeQuery([
      { slug: "cuoi-phong-su", name: "Phóng sự cưới", type: "SERVICE" },
      { slug: "cuoi-ngoai-canh", name: "Cưới ngoại cảnh", type: "GALLERY" },
    ])],
    [Holiday, "find", () => makeQuery([
      {
        name: "Nghỉ Tết 2026 (đã qua)",
        start_date: "2026-02-15",
        end_date: "2026-02-21",
        is_recurring_yearly: false,
        is_closed: true,
      },
      {
        name: "Quốc khánh 2/9",
        start_date: "2026-09-02",
        end_date: "2026-09-03",
        is_recurring_yearly: true,
        is_closed: false,
        surcharge_note: "Phụ thu ngày lễ",
      },
      {
        name: "Nghỉ Teambuilding Studio",
        start_date: "2026-10-10",
        end_date: "2026-10-12",
        is_recurring_yearly: false,
        is_closed: true,
      },
    ])],
    [Banner, "find", () => makeQuery([
      {
        _id: "b1",
        start_date: new Date("2026-08-01T00:00:00.000Z"),
        end_date: new Date("2026-08-31T23:59:59.000Z"),
        linkUrl: "https://www.facebook.com/caohienstudio",
      },
    ])],
  ]);

  try {
    const ctx = await getStudioContext(fixedNow);

    assert.equal(ctx.todayVnDisplay, "15/08/2026");
    assert.match(ctx.servicesText, /Gói dịch vụ chính/);
    assert.match(ctx.servicesText, /Chụp Phóng Sự Cưới Full \(Phóng sự cưới\): 8\.500\.000đ/);
    assert.match(ctx.servicesText, /2 thợ chụp phóng sự/);
    assert.match(ctx.servicesText, /Nhiều ngày — tư vấn qua \/contact/);
    assert.match(ctx.servicesText, /Gói đi kèm \/ In ấn \(Add-on\)/);
    assert.match(ctx.servicesText, /Gói Thêm Flycam/);

    assert.match(ctx.galleriesText, /Album "Minh & Lan — Bến Tre" \[Nổi bật\]/);
    assert.match(ctx.galleriesText, /Danh mục: Cưới ngoại cảnh/);
    assert.match(ctx.galleriesText, /Gói liên quan: Chụp Phóng Sự Cưới Full/);

    assert.doesNotMatch(ctx.holidaysText, /Nghỉ Tết 2026 \(đã qua\)/);
    assert.match(ctx.holidaysText, /Quốc khánh 2\/9.*Phụ thu ngày lễ/);
    assert.match(ctx.holidaysText, /Nghỉ Teambuilding Studio.*STUDIO TẠM NGHỈ/);

    assert.match(ctx.bannersText, /1 chương trình ưu đãi\/banner/);
    assert.match(ctx.bannersText, /Ưu Đãi HOT/);
  } finally {
    restore();
  }
});

test("aiChat: buildSystemPrompt đồng bộ đầy đủ thông tin website hiện tại và không còn nội dung cũ sai lệch", () => {
  const prompt = buildSystemPrompt({
    todayVnDisplay: "29/12/2026",
    todayVnIso: "2026-12-29",
    servicesText: "- Gói Cưới Truyền Thống: 5.000.000đ",
    galleriesText: '- Album "Demo"',
    holidaysText: "- Quốc khánh 2/9: Vẫn nhận lịch",
    bannersText: "Hiện chưa có chương trình khuyến mãi công khai nào.",
  });

  // Thông tin studio & giờ làm việc
  assert.match(prompt, /34B4 DT 887, phường An Hội, tỉnh Vĩnh Long/);
  assert.match(prompt, /09:00 – 19:00/);
  assert.match(prompt, /0979 7676 02/);
  assert.match(prompt, /caohienstudio@gmail\.com/);
  assert.match(prompt, /29\/12\/2026/);

  // Các tính năng hiện tại của website
  assert.match(prompt, /\[Đặt lịch\]\(\/booking\)/);
  assert.match(prompt, /\[Tra cứu đơn\]\(\/track-booking\)/);
  assert.match(prompt, /Guest Booking/);
  assert.match(prompt, /#CHSYYMMDDSTT/);
  assert.match(prompt, /Tiền mặt tại Studio/);
  assert.match(prompt, /KHÔNG.*VNPay/i);
  assert.match(prompt, /KHÔNG.*cho thuê máy ảnh/i);
  assert.match(prompt, /bảo lưu tiền cọc tối đa \*\*6 tháng\*\*/i);
  assert.match(prompt, /thời tiết xấu/i);
  assert.match(prompt, /Bảng kê phát sinh/);
  assert.match(prompt, /Google Drive/);

  // Không còn địa điểm cũ của TP.HCM làm trụ sở chính
  assert.doesNotMatch(prompt, /Nhà thờ Đức Bà/);
  assert.doesNotMatch(prompt, /Cần Giờ, Củ Chi/);
});

test("aiChat.chat: validate đầu vào, thiếu API key và giới hạn rate limit (429)", async () => {
  resetRateLimit();
  const prevKey = process.env.GEMINI_API_KEY;

  try {
    // 1. Tin nhắn rỗng -> 400
    const resEmpty = createMockRes();
    await aiChatController.chat({ ip: "10.0.0.1", body: { message: "   " } }, resEmpty);
    assert.equal(resEmpty.statusCode, 400);

    // 2. Tin nhắn vượt quá 1000 ký tự -> 400
    const resLong = createMockRes();
    await aiChatController.chat({ ip: "10.0.0.2", body: { message: "a".repeat(1001) } }, resLong);
    assert.equal(resLong.statusCode, 400);

    // 3. Thiếu GEMINI_API_KEY -> 500
    delete process.env.GEMINI_API_KEY;
    const resNoKey = createMockRes();
    await aiChatController.chat({ ip: "10.0.0.3", body: { message: "Xin chào" } }, resNoKey);
    assert.equal(resNoKey.statusCode, 500);

    // 4. Vượt 20 tin/phút cùng 1 IP -> 429
    for (let i = 0; i < 20; i++) {
      const r = createMockRes();
      await aiChatController.chat({ ip: "10.0.0.9", body: { message: "" } }, r);
      assert.equal(r.statusCode, 400);
    }
    const resLimited = createMockRes();
    await aiChatController.chat({ ip: "10.0.0.9", body: { message: "Quá giới hạn" } }, resLimited);
    assert.equal(resLimited.statusCode, 429);
  } finally {
    resetRateLimit();
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});
