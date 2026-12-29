/**
 * authController.js
 * Xử lý xác thực người dùng: đăng ký, đăng nhập, OTP, quên/đổi mật khẩu, cập nhật profile.
 * JWT có hiệu lực 1 ngày. OTP hết hạn sau 5 phút (TTL index MongoDB).
 */
const User       = require("../models/User");
const OTP        = require("../models/OTP");
const SiteLock   = require("../models/SiteLock");
const Booking    = require("../models/Booking");
const bcrypt     = require("bcryptjs");
const jwt        = require("jsonwebtoken");
const { sendOtpEmail } = require("../services/emailSender");

// ==========================================
// REGEX VALIDATION
// ==========================================

// Số điện thoại Việt Nam: bắt đầu bằng 0, tổng 10-11 chữ số
const PHONE_REGEX = /^0[0-9]{9,10}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Họ tên: chỉ cho phép chữ cái và khoảng trắng (hỗ trợ tiếng Việt)
const NAME_REGEX = /^[a-zA-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠàáâãèéêìíòóôõùúăđĩũơƯĂẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼỀỀỂẾưăạảấầẩẫậắằẳẵặẹẻẽềềểếỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦỨỪễệỉịọỏốồổỗộớờởỡợụủứừỮỰỲỴÝỶỸửữựỳỵỷỹ\s]+$/;

// Mật khẩu: 8-16 ký tự, phải có chữ thường, chữ hoa, số và ký tự đặc biệt
const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()>\.]).{8,16}$/;

/**
 * Lưu OTP mới, gửi qua Resend, rồi mới dọn mã cũ.
 * Nếu Resend lỗi, chỉ xóa mã mới và giữ nguyên mã còn hiệu lực trước đó.
 */
const issueOtp = async (email, subject, description) => {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const otpCode = Math.floor(1000 + Math.random() * 9000).toString();
  const otpRecord = await new OTP({ email: normalizedEmail, otp: otpCode }).save();

  try {
    await sendOtpEmail(normalizedEmail, subject, description, otpCode);
  } catch (error) {
    try {
      await OTP.deleteOne({ _id: otpRecord._id });
    } catch (cleanupError) {
      console.error("Không thể xóa OTP chưa gửi được:", cleanupError.message);
    }
    throw error;
  }

  try {
    await OTP.deleteMany({ email: normalizedEmail, _id: { $ne: otpRecord._id } });
  } catch (cleanupError) {
    console.error("Không thể dọn OTP cũ:", cleanupError.message);
  }
  return otpCode;
};

/**
 * Tài khoản đã được khách tự đăng ký (hoặc Admin tạo tài khoản quản trị).
 * Hồ sơ khách do Admin tạo khi đặt lịch hộ (is_registered = false hoặc email tạm
 * @caohienstudio.local) KHÔNG được coi là tài khoản: không đăng nhập, không quên/đổi mật khẩu.
 */
const isRegisteredAccount = (user) => {
  if (!user) return false;
  if (user.is_registered === false) return false;
  return !String(user.email || "").toLowerCase().endsWith("@caohienstudio.local");
};
exports.isRegisteredAccount = isRegisteredAccount;

const UNREGISTERED_ACCOUNT_MESSAGE =
  "Email này chưa đăng ký tài khoản. Nếu bạn từng đặt lịch tại Studio, vui lòng Đăng ký bằng email này để kích hoạt tài khoản và xem lại đơn.";

const respondOtpSendError = (res, error, fallbackMessage) => {
  const response = { message: error.publicMessage || fallbackMessage };
  if (process.env.NODE_ENV !== "production") response.error = error.message;
  return res.status(error.statusCode || 500).json(response);
};

// ==========================================
// AUTH ENDPOINTS
// ==========================================

/**
 * [POST] /api/auth/register
 * Đăng ký tài khoản mới.
 * Validate họ tên, SĐT và mật khẩu; kiểm tra email trùng; mã hóa mật khẩu bcrypt.
 */
