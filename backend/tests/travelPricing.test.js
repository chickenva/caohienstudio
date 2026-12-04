const test = require("node:test");
const assert = require("node:assert/strict");
const {
  STUDIO_ORIGIN,
  SURCHARGE_BANDS,
  DESTINATIONS,
  calculateTravelEstimate,
} = require("../utils/travelPricing");

test("STUDIO_ORIGIN sử dụng tọa độ trung tâm TP. Bến Tre", () => {
  assert.equal(STUDIO_ORIGIN.label, "Trung tâm Bến Tre");
  assert.ok(Math.abs(STUDIO_ORIGIN.lat - 10.2433) < 0.01);
  assert.ok(Math.abs(STUDIO_ORIGIN.lon - 106.3756) < 0.01);
  assert.equal(SURCHARGE_BANDS.length, 7);
});

test("Đối chiếu chính xác cả 20 mốc khu vực tham khảo theo khung 7 bậc", async () => {
  const expectedMap = {
    "ben-tre": { amount: 0, status: "ESTIMATED", requiresQuote: false },
    "tien-giang-my-tho": { amount: 0, status: "ESTIMATED", requiresQuote: false },
    "long-an-tan-an": { amount: 300000, status: "ESTIMATED", requiresQuote: false },
    "tra-vinh": { amount: 300000, status: "ESTIMATED", requiresQuote: false },
    "vinh-long": { amount: 500000, status: "ESTIMATED", requiresQuote: false },
    "ho-chi-minh": { amount: 500000, status: "ESTIMATED", requiresQuote: false },
    "can-tho": { amount: 800000, status: "ESTIMATED", requiresQuote: false },
    "dong-thap-cao-lanh": { amount: 800000, status: "ESTIMATED", requiresQuote: false },
    "an-giang-long-xuyen": { amount: 800000, status: "ESTIMATED", requiresQuote: false },
    "hau-giang-vi-thanh": { amount: 800000, status: "ESTIMATED", requiresQuote: false },
    "tay-ninh": { amount: 1200000, status: "ESTIMATED", requiresQuote: false },
    "soc-trang": { amount: 1200000, status: "ESTIMATED", requiresQuote: false },
    "ba-ria-vung-tau": { amount: 1200000, status: "ESTIMATED", requiresQuote: false },
    "kien-giang-rach-gia": { amount: 1200000, status: "ESTIMATED", requiresQuote: false },
    "an-giang-chau-doc": { amount: 1200000, status: "ESTIMATED", requiresQuote: false },
    "bac-lieu": { amount: 1500000, status: "ESTIMATED", requiresQuote: false },
    "ca-mau": { amount: 1500000, status: "ESTIMATED", requiresQuote: false },
    "binh-thuan-phan-thiet": { amount: 1500000, status: "ESTIMATED", requiresQuote: false },
    "lam-dong-bao-loc": { amount: 0, status: "QUOTE_REQUIRED", requiresQuote: true },
    "lam-dong-da-lat": { amount: 0, status: "QUOTE_REQUIRED", requiresQuote: true },
  };

  assert.equal(Object.keys(DESTINATIONS).length, 20);

  for (const [destinationId, expected] of Object.entries(expectedMap)) {
    const res = await calculateTravelEstimate({ destinationId });
    assert.equal(res.surchargeAmount, expected.amount, `Sai mức phụ thu cho ${destinationId}`);
    assert.equal(res.status, expected.status, `Sai trạng thái cho ${destinationId}`);
    assert.equal(res.requiresQuote, expected.requiresQuote, `Sai cờ requiresQuote cho ${destinationId}`);
    assert.equal(res.source, "CITY_REFERENCE");
  }
});

test("OSRM routing làm tròn lên kilomet nguyên và trả về bậc giá chính xác", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ code: "Ok", routes: [{ distance: 81200 }] }), // 81.2 km -> 82 km (bậc 71-100 = 500k)
  });

  try {
    const res = await calculateTravelEstimate({
      destinationId: "ho-chi-minh",
      destinationCoordinates: { lat: 10.7769, lon: 106.7009 },
    });
    assert.equal(res.distanceKm, 82);
    assert.equal(res.surchargeAmount, 500000);
    assert.equal(res.status, "ESTIMATED");
    assert.equal(res.source, "OSRM_ROUTE");
  } finally {
    global.fetch = originalFetch;
  }
});

test("OSRM routing vượt quá 250 km chuyển sang QUOTE_REQUIRED", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ code: "Ok", routes: [{ distance: 265100 }] }), // 266 km
  });

  try {
    const res = await calculateTravelEstimate({
      destinationCoordinates: { lat: 11.9404, lon: 108.4373 },
    });
    assert.equal(res.distanceKm, 266);
    assert.equal(res.surchargeAmount, 0);
    assert.equal(res.requiresQuote, true);
    assert.equal(res.status, "QUOTE_REQUIRED");
  } finally {
    global.fetch = originalFetch;
  }
});

test("Ca lỗi: OSRM không phản hồi thì chuyển sang MANUAL_REVIEW thay vì crash", async () => {
  const originalFetch = global.fetch;
  const originalConsoleError = console.error;
  console.error = () => {};
  global.fetch = async () => ({ ok: false, status: 503 });

  try {
    const res = await calculateTravelEstimate({
      destinationCoordinates: { lat: 10.5, lon: 106.5 },
    });
    assert.equal(res.status, "QUOTE_REQUIRED");
    assert.equal(res.source, "MANUAL_REVIEW");
    assert.equal(res.requiresQuote, true);
  } finally {
    global.fetch = originalFetch;
    console.error = originalConsoleError;
  }
});

test("Ca lỗi: địa chỉ tự nhập không có tọa độ chuyển sang MANUAL_REVIEW", async () => {
  const res = await calculateTravelEstimate({ hasCustomLocation: true });
  assert.equal(res.status, "QUOTE_REQUIRED");
  assert.equal(res.source, "MANUAL_REVIEW");
});

test("Ca lỗi: mã khu vực không tồn tại hoặc thiếu đầu vào ném lỗi hợp lệ", async () => {
  await assert.rejects(
    () => calculateTravelEstimate({ destinationId: "ha-noi-khong-ho-tro" }),
    /Khu vực chụp không hợp lệ/,
  );
  await assert.rejects(
    () => calculateTravelEstimate({}),
    /Vui lòng cung cấp khu vực hoặc tọa độ địa điểm hợp lệ/,
  );
});
