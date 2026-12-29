import test from "node:test";
import assert from "node:assert/strict";
import dayjs from "dayjs";
import {
  normalizeBookingStatus,
  getStatusConfig,
  getBookingSchedulePhase,
  formatBookingCode,
  formatBookingCodeWithHash,
  normalizeBookingCodeInput,
  isValidBookingCodeInput,
  formatCustomerSessionLabel,
  RESCHEDULE_REASON_OPTIONS,
  getRescheduleReasonLabel,
  formatSignedCurrencyDelta,
  ADJUSTMENT_TYPE_META,
  ADMIN_STATUS_OPTIONS,
  CUSTOMER_STATUS_OPTIONS,
} from "../src/utils/bookingStatus.js";
import {
  TRAVEL_SURCHARGE_BANDS,
  FORECAST_LOCATIONS,
  DEFAULT_STUDIO_LOCATION,
  getBandForDistance,
  getLocationTierInfo,
  getReferenceTravelEstimate,
} from "../src/utils/shootingLocations.js";
import { convertSolar2Lunar, getLunarInfo } from "../src/utils/lunarSolar.js";
import {
  escapeHtml,
  isAllowedInternalPath,
  isAllowedExternalUrl,
  renderChatMarkdown,
} from "../src/utils/chatMarkdown.js";

test("bookingStatus: chuẩn hóa trạng thái 4+1 và tương thích ngược toàn bộ trạng thái legacy", () => {
  assert.equal(normalizeBookingStatus("REQUESTED"), "REQUESTED");
  assert.equal(normalizeBookingStatus("WAITING_PAYMENT"), "WAITING_PAYMENT");
  assert.equal(normalizeBookingStatus("CONTRACT_SENT"), "WAITING_PAYMENT");
  assert.equal(normalizeBookingStatus("PENDING"), "WAITING_PAYMENT");
  assert.equal(normalizeBookingStatus("CONFIRMED"), "CONFIRMED");
  assert.equal(normalizeBookingStatus("IN_PROGRESS"), "CONFIRMED");
  assert.equal(normalizeBookingStatus("DEPOSITED"), "CONFIRMED");
  assert.equal(normalizeBookingStatus("COMPLETED"), "COMPLETED");
  assert.equal(normalizeBookingStatus("CANCELED"), "CANCELED");
  assert.equal(normalizeBookingStatus("EXPIRED"), "CANCELED");
  assert.equal(normalizeBookingStatus("PAYMENT_FAILED"), "CANCELED");
  assert.equal(normalizeBookingStatus(""), "REQUESTED");

  assert.equal(getStatusConfig("CONFIRMED").text, "Đã chốt lịch");
  assert.equal(getStatusConfig("IN_PROGRESS").text, "Đã chốt lịch");
  assert.equal(ADMIN_STATUS_OPTIONS.some((o) => o.value === "IN_PROGRESS"), false);
  assert.equal(CUSTOMER_STATUS_OPTIONS.some((o) => o.value === "IN_PROGRESS"), false);
});

test("bookingStatus: tính tiến độ thời gian thực (Derived State) cho đơn CONFIRMED", () => {
  const now = Date.now();
  const h = 3600 * 1000;

  assert.equal(
    getBookingSchedulePhase({ status: "CONFIRMED", start_time: new Date(now + h), end_time: new Date(now + 4 * h) })?.key,
    "UPCOMING",
  );
  assert.equal(
    getBookingSchedulePhase({ status: "CONFIRMED", start_time: new Date(now - h), end_time: new Date(now + h) })?.key,
    "SHOOTING",
  );
  assert.equal(
    getBookingSchedulePhase({ status: "CONFIRMED", start_time: new Date(now - 5 * h), end_time: new Date(now - h) })?.key,
    "AWAITING_SETTLEMENT",
  );
  assert.equal(
    getBookingSchedulePhase({ status: "COMPLETED", start_time: new Date(now - h), end_time: new Date(now + h) }),
    null,
  );
  assert.equal(getBookingSchedulePhase({ status: "CONFIRMED" }), null);
});