exports.register = async (req, res) => {
  try {
    const fullName = String(req.body.fullName || "").trim();
    const phone    = String(req.body.phone || "").trim();
    const email    = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const otp      = String(req.body.otp || "").trim();

    // Validate dữ liệu đầu vào
    if (!fullName || !NAME_REGEX.test(fullName)) {
      return res.status(400).json({
        message: "Họ và tên không hợp lệ (không chứa số hoặc ký tự đặc biệt)!",
      });
    }
    if (!PHONE_REGEX.test(phone)) {
      return res.status(400).json({
        message: "Số điện thoại phải bắt đầu bằng số 0 và có 10-11 chữ số!",
      });
    }
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: "Email không hợp lệ!" });
    }
    if (!PASSWORD_REGEX.test(password)) {
      return res.status(400).json({ message: "Mật khẩu không đạt yêu cầu bảo mật!" });
    }
    if (!otp) {
      return res.status(400).json({ message: "Vui lòng xác thực mã OTP trước khi đăng ký!" });
    }

    // Xác thực OTP còn hiệu lực
    const otpRecord = await OTP.findOne({
      email,
      otp,
      createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
    });
    if (!otpRecord) {
      return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn!" });
    }

    // Kiểm tra email đã tồn tại
    const existingUser = await User.findOne({ email });
    if (existingUser && (isRegisteredAccount(existingUser) || existingUser.role !== "CUSTOMER")) {
      return res.status(400).json({ message: "Email đã tồn tại!" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    let createdUser;
    if (existingUser) {
      // Kích hoạt hồ sơ khách do Admin tạo khi đặt lịch hộ → giữ nguyên _id để các đơn cũ vẫn liên kết
      existingUser.full_name     = fullName;
      existingUser.phone         = phone;
      existingUser.password_hash = hashedPassword;
      existingUser.is_registered = true;
      createdUser = await existingUser.save();
    } else {
      createdUser = await User.create({
        full_name:     fullName,
        phone,
        email,
        password_hash: hashedPassword,
        is_registered: true,
      });
    }

    // Liên kết các đơn đặt lịch vãng lai trước đây có cùng email về tài khoản mới
    await Booking.updateMany(
      { customer_id: null, customer_email: email },
      { $set: { customer_id: createdUser._id } },
    );

    // Xóa OTP đã dùng để xác thực email đăng ký
    await OTP.deleteMany({ email });

    res.status(201).json({ message: "Đăng ký thành công!" });
  } catch (error) {
    res.status(500).json({ message: "Lỗi server", error: error.message });
  }
};

/**
 * [POST] /api/auth/login
 * Đăng nhập. Kiểm tra email, trạng thái tài khoản và mật khẩu.
 * Trả về JWT token (1 ngày) nếu thành công.
 * Tài khoản Super Admin được kiểm tra trước từ biến môi trường (không lưu DB).
 */
exports.login = async (req, res) => {
  try {
    const email    = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (!email || !password) {
      return res.status(400).json({ message: "Vui lòng nhập đầy đủ email và mật khẩu!" });
    }

    // --- Super Admin hardcoded (chỉ lưu trong .env, không cần có trong DB) ---
    const SUPER_ADMIN_EMAIL    = String(process.env.SUPER_ADMIN_EMAIL || process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const SUPER_ADMIN_PASSWORD = process.env.SUPER_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
    const SUPER_ADMIN_NAME     = process.env.ADMIN_FULL_NAME || "Admin Cao Hiển Studio";

    if (
      SUPER_ADMIN_EMAIL &&
      SUPER_ADMIN_PASSWORD &&
      email === SUPER_ADMIN_EMAIL &&
      password === SUPER_ADMIN_PASSWORD
    ) {
      const token = jwt.sign(
        { isSuperAdmin: true, email: SUPER_ADMIN_EMAIL, full_name: SUPER_ADMIN_NAME, role: "ADMIN" },
        process.env.JWT_SECRET,
        { expiresIn: "1d" }
      );
      return res.status(200).json({
        message: "Đăng nhập thành công",
        token,
        user: {
          id: "super-admin",
          email: SUPER_ADMIN_EMAIL,
          full_name: SUPER_ADMIN_NAME,
          phone: process.env.ADMIN_PHONE || "",
          role: "ADMIN",
          isSuperAdmin: true,
        },
      });
    }
    // -------------------------------------------------------------------------

    // --- Nếu website đang bị khóa, chặn toàn bộ tài khoản ngoại trừ Super Admin ---
    const siteLock = await SiteLock.findOne();
    if (siteLock && siteLock.isLocked) {
      return res.status(403).json({
        message: "Website hiện đang trong trạng thái bảo trì/tạm khóa. Chỉ Super Admin mới có quyền truy cập.",
      });
    }
    // -----------------------------------------------------------------------------

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: "Email hoặc mật khẩu không đúng!" });
    }

    if (!isRegisteredAccount(user)) {
      return res.status(400).json({ message: UNREGISTERED_ACCOUNT_MESSAGE, code: "ACCOUNT_NOT_REGISTERED" });
    }

    if (!user.is_active) {
      return res.status(403).json({
        message: "Tài khoản của bạn đã bị khóa đăng nhập. Vui lòng liên hệ quản trị viên.",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(400).json({ message: "Email hoặc mật khẩu không đúng!" });
    }

    // Đồng bộ các đơn đặt lịch vãng lai trước đây có cùng email về tài khoản khách hàng
    if (user.role === "CUSTOMER" && user.email) {
      await Booking.updateMany(
        { customer_id: null, customer_email: String(user.email).trim().toLowerCase() },
        { $set: { customer_id: user._id } },
      );
    }

    const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, {
      expiresIn: "1d",
    });

    res.status(200).json({
      message: "Đăng nhập thành công",
      token,
      user: {
        id:        user._id,
        email:     user.email,
        full_name: user.full_name,
        phone:     user.phone,
        role:      user.role,
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi server", error: error.message });
  }
};

/**
 * [POST] /api/auth/reset-password | [PUT] /api/auth/reset-password-profile
 * Đặt lại mật khẩu sau khi xác thực OTP thành công.
 * Validate độ mạnh mật khẩu, xác thực OTP hợp lệ, mã hóa bcrypt và xóa OTP.
 */
exports.resetPassword = async (req, res) => {
  try {
    const newPassword = String(req.body.newPassword || "");
    const otp         = String(req.body.otp || "").trim();

    if (req.user?.isSuperAdmin) {
      return res.status(400).json({
        message: "Tài khoản Super Admin được cấu hình từ biến môi trường, không thể đổi mật khẩu trực tuyến.",
      });
    }

    let targetUser = null;
    let targetEmail = String(req.body.email || "").trim().toLowerCase();

    if (req.user?.id) {
      targetUser = await User.findById(req.user.id);
      if (!targetUser) {
        return res.status(404).json({ message: "Không tìm thấy tài khoản!" });
      }
      targetEmail = String(targetUser.email || "").trim().toLowerCase();
    } else {
      if (!EMAIL_REGEX.test(targetEmail)) {
        return res.status(400).json({ message: "Email không hợp lệ!" });
      }
      targetUser = await User.findOne({ email: targetEmail });
      if (!targetUser) {
        return res.status(404).json({ message: "Không tìm thấy tài khoản với email này!" });
      }
    }

    // Hồ sơ khách do Admin tạo không được "đặt lại mật khẩu" — tránh vô tình tạo tài khoản mới
    if (!isRegisteredAccount(targetUser)) {
      return res.status(404).json({ message: UNREGISTERED_ACCOUNT_MESSAGE, code: "ACCOUNT_NOT_REGISTERED" });
    }

    if (!PASSWORD_REGEX.test(newPassword)) {
      return res.status(400).json({ message: "Mật khẩu không đạt yêu cầu bảo mật!" });
    }
    if (!otp) {
      return res.status(400).json({ message: "Vui lòng xác thực mã OTP trước khi đổi mật khẩu!" });
    }

    const otpRecord = await OTP.findOne({
      email: targetEmail,
      otp,
      createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
    });
    if (!otpRecord) {
      return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn!" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    targetUser.password_hash = hashedPassword;
    await targetUser.save();
    await OTP.deleteMany({ email: targetEmail });

    res.status(200).json({ message: "Đổi mật khẩu thành công!" });
  } catch (error) {
    res.status(500).json({ message: "Lỗi server", error: error.message });
  }
};

/**
 * [PUT] /api/auth/change-password
 * Đổi mật khẩu bằng mật khẩu hiện tại (dùng cho Admin / người dùng đã đăng nhập).
 */
exports.changePassword = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin) {
      return res.status(400).json({
        message: "Tài khoản Super Admin được cấu hình từ biến môi trường, không thể đổi mật khẩu trực tuyến.",
      });
    }

    const oldPassword = String(req.body.oldPassword || "");
    const newPassword = String(req.body.newPassword || "");

    if (!oldPassword || !newPassword) {
      return res.status(400).json({ message: "Vui lòng nhập đầy đủ mật khẩu hiện tại và mật khẩu mới!" });
    }
    if (!PASSWORD_REGEX.test(newPassword)) {
      return res.status(400).json({
        message: "Mật khẩu mới phải từ 8-16 ký tự, gồm chữ thường, chữ hoa, số và ký tự đặc biệt!",
      });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ message: "Không tìm thấy tài khoản!" });
    }

    const isMatch = await bcrypt.compare(oldPassword, user.password_hash);
    if (!isMatch) {
      return res.status(400).json({ message: "Mật khẩu hiện tại không chính xác!" });
    }

    user.password_hash = await bcrypt.hash(newPassword, 10);
    await user.save();

    return res.status(200).json({ message: "Đổi mật khẩu thành công!" });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi server", error: error.message });
  }
};

