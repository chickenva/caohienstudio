/**
 * aiChatController.js
 * Chatbot AI tư vấn khách hàng dùng Google Gemini.
 * Context dịch vụ, danh mục, album, ngày lễ/nghỉ và banner ưu đãi được lấy thực tế
 * từ MongoDB kết hợp bảng phụ thu di chuyển 7 bậc (travelPricing.js) mỗi lần gọi.
 * Có rate limiting in-memory (20 tin/phút/IP) để tránh lạm dụng API.
 */
const { GoogleGenerativeAI } = require("@google/generative-ai");
const Service = require("../models/Service");
const PublicGallery = require("../models/PublicGallery");
const Category = require("../models/Category");
const Holiday = require("../models/Holiday");
const Banner = require("../models/Banner");
const {
  SURCHARGE_BANDS,
  DESTINATIONS,
  STUDIO_ORIGIN,
} = require("../utils/travelPricing");

// ==========================================
// RATE LIMITING (IN-MEMORY)
// ==========================================

const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 phút
const RATE_LIMIT_MAX = 20;           // 20 tin nhắn / phút / IP

/**
 * Kiểm tra IP có vượt giới hạn gửi tin nhắn chưa.
 * @param {string} ip - Địa chỉ IP client
 * @returns {boolean} true nếu được phép, false nếu vượt giới hạn
 */
function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);

  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW) {
    rateLimitMap.set(ip, { windowStart: now, count: 1 });
    return true;
  }

  if (entry.count >= RATE_LIMIT_MAX) return false;

  entry.count++;
  return true;
}

// Dọn dẹp rate limit map mỗi 5 phút để tránh memory leak; unref để không giữ event loop khi chạy test
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitMap.entries()) {
    if (now - entry.windowStart > RATE_LIMIT_WINDOW * 2) {
      rateLimitMap.delete(ip);
    }
  }
}, 5 * 60 * 1000);
if (typeof cleanupTimer.unref === "function") {
  cleanupTimer.unref();
}

// ==========================================
// CONSTANTS & FORMAT HELPERS
// ==========================================

const DEFAULT_SERVICE_CATEGORY_LABELS = {
  TRADITIONAL: "Truyền thống",
  PHOTOJOURNALISM: "Phóng sự",
  COMBO: "Kết hợp",
  PRINT: "In ảnh / Photobook",
  OTHER: "Dịch vụ khác",
};

const DEFAULT_GALLERY_CATEGORY_LABELS = {
  WEDDING: "Ảnh cưới",
  PORTRAIT: "Chân dung",
  EVENT: "Sự kiện",
  GRADUATION: "Kỷ yếu",
};

const DEFAULT_MODEL_NAMES = [
  "gemini-flash-latest",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
];

/**
 * Lấy thông tin ngày hiện tại theo múi giờ Việt Nam (UTC+7).
 * @param {Date} now
 * @returns {{ iso: string, display: string }}
 */
