/**
 * bookingCode.js
 * Sinh và chuẩn hóa mã đơn đặt lịch thống nhất trên toàn hệ thống (Backend, Email, Hợp đồng PDF, User & Admin):
 *  - Định dạng chuẩn mới: CHS + YYMMDD (ngày tạo theo giờ Việt Nam UTC+7) + STT 3 chữ số trong ngày (001, 002...)
 *    Ví dụ: CHS261227001 (hiển thị #CHS261227001).
 *  - Tương thích ngược: đơn cũ trong DB chưa có booking_code vẫn fallback lấy 8 ký tự cuối viết hoa của _id.
 */
const mongoose = require("mongoose");
const Counter = require("../models/Counter");

const BOOKING_CODE_PREFIX = "CHS";
const BOOKING_CODE_LENGTH = 8;
const LOGICAL_BOOKING_CODE_REGEX = /^CHS\d{6}\d{3,}$/;
const LEGACY_SHORT_CODE_REGEX = /^[0-9A-F]{8}$/;
const OBJECT_ID_REGEX = /^[0-9A-F]{24}$/i;

const inMemoryDailyCounters = new Map();

const getVnDateStamp = (date = new Date()) => {
  const baseDate = date instanceof Date ? date : new Date(date);
  const safeDate = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;
  const vnDate = new Date(safeDate.getTime() + 7 * 60 * 60 * 1000);
  const yy = String(vnDate.getUTCFullYear()).slice(-2);
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(vnDate.getUTCDate()).padStart(2, "0");
  return `${yy}${mm}${dd}`;
};

const buildLogicalBookingCode = (dateStamp, sequenceNumber) => {
  const seq = Math.max(1, Math.floor(Number(sequenceNumber) || 1));
  return `${BOOKING_CODE_PREFIX}${dateStamp}${String(seq).padStart(3, "0")}`;
};

const generateNextBookingCode = async (date = new Date()) => {
  const dateStamp = getVnDateStamp(date);
  const counterKey = `booking:${dateStamp}`;
  const isCustomMock = Counter.findOneAndUpdate !== mongoose.Model.findOneAndUpdate;

  let seq = 1;
  if (mongoose.connection?.readyState === 1 || isCustomMock) {
    const counter = await Counter.findOneAndUpdate(
      { _id: counterKey },
      { $inc: { seq: 1 } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    seq = Number(counter?.seq || 1);
  } else {
    const next = (inMemoryDailyCounters.get(dateStamp) || 0) + 1;
    inMemoryDailyCounters.set(dateStamp, next);
    seq = next;
  }

  return buildLogicalBookingCode(dateStamp, seq);
};

const normalizeBookingCodeInput = (value) =>
  String(value || "")
    .replace(/[#\s-]+/g, "")
    .trim()
    .toUpperCase();

const isValidBookingCodeInput = (value) => {
  const normalized = normalizeBookingCodeInput(value);
  if (!normalized) return false;
  return (
    LOGICAL_BOOKING_CODE_REGEX.test(normalized) ||
    LEGACY_SHORT_CODE_REGEX.test(normalized) ||
    OBJECT_ID_REGEX.test(normalized)
  );
};

const formatBookingCode = (bookingOrId) => {
  if (!bookingOrId) return "";
  if (typeof bookingOrId === "object") {
    if (bookingOrId.booking_code) {
      return String(bookingOrId.booking_code).replace(/^#/, "").trim().toUpperCase();
    }
    if ("_id" in bookingOrId) {
      const rawId = String(bookingOrId._id || "").replace(/^#/, "").trim();
      if (!rawId) return "";
      return OBJECT_ID_REGEX.test(rawId)
        ? rawId.slice(-BOOKING_CODE_LENGTH).toUpperCase()
        : rawId.toUpperCase();
    }
  }
  const raw = String(bookingOrId).replace(/^#/, "").trim();
  if (!raw) return "";
  return OBJECT_ID_REGEX.test(raw)
    ? raw.slice(-BOOKING_CODE_LENGTH).toUpperCase()
    : raw.toUpperCase();
};

const formatBookingCodeWithHash = (bookingOrId) => {
  const code = formatBookingCode(bookingOrId);
  return code ? `#${code}` : "";
};

const formatTransferContent = (bookingOrId, customerPhone = "") => {
  const code = formatBookingCode(bookingOrId);
  const phone = String(customerPhone || "").trim();
  if (!code) return phone;
  const prefixed = code.startsWith(BOOKING_CODE_PREFIX)
    ? code
    : `${BOOKING_CODE_PREFIX} ${code}`;
  return `${prefixed} ${phone}`.trim();
};

const resetInMemoryBookingCounters = () => {
  inMemoryDailyCounters.clear();
};

module.exports = {
  BOOKING_CODE_PREFIX,
  BOOKING_CODE_LENGTH,
  LOGICAL_BOOKING_CODE_REGEX,
  LEGACY_SHORT_CODE_REGEX,
  OBJECT_ID_REGEX,
  getVnDateStamp,
  buildLogicalBookingCode,
  generateNextBookingCode,
  normalizeBookingCodeInput,
  isValidBookingCodeInput,
  formatBookingCode,
  formatBookingCodeWithHash,
  formatTransferContent,
  resetInMemoryBookingCounters,
};
