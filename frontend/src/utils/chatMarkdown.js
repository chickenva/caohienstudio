/**
 * chatMarkdown.js
 * Chuyển đổi Markdown đơn giản trong phản hồi AI Chatbot thành HTML an toàn:
 * - Luôn escape HTML đầu vào trước để chống XSS.
 * - Chỉ cho phép link nội bộ thuộc các route thực tế của website và các kênh chính thức (HTTPS).
 * - Hỗ trợ bold, italic, tiêu đề, inline code (mã đơn #CHS...), danh sách và xuống dòng.
 */

const ALLOWED_INTERNAL_EXACT = new Set([
  "/",
  "/about",
  "/faq",
  "/galleries",
  "/services",
  "/booking",
  "/booking/confirm",
  "/track-booking",
  "/contact",
  "/refund-policy",
  "/login",
  "/register",
  "/forgot-password",
  "/customer/profile",
  "/customer/my-bookings",
]);

const ALLOWED_INTERNAL_PREFIXES = [
  "/faq#",
  "/galleries/",
  "/galleries?",
  "/album/",
  "/services/",
  "/services?",
  "/booking?",
  "/track-booking?",
  "/customer/my-bookings/",
  "/contract-review/",
];

const ALLOWED_EXTERNAL_URL_REGEX =
  /^https:\/\/(?:www\.)?(?:caohienstudio\.vn|facebook\.com|m\.me|zalo\.me|instagram\.com|threads\.com)(?:\/[^\s"'<>]*)?$/i;

const INTERNAL_SAFE_CHAR_REGEX = /^\/(?!\/)[a-zA-Z0-9/_?#=&%.-]*$/;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function unescapeHtmlEntitiesForUrl(value) {
  return String(value || "").replace(/&amp;/g, "&");
}

export function isAllowedInternalPath(rawPath) {
  const path = unescapeHtmlEntitiesForUrl(rawPath).trim();
  if (!INTERNAL_SAFE_CHAR_REGEX.test(path)) return false;
  if (ALLOWED_INTERNAL_EXACT.has(path)) return true;
  return ALLOWED_INTERNAL_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function isAllowedExternalUrl(rawUrl) {
  const url = unescapeHtmlEntitiesForUrl(rawUrl).trim();
  return ALLOWED_EXTERNAL_URL_REGEX.test(url);
}

/**
 * Chuyển văn bản Markdown từ AI Chatbot thành HTML an toàn để hiển thị.
 * @param {string} text
 * @returns {string}
 */
export function renderChatMarkdown(text) {
  if (!text) return "";

  // Loại bỏ ký tự sentinel PUA nếu có để bảo vệ placeholder token nội bộ
  const cleaned = String(text).replaceAll("\uE000", "").replaceAll("\uE001", "");
  let html = escapeHtml(cleaned);

  const tokens = [];
  const storeToken = (markup) => {
    const idx = tokens.length;
    tokens.push(markup);
    return `\uE000TOK_${idx}\uE001`;
  };

  // 1. Tách inline code `...` trước để nội dung bên trong không bị format nhầm
  html = html.replace(/`([^`\n]+)`/g, (_, code) =>
    storeToken(`<code class="ai-chat-code">${code}</code>`),
  );

  // 2. Tách Markdown links [label](href) với allowlist nghiêm ngặt
  html = html.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, label, rawHref) => {
    const cleanHref = unescapeHtmlEntitiesForUrl(rawHref).trim();
    if (isAllowedInternalPath(cleanHref)) {
      const safeAttr = escapeHtml(cleanHref);
      return storeToken(
        `<a href="${safeAttr}" data-internal-link="${safeAttr}" class="ai-chat-link">${label}</a>`,
      );
    }
    if (isAllowedExternalUrl(cleanHref)) {
      const safeAttr = escapeHtml(cleanHref);
      return storeToken(
        `<a href="${safeAttr}" target="_blank" rel="noopener noreferrer" class="ai-chat-link">${label}</a>`,
      );
    }
    return label;
  });

  // 3. Heading ngắn (### Tiêu đề)
  html = html.replace(/^#{1,3}\s+(.+)$/gm, "<strong>$1</strong>");

  // 4. Bold & Italic
  html = html
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)/g, "<em>$1</em>");

  // 5. Danh sách không thứ tự & có thứ tự
  html = html
    .replace(/^[-•*]\s+(.+)$/gm, "<li>$1</li>")
    .replace(/^\d+\.\s+(.+)$/gm, "<li>$1</li>");

  // 6. Xuống dòng
  html = html.replace(/\r?\n/g, "<br/>");

  // 7. Gom các <li> liên tiếp thành <ul>
  html = html.replace(/((?:<li>.*?<\/li>(?:<br\/>)?)+)/g, (match) => {
    const inner = match.replace(/<br\/>/g, "");
    return `<ul>${inner}</ul>`;
  });

  // 8. Khôi phục code & link tokens
  html = html.replace(/\uE000TOK_(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? "");

  return html;
}