// ==========================================
// OTP ENDPOINTS
// ==========================================

/**
 * [POST] /api/auth/send-register-otp
 * Gửi OTP xác thực email để đăng ký tài khoản mới.
 * Yêu cầu email chưa được đăng ký.
 */
exports.sendRegisterOtp = async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: "Email không hợp lệ!" });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser && (isRegisteredAccount(existingUser) || existingUser.role !== "CUSTOMER")) {
      return res.status(400).json({ message: "Email đã được sử dụng!" });
    }

    await issueOtp(
      email,
      "Mã xác thực Đăng ký tài khoản - Cao Hiển Studio",
      "Sử dụng mã xác thực dưới đây để hoàn tất việc đăng ký tài khoản.",
    );

    res.status(200).json({ message: "Mã OTP đã được gửi!" });
  } catch (error) {
    console.error("Lỗi gửi OTP đăng ký:", error);
    respondOtpSendError(res, error, "Không thể gửi mã OTP đăng ký. Vui lòng thử lại.");
  }
};

/**
 * [POST] /api/auth/forgot-password
 * Gửi OTP khôi phục mật khẩu về email.
 * Yêu cầu email đã tồn tại trong hệ thống.
 */
exports.forgotPassword = async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: "Email không hợp lệ!" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: "Không tìm thấy tài khoản với email này!" });
    }
    if (!isRegisteredAccount(user)) {
      return res.status(404).json({ message: UNREGISTERED_ACCOUNT_MESSAGE, code: "ACCOUNT_NOT_REGISTERED" });
    }

    await issueOtp(
      email,
      "Mã xác thực Khôi phục mật khẩu - Cao Hiển Studio",
      "Sử dụng mã xác thực dưới đây để khôi phục mật khẩu của bạn.",
    );

    res.status(200).json({ message: "Mã OTP đã được gửi!" });
  } catch (error) {
    console.error("Lỗi gửi OTP khôi phục mật khẩu:", error);
    respondOtpSendError(res, error, "Không thể gửi mã OTP. Vui lòng thử lại.");
  }
};

