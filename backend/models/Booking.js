/**
 * Mongoose Schema: Booking (Đơn đặt lịch)
 * Lưu toàn bộ thông tin lịch chụp: dịch vụ, thợ chụp, buổi chụp,
 * trạng thái, hợp đồng và tiền cọc.
 * Thanh toán thực hiện thủ công (tiền mặt hoặc chuyển khoản), admin xác nhận trên hệ thống.
 */
const mongoose = require("mongoose");

const bookingSchema = new mongoose.Schema(
  {
    // Mã đơn đặt lịch có logic: CHS + YYMMDD (ngày tạo theo giờ VN) + số thứ tự trong ngày (001, 002...)
    // Dùng sparse unique để tương thích ngược với các đơn cũ chưa có trường này.
    booking_code: {
      type:      String,
      trim:      true,
      uppercase: true,
      unique:    true,
      sparse:    true,
      index:     true,
    },

    // Tài khoản khách hàng (có thể trống với đơn đặt lịch không cần đăng nhập).
    customer_id: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      "User",
      default:  null,
    },

    // Lưu thông tin liên hệ tại thời điểm đặt để hỗ trợ khách chưa có tài khoản.
    customer_full_name: { type: String, default: "", trim: true },
    customer_email:     { type: String, default: "", trim: true, lowercase: true },
    customer_phone:     { type: String, default: "", trim: true },

    // Gói dịch vụ chính (sau khi admin chỉnh lại hoặc gộp)
    service_id: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      "Service",
      required: true,
    },

    // Danh sách gói gốc khách chọn khi đặt (trước khi admin chỉnh)
    original_service_ids: [
      { type: mongoose.Schema.Types.ObjectId, ref: "Service" },
    ],

    // Gói dịch vụ đi kèm (addon)
    extra_service_ids: [
      { type: mongoose.Schema.Types.ObjectId, ref: "Service" },
    ],

    // Nhân sự hỗ trợ nội bộ (ekip studio)
    assigned_staff_ids: [
      { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    ],

    // Nhân sự ngoài (freelancer, không có tài khoản hệ thống)
    external_staff: [
      {
        full_name: { type: String },
        email:     { type: String },
        phone:     { type: String },
        role_note: { type: String },
      },
    ],

    // ==========================================
    // LỊCH CHỤP THEO BUỔI
    // ==========================================

    // Hình thức chụp: tại studio hoặc ngoại cảnh
    shooting_type: {
      type:    String,
      enum:    ["STUDIO", "OUTDOOR"],
      default: null,
    },

    // Buổi chụp có thể để trống cho đến khi studio tư vấn và chốt với khách.
    shooting_session: {
      type:    String,
      enum:    ["MORNING", "AFTERNOON", "EVENING", "FULL_DAY", "CUSTOM"],
      default: null,
    },

    // ==========================================
    // THỜI GIAN & THỜI KHÓA BIỂU
    // ==========================================

    start_time: { type: Date, required: true },
    end_time:   { type: Date, required: true },

    // Đánh dấu admin đã tùy chỉnh khung giờ dự kiến trên Thời khóa biểu (VD: cộng thêm giờ di chuyển ngoại cảnh)
    is_custom_schedule_time: { type: Boolean, default: false },

    // Ghi chú điều phối trên Thời khóa biểu (VD: "Tính thêm 3h di chuyển Bến Tre - TP.HCM")
    schedule_note: { type: String, default: "", trim: true },

    // Tùy chọn in khung giờ tùy chỉnh (start_time - end_time) lên Hợp đồng PDF hay giữ nhãn buổi chuẩn
    use_custom_time_on_contract: { type: Boolean, default: false },

    location: {
      type:     String,
      default:  "",
      trim:     true,
    },

    // Điểm đến và báo giá phụ thu di chuyển đã tính tại thời điểm khách gửi yêu cầu.
    travel_destination_id: { type: String, default: "" },
    travel_distance_km: { type: Number, default: null, min: 0 },
    travel_surcharge_amount: { type: Number, default: 0, min: 0 },
    travel_surcharge_status: {
      type: String,
      enum: ["NOT_APPLICABLE", "ESTIMATED", "QUOTE_REQUIRED"],
      default: "NOT_APPLICABLE",
    },
    travel_pricing_source: { type: String, default: "" },
    travel_origin_label: { type: String, default: "" },
    travel_origin_coordinates: {
      lat: { type: Number, default: null },
      lon: { type: Number, default: null },
    },
    travel_destination_coordinates: {
      lat: { type: Number, default: null },
      lon: { type: Number, default: null },
    },

    // Tổng giá trị đơn
    total_amount: {
      type:     Number,
      required: true,
      default:  0,
      min:      0,
    },

    // Tỉ lệ cọc (%) — mặc định 30%, admin có thể điều chỉnh
    deposit_percent: {
      type:    Number,
      default: 30,
      min:     0,
      max:     100,
    },

    // Số tiền cọc tuyệt đối (= total_amount * deposit_percent / 100)
    deposit_amount: {
      type:    Number,
      default: 0,
      min:     0,
    },

    // Trạng thái đơn — luồng chuẩn 4+1:
    //   REQUESTED       → Khách gửi yêu cầu đặt lịch, chờ studio tư vấn & lập hợp đồng
    //   WAITING_PAYMENT → Admin đã gửi hợp đồng; chờ khách chuyển cọc
    //   CONFIRMED       → Admin xác nhận đã nhận cọc (tiền mặt/CK), lịch giữ chính thức
    //                     (tiến độ Sắp chụp / Đang diễn ra / Đã chụp được tính tự động từ start_time & end_time)
    //   COMPLETED       → Hoàn tất & đã tất toán toàn bộ chi phí
    //   CANCELED        → Đã hủy
    //   CONTRACT_SENT / IN_PROGRESS / PENDING / DEPOSITED → Legacy, chỉ giữ trong enum để đọc dữ liệu cũ
    status: {
      type: String,
      enum: [
        "REQUESTED",
        "WAITING_PAYMENT",
        "CONFIRMED",
        "COMPLETED",
        "CANCELED",
        // Legacy (backward-compat cho dữ liệu cũ trong DB)
        "CONTRACT_SENT",
        "IN_PROGRESS",
        "PENDING",
        "DEPOSITED",
      ],
      default: "REQUESTED",
    },

    // Thời điểm hết hạn đơn (dùng cho legacy PENDING)
    expires_at: { type: Date, default: null },

    // Hạn giữ tạm 24h kể từ khi admin gửi hợp đồng (WAITING_PAYMENT/CONTRACT_SENT legacy)
    // Sau thời điểm này, nếu chưa xác nhận cọc, admin xử lý thủ công
    hold_expires_at: { type: Date, default: null },

    // Ghi chú từ khách hàng khi đặt lịch
    note: { type: String, default: "" },

    // Lý do hủy đơn (không bắt buộc — do khách hoặc admin nhập khi hủy)
    cancel_reason: { type: String, default: "", trim: true },

    // ==========================================
    // HỢP ĐỒNG
    // ==========================================

    // Token bảo mật để khách truy cập trang xem hợp đồng mà không cần login
    contract_token: { type: String, default: null },

    // Thời điểm admin gửi hợp đồng
    contract_sent_at: { type: Date, default: null },

    // Thời điểm khách xác nhận hợp đồng
    contract_confirmed_at: { type: Date, default: null },

    // Điều khoản / ghi chú hợp đồng do admin soạn (thêm vào PDF)
    contract_note: { type: String, default: "" },

    // Loại mẫu hợp đồng và mẫu đã chọn cho đơn này.
    contract_type: { type: String, default: "", trim: true, lowercase: true },
    contract_template_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ContractTemplate",
      default: null,
    },

    // ==========================================
    // PDF hợp đồng cuối cùng được sinh từ template và lưu trên Cloudinary.
    // ==========================================

    // URL truy cập file PDF hợp đồng sinh từ template.
    contract_file_url: { type: String, default: null },

    // Tên file PDF được sinh từ template.
    contract_original_name: { type: String, default: null },

    // URL ảnh bill thanh toán cọc do admin upload khi xác nhận nhận cọc
    deposit_bill_url: { type: String, default: null },

    // ==========================================
    // DỜI LỊCH & BẢNG KÊ PHÁT SINH SAU KHI CHỐT ĐƠN (CONFIRMED)
    // ==========================================

    // Phân loại lý do dời lịch:
    //   NONE                  → Chưa dời lịch
    //   WEATHER_FORCE_MAJEURE → Thời tiết xấu / Bất khả kháng / Do Studio (miễn phụ thu dời lịch = 0đ)
    //   CUSTOMER_REQUEST      → Do khách hàng yêu cầu (áp dụng phụ thu dời lịch do Admin nhập)
    reschedule_reason_type: {
      type: String,
      enum: ["NONE", "WEATHER_FORCE_MAJEURE", "CUSTOMER_REQUEST"],
      default: "NONE",
    },

    // Ghi chú lý do dời lịch cụ thể
    reschedule_reason_note: { type: String, default: "", trim: true },

    // Phụ thu dời lịch (chỉ tính khi CUSTOMER_REQUEST; tự khóa 0đ khi WEATHER_FORCE_MAJEURE / NONE)
    reschedule_surcharge_amount: { type: Number, default: 0, min: 0 },

    // Số lần dời lịch sau khi đã chốt cọc
    reschedule_count: { type: Number, default: 0, min: 0 },

    // Danh sách chi tiết các phát sinh / thay đổi (thêm/bớt gói, đổi địa điểm, phụ thu di chuyển, dời lịch, phụ thu dời lịch...)
    post_confirm_adjustments: [
      {
        type: {
          type: String,
          enum: [
            "SERVICE_ADDED",
            "SERVICE_REMOVED",
            "LOCATION_CHANGED",
            "TRAVEL_SURCHARGE",
            "SCHEDULE_CHANGED",
            "RESCHEDULE_SURCHARGE",
            "TOTAL_ADJUSTED",
            "CONTRACT_NOTE",
          ],
          default: "TOTAL_ADJUSTED",
        },
        label:        { type: String, default: "", trim: true },
        detail:       { type: String, default: "", trim: true },
        before:       { type: String, default: "", trim: true },
        after:        { type: String, default: "", trim: true },
        amount_delta: { type: Number, default: 0 },
        created_at:   { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true },
);

module.exports = mongoose.model("Booking", bookingSchema);