test("shootingLocations: kiểm tra biên 7 bậc phụ thu và 20 điểm đến chuẩn từ Bến Tre", () => {
  assert.equal(TRAVEL_SURCHARGE_BANDS.length, 7);
  assert.equal(FORECAST_LOCATIONS.length, 20);
  assert.equal(DEFAULT_STUDIO_LOCATION.id, "ben-tre");

  assert.equal(getBandForDistance(0).surchargeAmount, 0);
  assert.equal(getBandForDistance(30).surchargeAmount, 0);
  assert.equal(getBandForDistance(30.1).surchargeAmount, 300000);
  assert.equal(getBandForDistance(70).surchargeAmount, 300000);
  assert.equal(getBandForDistance(71).surchargeAmount, 500000);
  assert.equal(getBandForDistance(100).surchargeAmount, 500000);
  assert.equal(getBandForDistance(101).surchargeAmount, 800000);
  assert.equal(getBandForDistance(150).surchargeAmount, 800000);
  assert.equal(getBandForDistance(151).surchargeAmount, 1200000);
  assert.equal(getBandForDistance(200).surchargeAmount, 1200000);
  assert.equal(getBandForDistance(201).surchargeAmount, 1500000);
  assert.equal(getBandForDistance(250).surchargeAmount, 1500000);
  assert.equal(getBandForDistance(251).requiresQuote, true);
  assert.equal(getBandForDistance("abc"), null);

  const hcm = getLocationTierInfo("TP.HCM");
  assert.equal(hcm.id, "ho-chi-minh");
  assert.equal(getReferenceTravelEstimate(hcm).surchargeAmount, 500000);

  const dalat = getLocationTierInfo("Đà Lạt") || FORECAST_LOCATIONS.find((d) => d.id === "lam-dong-da-lat");
  assert.equal(getReferenceTravelEstimate(dalat).requiresQuote, true);
});

test("lunarSolar: quy đổi Dương lịch -> Âm lịch Việt Nam và nhận diện lễ truyền thống", () => {
  // 17/02/2026 là Mùng 1 Tết Nguyên Đán Bính Ngọ (1/1/2026 ÂL)
  const tet2026 = convertSolar2Lunar(17, 2, 2026);
  assert.equal(tet2026.day, 1);
  assert.equal(tet2026.month, 1);
  assert.equal(tet2026.year, 2026);

  // 16/02/2026 vẫn thuộc tháng Chạp năm Ất Tỵ 2025 (29/12/2025 ÂL)
  const tatNien2025 = convertSolar2Lunar(16, 2, 2026);
  assert.equal(tatNien2025.month, 12);
  assert.equal(tatNien2025.year, 2025);

  // 25/09/2026 là Tết Trung Thu (15/8/2026 ÂL)
  const trungThu2026 = getLunarInfo(dayjs("2026-09-25"));
  assert.equal(trungThu2026.isFullMoon, true);
  assert.equal(trungThu2026.holidayName, "Tết Trung Thu (Rằm tháng 8)");
  assert.equal(trungThu2026.year, 2026);

  const lunarInfo = getLunarInfo(dayjs("2026-02-17"));
  assert.equal(lunarInfo.isFirstDayOfMonth, true);
  assert.equal(lunarInfo.holidayName, "Mùng 1 Tết Nguyên Đán");
  assert.equal(lunarInfo.shortLabel, "1/1");

  // Ca lỗi: đầu vào không hợp lệ trả về null
  assert.equal(getLunarInfo(null), null);
  assert.equal(getLunarInfo(dayjs("invalid-date")), null);
});

test("bookingStatus: chuẩn hóa mã đơn có logic (CHSYYMMDDSTT) và tương thích ngược đơn cũ 8 ký tự", () => {
  const sampleId = "679a8f12c34b567890abcdef";
  assert.equal(formatBookingCode(sampleId), "90ABCDEF");
  assert.equal(formatBookingCodeWithHash(sampleId), "#90ABCDEF");
  assert.equal(formatBookingCode({ _id: sampleId }), "90ABCDEF");
  assert.equal(formatBookingCodeWithHash({ _id: sampleId, booking_code: "chs261227001" }), "#CHS261227001");
  assert.equal(formatBookingCode("CHS261227001"), "CHS261227001");
  assert.equal(formatBookingCodeWithHash("#CHS261227001"), "#CHS261227001");
  assert.equal(normalizeBookingCodeInput(" #chs-261227-001 "), "CHS261227001");
  assert.equal(isValidBookingCodeInput("#CHS261227001"), true);
  assert.equal(isValidBookingCodeInput("90ABCDEF"), true);
  assert.equal(isValidBookingCodeInput("XYZ"), false);
  assert.equal(formatBookingCode(""), "");
  assert.equal(formatBookingCodeWithHash(undefined), "");
});

