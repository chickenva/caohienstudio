/**
 * mailService.js
 * Tập hợp tất cả email transactional của hệ thống Cao Hiển Studio:
 *  1. Yêu cầu đặt lịch mới (Khách + Admin)
 *  2. Gửi hợp đồng + QR & hướng dẫn đặt cọc (Khách)
 *  3. Xác nhận đặt cọc thành công kèm chi tiết đơn (Khách)
 *  4. Hủy yêu cầu / hủy đơn hàng (Khách + Admin)
 *  5. Hoàn tất, dời lịch và nhắc lịch chụp tự động (Cron)
 * Gửi toàn bộ thư qua Resend REST API; template HTML đồng nhất với thương hiệu.
 */
const moment = require("moment");

const { sendMail } = require("./emailSender");
const {
  formatBookingCode,
  formatBookingCodeWithHash,
  formatTransferContent,
} = require("../utils/bookingCode");
const { resolveFrontendUrl } = require("../utils/frontendUrl");
const { formatShootingSessionForContract } = require("./contractTemplateService");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const getFrontendUrl = () => resolveFrontendUrl();

// Kiểm tra địa chỉ email có thể gửi ra ngoài (bỏ qua email rỗng hoặc email tạm nội bộ @caohienstudio.local)
const isDeliverableEmail = (email) => {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized || !EMAIL_REGEX.test(normalized)) return false;
  if (normalized.endsWith("@caohienstudio.local")) return false;
  return true;
};

// Ưu tiên CONTACT_RECEIVER_EMAIL (hộp thư nhận thông báo thực tế của studio), fallback về ADMIN_EMAIL
const getAdminNotificationEmail = () => {
  const contactEmail = String(process.env.CONTACT_RECEIVER_EMAIL || "").trim();
  if (isDeliverableEmail(contactEmail)) return contactEmail;
  const adminEmail = String(process.env.ADMIN_EMAIL || "").trim();
  if (isDeliverableEmail(adminEmail)) return adminEmail;
  return "";
};

// Escape HTML chống chèn mã độc từ tên khách, địa điểm, ghi chú
const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const formatMultilineHtml = (value) => escapeHtml(value).replace(/\r?\n/g, "<br/>");

// Định dạng ngày/giờ chuẩn giờ Việt Nam (UTC+7), tránh lệch 7 tiếng trên server Render (UTC).
const formatVnDate = (value, format = "DD/MM/YYYY") =>
  value ? moment(value).utcOffset(7).format(format) : "—";

const getServiceId = (service) => String(service?._id || service || "");

const formatMainServicesList = (booking) => {
  const mainList = Array.isArray(booking?.original_service_ids) && booking.original_service_ids.length > 0
    ? booking.original_service_ids.map((s) => (typeof s === "object" ? s?.name : null)).filter(Boolean)
    : (booking?.service_id?.name ? [booking.service_id.name] : []);
  if (mainList.length === 0) return "- Gói dịch vụ";
  return mainList.map((name) => `- ${escapeHtml(name)}`).join("<br/>");
};

const formatAddonServicesList = (booking) => {
  if (!Array.isArray(booking?.extra_service_ids) || booking.extra_service_ids.length === 0) {
    return "Không có";
  }
  const mainIds = new Set(
    [
      ...(Array.isArray(booking.original_service_ids) ? booking.original_service_ids : []),
      booking.service_id,
    ]
      .map(getServiceId)
      .filter(Boolean),
  );
  const addonNames = booking.extra_service_ids
    .filter((s) => !mainIds.has(getServiceId(s)))
    .map((s) => (typeof s === "object" ? s?.name : null))
    .filter(Boolean);
  if (addonNames.length === 0) return "Không có";
  return addonNames.map((name) => `+ ${escapeHtml(name)}`).join("<br/>");
};

// Định dạng tiền VND trong nội dung email.
const formatCurrency = (amount) =>
  new Intl.NumberFormat("vi-VN", {
    style: "currency",
    currency: "VND",
  }).format(Number(amount || 0));

// Chuyển mã trạng thái booking sang tiếng Việt dễ hiểu cho khách/admin.
const getStatusText = (status) => {
  const statusMap = {
    REQUESTED: "Đã gửi yêu cầu",
    CONTRACT_SENT: "Đã gửi HĐ / Chờ cọc",
    WAITING_PAYMENT: "Đã gửi HĐ / Chờ cọc",
    PENDING: "Chờ thanh toán",
    DEPOSITED: "Đã chốt lịch",
    CONFIRMED: "Đã chốt lịch",
    IN_PROGRESS: "Đã chốt lịch",
    COMPLETED: "Hoàn tất",
    CANCELED: "Đã hủy",
  };
  return statusMap[status] || status;
};

// Chuẩn hóa ảnh QR dạng data URL thành attachment CID để hiển thị ổn định trên Gmail/Outlook
const buildInlineQrAttachment = (qrCodeDataUrl, bookingCode) => {
  if (!qrCodeDataUrl || typeof qrCodeDataUrl !== "string") return null;
  const match = qrCodeDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  const contentType = match[1];
  const base64Content = match[2];
  const ext = contentType.split("/")[1] || "png";
  return {
    filename: `qr-hop-dong-${bookingCode}.${ext}`,
    content: base64Content,
    content_type: contentType,
    content_id: "contract-qr",
  };
};

// Khung HTML chung để các email cùng nhận diện thương hiệu Cao Hiển Studio.
const baseTemplate = (title, content) => `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f9f9f9; padding: 30px 15px;">
  <div style="max-width: 620px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 10px rgba(0,0,0,0.05);">
    <div style="background-color: #BFA16A; color: #ffffff; padding: 24px 25px; text-align: center;">
      <h2 style="margin: 0; font-size: 20px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px;">${escapeHtml(title)}</h2>
    </div>
    <div style="padding: 30px;">
      ${content}
    </div>
    <div style="background-color: #f1f1f1; padding: 20px; text-align: center; color: #888; font-size: 13px;">
      Email này được gửi tự động từ hệ thống website <br /> <strong>Cao Hiển Studio</strong>
    </div>
  </div>
</div>
`;

// Render bảng label/value dùng lại trong nhiều email.
const renderTable = (rows) => `
<table style="width: 100%; border-collapse: collapse; font-size: 15px;">
  ${rows
    .map(
      (row) => `
    <tr>
      <td style="padding: 8px 0; color: #666; width: 160px; vertical-align: top;">${row.label}:</td>
      <td style="padding: 8px 0; font-weight: 500; color: #222;">${row.value}</td>
    </tr>
  `,
    )
    .join("")}
</table>
`;