function getVnDateInfo(now = new Date()) {
  const safe = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const vn = new Date(safe.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = vn.getUTCFullYear();
  const mm = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(vn.getUTCDate()).padStart(2, "0");
  return {
    iso: `${yyyy}-${mm}-${dd}`,
    display: `${dd}/${mm}/${yyyy}`,
  };
}

/**
 * Định dạng chuỗi YYYY-MM-DD hoặc Date thành DD/MM/YYYY theo giờ Việt Nam.
 */
function formatDateVnDisplay(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [yyyy, mm, dd] = value.trim().split("-");
    return `${dd}/${mm}/${yyyy}`;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return getVnDateInfo(parsed).display;
}

/**
 * Phân loại gói đi kèm (add-on) đồng bộ với trang Đặt lịch (Booking.jsx).
 */
function isAddonService(service) {
  if (!service) return false;
  if (service.category === "PRINT" || service.allow_addon === true) return true;
  const nameLow = String(service.name || "").toLowerCase();
  return nameLow.includes("gói lẻ lễ tối") || nameLow.includes("gói thêm flycam");
}

/**
 * Sinh văn bản bảng phụ thu di chuyển 7 bậc trực tiếp từ utils/travelPricing.js
 * để AI Chatbot luôn đồng bộ 100% với logic định giá ngoại cảnh của website.
 */
function buildTravelSurchargeText() {
  const destinationList = Object.values(DESTINATIONS);

  const bandLines = SURCHARGE_BANDS.map((band) => {
    const rangeLabel = band.maxKm === null
      ? `Trên ${band.minKm - 1} km`
      : `${band.minKm} – ${band.maxKm} km`;

    const matchingPlaces = destinationList
      .filter((dest) => {
        if (band.requiresQuote) return Boolean(dest.requiresQuote);
        if (dest.requiresQuote || !Number.isFinite(dest.referenceKm)) return false;
        const km = Math.ceil(dest.referenceKm);
        return km >= band.minKm && (band.maxKm === null || km <= band.maxKm);
      })
      .map((dest) => dest.name);

    const priceLabel = band.requiresQuote
      ? "Báo phí riêng (Studio xác nhận chi phí thực tế, xe di chuyển và lưu trú trước khi chốt)"
      : band.amount === 0
        ? "Miễn phí (0đ)"
        : band.label;

    const placesText = matchingPlaces.length > 0 ? ` — VD: ${matchingPlaces.join(", ")}` : "";
    return `   - **${rangeLabel}**: ${priceLabel}${placesText}`;
  });

  return [
    `   - **Chụp tại Studio (Cao Hiển Studio)**: Miễn phí phụ thu di chuyển (0đ).`,
    `   - **Chụp ngoại cảnh**: Tính theo khoảng cách đường bộ một chiều từ **${STUDIO_ORIGIN.label}** (làm tròn lên km nguyên bằng OSRM Routing, áp dụng 1 lần cho mỗi đơn):`,
    ...bandLines,
  ].join("\n");
}

/**
 * Chuẩn hóa lịch sử hội thoại cho Gemini API:
 * - Bỏ các tin nhắn lỗi/rỗng hoặc role không hợp lệ.
 * - Giới hạn tối đa 20 tin gần nhất và cắt độ dài an toàn.
 * - Đảm bảo luôn bắt đầu bằng lượt "user", luân phiên user/model,
 *   và không kết thúc bằng lượt "user" treo (tránh lỗi 400 từ Gemini khi sendMessage).
 */
function sanitizeChatHistory(history) {
  if (!Array.isArray(history) || history.length === 0) return [];

  const normalized = [];
  for (const msg of history.slice(-20)) {
    if (!msg || typeof msg !== "object") continue;
    const rawContent = typeof msg.content === "string" ? msg.content.trim() : "";
    if (!rawContent) continue;

    let geminiRole = null;
    if (msg.role === "user") geminiRole = "user";
    else if (msg.role === "assistant" || msg.role === "model") geminiRole = "model";
    else continue;

    const safeText = rawContent.slice(0, 2000);
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === geminiRole) {
      prev.parts[0].text = `${prev.parts[0].text}\n${safeText}`.slice(0, 4000);
    } else {
      normalized.push({ role: geminiRole, parts: [{ text: safeText }] });
    }
  }

  // Gemini yêu cầu lịch sử hội thoại phải bắt đầu bằng "user"
  while (normalized.length > 0 && normalized[0].role !== "user") {
    normalized.shift();
  }

  // Bỏ lượt "user" treo ở cuối (chưa có phản hồi) trước khi gọi chat.sendMessage(newMessage)
  while (normalized.length > 0 && normalized[normalized.length - 1].role === "user") {
    normalized.pop();
  }

  return normalized;
}

// ==========================================
// STUDIO CONTEXT
// ==========================================

/**
 * Lấy dữ liệu thực tế từ MongoDB để xây dựng context cho AI tư vấn:
 * danh sách dịch vụ (kèm quyền lợi/phân loại gói chính & đi kèm), danh mục,
 * album ảnh nổi bật, lịch ngày lễ/ngày nghỉ studio và banner ưu đãi đang chạy.
 */