test("bookingStatus: formatCustomerSessionLabel đồng bộ giờ chụp hiển thị cho khách & không lộ giờ đi lại nội bộ", () => {
  assert.equal(
    formatCustomerSessionLabel({ shooting_session: null }),
    "Studio sẽ liên hệ để tư vấn và chốt buổi/giờ",
  );
  // 13:00 - 20:00 VN (đã cộng +3h đi lại trên Thời khóa biểu), tắt use_custom_time_on_contract -> hiện giờ buổi chuẩn
  assert.equal(
    formatCustomerSessionLabel({
      shooting_session: "AFTERNOON",
      start_time: "2027-04-10T06:00:00.000Z",
      end_time: "2027-04-10T13:00:00.000Z",
      use_custom_time_on_contract: false,
    }),
    "Buổi chiều (13:00 – 17:00)",
  );
  // Bật use_custom_time_on_contract -> hiện đúng giờ tùy chỉnh
  assert.equal(
    formatCustomerSessionLabel({
      shooting_session: "MORNING",
      start_time: "2027-04-10T00:30:00.000Z",
      end_time: "2027-04-10T04:30:00.000Z",
      use_custom_time_on_contract: true,
    }),
    "Buổi sáng (07:30 – 11:30)",
  );
  // Buổi CUSTOM -> luôn hiện khung giờ riêng
  assert.equal(
    formatCustomerSessionLabel({
      shooting_session: "CUSTOM",
      start_time: "2027-04-10T02:00:00.000Z",
      end_time: "2027-04-10T05:30:00.000Z",
      use_custom_time_on_contract: false,
    }),
    "Khung giờ riêng (09:00 – 12:30)",
  );
});

test("bookingStatus: helper phụ thu dời lịch & định dạng chênh lệch bảng kê phát sinh", () => {
  assert.equal(RESCHEDULE_REASON_OPTIONS.length, 3);
  assert.match(getRescheduleReasonLabel("WEATHER_FORCE_MAJEURE"), /Miễn phí \(0đ\)/);
  assert.equal(getRescheduleReasonLabel("CUSTOMER_REQUEST"), "Do khách hàng yêu cầu");
  assert.equal(getRescheduleReasonLabel("NONE"), "Không áp dụng");

  assert.equal(formatSignedCurrencyDelta(1500000), "+1.500.000đ");
  assert.equal(formatSignedCurrencyDelta(-500000), "-500.000đ");
  assert.equal(formatSignedCurrencyDelta(0), "0đ");

  assert.equal(ADJUSTMENT_TYPE_META.SERVICE_ADDED.tag, "Thêm gói");
  assert.equal(ADJUSTMENT_TYPE_META.SERVICE_REMOVED.tag, "Bớt gói");
  assert.equal(ADJUSTMENT_TYPE_META.RESCHEDULE_SURCHARGE.tag, "Phụ thu dời lịch");
});

test("chatMarkdown: chống XSS, chỉ cho phép route website hợp lệ và định dạng Markdown an toàn", () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");

  // Allowlist route nội bộ & kênh chính thức
  assert.equal(isAllowedInternalPath("/booking"), true);
  assert.equal(isAllowedInternalPath("/track-booking?code=CHS261227001"), true);
  assert.equal(isAllowedInternalPath("/faq#delivery-time"), true);
  assert.equal(isAllowedInternalPath("/camera-rental"), false);
  assert.equal(isAllowedInternalPath("/contract"), false);
  assert.equal(isAllowedInternalPath("//evil.com/phish"), false);
  assert.equal(isAllowedInternalPath("javascript:alert(1)"), false);

  assert.equal(isAllowedExternalUrl("https://zalo.me/0979767602"), true);
  assert.equal(isAllowedExternalUrl("https://www.facebook.com/caohienstudio"), true);
  assert.equal(isAllowedExternalUrl("https://evil.example.com"), false);
  assert.equal(isAllowedExternalUrl("http://zalo.me/0979767602"), false);

  const rendered = renderChatMarkdown(
    '### Hướng dẫn\nXem [Tra cứu đơn](/track-booking) hoặc [Nhắn Zalo](https://zalo.me/0979767602).\nMã đơn `#CHS261227001` — **quan trọng**.\n- [Link độc](javascript:alert(1))\n- [Trang đã xóa](/camera-rental)\n<script>alert("xss")</script>',
  );

  assert.match(rendered, /<strong>Hướng dẫn<\/strong>/);
  assert.match(rendered, /<a href="\/track-booking" data-internal-link="\/track-booking" class="ai-chat-link">Tra cứu đơn<\/a>/);
  assert.match(rendered, /<a href="https:\/\/zalo\.me\/0979767602" target="_blank" rel="noopener noreferrer" class="ai-chat-link">Nhắn Zalo<\/a>/);
  assert.match(rendered, /<code class="ai-chat-code">#CHS261227001<\/code>/);
  assert.match(rendered, /<strong>quan trọng<\/strong>/);
  assert.doesNotMatch(rendered, /javascript:/i);
  assert.doesNotMatch(rendered, /\/camera-rental/);
  assert.doesNotMatch(rendered, /<script>/i);
  assert.match(rendered, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
});