// Xây dựng danh sách dòng chi tiết đơn hàng thống nhất cho toàn bộ các email
const buildBookingDetailRows = (booking, options = {}) => {
  const {
    includeCustomer = false,
    customer = null,
    includeDeposit = false,
    depositLabel = "Tiền cọc quy định",
    includeStatus = true,
    statusColor = "#BFA16A",
    includeContractNote = true,
  } = options;

  const totalAmount = Number(booking?.total_amount || 0);
  const depositPercent = booking?.deposit_percent ?? 30;
  const depositAmount =
    booking?.deposit_amount !== undefined && booking?.deposit_amount !== null
      ? Number(booking.deposit_amount)
      : Math.round((totalAmount * depositPercent) / 100);

  const rows = [
    { label: "Mã đơn", value: `<strong>${formatBookingCodeWithHash(booking)}</strong>` },
  ];

  if (includeCustomer && customer) {
    const safeName = escapeHtml(customer.full_name || "Khách hàng");
    const safePhone = escapeHtml(customer.phone || "");
    const safeEmail = isDeliverableEmail(customer.email) ? escapeHtml(customer.email) : "";
    const contactParts = [
      safePhone ? `<a href="tel:${safePhone}" style="color: #222; text-decoration: none;">${safePhone}</a>` : "",
      safeEmail ? `<a href="mailto:${safeEmail}" style="color: #BFA16A; text-decoration: none;">${safeEmail}</a>` : "",
    ].filter(Boolean);
    rows.push({
      label: "Khách hàng",
      value: `${safeName}${contactParts.length ? `<br/>${contactParts.join(" | ")}` : ""}`,
    });
  }

  rows.push(
    { label: "Gói dịch vụ chính", value: formatMainServicesList(booking) },
    { label: "Gói đi kèm", value: formatAddonServicesList(booking) },
    {
      label: "Hình thức chụp",
      value: booking?.shooting_type === "OUTDOOR" ? "Chụp Ngoại cảnh" : "Chụp tại Studio",
    },
    { label: "Ngày chụp", value: formatVnDate(booking?.start_time, "DD/MM/YYYY") },
    {
      label: "Buổi / Giờ chụp",
      value: escapeHtml(formatShootingSessionForContract(booking, booking?.shooting_session)),
    },
    { label: "Địa điểm", value: escapeHtml(booking?.location || "Cao Hiển Studio") },
  );

  if (booking?.shooting_type === "OUTDOOR") {
    rows.push(
      {
        label: "Khoảng cách một chiều",
        value: booking.travel_distance_km != null ? `${booking.travel_distance_km} km` : "Studio xác nhận",
      },
      {
        label: "Phụ thu di chuyển",
        value:
          booking.travel_surcharge_status === "QUOTE_REQUIRED"
            ? "Studio xác nhận riêng"
            : formatCurrency(booking.travel_surcharge_amount || 0),
      },
    );
  }

  if (
    (booking?.reschedule_reason_type && booking.reschedule_reason_type !== "NONE") ||
    Number(booking?.reschedule_surcharge_amount || 0) > 0
  ) {
    const isWaived = booking.reschedule_reason_type === "WEATHER_FORCE_MAJEURE";
    const noteSuffix = booking.reschedule_reason_note
      ? ` (${escapeHtml(booking.reschedule_reason_note)})`
      : "";
    rows.push({
      label: "Phụ thu dời lịch",
      value: isWaived
        ? `<strong style="color:#389e0d;">Miễn phí (0 ₫)</strong> — Thời tiết xấu / Bất khả kháng / Do Studio${noteSuffix}`
        : `<strong>${formatCurrency(booking.reschedule_surcharge_amount || 0)}</strong> — Do khách hàng yêu cầu${noteSuffix}`,
    });
  }

  if (booking?.note && String(booking.note).trim()) {
    rows.push({
      label: "Ghi chú khách hàng",
      value: `<span style="font-style: italic; color: #555;">"${formatMultilineHtml(booking.note)}"</span>`,
    });
  }

  if (includeContractNote && booking?.contract_note && String(booking.contract_note).trim()) {
    rows.push({
      label: "Điều khoản hợp đồng",
      value: formatMultilineHtml(booking.contract_note),
    });
  }

  rows.push({ label: "Tổng giá trị", value: `<strong>${formatCurrency(totalAmount)}</strong>` });

  if (includeDeposit) {
    rows.push({
      label: `${depositLabel} (${depositPercent}%)`,
      value: `<strong style="color: #BFA16A;">${formatCurrency(depositAmount)}</strong>`,
    });
  }

  if (includeStatus) {
    rows.push({
      label: "Trạng thái",
      value: `<span style="color: ${statusColor}; font-weight: bold;">${escapeHtml(getStatusText(booking?.status))}</span>`,
    });
  }

  return rows;
};

// ==========================================
// 1. MỤC 1 — GỬI YÊU CẦU ĐẶT LỊCH (KHÁCH + ADMIN)
// ==========================================

/**
 * Gửi email xác nhận "Gửi yêu cầu đặt lịch thành công" cho Khách hàng (User/Guest).
 */
exports.sendBookingSuccessEmail = async (booking, customer) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    const bookingCode = formatBookingCode(booking);
    const trackingUrl = `${getFrontendUrl()}/track-booking?code=${encodeURIComponent(bookingCode)}`;

    const content = `
      <p style="font-size: 16px; margin-bottom: 16px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 22px;">
        Cảm ơn bạn đã gửi <strong>yêu cầu đặt lịch</strong> tại <strong>Cao Hiển Studio</strong>. Yêu cầu của bạn đã được hệ thống ghi nhận thành công với các thông tin chi tiết dưới đây:
      </p>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 0; margin-bottom: 10px;">Chi Tiết Yêu Cầu Đặt Lịch</h3>
      ${renderTable(
        buildBookingDetailRows(booking, {
          includeDeposit: true,
          depositLabel: "Tiền cọc dự kiến",
          includeContractNote: false,
        }),
      )}

      <div style="background-color: #f9f9f9; padding: 18px; border-radius: 8px; margin: 22px 0; text-align: center; border: 1px solid #eee;">
        <p style="margin: 0 0 12px 0; font-size: 14px; color: #555;">Bạn có thể theo dõi trạng thái hoặc hủy yêu cầu trực tuyến bằng mã đơn <strong>#${bookingCode}</strong>:</p>
        <a href="${trackingUrl}" style="display: inline-block; padding: 11px 24px; background-color: #BFA16A; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 14px;">Tra Cứu &amp; Theo Dõi Đơn Hàng</a>
      </div>

      <div style="background-color: #fcf9f2; border-left: 4px solid #BFA16A; padding: 15px; margin-top: 20px; border-radius: 4px;">
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #555;"><strong>Lưu ý:</strong> Đây mới là bước <strong>gửi yêu cầu đặt lịch</strong>, chưa phải đơn chốt chính thức và chưa phát sinh thanh toán.</p>
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #555;">Nhân viên Cao Hiển Studio sẽ sớm liên hệ trực tiếp qua điện thoại/Zalo để tư vấn, chốt buổi chụp và gửi hợp đồng trước khi bạn đặt cọc.</p>
        <p style="margin: 0; font-size: 14px; color: #555;">Nếu cần hỗ trợ gấp, vui lòng liên hệ Hotline <strong>0979 7676 02</strong> hoặc Fanpage Cao Hiển Studio.</p>
      </div>
    `;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject: `[Cao Hien Studio] Gửi yêu cầu đặt lịch thành công (Mã đơn: #${bookingCode})`,
      html: baseTemplate("Gửi Yêu Cầu Đặt Lịch Thành Công", content),
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email xác nhận yêu cầu đặt lịch cho khách:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