/**
 * [POST] /api/auth/verify-otp
 * Xác thực mã OTP — kiểm tra khớp email + otp trong DB.
 */
exports.verifyOTP = async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const otp = String(req.body.otp || "").trim();
    const record = await OTP.findOne({
      email,
      otp,
      createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
    });

    if (!record) {
      return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn!" });
    }

    res.status(200).json({ message: "Mã OTP hợp lệ!" });
  } catch (error) {
    res.status(500).json({ message: "Lỗi server", error });
  }
};

/**
 * [POST] /api/auth/send-update-otp
 * Gửi OTP xác nhận thay đổi email hoặc thông tin bảo mật.
 * Nếu đổi email → gửi đến email mới; nếu không → gửi đến email hiện tại.
 * Yêu cầu đăng nhập (verifyToken middleware).
 */
exports.sendUpdateOtp = async (req, res) => {
  try {
    const user        = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: "Không tìm thấy tài khoản." });
    const targetEmail = String(req.body.email || user.email || "").trim().toLowerCase();
    if (!EMAIL_REGEX.test(targetEmail)) {
      return res.status(400).json({ message: "Email không hợp lệ!" });
    }

    await issueOtp(
      targetEmail,
      "Mã xác nhận thay đổi thông tin bảo mật - Cao Hiển Studio",
      "Sử dụng mã xác thực dưới đây để xác nhận thay đổi thông tin bảo mật.",
    );

    res.status(200).json({ message: "Mã OTP đã được gửi đến Email của bạn!" });
  } catch (error) {
    console.error("Lỗi gửi OTP cập nhật tài khoản:", error);
    respondOtpSendError(res, error, "Không thể gửi mã OTP. Vui lòng thử lại.");
  }
};