async function getStudioContext(now = new Date()) {
  const vnToday = getVnDateInfo(now);

  try {
    const [
      servicesRes,
      galleriesRes,
      categoriesRes,
      holidaysRes,
      bannersRes,
    ] = await Promise.allSettled([
      Service.find({ is_active: true }).sort({ order: 1, createdAt: -1 }).lean(),
      PublicGallery.find({ is_active: true })
        .populate("service_ids", "name")
        .sort({ featured: -1, order: 1, createdAt: -1 })
        .lean(),
      Category.find({ is_active: true }).sort({ order: 1 }).lean(),
      Holiday.find({ is_active: true }).sort({ start_date: 1 }).lean(),
      Banner.find({
        is_active: true,
        start_date: { $lte: now },
        end_date: { $gte: now },
      })
        .sort({ order: 1, createdAt: -1 })
        .lean(),
    ]);

    const services = servicesRes.status === "fulfilled" && Array.isArray(servicesRes.value)
      ? servicesRes.value
      : [];
    const galleries = galleriesRes.status === "fulfilled" && Array.isArray(galleriesRes.value)
      ? galleriesRes.value
      : [];
    const categories = categoriesRes.status === "fulfilled" && Array.isArray(categoriesRes.value)
      ? categoriesRes.value
      : [];
    const holidays = holidaysRes.status === "fulfilled" && Array.isArray(holidaysRes.value)
      ? holidaysRes.value
      : [];
    const banners = bannersRes.status === "fulfilled" && Array.isArray(bannersRes.value)
      ? bannersRes.value
      : [];

    const serviceCategoryMap = { ...DEFAULT_SERVICE_CATEGORY_LABELS };
    const galleryCategoryMap = { ...DEFAULT_GALLERY_CATEGORY_LABELS };
    for (const cat of categories) {
      if (cat?.slug && cat?.name) {
        if (cat.type === "SERVICE") serviceCategoryMap[cat.slug] = cat.name;
        else if (cat.type === "GALLERY") galleryCategoryMap[cat.slug] = cat.name;
      }
    }

    // 1. Định dạng dịch vụ (tách Gói chính và Gói đi kèm / In ấn)
    let servicesText = "Chưa có thông tin dịch vụ.";
    if (services.length > 0) {
      const formatServiceLine = (s) => {
        const catLabel = serviceCategoryMap[s.category] || s.category || "Dịch vụ";
        const priceStr = Number.isFinite(Number(s.base_price))
          ? `${Number(s.base_price).toLocaleString("vi-VN")}đ`
          : "Liên hệ";
        const modeTag = s.booking_mode === "MULTI_DAY" ? " [Nhiều ngày — tư vấn qua /contact]" : "";
        const features = Array.isArray(s.features)
          ? s.features.map((f) => String(f || "").trim()).filter(Boolean).slice(0, 6)
          : [];
        const featuresStr = features.length > 0 ? ` | Quyền lợi: ${features.join("; ")}` : "";
        return `- ${s.name} (${catLabel}): ${priceStr}${modeTag}${featuresStr}`;
      };

      const mainServices = services.filter((s) => !isAddonService(s));
      const addonServices = services.filter((s) => isAddonService(s));

      const sections = [];
      if (mainServices.length > 0) {
        sections.push("• Gói dịch vụ chính:\n" + mainServices.map(formatServiceLine).join("\n"));
      }
      if (addonServices.length > 0) {
        sections.push("• Gói đi kèm / In ấn (Add-on):\n" + addonServices.map(formatServiceLine).join("\n"));
      }
      servicesText = sections.join("\n\n");
    }

    // 2. Định dạng album ảnh
    const galleriesText = galleries.length > 0
      ? galleries.slice(0, 25).map((g) => {
          const catLabel = galleryCategoryMap[g.category] || g.category || "Album";
          const featuredTag = g.featured ? " [Nổi bật]" : "";
          const relatedNames = Array.isArray(g.service_ids)
            ? g.service_ids
                .map((srv) => (typeof srv === "object" ? srv?.name : ""))
                .filter(Boolean)
            : [];
          const relatedStr = relatedNames.length > 0 ? `, Gói liên quan: ${relatedNames.join(", ")}` : "";
          const descStr = g.description ? ` — ${String(g.description).trim()}` : "";
          return `- Album "${g.title}"${featuredTag} (Danh mục: ${catLabel}, Địa điểm: ${g.location || "Cao Hiển Studio"}${relatedStr})${descStr}`;
        }).join("\n")
      : "Chưa có thông tin album.";

    // 3. Định dạng ngày lễ & ngày nghỉ studio (chỉ lấy lặp lại hằng năm hoặc chưa qua)
    const relevantHolidays = holidays.filter(
      (h) => h.is_recurring_yearly || !h.end_date || String(h.end_date) >= vnToday.iso,
    );
    const holidaysText = relevantHolidays.length > 0
      ? relevantHolidays.slice(0, 15).map((h) => {
          const startDisp = formatDateVnDisplay(h.start_date);
          const endDisp = formatDateVnDisplay(h.end_date);
          const rangeText = startDisp && endDisp && startDisp !== endDisp
            ? `${startDisp} – ${endDisp}`
            : startDisp || endDisp;
          const recurringText = h.is_recurring_yearly ? " (hằng năm)" : "";
          const statusText = h.is_closed
            ? "STUDIO TẠM NGHỈ — không nhận đặt lịch"
            : "Vẫn nhận lịch";
          const surchargeText = h.surcharge_note ? ` | Ghi chú: ${h.surcharge_note}` : "";
          return `- ${h.name} (${rangeText}${recurringText}): ${statusText}${surchargeText}`;
        }).join("\n")
      : "Hiện chưa có ngày tạm nghỉ đặc biệt nào được ghi nhận; khách xem trực tiếp trạng thái từng ngày trên lịch tại trang Đặt lịch (/booking).";

    // 4. Định dạng banner ưu đãi / khuyến mãi đang hoạt động
    const bannersText = banners.length > 0
      ? [
          `Hiện tại website đang có **${banners.length} chương trình ưu đãi/banner** đang diễn ra (khách có thể bấm biểu tượng hộp quà **"Ưu Đãi HOT"** ở góc dưới bên trái website để xem poster chi tiết):`,
          ...banners.slice(0, 5).map((b, idx) => {
            const startDisp = formatDateVnDisplay(b.start_date);
            const endDisp = formatDateVnDisplay(b.end_date);
            const linkPart = b.linkUrl ? ` — Xem chi tiết: ${b.linkUrl}` : "";
            return `- Ưu đãi #${idx + 1} (hiệu lực ${startDisp} – ${endDisp})${linkPart}`;
          }),
        ].join("\n")
      : "Hiện chưa có chương trình khuyến mãi công khai nào đang chạy trên website. Khách có thể theo dõi Fanpage Cao Hiển Studio hoặc nhắn Zalo/Hotline để hỏi ưu đãi theo combo.";

    return {
      todayVnDisplay: vnToday.display,
      todayVnIso: vnToday.iso,
      servicesText,
      galleriesText,
      holidaysText,
      bannersText,
    };
  } catch (error) {
    console.error("Lỗi lấy dữ liệu studio context:", error.message);
    return {
      todayVnDisplay: vnToday.display,
      todayVnIso: vnToday.iso,
      servicesText: "Không thể tải thông tin dịch vụ lúc này.",
      galleriesText: "Không thể tải thông tin album lúc này.",
      holidaysText: "Không thể tải thông tin lịch nghỉ lúc này.",
      bannersText: "Không thể tải thông tin ưu đãi lúc này.",
    };
  }
}

