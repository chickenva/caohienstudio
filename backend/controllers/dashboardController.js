/**
 * dashboardController.js
 * Cung cấp dữ liệu thống kê tổng quan cho Admin Dashboard.
 * Tổng hợp số liệu đơn đặt lịch, doanh thu, khách hàng, dịch vụ và album.
 */
const Booking       = require("../models/Booking");
const User          = require("../models/User");
const Service       = require("../models/Service");
const PublicGallery = require("../models/PublicGallery");
const Payment       = require("../models/Payment");

// Lấy mốc đầu tháng hiện tại (để lọc dữ liệu trong tháng)
const getStartOfMonth = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
};

// Lấy mốc đầu tháng sau (tạo khoảng [đầu tháng, đầu tháng sau))
const getStartOfNextMonth = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
};

/**
 * [GET] /api/dashboard/admin/overview
 * Thống kê tổng quan Dashboard Admin: số lượng đơn theo trạng thái,
 * doanh thu (kỳ vọng/thực nhận), khách hàng, thợ chụp, dịch vụ, album và đơn mới nhất.
 */
exports.getAdminOverview = async (req, res) => {
  try {
    const startOfMonth     = getStartOfMonth();
    const startOfNextMonth = getStartOfNextMonth();

    // Chạy tất cả query song song để tối ưu thời gian phản hồi
    const [
      totalBookings,
      requestedBookings,
      waitingPaymentBookings,
      confirmedBookings,
      completedBookings,
      canceledBookings,

      monthlyBookings,
      totalCustomers,
      activeCustomers,
      activeServices,
      activeGalleries,

      revenueAgg,
      depositedRevenueAgg,
      completedRevenueAgg,
      monthlyRevenueAgg,
      paymentSuccessAgg,

      recentBookings,
      bookingStatusAgg,
    ] = await Promise.all([
      Booking.countDocuments(),

      Booking.countDocuments({ status: "REQUESTED" }),
      Booking.countDocuments({ status: { $in: ["WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"] } }),
      Booking.countDocuments({ status: { $in: ["CONFIRMED", "IN_PROGRESS", "DEPOSITED"] } }),
      Booking.countDocuments({ status: "COMPLETED" }),
      Booking.countDocuments({ status: { $in: ["CANCELED", "EXPIRED", "PAYMENT_FAILED"] } }),

      // Số đơn tạo trong tháng hiện tại
      Booking.countDocuments({
        createdAt: { $gte: startOfMonth, $lt: startOfNextMonth },
      }),

      User.countDocuments({ role: "CUSTOMER" }),
      User.countDocuments({ role: "CUSTOMER", is_active: true }),

      Service.countDocuments({ is_active: true }),
      PublicGallery.countDocuments({ is_active: true }),

      // Doanh thu kỳ vọng: tổng giá trị đơn đã chốt (CONFIRMED / COMPLETED + legacy IN_PROGRESS / DEPOSITED)
      Booking.aggregate([
        { $match: { status: { $in: ["CONFIRMED", "IN_PROGRESS", "COMPLETED", "DEPOSITED"] } } },
        { $group: { _id: null, total: { $sum: "$total_amount" } } },
      ]),

      // Doanh thu từ đơn đang chờ cọc
      Booking.aggregate([
        { $match: { status: { $in: ["WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"] } } },
        { $group: { _id: null, total: { $sum: "$total_amount" } } },
      ]),

      // Doanh thu đã hoàn tất
      Booking.aggregate([
        { $match: { status: "COMPLETED" } },
        { $group: { _id: null, total: { $sum: "$total_amount" } } },
      ]),

      // Doanh thu kỳ vọng trong tháng hiện tại
      Booking.aggregate([
        {
          $match: {
            status: { $in: ["CONFIRMED", "IN_PROGRESS", "COMPLETED", "DEPOSITED"] },
            createdAt: { $gte: startOfMonth, $lt: startOfNextMonth },
          },
        },
        { $group: { _id: null, total: { $sum: "$total_amount" } } },
      ]),

      // Doanh thu thực nhận: tổng các giao dịch SUCCESS từ bảng Payment (cọc + tất toán)
      Payment.aggregate([
        { $match: { status: "SUCCESS" } },
        { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
      ]),

      // 6 đơn mới nhất (có populate đầy đủ)
      Booking.find()
        .populate("customer_id",    "full_name email phone")
        .populate("service_id",     "name base_price")
        .sort({ createdAt: -1 })
        .limit(6),

      // Phân bố đơn theo trạng thái
      Booking.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
    ]);

    // Map kết quả aggregate trạng thái về đúng 5 trạng thái chuẩn (gộp legacy)
    const bookingStatus = {
      REQUESTED:       0,
      WAITING_PAYMENT: 0,
      CONFIRMED:       0,
      COMPLETED:       0,
      CANCELED:        0,
    };

    bookingStatusAgg.forEach((item) => {
      if (["WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"].includes(item._id)) {
        bookingStatus.WAITING_PAYMENT += item.count;
      } else if (["CONFIRMED", "IN_PROGRESS", "DEPOSITED"].includes(item._id)) {
        bookingStatus.CONFIRMED += item.count;
      } else if (["CANCELED", "EXPIRED", "PAYMENT_FAILED"].includes(item._id)) {
        bookingStatus.CANCELED += item.count;
      } else if (Object.prototype.hasOwnProperty.call(bookingStatus, item._id)) {
        bookingStatus[item._id] += item.count;
      }
    });

    res.status(200).json({
      cards: {
        totalBookings,
        requestedBookings,
        waitingPaymentBookings,
        confirmedBookings,
        completedBookings,
        canceledBookings,
        monthlyBookings,

        totalCustomers,
        activeCustomers,

        activeServices,
        activeGalleries,
      },

      revenue: {
        expectedRevenue:         revenueAgg[0]?.total          || 0,
        depositedRevenue:        depositedRevenueAgg[0]?.total || 0,
        completedRevenue:        completedRevenueAgg[0]?.total || 0,
        monthlyRevenue:          monthlyRevenueAgg[0]?.total   || 0,
        actualPaidRevenue:       paymentSuccessAgg[0]?.total   || 0,
        successfulPaymentCount:  paymentSuccessAgg[0]?.count   || 0,
      },

      bookingStatus,
      recentBookings,
    });
  } catch (error) {
    console.error("Dashboard overview error:", error);
    res.status(500).json({
      message: "Lỗi lấy dữ liệu dashboard",
      error: error.message,
    });
  }
};

