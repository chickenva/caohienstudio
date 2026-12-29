/**
 * Mongoose Schema: Counter
 * Bộ đếm tự tăng atomic theo ngày/khóa để sinh mã đơn đặt lịch có logic (VD: CHS261227001).
 */
const mongoose = require("mongoose");

const counterSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false },
);

module.exports = mongoose.model("Counter", counterSchema);