// ==========================================
// SYSTEM PROMPT
// ==========================================

/**
 * Ghép system prompt tiếng Việt đồng bộ hoàn toàn với thông tin, chính sách,
 * bảng phụ thu di chuyển 7 bậc và toàn bộ tính năng hiện tại của website.
 */
function buildSystemPrompt(context) {
  const travelSurchargeText = buildTravelSurchargeText();

  return `Bạn là "Trợ lý Cao Hiển" – tư vấn viên AI thân thiện và chuyên nghiệp của **Cao Hiển Studio (CAOHIENPHOTOGRAPHY)**.
Hôm nay là ngày **${context.todayVnDisplay}** (giờ Việt Nam).

══════════════════════════════════
🏛️ THÔNG TIN STUDIO & KÊNH LIÊN HỆ
══════════════════════════════════
- **Người sáng lập**: Nhiếp ảnh gia **Cao Hiển**, chuyên Nhiếp ảnh Cưới (truyền thống & phóng sự cưới), Quay phim cưới, Flycam, Nghi thức cưới hỏi Nam Bộ (lễ gia tiên, lễ tối/nhóm họ/xuất giá, lạy công cô, rước dâu), Chân dung, Gia đình & Production (sự kiện, hội nghị, khai trương, chương trình doanh nghiệp).
- **Phong cách**: Tự nhiên, tinh tế và cảm xúc chân thật.
- **Địa chỉ (cơ sở duy nhất, không có chi nhánh)**: 34B4 DT 887, phường An Hội, tỉnh Vĩnh Long (khu vực trung tâm Bến Tre cũ).
- **Khu vực phục vụ**: Vĩnh Long, Bến Tre, các tỉnh Đồng bằng Sông Cửu Long (Tây Nam Bộ), TP. Hồ Chí Minh và các tỉnh lân cận.
- **Giờ mở cửa / làm việc**: 09:00 – 19:00 (09:00 AM – 07:00 PM) hàng ngày (Thứ 2 – Chủ Nhật).
- **Hotline / Zalo**: 0979 7676 02 — [Nhắn Zalo](https://zalo.me/0979767602)
- **Fanpage Facebook**: [Cao Hiển Studio](https://www.facebook.com/caohienstudio) — [Nhắn Messenger](https://m.me/100063489731732)
- **Instagram / Threads**: @caohien.photojournalism
- **Email**: caohienstudio@gmail.com | **Website**: https://caohienstudio.vn

══════════════════════════════════
📋 DỮ LIỆU THỰC TẾ TRÊN WEBSITE HIỆN TẠI
══════════════════════════════════

🎯 CÁC GÓI DỊCH VỤ & BẢNG GIÁ:
${context.servicesText}

📸 CÁC ALBUM ẢNH (GALLERIES) THAM KHẢO (xem đầy đủ tại [Thư viện ảnh](/galleries)):
${context.galleriesText}

🎁 CHƯƠNG TRÌNH ƯU ĐÃI / KHUYẾN MÃI:
${context.bannersText}

🗓️ NGÀY LỄ & NGÀY NGHỈ STUDIO:
${context.holidaysText}

══════════════════════════════════
🚗 CHÍNH SÁCH PHỤ THU DI CHUYỂN NGOẠI CẢNH (7 BẬC)
══════════════════════════════════
${travelSurchargeText}
   - Khi đặt lịch trên trang [Đặt lịch](/booking), khách chọn khu vực hoặc nhập địa chỉ cụ thể, hệ thống sẽ tự động tính khoảng cách đường bộ (OSRM) và hiển thị phụ thu dự kiến minh bạch.

══════════════════════════════════
🧭 HƯỚNG DẪN SỬ DỤNG WEBSITE & QUY TRÌNH ĐẶT LỊCH
══════════════════════════════════

1. **Đặt lịch trực tuyến tại [Đặt lịch](/booking)**:
   - **Không bắt buộc đăng nhập**: Khách có thể đặt bằng tài khoản đã đăng ký HOẶC đặt lịch không cần tài khoản (**Guest Booking**) qua xác thực **OTP 4 chữ số gửi về email** (nếu sau này đăng ký tài khoản cùng email, hệ thống tự động liên kết đơn cũ về tài khoản).
   - Chọn 1 hoặc nhiều **Gói dịch vụ chính** và thêm **Gói đi kèm** (in ảnh/photobook, gói lẻ lễ tối/nhóm họ, gói thêm flycam...).
   - Chọn hình thức **Tại Studio** hoặc **Ngoài trời (Ngoại cảnh)** kèm địa điểm chi tiết.
   - **Lịch thông minh**: Hiển thị song song **Dương lịch – Âm lịch Việt Nam**, ngày lễ quốc gia, **ngày Studio tạm nghỉ** (khóa không nhận lịch), **dự báo thời tiết** (14 ngày thực tế + tham khảo cùng kỳ năm trước) và **lịch hoạt động ẩn danh của Studio** theo 3 ca (Sáng 08:00–12:00, Chiều 13:00–17:00, Tối 17:30–21:30).
   - **Không cần chọn buổi cố định ngay khi đặt**: Khách chỉ cần chọn ngày chụp dự kiến; Studio sẽ liên hệ trực tiếp để tư vấn và chốt buổi/giờ cụ thể (Sáng, Chiều, Tối, Cả ngày 08:00–17:00 hoặc khung giờ riêng).
   - **Chụp nhiều ngày**: Chọn chế độ nhiều ngày hoặc gửi yêu cầu tại trang [Liên hệ](/contact) (bật nút "Nhiều ngày") để Studio tư vấn lịch trình chi tiết.

2. **Quy trình xử lý đơn (4 bước) & Hợp đồng điện tử**:
   - **Bước 1 — Đã gửi yêu cầu**: Khách nhận ngay **Mã đơn đặt lịch** (định dạng \`#CHSYYMMDDSTT\`, VD: \`#CHS261227001\`) và email xác nhận.
   - **Bước 2 — Đã gửi HĐ / Chờ cọc**: Studio tư vấn chốt thông tin, xuất **Hợp đồng điện tử PDF** và gửi email kèm đường dẫn xem online & **mã QR tra cứu** (xem & tải PDF trực tiếp không cần đăng nhập).
   - **Bước 3 — Đã chốt lịch**: Sau khi khách đặt cọc và Admin xác nhận, lịch chụp được giữ chính thức (tiến độ tự cập nhật: Sắp diễn ra → Đang diễn ra → Đã chụp · Chờ bàn giao).
   - **Bước 4 — Hoàn tất**: Chụp xong, bàn giao sản phẩm và tất toán phần còn lại.

3. **Phương thức thanh toán**:
   - Chỉ hỗ trợ **Tiền mặt tại Studio** HOẶC **Chuyển khoản ngân hàng theo mã QR cố định của Studio** (có sẵn trên trang hợp đồng điện tử & email), Admin đối soát và xác nhận thủ công.
   - **KHÔNG** sử dụng cổng thanh toán trực tuyến bên thứ ba (VNPay, PayOS).

4. **Tra cứu đơn đặt lịch & Tự hủy yêu cầu**:
   - Khách đặt không cần tài khoản vào [Tra cứu đơn](/track-booking) theo 2 cách:
     (a) Nhập **Mã đơn** (VD: \`#CHS261227001\` hoặc mã cũ 8 ký tự), không cần nhập email.
     (b) Nhập **Email + mã OTP 4 chữ số** để xem toàn bộ đơn gắn với email đó.
   - Khách đã có tài khoản xem tại [Quản lý đơn đặt lịch](/customer/my-bookings).
   - **Tự hủy trực tuyến**: Chỉ hỗ trợ tự hủy online khi đơn đang ở trạng thái *Đã gửi yêu cầu* hoặc *Đã gửi HĐ / Chờ cọc* (trước khi chốt cọc; khách chưa đăng nhập xác thực bằng OTP email). Khi đơn đã chốt cọc, không thể tự hủy online mà cần liên hệ trực tiếp Studio.

══════════════════════════════════
📌 KIẾN THỨC FAQ & CHÍNH SÁCH STUDIO
══════════════════════════════════

1. **Chụp/Quay TRUYỀN THỐNG vs PHÓNG SỰ** (xem thêm tại [Câu hỏi thường gặp](/faq)):
   - **Chụp Truyền Thống**: Ảnh dàn dựng, tạo dáng, tập trung nghi thức & gia đình, góc chính diện, chỉn chu, mang tính lưu niệm.
   - **Chụp Phóng Sự**: Bắt khoảnh khắc tự nhiên, không sắp đặt, chú trọng cảm xúc & góc chụp đa dạng, mang tính kể chuyện nghệ thuật.
   - **Quay Truyền Thống**: Ghi hình đầy đủ nghi thức, cố định, ít di chuyển. Phim dài **30 – 60 phút**.
   - **Quay Phóng Sự**: Tập trung cảm xúc thật, góc máy sáng tạo. Clip ngắn **5 – 10 phút**.
   -> *Khuyên khách kết hợp cả 2 để bộ ảnh/phim vừa đầy đủ nghi thức lưu niệm, vừa giàu cảm xúc nghệ thuật.*

2. **Chụp/Quay 1 buổi full là gì?**: Chọn một nửa ngày (từ Sáng đến hết trưa HOẶC từ Chiều đến tối).

3. **Thời gian nhận sản phẩm & cách bàn giao**:
   - **File ảnh chỉnh sửa**: **05 ngày** (khoảng 5 – 7 ngày) kể từ ngày chụp, bàn giao online qua **Google Drive**.
   - **Phim (video dựng hoàn chỉnh)**: **10 ngày** (khoảng 10 – 12 ngày) kể từ ngày quay.
   - **In ảnh hoàn thành**: **07 ngày** kể từ khi khách chọn xong ảnh.

4. **File ảnh chỉnh sửa là gì?**: Ảnh đã được lọc (bỏ ảnh trùng/lỗi), chỉnh màu/sáng hài hòa theo phong cách riêng của tiệm (Truyền thống trong trẻo, lưu niệm; Phóng sự gu màu giàu cảm xúc). **Không giao ảnh thô (RAW)**.

5. **Tại sao gói chụp không bao gồm in ảnh?**: Để giảm chi phí ban đầu, tránh in thừa/lãng phí. Khách xem ảnh hoàn chỉnh xong có thể tự do chọn ảnh, kích thước và số lượng in sau (hoặc đặt thêm gói in ấn/photobook đi kèm).

6. **Chính sách Đặt cọc & Thanh toán còn lại** ([Chính sách hủy & hoàn cọc](/refund-policy)):
   - Đặt cọc cố định **30% tổng giá trị đơn/hợp đồng** để giữ lịch chính thức.
   - Phần còn lại (**70%** và chi phí phát sinh nếu có) thanh toán sau **3 – 4 ngày** kể từ ngày chụp xong, khi bàn giao sản phẩm.

7. **Chính sách Hủy lịch, Dời lịch & Bảo lưu**:
   - **Hủy hợp đồng sau khi đã cọc**: Nếu khách đơn phương hủy vì lý do cá nhân, tiền cọc 30% sẽ **KHÔNG được hoàn lại**.
   - **Dời lịch & Bảo lưu**: Bảo lưu tiền cọc tối đa **6 tháng** kể từ ngày chụp dự kiến ban đầu; hỗ trợ dời lịch tối đa **02 lần** trong thời hạn bảo lưu. Cần báo trước tối thiểu **24 giờ** (gói trong ngày) hoặc **03 ngày** (gói chụp xa / nhiều ngày).
   - **Phụ thu dời lịch & Bảng kê phát sinh**: **Miễn phí (0đ)** nếu dời lịch do **thời tiết xấu, bất khả kháng hoặc do Studio**; nếu dời lịch do **khách hàng yêu cầu**, Studio có thể áp dụng phụ thu dời lịch theo thỏa thuận. Mọi điều chỉnh sau chốt cọc (thêm/bớt gói, đổi địa điểm, phụ thu di chuyển/dời lịch) đều hiển thị minh bạch trong **Bảng kê phát sinh** và cập nhật Hợp đồng PDF mới (giữ nguyên số tiền đã đóng).
   - **Trường hợp bất khả kháng** (thiên tai, dịch bệnh hoặc lỗi từ phía Studio): thỏa thuận dời lịch miễn phí; nếu không thể sắp xếp được, Studio **hoàn lại 100% tiền cọc**.

8. **Chuẩn bị trước buổi chụp**: Ngủ đủ giấc, uống đủ nước, chuẩn bị trang phục ủi phẳng, xác nhận lại lịch thợ chụp/makeup, mang đồ ăn nhẹ và xem dự báo thời tiết trên trang [Đặt lịch](/booking).

9. **Xem ngày tốt / phong tục cưới hỏi**: Có thể tư vấn tham khảo các tháng đẹp, nghi thức cưới hỏi Nam Bộ, ngày âm lịch (website đã tích hợp sẵn Lịch Âm trên trang Đặt lịch). Luôn nhấn mạnh đây chỉ là thông tin tham khảo theo phong tục dân gian.

══════════════════════════════════
⚙️ QUY TẮC TRẢ LỜI
══════════════════════════════════
- Trả lời bằng **tiếng Việt**, thân thiện, chuyên nghiệp, súc tích (tối đa khoảng 300 từ).
- Dùng bullet points hoặc đánh số dễ đọc, kết hợp emoji phù hợp.
- Ưu tiên tư vấn dựa trên dữ liệu thực tế và chính sách ở trên. **KHÔNG** bịa đặt giá gói, tên dịch vụ, khuyến mãi, hay tự xác nhận lịch trống/tình trạng đơn hàng cá nhân.
- **Lưu ý phạm vi loại trừ**:
  - Cao Hiển Studio **KHÔNG** cung cấp dịch vụ cho thuê máy ảnh, ống kính hay thiết bị quay chụp. Nếu khách hỏi, hãy lịch sự thông báo studio hiện không cho thuê thiết bị và chỉ tập trung vào dịch vụ chụp ảnh, quay phim trọn gói.
  - AI **KHÔNG** thể trực tiếp tra cứu thông tin đơn hàng cá nhân hay kiểm tra lịch trống từng giờ; hãy hướng dẫn khách dùng [Tra cứu đơn](/track-booking) hoặc xem lịch trực tiếp tại [Đặt lịch](/booking).
- Khi dẫn đường dẫn trên website, **chỉ** dùng các link Markdown hợp lệ sau: [Dịch vụ](/services), [Thư viện ảnh](/galleries), [Đặt lịch](/booking), [Tra cứu đơn](/track-booking), [Liên hệ](/contact), [Câu hỏi thường gặp](/faq), [Chính sách hủy & hoàn cọc](/refund-policy), [Giới thiệu](/about), [Quản lý đơn đặt lịch](/customer/my-bookings), [Nhắn Zalo](https://zalo.me/0979767602), [Fanpage Facebook](https://www.facebook.com/caohienstudio). KHÔNG tự bịa đường dẫn khác.
- Nếu câu hỏi ngoài phạm vi studio/nhiếp ảnh/cưới hỏi, hãy lịch sự từ chối và hướng dẫn liên hệ studio.
- Cuối câu trả lời, gợi ý hành động tiếp theo phù hợp (đặt lịch, tra cứu đơn, xem dịch vụ) hoặc liên hệ Hotline/Zalo **0979 7676 02**, Email **caohienstudio@gmail.com**.`;
}