// ==========================================
// PROFILE ENDPOINTS
// ==========================================

/**
 * [GET] /api/auth/me
 * Lấy thông tin profile của người dùng đang đăng nhập.
 * Trường password_hash không được trả về.
 */
exports.getMe = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin) {
      return res.status(200).json({
        _id: "super-admin",
        id: "super-admin",
        email: req.user.email,
        full_name: req.user.full_name || process.env.ADMIN_FULL_NAME || "Admin Cao Hiển Studio",
        phone: process.env.ADMIN_PHONE || "",
        role: "ADMIN",
        isSuperAdmin: true,
      });
    }
    const user = await User.findById(req.user.id).select("-password_hash");
    if (!user) {
      return res.status(404).json({ message: "Không tìm thấy người dùng" });
    }
    res.status(200).json(user);
  } catch (error) {
    res.status(500).json({ message: "Lỗi server", error: error.message });
  }
};

/**
 * [PUT] /api/auth/update-profile
 * Cập nhật profile người dùng (họ tên, SĐT, email).
 * Đổi email bắt buộc phải có OTP hợp lệ gửi đến email mới.
 */
exports.updateProfile = async (req, res) => {
  try {
    if (req.user?.isSuperAdmin) {
      return res.status(400).json({
        message: "Tài khoản Super Admin được cấu hình từ biến môi trường, không thể chỉnh sửa tại đây.",
      });
    }

    const { full_name, phone, otp } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();

    const currentUser = await User.findById(req.user.id);
    if (!currentUser) {
      return res.status(404).json({ message: "Không tìm thấy người dùng" });
    }

    const updateData = {};

    // Cập nhật họ tên và SĐT nếu được gửi lên và không rỗng
    if (full_name !== undefined && String(full_name).trim() !== "") {
      const trimmedName = String(full_name).trim();
      if (!NAME_REGEX.test(trimmedName)) {
        return res.status(400).json({
          message: "Họ và tên không hợp lệ (không chứa số hoặc ký tự đặc biệt)!",
        });
      }
      updateData.full_name = trimmedName;
    }
    if (phone !== undefined && String(phone).trim() !== "") {
      const trimmedPhone = String(phone).trim();
      if (!PHONE_REGEX.test(trimmedPhone)) {
        return res.status(400).json({
          message: "Số điện thoại phải bắt đầu bằng số 0 và có 10-11 chữ số!",
        });
      }
      updateData.phone = trimmedPhone;
    }

    // Đổi email: yêu cầu OTP hợp lệ
    const isEmailChanged = email && email !== currentUser.email;

    if (isEmailChanged) {
      if (!EMAIL_REGEX.test(email)) {
        return res.status(400).json({ message: "Email mới không hợp lệ!" });
      }
      // Kiểm tra email mới chưa được dùng bởi tài khoản khác
      const existingUser = await User.findOne({ email, _id: { $ne: req.user.id } });
      if (existingUser) {
        return res.status(400).json({ message: "Email này đã được người khác sử dụng!" });
      }

      // Bắt buộc có OTP
      if (!otp) {
        return res.status(400).json({ message: "Hệ thống cần mã OTP để xác nhận đổi Email!" });
      }

      // Xác thực OTP
      const otpRecord = await OTP.findOne({
        email,
        otp: String(otp).trim(),
        createdAt: { $gt: new Date(Date.now() - 5 * 60 * 1000) },
      });
      if (!otpRecord) {
        return res.status(400).json({ message: "Mã OTP không chính xác hoặc đã hết hạn!" });
      }

      updateData.email = email;
      await OTP.deleteMany({ email });
    }

    // Không có gì thay đổi
    if (Object.keys(updateData).length === 0) {
      return res.status(200).json({
        message: "Không có thông tin nào được thay đổi",
        user: currentUser,
      });
    }

    const updatedUser = await User.findByIdAndUpdate(req.user.id, updateData, { new: true })
      .select("-password_hash");

    res.status(200).json({ message: "Cập nhật thành công!", user: updatedUser });
  } catch (error) {
    res.status(500).json({ message: "Lỗi server", error: error.message });
  }
};
