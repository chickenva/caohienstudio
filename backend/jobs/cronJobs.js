/**
 * cronJobs.js
 * Thiết lập các tác vụ tự động chạy theo lịch (cron) của hệ thống.
 * Hiện tại chỉ có 1 job: gửi email nhắc nhở lịch chụp hàng ngày lúc 7:00 sáng.
 */
const cron        = require("node-cron");
const moment      = require("moment");
const Booking     = require("../models/Booking");
const mailService = require("../services/mailService");

/**
 * Đăng ký và khởi động toàn bộ cron jobs của hệ thống.
 * Gọi hàm này một lần duy nhất khi server khởi động.
 */
const setupCronJobs = () => {
  // Job 1: 7:00 sáng mỗi ngày (giờ Việt Nam, Asia/Ho_Chi_Minh) — gửi email nhắc nhở lịch chụp
  cron.schedule("0 7 * * *", async () => {
    console.log("[CRON] Bắt đầu chạy job gửi email nhắc nhở vào lúc 7:00 sáng (VN)...");
    try {
      const nowVn         = moment().utcOffset(7);
      const todayStart    = nowVn.clone().startOf("day").utc().toDate();
      const todayEnd      = nowVn.clone().endOf("day").utc().toDate();
      const tomorrowStart = nowVn.clone().add(1, "days").startOf("day").utc().toDate();
      const tomorrowEnd   = nowVn.clone().add(1, "days").endOf("day").utc().toDate();

      const activeStatuses = ["CONFIRMED", "IN_PROGRESS", "DEPOSITED"];

      // a. Nhắc khách hàng: lịch chụp là ngày mai
      const tomorrowBookings = await Booking.find({
        status:     { $in: activeStatuses },
        start_time: { $gte: tomorrowStart, $lte: tomorrowEnd },
      }).populate("customer_id");

      for (const booking of tomorrowBookings) {
        const customer = booking.customer_id || {
          full_name: booking.customer_full_name || "Khách hàng",
          email: booking.customer_email || "",
          phone: booking.customer_phone || "",
        };
        await mailService.sendReminderToCustomerEmail(booking, customer);
      }
      console.log(`[CRON] Đã gửi nhắc nhở cho ${tomorrowBookings.length} khách hàng có lịch chụp ngày mai.`);

      // b. Nhắc Admin: lịch chụp là hôm nay
      const todayBookings = await Booking.find({
        status:     { $in: activeStatuses },
        start_time: { $gte: todayStart, $lte: todayEnd },
      });

      for (const booking of todayBookings) {
        const adminEmail = process.env.CONTACT_RECEIVER_EMAIL || process.env.ADMIN_EMAIL;
        if (adminEmail) await mailService.sendReminderToAdminEmail(booking, adminEmail);
      }
      console.log(`[CRON] Đã gửi nhắc nhở cho Admin về ${todayBookings.length} lịch chụp hôm nay.`);

    } catch (error) {
      console.error("[CRON] Lỗi khi gửi email nhắc nhở:", error);
    }
  }, { timezone: "Asia/Ho_Chi_Minh" });

  // Tiến độ buổi chụp (Sắp chụp / Đang diễn ra / Đã chụp) được tính tự động theo start_time & end_time,
  // không cần cron chuyển trạng thái trung gian.

  console.log("[CRON] Đã thiết lập xong các job tự động hóa.");
};

module.exports = setupCronJobs;