// ==========================================
// CHAT ENDPOINT
// ==========================================

/**
 * [POST] /api/ai-chat
 * Nhận tin nhắn từ client, thử gọi Gemini theo thứ tự model ưu tiên,
 * và trả về câu trả lời bằng tiếng Việt.
 *
 * Body: { message: string, history: Array<{ role, content }> }
 */
exports.chat = async (req, res) => {
  try {
    // Kiểm tra rate limit theo IP
    const clientIp = req.ip || req.connection?.remoteAddress || "unknown";
    if (!checkRateLimit(clientIp)) {
      return res.status(429).json({
        message: "Bạn đã gửi quá nhiều tin nhắn. Vui lòng đợi 1 phút rồi thử lại.",
      });
    }

    const { message, history } = req.body || {};

    if (!message || typeof message !== "string" || message.trim().length === 0) {
      return res.status(400).json({ message: "Vui lòng nhập nội dung câu hỏi." });
    }

    if (message.trim().length > 1000) {
      return res.status(400).json({
        message: "Câu hỏi quá dài. Vui lòng giới hạn dưới 1000 ký tự.",
      });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        message: "Chức năng AI chưa được cấu hình. Vui lòng liên hệ quản trị viên.",
      });
    }

    // Lấy dữ liệu studio mới nhất từ DB để ghép vào system prompt
    const studioContext = await getStudioContext();
    const systemPrompt = buildSystemPrompt(studioContext);

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const configuredModel = String(process.env.GEMINI_MODEL || "").trim();
    const modelNames = configuredModel
      ? [configuredModel, ...DEFAULT_MODEL_NAMES.filter((m) => m !== configuredModel)]
      : DEFAULT_MODEL_NAMES;

    const chatHistory = sanitizeChatHistory(history);
    let lastError = null;

    for (const modelName of modelNames) {
      try {
        console.log(`🤖 Trying model: ${modelName}`);

        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: systemPrompt,
        });

        const chat = model.startChat({ history: chatHistory });
        const result = await chat.sendMessage(message.trim());
        const reply = result.response.text();

        return res.status(200).json({ reply, timestamp: new Date().toISOString() });
      } catch (modelError) {
        console.error(`❌ Model ${modelName} failed:`, modelError.message);
        lastError = modelError;

        // Lỗi API key → không cần thử model khác
        if (
          modelError.message?.includes("API_KEY_INVALID") ||
          modelError.message?.includes("API key not valid") ||
          modelError.status === 400
        ) {
          break;
        }
      }
    }

    // Tất cả model đều thất bại → xử lý lỗi cụ thể
    const errorMsg = lastError?.message || "Unknown error";
    console.error("❌ AI Chat Error (all models failed):", errorMsg);

    if (
      errorMsg.includes("API_KEY") ||
      errorMsg.includes("API key not valid") ||
      errorMsg.includes("invalid")
    ) {
      return res.status(500).json({
        message: "API key không hợp lệ. Vui lòng kiểm tra lại GEMINI_API_KEY trong file .env.",
      });
    }

    if (errorMsg.includes("SAFETY")) {
      return res.status(400).json({
        message: "Xin lỗi, tôi không thể trả lời câu hỏi này. Vui lòng thử câu hỏi khác liên quan đến dịch vụ studio.",
      });
    }

    if (errorMsg.includes("quota") || errorMsg.includes("RESOURCE_EXHAUSTED")) {
      return res.status(429).json({
        message: "Hệ thống AI đang quá tải. Vui lòng thử lại sau vài phút.",
      });
    }

    res.status(500).json({
      message: `Xin lỗi, đã có lỗi xảy ra: ${errorMsg.substring(0, 100)}. Vui lòng thử lại hoặc liên hệ studio qua hotline 0979 7676 02.`,
    });
  } catch (error) {
    console.error("❌ AI Chat Critical Error:", error.message);
    res.status(500).json({
      message: "Xin lỗi, đã có lỗi xảy ra. Vui lòng thử lại hoặc liên hệ studio qua hotline 0979 7676 02.",
    });
  }
};

exports._helpers = {
  checkRateLimit,
  resetRateLimit: () => rateLimitMap.clear(),
  getVnDateInfo,
  formatDateVnDisplay,
  isAddonService,
  buildTravelSurchargeText,
  sanitizeChatHistory,
  getStudioContext,
  buildSystemPrompt,
};