/**
 * Gửi email thông báo có Yêu cầu đặt lịch mới cho Admin (ADMIN_EMAIL).
 */
exports.sendBookingSuccessToAdminEmail = async (booking, customer) => {
  try {
    const adminEmail = getAdminNotificationEmail();
    if (!isDeliverableEmail(adminEmail)) {
      return { sent: false, skipped_reason: "NO_ADMIN_EMAIL" };
    }

    const customerInfo = customer || {
      full_name: booking.customer_full_name || "Khách hàng",
      email: booking.customer_email || "",
      phone: booking.customer_phone || "",
    };
    const bookingCode = formatBookingCode(booking);
    const adminDetailUrl = `${getFrontendUrl()}/admin/orders/${booking._id}`;

    const content = `
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 22px;">
        Hệ thống vừa ghi nhận một <strong>yêu cầu đặt lịch mới</strong> từ khách hàng <strong>${escapeHtml(customerInfo.full_name || "Khách hàng")}</strong>.
      </p>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 0; margin-bottom: 10px;">Thông Tin Yêu Cầu Đặt Lịch</h3>
      ${renderTable(
        buildBookingDetailRows(booking, {
          includeCustomer: true,
          customer: customerInfo,
          includeDeposit: true,
          depositLabel: "Tiền cọc dự kiến",
          includeContractNote: false,
        }),
      )}

      <div style="margin-top: 24px; text-align: center;">
        <a href="${adminDetailUrl}" style="display: inline-block; padding: 11px 24px; background-color: #2F2F2F; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 14px;">Mở Chi Tiết Đơn &amp; Lập Hợp Đồng</a>
      </div>
    `;

    await sendMail({
      to: adminEmail.trim(),
      subject: `[Cao Hien Studio - Admin] Yêu cầu đặt lịch mới (Mã đơn: #${bookingCode})`,
      html: baseTemplate("Có Yêu Cầu Đặt Lịch Mới", content),
    });
    return { sent: true, recipient: adminEmail.trim() };
  } catch (error) {
    console.error("Lỗi gửi email báo yêu cầu đặt lịch mới cho admin:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

// ==========================================
// 2. MỤC 2 & 4.1 — GỬI HỢP ĐỒNG + LINK/QR CHO KHÁCH
// ==========================================

/**
 * Gửi email chứa link hợp đồng, link PDF, mã QR inline và hướng dẫn đặt cọc cho khách hàng.
 * Nếu đơn đã CONFIRMED và Admin cập nhật lại hợp đồng (isUpdateAfterConfirmed = true),
 * chỉ gửi thông báo cập nhật hợp đồng mới mà không yêu cầu đặt cọc lại.
 */
exports.sendContractEmail = async (booking, customer, data = {}) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    const { contractLink, pdfUrl, qrCodeDataUrl, isUpdateAfterConfirmed = false } = data;
    const bookingCode = formatBookingCode(booking);
    const customerPhone = customer.phone || booking.customer_phone || "";
    const transferContent = formatTransferContent(booking, customerPhone);
    const totalAmount = Number(booking.total_amount || 0);
    const depositAmount =
      booking.deposit_amount !== undefined && booking.deposit_amount !== null
        ? Number(booking.deposit_amount)
        : Math.round((totalAmount * Number(booking.deposit_percent || 30)) / 100);

    const qrAttachment = buildInlineQrAttachment(qrCodeDataUrl, bookingCode);
    const attachments = qrAttachment ? [qrAttachment] : [];

    const qrBlock = qrAttachment
      ? `
        <div style="margin: 18px auto 16px auto; display: inline-block; padding: 12px; background: #ffffff; border: 1px solid #e8dcc8; border-radius: 10px;">
          <img src="cid:contract-qr" alt="Mã QR Hợp đồng #${bookingCode}" width="180" height="180" style="display: block; width: 180px; height: 180px;" />
          <p style="margin: 8px 0 0 0; font-size: 12px; color: #888;">Quét mã QR để mở nhanh hợp đồng trực tuyến</p>
        </div>
      `
      : "";

    const introText = isUpdateAfterConfirmed
      ? "Cao Hiển Studio vừa <strong>cập nhật lại hợp đồng</strong> theo thông tin mới nhất cho lịch chụp của bạn. Bạn có thể xem trực tuyến hoặc tải bản PDF bên dưới."
      : "Cao Hiển Studio đã chuẩn bị xong <strong>hợp đồng dịch vụ nhiếp ảnh</strong> cho lịch chụp của bạn. Vui lòng kiểm tra thông tin hợp đồng và hoàn tất đặt cọc để giữ lịch chính thức.";

    const paymentGuideBlock = isUpdateAfterConfirmed
      ? ""
      : `
      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 25px; margin-bottom: 10px;">Hướng Dẫn Thanh Toán Tiền Cọc</h3>
      <div style="background-color: #fffbe6; border-left: 4px solid #faad14; padding: 15px; margin-top: 10px; border-radius: 4px;">
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #555;">✅ <strong>Thanh toán tiền mặt:</strong> Trực tiếp tại Cao Hiển Studio.</p>
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #555;">✅ <strong>Chuyển khoản ngân hàng:</strong> Quét mã QR thanh toán trên trang hợp đồng trực tuyến.</p>
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #333;"><strong>Nội dung CK gợi ý:</strong> <code style="background:#f5f5f5;padding:2px 8px;border-radius:4px;font-size:13px;">${escapeHtml(transferContent)}</code></p>
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #555;">Số tiền cọc: <strong style="color: #BFA16A; font-size: 16px;">${formatCurrency(depositAmount)}</strong></p>
        <p style="margin: 0; font-size: 13px; color: #888;">Sau khi chuyển khoản, vui lòng gửi bill / ảnh màn hình giao dịch qua Zalo của Studio để đối soát và xác nhận giữ lịch chính thức.</p>
      </div>

      <div style="background-color: #fcf9f2; border-left: 4px solid #BFA16A; padding: 14px; margin-top: 16px; border-radius: 4px;">
        <p style="margin: 0; font-size: 13.5px; color: #7a5c1d;">Lưu ý: Lịch chụp chỉ được giữ chính thức sau khi Cao Hiển Studio xác nhận đã nhận tiền cọc.</p>
      </div>
    `;

    const content = `
      <p style="font-size: 16px; margin-bottom: 16px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 22px;">${introText}</p>

      <div style="background-color: #f9f9f9; padding: 22px 20px; border-radius: 8px; margin: 20px 0; text-align: center; border: 1px solid #eee;">
        <h3 style="color: #BFA16A; margin: 0 0 12px 0; font-size: 17px;">${isUpdateAfterConfirmed ? "Hợp đồng đã được cập nhật" : "Xem hợp đồng &amp; QR thanh toán"}</h3>
        ${qrBlock}
        <div style="margin-top: 8px;">
          <a href="${contractLink}" style="display: inline-block; padding: 12px 26px; background-color: #BFA16A; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 15px;">Xem Hợp Đồng Trực Tuyến</a>
        </div>
        ${pdfUrl ? `<p style="margin: 14px 0 0 0; font-size: 14px;"><a href="${pdfUrl}" style="color: #555; text-decoration: underline;">Tải xuống file PDF hợp đồng</a></p>` : ""}
      </div>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 24px; margin-bottom: 10px;">Chi Tiết Đơn Đặt Lịch</h3>
      ${renderTable(
        buildBookingDetailRows(booking, {
          includeDeposit: true,
          depositLabel: "Tiền cọc cần thanh toán",
        }),
      )}

      ${paymentGuideBlock}
    `;

    const title = isUpdateAfterConfirmed
      ? "Cập Nhật Hợp Đồng Dịch Vụ"
      : "Hợp Đồng Dịch Vụ Nhiếp Ảnh";
    const subject = isUpdateAfterConfirmed
      ? `[Cao Hien Studio] Cập nhật hợp đồng dịch vụ (Mã đơn: #${bookingCode})`
      : `[Cao Hien Studio] Hợp đồng & Hướng dẫn đặt cọc (Mã đơn: #${bookingCode})`;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject,
      html: baseTemplate(title, content),
      attachments,
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email hợp đồng:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

// ==========================================
// 3. MỤC 3 & 4.2 — XÁC NHẬN ĐẶT CỌC THÀNH CÔNG
// ==========================================

/**
 * Gửi email thông báo xác nhận đã nhận tiền cọc & chốt lịch chính thức kèm đầy đủ chi tiết đơn.
 */
exports.sendDepositConfirmedEmail = async (booking, customer, data = {}) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    const { contractLink, pdfUrl, payment_method, confirmedAmount } = data;
    const bookingCode = formatBookingCode(booking);
    const methodLabel =
      payment_method === "CASH"
        ? "Tiền mặt tại Studio"
        : payment_method === "TRANSFER"
          ? "Chuyển khoản ngân hàng"
          : "Thanh toán trực tiếp";
    const totalAmount = Number(booking.total_amount || 0);
    const paidAmount = Number(confirmedAmount || 0);
    const remainingAmount = Math.max(0, totalAmount - paidAmount);

    const remainingBlock =
      remainingAmount > 0
        ? `
      <div style="background-color: #e6f7ff; border-left: 4px solid #1890ff; padding: 15px; margin-top: 20px; border-radius: 4px;">
        <p style="margin: 0 0 6px 0; font-size: 14px; color: #0050b3;">Phần tiền còn lại (<strong>${formatCurrency(remainingAmount)}</strong>) sẽ được thanh toán sau 3–4 ngày kể từ ngày chụp (khi nhận ảnh gốc / sản phẩm).</p>
        <p style="margin: 0; font-size: 14px; color: #0050b3;">Hẹn gặp bạn vào ngày chụp! Vui lòng có mặt đúng giờ để buổi chụp diễn ra trọn vẹn nhất.</p>
      </div>
    `
        : `
      <div style="background-color: #f6ffed; border-left: 4px solid #52c41a; padding: 15px; margin-top: 20px; border-radius: 4px;">
        <p style="margin: 0 0 6px 0; font-size: 14px; color: #237804;"><strong>Đơn hàng của bạn đã được thanh toán đủ 100% giá trị.</strong></p>
        <p style="margin: 0; font-size: 14px; color: #237804;">Hẹn gặp bạn vào ngày chụp! Vui lòng có mặt đúng giờ để buổi chụp diễn ra trọn vẹn nhất.</p>
      </div>
    `;

    const content = `
      <p style="font-size: 16px; margin-bottom: 16px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 22px;">
        Cao Hiển Studio xác nhận đã nhận <strong>khoản thanh toán cọc</strong> cho lịch chụp của bạn. Lịch chụp đã được <strong>giữ chính thức</strong>!
      </p>

      <div style="background-color: #f6ffed; border: 1px solid #b7eb8f; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center;">
        <span style="font-size: 13px; color: #666; text-transform: uppercase; letter-spacing: 1px;">Trạng thái đơn</span>
        <h3 style="color: #52c41a; margin: 8px 0 0 0; font-size: 21px;">ĐẶT CỌC THÀNH CÔNG — ĐÃ CHỐT LỊCH</h3>
      </div>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 24px; margin-bottom: 10px;">Thông Tin Thanh Toán</h3>
      ${renderTable([
        { label: "Phương thức", value: methodLabel },
        { label: "Số tiền đã nhận", value: `<strong style="color:#389e0d;font-size:16px;">${formatCurrency(paidAmount)}</strong>` },
        { label: "Số tiền còn lại", value: `<strong style="color:${remainingAmount > 0 ? "#cf1322" : "#389e0d"};">${formatCurrency(remainingAmount)}</strong>` },
        { label: "Thời điểm ghi nhận", value: moment().utcOffset(7).format("HH:mm DD/MM/YYYY") },
      ])}

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 24px; margin-bottom: 10px;">Thông Tin Chi Tiết Đơn Đặt Lịch</h3>
      ${renderTable(
        buildBookingDetailRows(booking, {
          includeDeposit: true,
          depositLabel: "Tiền cọc quy định",
          statusColor: "#1677ff",
        }),
      )}

      ${contractLink ? `
      <div style="background-color: #f9f9f9; padding: 18px; border-radius: 8px; margin: 22px 0; text-align: center; border: 1px solid #eee;">
        <a href="${contractLink}" style="display: inline-block; padding: 11px 24px; background-color: #BFA16A; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold;">Xem Hợp Đồng Điện Tử</a>
        ${pdfUrl ? `<p style="margin: 12px 0 0 0; font-size: 14px;"><a href="${pdfUrl}" style="color: #555; text-decoration: underline;">Tải xuống PDF hợp đồng</a></p>` : ""}
      </div>
      ` : ""}

      ${remainingBlock}
    `;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject: `[Cao Hien Studio] Xác nhận đặt cọc thành công & Chốt lịch (Mã đơn: #${bookingCode})`,
      html: baseTemplate("Xác Nhận Đặt Cọc Thành Công", content),
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email xác nhận nhận cọc:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

/**
 * Gửi email thông báo "Cập nhật thông tin đơn đặt lịch & Hợp đồng mới" sau khi đơn đã CONFIRMED.
 * Gồm: Tóm tắt các mục vừa thay đổi (cũ -> mới), chi tiết đơn mới nhất, tài chính (Tổng / Đã cọc / Còn lại mới),
 * kèm mã QR inline, link xem hợp đồng trực tuyến và link tải file PDF mới.
 */
exports.sendBookingUpdatedContractEmail = async (booking, customer, data = {}) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    const { contractLink, pdfUrl, qrCodeDataUrl, paidAmount = 0, changes = [], adjustments = [] } = data;
    const bookingCode = formatBookingCode(booking);
    const totalAmount = Number(booking.total_amount || 0);
    const paid = Number(paidAmount || 0);
    const remainingAmount = Math.max(0, totalAmount - paid);

    const qrAttachment = buildInlineQrAttachment(qrCodeDataUrl, bookingCode);
    const attachments = qrAttachment ? [qrAttachment] : [];

    const validAdjustments = Array.isArray(adjustments)
      ? adjustments.filter((item) => item && item.label).slice(0, 15)
      : [];

    const validChanges = Array.isArray(changes)
      ? changes
          .filter((item) => item && item.label && (item.before !== undefined || item.after !== undefined))
          .slice(0, 12)
      : [];

    const formatDeltaBadge = (delta) => {
      const n = Number(delta || 0);
      if (!n) return "";
      if (n > 0) {
        return `<span style="color:#cf1322;font-weight:700;margin-left:6px;">(+${formatCurrency(n)})</span>`;
      }
      return `<span style="color:#389e0d;font-weight:700;margin-left:6px;">(-${formatCurrency(Math.abs(n))})</span>`;
    };

    const adjustmentsBlock =
      validAdjustments.length > 0
        ? `
      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 22px; margin-bottom: 10px;">Bảng Kê Phát Sinh &amp; Thay Đổi Chi Tiết</h3>
      <div style="background-color: #fcf9f2; border: 1px solid #eadcc2; border-radius: 8px; padding: 14px 16px; margin-bottom: 18px;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          ${validAdjustments
            .map((item) => {
              const valueHtml = item.detail
                ? `<strong>${escapeHtml(item.detail)}</strong>${formatDeltaBadge(item.amount_delta)}`
                : item.before || item.after
                  ? `<span style="color:#999;text-decoration:line-through;">${escapeHtml(item.before || "Không có")}</span><span style="color:#BFA16A;font-weight:bold;margin:0 6px;">&rarr;</span><strong style="color:#222;">${escapeHtml(item.after || "Không có")}</strong>${formatDeltaBadge(item.amount_delta)}`
                  : formatDeltaBadge(item.amount_delta);
              return `
            <tr>
              <td style="padding: 6px 0; color: #666; width: 170px; vertical-align: top;">${escapeHtml(item.label)}:</td>
              <td style="padding: 6px 0; color: #222;">${valueHtml}</td>
            </tr>
          `;
            })
            .join("")}
        </table>
      </div>
    `
        : "";

    const changesBlock =
      !adjustmentsBlock && validChanges.length > 0
        ? `
      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 22px; margin-bottom: 10px;">Nội Dung Vừa Thay Đổi</h3>
      <div style="background-color: #fcf9f2; border: 1px solid #eadcc2; border-radius: 8px; padding: 14px 16px; margin-bottom: 18px;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          ${validChanges
            .map(
              (c) => `
            <tr>
              <td style="padding: 6px 0; color: #666; width: 150px; vertical-align: top;">${escapeHtml(c.label)}:</td>
              <td style="padding: 6px 0; color: #222;">
                <span style="color: #999; text-decoration: line-through;">${escapeHtml(c.before || "Không có")}</span>
                <span style="color: #BFA16A; font-weight: bold; margin: 0 6px;">&rarr;</span>
                <strong style="color: #222;">${escapeHtml(c.after || "Không có")}</strong>
              </td>
            </tr>
          `,
            )
            .join("")}
        </table>
      </div>
    `
        : "";

    const qrBlock = qrAttachment
      ? `
        <div style="margin: 16px auto 14px auto; display: inline-block; padding: 12px; background: #ffffff; border: 1px solid #e8dcc8; border-radius: 10px;">
          <img src="cid:contract-qr" alt="Mã QR Hợp đồng mới #${bookingCode}" width="172" height="172" style="display: block; width: 172px; height: 172px;" />
          <p style="margin: 8px 0 0 0; font-size: 12px; color: #888;">Quét mã QR để xem hợp đồng mới nhất</p>
        </div>
      `
      : "";

    const remainingNote =
      remainingAmount > 0
        ? `
      <div style="background-color: #e6f7ff; border-left: 4px solid #1890ff; padding: 14px 16px; margin-top: 20px; border-radius: 4px;">
        <p style="margin: 0 0 6px 0; font-size: 14px; color: #0050b3;">Khoản tiền cọc đã đóng của bạn vẫn được giữ nguyên (<strong>${formatCurrency(paid)}</strong>). Phần còn lại (<strong>${formatCurrency(remainingAmount)}</strong>) sẽ thanh toán sau 3–4 ngày kể từ ngày chụp (khi bàn giao ảnh gốc).</p>
        <p style="margin: 0; font-size: 13.5px; color: #0050b3;">Nếu cần trao đổi thêm, vui lòng liên hệ Hotline <strong>0979 7676 02</strong> hoặc Fanpage Cao Hiển Studio.</p>
      </div>
    `
        : `
      <div style="background-color: #f6ffed; border-left: 4px solid #52c41a; padding: 14px 16px; margin-top: 20px; border-radius: 4px;">
        <p style="margin: 0 0 6px 0; font-size: 14px; color: #237804;"><strong>Đơn hàng của bạn đã được thanh toán đủ 100% giá trị.</strong></p>
        <p style="margin: 0; font-size: 13.5px; color: #237804;">Nếu cần trao đổi thêm, vui lòng liên hệ Hotline <strong>0979 7676 02</strong> hoặc Fanpage Cao Hiển Studio.</p>
      </div>
    `;

    const content = `
      <p style="font-size: 16px; margin-bottom: 16px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 20px;">
        Cao Hiển Studio xin thông báo đơn đặt lịch mã <strong>#${bookingCode}</strong> của bạn đã được <strong>cập nhật thành công</strong> theo thỏa thuận giữa hai bên. Hợp đồng điện tử (PDF) cũng đã được phát hành lại theo thông tin mới nhất.
      </p>

      ${adjustmentsBlock}
      ${changesBlock}

      <div style="background-color: #f9f9f9; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center; border: 1px solid #eee;">
        <h3 style="color: #BFA16A; margin: 0 0 10px 0; font-size: 17px;">Hợp Đồng Mới Đã Được Cập Nhật</h3>
        ${qrBlock}
        ${contractLink ? `<div style="margin-top: 8px;"><a href="${contractLink}" style="display: inline-block; padding: 12px 26px; background-color: #BFA16A; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 15px;">Xem Hợp Đồng Mới</a></div>` : ""}
        ${pdfUrl ? `<p style="margin: 12px 0 0 0; font-size: 14px;"><a href="${pdfUrl}" style="color: #555; text-decoration: underline;">Tải xuống file PDF hợp đồng mới</a></p>` : ""}
      </div>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 24px; margin-bottom: 10px;">Tài Chính Sau Cập Nhật</h3>
      ${renderTable([
        { label: "Tổng giá trị mới", value: `<strong>${formatCurrency(totalAmount)}</strong>` },
        { label: "Đã thanh toán (cọc)", value: `<strong style="color:#389e0d;">${formatCurrency(paid)}</strong>` },
        { label: "Còn lại cần tất toán", value: `<strong style="color:${remainingAmount > 0 ? "#cf1322" : "#389e0d"};">${formatCurrency(remainingAmount)}</strong>` },
      ])}

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 24px; margin-bottom: 10px;">Chi Tiết Đơn Đặt Lịch Mới Nhất</h3>
      ${renderTable(
        buildBookingDetailRows(booking, {
          includeDeposit: false,
          statusColor: "#1677ff",
        }),
      )}

      ${remainingNote}
    `;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject: `[Cao Hien Studio] Cập nhật thông tin đơn đặt lịch & Hợp đồng mới (Mã đơn: #${bookingCode})`,
      html: baseTemplate("Cập Nhật Đơn & Hợp Đồng Mới", content),
      attachments,
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email cập nhật đơn & hợp đồng mới:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

// ==========================================
// 4. MỤC 5 — HỦY YÊU CẦU / HỦY ĐƠN HÀNG (KHÁCH + ADMIN)
// ==========================================

/**
 * Gửi đồng thời 2 email khi hủy đơn:
 *  - Thông báo hủy thành công cho Khách hàng (User/Guest)
 *  - Thông báo đơn đã bị hủy cho Admin (ghi rõ Khách hay Admin hủy)
 */
exports.sendBookingCanceledEmails = async (booking, customer, options = {}) => {
  const { canceledBy = "ADMIN", previousStatus = "", reason = "" } = options;
  const bookingCode = formatBookingCode(booking);
  const isCustomerAction = canceledBy === "CUSTOMER";
  const customerInfo = customer || {
    full_name: booking.customer_full_name || "Khách hàng",
    email: booking.customer_email || "",
    phone: booking.customer_phone || "",
  };

  const prevStatusLabel = previousStatus ? getStatusText(previousStatus) : "";
  const isRequestOnly = previousStatus === "REQUESTED";

  const sendToCustomer = async () => {
    try {
      if (!isDeliverableEmail(customerInfo.email)) {
        return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
      }

      const bookingUrl = `${getFrontendUrl()}/booking`;
      const headline = isCustomerAction
        ? isRequestOnly
          ? "Hủy Yêu Cầu Đặt Lịch Thành Công"
          : "Hủy Đơn Đặt Lịch Thành Công"
        : "Thông Báo Hủy Đơn Đặt Lịch";

      const intro = isCustomerAction
        ? `Yêu cầu hủy ${isRequestOnly ? "yêu cầu đặt lịch" : "đơn đặt lịch"} mã <strong>#${bookingCode}</strong> của bạn đã được xử lý <strong>thành công</strong>.`
        : `Cao Hiển Studio xin thông báo đơn đặt lịch mã <strong>#${bookingCode}</strong> của bạn đã được <strong>hủy</strong>.`;

      const noteBox = isCustomerAction
        ? `
          <div style="background-color: #fcf9f2; border-left: 4px solid #BFA16A; padding: 15px; margin-top: 22px; border-radius: 4px;">
            <p style="margin: 0 0 10px 0; font-size: 14px; color: #555;">Bất cứ khi nào bạn cần đặt lại lịch chụp mới, Cao Hiển Studio luôn sẵn sàng phục vụ.</p>
            <a href="${bookingUrl}" style="display: inline-block; padding: 9px 18px; background-color: #BFA16A; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 13px;">Đặt Lịch Mới</a>
          </div>
        `
        : `
          <div style="background-color: #fff1f0; border-left: 4px solid #ff4d4f; padding: 15px; margin-top: 22px; border-radius: 4px;">
            <p style="margin: 0; font-size: 14px; color: #cf1322;">Nếu bạn không phải là người yêu cầu hủy đơn hoặc cần hỗ trợ thêm, vui lòng liên hệ trực tiếp Cao Hiển Studio qua Hotline <strong>0979 7676 02</strong> hoặc Fanpage.</p>
          </div>
        `;

      const content = `
        <p style="font-size: 16px; margin-bottom: 16px; color: #333;">Xin chào <strong>${escapeHtml(customerInfo.full_name || "Quý khách")}</strong>,</p>
        <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 22px;">${intro}</p>

        <div style="background-color: #fff1f0; border: 1px solid #ffa39e; padding: 16px; border-radius: 8px; margin: 18px 0; text-align: center;">
          <span style="font-size: 13px; color: #888; text-transform: uppercase; letter-spacing: 1px;">Trạng thái hiện tại</span>
          <h3 style="color: #ff4d4f; margin: 8px 0 0 0; font-size: 20px;">ĐÃ HỦY</h3>
        </div>

        <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 22px; margin-bottom: 10px;">Chi Tiết Đơn Đã Hủy</h3>
        ${renderTable([
          ...buildBookingDetailRows({ ...booking, status: "CANCELED" }, { statusColor: "#ff4d4f" }),
          ...(reason ? [{ label: "Lý do hủy", value: formatMultilineHtml(reason) }] : []),
        ])}

        ${noteBox}
      `;

      const subject = isCustomerAction
        ? `[Cao Hien Studio] Hủy ${isRequestOnly ? "yêu cầu đặt lịch" : "đơn đặt lịch"} thành công (Mã đơn: #${bookingCode})`
        : `[Cao Hien Studio] Thông báo hủy đơn đặt lịch (Mã đơn: #${bookingCode})`;

      await sendMail({
        to: customerInfo.email.trim().toLowerCase(),
        subject,
        html: baseTemplate(headline, content),
      });
      return { sent: true, recipient: customerInfo.email.trim().toLowerCase() };
    } catch (error) {
      console.error("Lỗi gửi email thông báo hủy đơn cho khách:", error);
      return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
    }
  };

  const sendToAdmin = async () => {
    try {
      const adminEmail = getAdminNotificationEmail();
      if (!isDeliverableEmail(adminEmail)) {
        return { sent: false, skipped_reason: "NO_ADMIN_EMAIL" };
      }

      const actorText = isCustomerAction
        ? "Khách hàng tự hủy trên website"
        : "Quản trị viên hủy đơn";
      const trimmedReason = String(reason || "").trim();
      const adminDetailUrl = `${getFrontendUrl()}/admin/orders/${booking._id}`;

      const content = `
        <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 20px;">
          Đơn đặt lịch mã <strong>#${bookingCode}</strong> của khách hàng <strong>${escapeHtml(customerInfo.full_name || "Khách hàng")}</strong> vừa chuyển sang trạng thái <strong style="color: #ff4d4f;">ĐÃ HỦY</strong>.
        </p>

        <h3 style="font-size: 16px; color: #ff4d4f; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 0; margin-bottom: 10px;">Thông Tin Hủy Đơn</h3>
        ${renderTable([
          { label: "Người thực hiện", value: `<strong>${actorText}</strong>` },
          ...(prevStatusLabel ? [{ label: "Trạng thái trước khi hủy", value: escapeHtml(prevStatusLabel) }] : []),
          {
            label: "Lý do hủy",
            value: trimmedReason
              ? formatMultilineHtml(trimmedReason)
              : '<span style="color: #888; font-style: italic;">Không nêu lý do</span>',
          },
          { label: "Thời điểm hủy", value: moment().utcOffset(7).format("HH:mm DD/MM/YYYY") },
        ])}

        <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 22px; margin-bottom: 10px;">Chi Tiết Đơn Đã Hủy</h3>
        ${renderTable(
          buildBookingDetailRows(
            { ...booking, status: "CANCELED" },
            { includeCustomer: true, customer: customerInfo, statusColor: "#ff4d4f" },
          ),
        )}

        <div style="margin-top: 24px; text-align: center;">
          <a href="${adminDetailUrl}" style="display: inline-block; padding: 11px 24px; background-color: #2F2F2F; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 14px;">Xem Chi Tiết Đơn Trên Trang Quản Trị</a>
        </div>
      `;

      const title = isCustomerAction
        ? "Khách Hàng Hủy Yêu Cầu Đặt Lịch"
        : "Thông Báo Hủy Đơn Đặt Lịch";
      const subject = isCustomerAction
        ? `[Cao Hien Studio - Admin] Khách hàng đã hủy yêu cầu đặt lịch (Mã đơn: #${bookingCode})`
        : `[Cao Hien Studio - Admin] Đơn đặt lịch đã bị hủy (Mã đơn: #${bookingCode})`;

      await sendMail({
        to: adminEmail.trim(),
        subject,
        html: baseTemplate(title, content),
      });
      return { sent: true, recipient: adminEmail.trim() };
    } catch (error) {
      console.error("Lỗi gửi email thông báo hủy đơn cho admin:", error);
      return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
    }
  };

  const [customerResult, adminResult] = await Promise.all([sendToCustomer(), sendToAdmin()]);
  return { customer: customerResult, admin: adminResult };
};

// ==========================================
// 5. CẬP NHẬT TRẠNG THÁI (COMPLETED), NHẮC LỊCH & DỜI LỊCH
// ==========================================

/**
 * Gửi email khi trạng thái đơn hàng thay đổi (dùng cho COMPLETED / fallback).
 */
exports.sendStatusChangeEmail = async (booking, customer) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    if (!["CONFIRMED", "COMPLETED", "CANCELED"].includes(booking.status)) {
      return { sent: false, skipped_reason: "STATUS_NOT_NOTIFIED" };
    }

    let statusMessage = "Đơn đặt lịch chụp ảnh của bạn vừa được cập nhật trạng thái mới.";
    let statusColor = "#1890ff";
    let extraNote = "";

    if (booking.status === "CONFIRMED") {
      statusMessage = "Đơn đặt lịch của bạn đã được Studio chốt lịch chính thức! Vui lòng chuẩn bị cho buổi chụp sắp tới.";
      statusColor = "#1677ff";
    } else if (booking.status === "COMPLETED") {
      statusMessage = "Đơn đặt lịch của bạn đã được hoàn tất và tất toán thành công. Cảm ơn bạn đã tin tưởng đồng hành cùng Cao Hiển Studio!";
      statusColor = "#52c41a";
      extraNote = `
        <div style="background-color: #f6ffed; border-left: 4px solid #52c41a; padding: 15px; margin-top: 25px; border-radius: 4px;">
          <p style="margin: 0; font-size: 14px; color: #237804;">Nếu cần hỗ trợ thêm về sản phẩm ảnh hoặc đặt lịch cho những dịp đặc biệt sắp tới, hãy liên hệ Cao Hiển Studio bất cứ lúc nào nhé!</p>
        </div>
      `;
    } else if (booking.status === "CANCELED") {
      statusMessage = "Rất tiếc, đơn đặt lịch của bạn đã bị hủy.";
      statusColor = "#ff4d4f";
      extraNote = `
        <div style="background-color: #fff1f0; border-left: 4px solid #ff4d4f; padding: 15px; margin-top: 25px; border-radius: 4px;">
          <p style="margin: 0; font-size: 14px; color: #cf1322;">Nếu bạn không phải là người yêu cầu hủy đơn hoặc cần biết thêm nguyên nhân chi tiết, vui lòng liên hệ trực tiếp với nhân viên của chúng tôi qua Fanpage hoặc Hotline để được hỗ trợ kịp thời.</p>
        </div>
      `;
    }

    const content = `
      <p style="font-size: 16px; margin-bottom: 20px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 25px;">${statusMessage}</p>

      <div style="background-color: #f9f9f9; padding: 20px; border-radius: 8px; margin: 20px 0; text-align: center; border: 1px solid #eee;">
        <span style="font-size: 14px; color: #888; text-transform: uppercase; letter-spacing: 1px;">Trạng thái hiện tại</span>
        <h3 style="color: ${statusColor}; margin: 10px 0 0 0; font-size: 22px;">${escapeHtml(getStatusText(booking.status))}</h3>
      </div>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 25px; margin-bottom: 10px;">Chi Tiết Đơn Đặt Lịch</h3>
      ${renderTable(buildBookingDetailRows(booking, { statusColor }))}

      ${extraNote}
    `;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject: `[Cao Hien Studio] Thông báo cập nhật trạng thái đơn hàng (Mã đơn: ${formatBookingCodeWithHash(booking)})`,
      html: baseTemplate("Cập Nhật Trạng Thái", content),
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email cập nhật trạng thái:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

/**
 * Gửi email nhắc nhở khách hàng trước ngày chụp (Cronjob).
 */
exports.sendReminderToCustomerEmail = async (booking, customer) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    const content = `
      <p style="font-size: 16px; margin-bottom: 20px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 25px;">Cao Hiển Studio xin gửi lời nhắc về lịch chụp ảnh của bạn vào ngày mai.</p>

      <div style="background-color: #fffbe6; border-left: 4px solid #faad14; padding: 15px; margin: 20px 0; border-radius: 4px;">
        <p style="margin: 0 0 10px 0; font-size: 14px; color: #d48806; font-weight: bold;">Lịch chụp của bạn đang đến gần!</p>
        <p style="margin: 0; font-size: 14px; color: #876800;">Vui lòng đến đúng giờ để buổi chụp diễn ra thuận lợi nhất nhé.</p>
      </div>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 25px; margin-bottom: 10px;">Chi Tiết Lịch Chụp</h3>
      ${renderTable([
        { label: "Mã đơn", value: formatBookingCodeWithHash(booking) },
        { label: "Ngày chụp", value: formatVnDate(booking.start_time, "DD/MM/YYYY") },
        { label: "Thời gian", value: escapeHtml(formatShootingSessionForContract(booking, booking.shooting_session)) },
        { label: "Địa điểm", value: escapeHtml(booking.location || "Cao Hiển Studio") },
      ])}

      <p style="font-size: 15px; color: #555; margin-top: 25px;">Hẹn gặp lại bạn vào ngày mai!</p>
    `;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject: `[Cao Hien Studio] Lịch chụp ảnh của bạn vào ngày mai (Mã đơn: ${formatBookingCodeWithHash(booking)})`,
      html: baseTemplate("Nhắc Nhở Lịch Chụp", content),
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email nhắc nhở khách hàng:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

/**
 * Gửi email nhắc nhở cho Admin (Cronjob đầu ngày chụp).
 */
exports.sendReminderToAdminEmail = async (booking, adminEmail) => {
  try {
    if (!isDeliverableEmail(adminEmail)) {
      return { sent: false, skipped_reason: "NO_ADMIN_EMAIL" };
    }

    const content = `
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 25px;">Hệ thống thông báo có lịch chụp cần thực hiện trong ngày hôm nay.</p>

      <h3 style="font-size: 16px; color: #BFA16A; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 0; margin-bottom: 10px;">Chi Tiết Lịch Chụp</h3>
      ${renderTable([
        { label: "Mã đơn", value: formatBookingCodeWithHash(booking) },
        { label: "Thời gian", value: `${formatVnDate(booking.start_time, "HH:mm")} – ${formatVnDate(booking.end_time, "HH:mm")} (${formatVnDate(booking.start_time, "DD/MM/YYYY")})` },
        { label: "Địa điểm", value: escapeHtml(booking.location || "Cao Hiển Studio") },
      ])}

      <div style="background-color: #fffbe6; border-left: 4px solid #BFA16A; padding: 15px; margin-top: 25px; border-radius: 4px;">
        <p style="margin: 0 0 5px 0; font-size: 14px; color: #876800; font-weight: bold;">Lưu ý điều phối:</p>
        <p style="margin: 0; font-size: 14px; color: #876800;">Vui lòng kiểm tra Thời khóa biểu để chuẩn bị thiết bị/ekip đúng giờ. Sau khi hoàn tất buổi chụp và tất toán công nợ, Admin xác nhận <strong>Hoàn tất</strong> trên trang Quản lý đơn.</p>
      </div>
    `;

    await sendMail({
      to: adminEmail.trim(),
      subject: `[Cao Hien Studio - Admin] Danh sách lịch chụp cần thực hiện hôm nay (Mã đơn: ${formatBookingCodeWithHash(booking)})`,
      html: baseTemplate("Lịch Chụp Hôm Nay", content),
    });
    return { sent: true, recipient: adminEmail.trim() };
  } catch (error) {
    console.error("Lỗi gửi email nhắc nhở Admin:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

/**
 * Gửi email thông báo dời lịch cho khách hàng.
 */
exports.sendRescheduleEmail = async (booking, customer, data = {}) => {
  try {
    if (!isDeliverableEmail(customer?.email)) {
      return { sent: false, skipped_reason: "NO_VALID_EMAIL" };
    }

    const { oldStartTime, oldEndTime, oldLocation, contractLink, pdfUrl } = data;

    const content = `
      <p style="font-size: 16px; margin-bottom: 20px; color: #333;">Xin chào <strong>${escapeHtml(customer.full_name || "Quý khách")}</strong>,</p>
      <p style="font-size: 15px; color: #555; margin-top: 0; margin-bottom: 25px;">
        Cao Hiển Studio xin thông báo lịch chụp ảnh của bạn đã được <strong>cập nhật mới</strong>.
        Hợp đồng PDF cũng đã được tạo lại theo thông tin mới nhất.
      </p>

      <h3 style="font-size: 16px; color: #cf1322; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 0; margin-bottom: 10px;">Lịch cũ (đã thay đổi)</h3>
      ${renderTable([
        { label: "Ngày chụp", value: formatVnDate(oldStartTime, "DD/MM/YYYY") },
        { label: "Thời gian", value: `${formatVnDate(oldStartTime, "HH:mm")} – ${formatVnDate(oldEndTime, "HH:mm")}` },
        { label: "Địa điểm", value: escapeHtml(oldLocation || "—") },
      ])}

      <h3 style="font-size: 16px; color: #52c41a; border-bottom: 1px solid #eee; padding-bottom: 8px; margin-top: 25px; margin-bottom: 10px;">Lịch mới (đã xác nhận)</h3>
      ${renderTable([
        { label: "Mã đơn", value: formatBookingCodeWithHash(booking) },
        { label: "Ngày chụp", value: formatVnDate(booking.start_time, "DD/MM/YYYY") },
        { label: "Buổi / Giờ chụp", value: escapeHtml(formatShootingSessionForContract(booking, booking.shooting_session)) },
        { label: "Địa điểm", value: escapeHtml(booking.location || "Cao Hiển Studio") },
      ])}

      ${contractLink ? `
      <div style="background-color: #f9f9f9; padding: 20px; border-radius: 8px; margin: 25px 0; text-align: center; border: 1px solid #eee;">
        <h3 style="color: #BFA16A; margin: 0 0 15px 0; font-size: 17px;">Hợp đồng đã được cập nhật</h3>
        <a href="${contractLink}" style="display: inline-block; padding: 12px 24px; background-color: #BFA16A; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 15px;">Xem hợp đồng mới</a>
        ${pdfUrl ? `<p style="margin-top: 15px; font-size: 14px;"><a href="${pdfUrl}" style="color: #555; text-decoration: underline;">Tải xuống file PDF hợp đồng</a></p>` : ""}
      </div>
      ` : ""}

      <div style="background-color: #fffbe6; border-left: 4px solid #faad14; padding: 15px; margin-top: 25px; border-radius: 4px;">
        <p style="margin: 0; font-size: 14px; color: #d48806;">
          Nếu bạn có thắc mắc về việc thay đổi lịch, vui lòng liên hệ Studio qua Fanpage hoặc Hotline để được giải đáp.
        </p>
      </div>
    `;

    await sendMail({
      to: customer.email.trim().toLowerCase(),
      subject: `[Cao Hien Studio] Thông báo cập nhật lịch chụp (Mã đơn: ${formatBookingCodeWithHash(booking)})`,
      html: baseTemplate("Thông Báo Dời Lịch Chụp", content),
    });
    return { sent: true, recipient: customer.email.trim().toLowerCase() };
  } catch (error) {
    console.error("Lỗi gửi email thông báo dời lịch:", error);
    return { sent: false, skipped_reason: "SEND_FAILED", error: error.message };
  }
};

exports._helpers = {
  isDeliverableEmail,
  getAdminNotificationEmail,
  getFrontendUrl,
  escapeHtml,
  buildBookingDetailRows,
  buildInlineQrAttachment,
};
