/**
 * GuestOrderLookup.jsx
 * Trang tra cứu, theo dõi tiến độ và hủy yêu cầu đặt lịch dành cho khách không cần đăng nhập (Guest).
 * Hỗ trợ 2 chế độ:
 *  1. Tra cứu đơn bằng Mã đơn (#CHS261227001 hoặc mã đơn cũ 8 ký tự), không yêu cầu email.
 *  2. Tra cứu đơn bằng Email (xác thực OTP 4 chữ số để xem toàn bộ danh sách đơn gắn với email).
 * Hủy đơn yêu cầu xác thực OTP (hoặc phiên OTP đã xác thực) để bảo vệ quyền riêng tư.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Card,
  Tabs,
  Form,
  Input,
  Button,
  Tag,
  Alert,
  Steps,
  Row,
  Col,
  Descriptions,
  Space,
  Modal,
  Divider,
  Typography,
  List,
  message,
} from "antd";
import {
  SearchOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
  FileTextOutlined,
  CloseCircleOutlined,
  ExclamationCircleFilled,
  ReloadOutlined,
  CalendarOutlined,
  PhoneOutlined,
  UserOutlined,
} from "@ant-design/icons";
import axios from "axios";
import dayjs from "dayjs";
import "../../Home.css";
import {
  getStatusConfig,
  normalizeBookingStatus,
  getBookingSchedulePhase,
  formatBookingCodeWithHash,
  normalizeBookingCodeInput,
  isValidBookingCodeInput,
  formatCustomerSessionLabel,
  ADJUSTMENT_TYPE_META,
  formatSignedCurrencyDelta,
} from "../../utils/bookingStatus";

const { Text } = Typography;

const API_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PRIMARY_COLOR = "#BFA16A";

const PAYMENT_METHOD_LABELS = {
  CASH: "Tiền mặt tại Studio",
  TRANSFER: "Chuyển khoản ngân hàng",
  MANUAL: "Thanh toán thủ công",
};

const STEP_INDEX_MAP = {
  REQUESTED: 0,
  WAITING_PAYMENT: 1,
  CONFIRMED: 2,
  COMPLETED: 3,
};

const formatCurrency = (value) => `${Number(value || 0).toLocaleString("vi-VN")}đ`;

const renderPaymentStatus = (text) => {
  const finalText = text === "Đã hết hạn" ? "Chưa thanh toán" : text;
  let color = "orange";
  if (finalText === "Đã thanh toán") color = "blue";
  if (finalText === "Đã tất toán") color = "green";
  return <Tag color={color}>{finalText || "Chưa thanh toán"}</Tag>;
};

const extractMainServices = (booking) => {
  if (!booking) return [];
  if (Array.isArray(booking.original_service_ids) && booking.original_service_ids.length > 0) {
    return booking.original_service_ids
      .map((s) => (typeof s === "object" ? s?.name : s))
      .filter(Boolean);
  }
  if (booking.service_id) {
    return [typeof booking.service_id === "object" ? booking.service_id.name : booking.service_id];
  }
  return ["Dịch vụ chính"];
};

const extractAddonServices = (booking) => {
  if (!booking || !Array.isArray(booking.extra_service_ids) || booking.extra_service_ids.length === 0) {
    return [];
  }
  const mainIds = new Set(
    [
      ...(Array.isArray(booking.original_service_ids) ? booking.original_service_ids : []),
      booking.service_id,
    ]
      .map((s) => String(typeof s === "object" ? s?._id : s || ""))
      .filter(Boolean),
  );
  return booking.extra_service_ids
    .filter((s) => !mainIds.has(String(typeof s === "object" ? s?._id : s || "")))
    .map((s) => (typeof s === "object" ? s?.name : s))
    .filter(Boolean);
};

const GuestOrderLookup = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [quickForm] = Form.useForm();
  const [emailLookupForm] = Form.useForm();
  const [cancelOtpForm] = Form.useForm();

  const initialCode = normalizeBookingCodeInput(searchParams.get("code") || "");

  const [activeTab, setActiveTab] = useState("quick");
  const [searching, setSearching] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState(null);
  const [lastQuickQuery, setLastQuickQuery] = useState(null);

  // Tra cứu theo Email + OTP
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [sendingEmailOtp, setSendingEmailOtp] = useState(false);
  const [verifyingEmailOtp, setVerifyingEmailOtp] = useState(false);
  const [emailBookings, setEmailBookings] = useState([]);
  const [guestSessionToken, setGuestSessionToken] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState("");

  // Modal hủy đơn (xác thực OTP hoặc dùng phiên guestSessionToken)
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelOtpSent, setCancelOtpSent] = useState(false);
  const [cancelMaskedEmail, setCancelMaskedEmail] = useState("");
  const [sendingCancelOtp, setSendingCancelOtp] = useState(false);
  const [canceling, setCanceling] = useState(false);

  const autoSearchedRef = useRef(false);

  const storedUser = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem("user") || "null");
    } catch {
      return null;
    }
  }, []);
  const isLoggedInCustomer = Boolean(localStorage.getItem("token")) && storedUser?.role === "CUSTOMER";

  // Tra cứu nhanh chỉ bằng Mã đơn (không yêu cầu email/SĐT)
  const runQuickLookup = useCallback(async ({ booking_code }, { silent = false } = {}) => {
    const cleanCode = normalizeBookingCodeInput(booking_code);
    if (!cleanCode) return;

    setSearching(true);
    try {
      const res = await axios.post(`${API_URL}/bookings/guest/lookup`, {
        booking_code: cleanCode,
      });
      setSelectedBooking(res.data.booking);
      setLastQuickQuery({ booking_code: cleanCode });
      if (!silent) {
        message.success(`Đã tìm thấy đơn đặt lịch #${res.data.booking.booking_code}`);
      }
    } catch (err) {
      if (!silent) {
        message.error(
          err.response?.data?.message ||
            "Không tìm thấy đơn đặt lịch khớp với mã đơn đã nhập.",
        );
      }
      setSelectedBooking(null);
    } finally {
      setSearching(false);
    }
  }, []);

  // Tự điền và tra cứu khi khách mở link từ email (/track-booking?code=...)
  useEffect(() => {
    if (initialCode) {
      quickForm.setFieldsValue({
        booking_code: initialCode,
      });
    }
    if (initialCode && !autoSearchedRef.current) {
      autoSearchedRef.current = true;
      runQuickLookup({ booking_code: initialCode }, { silent: true });
    }
  }, [initialCode, quickForm, runQuickLookup]);

  // Gửi OTP cho Tab 2 (tra cứu theo email)
  const handleSendEmailLookupOtp = async () => {
    try {
      const { email } = await emailLookupForm.validateFields(["email"]);
      setSendingEmailOtp(true);
      const res = await axios.post(`${API_URL}/bookings/guest/send-otp`, {
        email: email.trim().toLowerCase(),
      });
      setEmailOtpSent(true);
      message.success(res.data?.message || "Mã OTP đã được gửi đến email của bạn.");
    } catch (err) {
      if (err?.errorFields) return;
      message.error(err.response?.data?.message || "Không thể gửi mã OTP.");
    } finally {
      setSendingEmailOtp(false);
    }
  };

  // Xác thực OTP cho Tab 2 và lấy danh sách đơn của email đó
  const handleVerifyEmailLookupOtp = async (values) => {
    setVerifyingEmailOtp(true);
    try {
      const res = await axios.post(`${API_URL}/bookings/guest/lookup-by-email`, {
        email: values.email.trim().toLowerCase(),
        otp: values.otp.trim(),
      });
      const list = Array.isArray(res.data?.bookings) ? res.data.bookings : [];
      setEmailBookings(list);
      setGuestSessionToken(res.data?.guest_session_token || "");
      setVerifiedEmail(res.data?.email || values.email.trim().toLowerCase());
      if (list.length > 0) {
        setSelectedBooking(list[0]);
        message.success(`Tìm thấy ${list.length} đơn đặt lịch gắn với email này.`);
      } else {
        setSelectedBooking(null);
        message.info("Chưa có đơn đặt lịch nào gắn với email này.");
      }
    } catch (err) {
      message.error(err.response?.data?.message || "Mã OTP không chính xác hoặc đã hết hạn.");
    } finally {
      setVerifyingEmailOtp(false);
    }
  };

  // Mở modal hủy đơn
  const openCancelModal = () => {
    if (!selectedBooking) return;
    setCancelReason("");
    setCancelOtpSent(false);
    setCancelMaskedEmail(selectedBooking.customer_masked_email || "");
    cancelOtpForm.resetFields();
    setCancelModalOpen(true);
  };

  // Gửi OTP xác nhận hủy đơn (khi chưa có guestSessionToken)
  const handleSendCancelOtp = async () => {
    if (!selectedBooking) return;
    setSendingCancelOtp(true);
    try {
      const res = await axios.post(`${API_URL}/bookings/guest/send-otp`, {
        booking_id: selectedBooking._id,
      });
      setCancelOtpSent(true);
      if (res.data?.masked_email) setCancelMaskedEmail(res.data.masked_email);
      message.success(res.data?.message || "Đã gửi mã OTP xác nhận hủy về email của bạn.");
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể gửi mã OTP hủy đơn.");
    } finally {
      setSendingCancelOtp(false);
    }
  };

  // Gửi yêu cầu hủy đơn chính thức
  const handleConfirmCancel = async (formValues = {}) => {
    if (!selectedBooking) return;
    setCanceling(true);
    try {
      const payload = {
        booking_id: selectedBooking._id,
        reason: cancelReason.trim(),
      };
      const canUseSession =
        Boolean(guestSessionToken) &&
        Boolean(verifiedEmail) &&
        !cancelOtpSent;

      if (canUseSession) {
        payload.guest_session_token = guestSessionToken;
      } else {
        payload.otp = String(formValues.otp || "").trim();
      }

      const res = await axios.post(`${API_URL}/bookings/guest/cancel`, payload);
      const updated = res.data?.booking;
      if (updated) {
        setSelectedBooking(updated);
        setEmailBookings((prev) =>
          prev.map((item) => (String(item._id) === String(updated._id) ? updated : item)),
        );
      }
      setCancelModalOpen(false);
      message.success(
        "Hủy yêu cầu đặt lịch thành công! Email xác nhận đã được gửi tới bạn và Cao Hiển Studio.",
      );
    } catch (err) {
      if (err.response?.data?.code === "GUEST_SESSION_EXPIRED") {
        setGuestSessionToken("");
        message.warning("Phiên xác thực đã hết hạn. Vui lòng nhận mã OTP mới để xác nhận hủy.");
        return;
      }
      message.error(err.response?.data?.message || "Không thể hủy đơn đặt lịch.");
    } finally {
      setCanceling(false);
    }
  };

  const handleRefreshSelected = () => {
    if (lastQuickQuery) {
      runQuickLookup(lastQuickQuery, { silent: false });
    } else if (selectedBooking) {
      message.info("Vui lòng tra cứu lại để cập nhật trạng thái mới nhất.");
    }
  };

  const displayStatus = selectedBooking ? normalizeBookingStatus(selectedBooking.status) : null;
  const statusConfig = displayStatus ? getStatusConfig(displayStatus) : null;
  const schedulePhase = selectedBooking ? getBookingSchedulePhase(selectedBooking) : null;
  const currentStep = displayStatus ? (STEP_INDEX_MAP[displayStatus] ?? 0) : 0;
  const canPay = selectedBooking && ["CONTRACT_SENT", "WAITING_PAYMENT"].includes(selectedBooking.status);
  const canCancel = Boolean(selectedBooking?.can_cancel);
  const mainServices = extractMainServices(selectedBooking);
  const addonServices = extractAddonServices(selectedBooking);
  const useVerifiedSessionDirectly = Boolean(guestSessionToken && verifiedEmail && activeTab === "email");

  return (
    <div className="home-page-container" style={{ minHeight: "100vh", padding: "90px 0 80px", background: "#FAF7F2" }}>
      <div style={{ maxWidth: 960, margin: "0 auto", padding: "0 20px" }}>
        {/* Tiêu đề trang Luxury */}
        <div style={{ textAlign: "center", marginBottom: 36 }}>
          <span
            style={{
              color: PRIMARY_COLOR,
              letterSpacing: "3px",
              fontSize: "11px",
              fontWeight: 600,
              textTransform: "uppercase",
              display: "block",
              marginBottom: 12,
            }}
          >
            ORDER TRACKING
          </span>
          <h1
            className="font-serif-luxury"
            style={{
              fontSize: "clamp(26px, 3.8vw, 40px)",
              fontWeight: 400,
              lineHeight: 1.25,
              letterSpacing: "-0.3px",
              color: "#1F1F1F",
              margin: "0 0 14px 0",
            }}
          >
            Tra Cứu{" "}
            <span className="text-gold" style={{ fontStyle: "italic", fontWeight: 400 }}>
              Đơn Đặt Lịch
            </span>
          </h1>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, margin: "0 auto 16px" }}>
            <div style={{ width: 40, height: 1, background: PRIMARY_COLOR }} />
            <div style={{ width: 6, height: 6, background: PRIMARY_COLOR, transform: "rotate(45deg)" }} />
            <div style={{ width: 40, height: 1, background: PRIMARY_COLOR }} />
          </div>
          <p style={{ color: "#666", fontSize: 14.5, lineHeight: 1.8, maxWidth: 620, margin: "0 auto", fontWeight: 300 }}>
            Dành cho khách đặt lịch không cần tài khoản — theo dõi tiến độ xử lý, xem hợp đồng điện tử hoặc hủy yêu cầu đặt lịch nhanh chóng.
          </p>
        </div>

        {/* Gợi ý chuyển nhanh nếu khách đã đăng nhập tài khoản */}
        {isLoggedInCustomer && (
          <Alert
            type="info"
            showIcon
            icon={<UserOutlined />}
            style={{ marginBottom: 20, borderRadius: 10 }}
            message="Bạn đang đăng nhập tài khoản khách hàng"
            description={
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span>Bạn có thể xem toàn bộ lịch sử đặt lịch của mình nhanh hơn tại trang Quản lý đơn đặt lịch.</span>
                <Button
                  size="small"
                  type="primary"
                  onClick={() => navigate("/customer/my-bookings")}
                  style={{ background: PRIMARY_COLOR, borderColor: PRIMARY_COLOR }}
                >
                  Mở đơn của tôi
                </Button>
              </div>
            }
          />
        )}

        {/* Khối Tìm kiếm 2 Tab */}
        <div className="glass-panel" style={{ padding: "24px 28px", borderRadius: 12, marginBottom: 28 }}>
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key)}
            items={[
              {
                key: "quick",
                label: (
                  <span>
                    <SearchOutlined style={{ marginRight: 6 }} />
                    Tra cứu đơn bằng Mã đơn
                  </span>
                ),
                children: (
                  <Form
                    form={quickForm}
                    layout="vertical"
                    onFinish={(values) => runQuickLookup(values)}
                    requiredMark={false}
                  >
                    <Row gutter={16} align="bottom">
                      <Col xs={24} md={18}>
                        <Form.Item
                          label="Mã đơn đặt lịch"
                          name="booking_code"
                          rules={[
                            { required: true, message: "Vui lòng nhập mã đơn đặt lịch." },
                            {
                              validator: (_, value) => {
                                if (!value || isValidBookingCodeInput(value)) {
                                  return Promise.resolve();
                                }
                                return Promise.reject(
                                  new Error("Mã đơn không hợp lệ (VD: #CHS261227001)."),
                                );
                              },
                            },
                          ]}
                        >
                          <Input
                            size="large"
                            placeholder="Nhập mã đơn đặt lịch (VD: #CHS261227001)"
                            prefix={<SafetyCertificateOutlined style={{ color: PRIMARY_COLOR }} />}
                            style={{ textTransform: "uppercase" }}
                          />
                        </Form.Item>
                      </Col>
                      <Col xs={24} md={6}>
                        <Form.Item>
                          <Button
                            type="primary"
                            htmlType="submit"
                            size="large"
                            block
                            loading={searching}
                            icon={<SearchOutlined />}
                            style={{
                              background: "linear-gradient(135deg, #D4B26F 0%, #BFA16A 100%)",
                              borderColor: PRIMARY_COLOR,
                              fontWeight: 600,
                              height: 40,
                            }}
                          >
                            Tra cứu
                          </Button>
                        </Form.Item>
                      </Col>
                    </Row>
                  </Form>
                ),
              },
              {
                key: "email",
                label: (
                  <span>
                    <MailOutlined style={{ marginRight: 6 }} />
                    Tra cứu đơn bằng Email
                  </span>
                ),
                children: (
                  <Form
                    form={emailLookupForm}
                    layout="vertical"
                    onFinish={handleVerifyEmailLookupOtp}
                    requiredMark={false}
                  >
                    <Row gutter={16} align="bottom">
                      <Col xs={24} md={11}>
                        <Form.Item
                          label="Email đã dùng khi đặt lịch"
                          name="email"
                          rules={[
                            { required: true, message: "Vui lòng nhập email." },
                            { type: "email", message: "Email không hợp lệ." },
                          ]}
                        >
                          <Input
                            size="large"
                            placeholder="khachhang@gmail.com"
                            prefix={<MailOutlined style={{ color: PRIMARY_COLOR }} />}
                            onChange={() => {
                              if (emailOtpSent) setEmailOtpSent(false);
                            }}
                          />
                        </Form.Item>
                      </Col>

                      <Col xs={24} md={6}>
                        <Form.Item label=" ">
                          <Button
                            size="large"
                            block
                            loading={sendingEmailOtp}
                            onClick={handleSendEmailLookupOtp}
                            style={{ borderColor: PRIMARY_COLOR, color: "#8B7045", fontWeight: 500 }}
                          >
                            {emailOtpSent ? "Gửi lại OTP" : "Gửi mã OTP"}
                          </Button>
                        </Form.Item>
                      </Col>

                      <Col xs={24} md={7}>
                        <Form.Item
                          label="Mã OTP (4 chữ số)"
                          name="otp"
                          rules={[
                            { required: true, message: "Nhập mã OTP 4 chữ số." },
                            { pattern: /^\d{4}$/, message: "Mã OTP gồm 4 chữ số." },
                          ]}
                        >
                          <Space.Compact style={{ width: "100%" }}>
                            <Input
                              size="large"
                              maxLength={4}
                              inputMode="numeric"
                              placeholder="----"
                              disabled={!emailOtpSent}
                              style={{ letterSpacing: 6, textAlign: "center", fontWeight: 700 }}
                            />
                            <Button
                              type="primary"
                              htmlType="submit"
                              size="large"
                              disabled={!emailOtpSent}
                              loading={verifyingEmailOtp}
                              style={{ background: PRIMARY_COLOR, borderColor: PRIMARY_COLOR, fontWeight: 600 }}
                            >
                              Xem đơn
                            </Button>
                          </Space.Compact>
                        </Form.Item>
                      </Col>
                    </Row>

                    {emailBookings.length > 0 && (
                      <div style={{ marginTop: 12 }}>
                        <Divider style={{ margin: "12px 0" }} />
                        <div style={{ fontSize: 13, color: "#666", marginBottom: 10 }}>
                          Tìm thấy <strong>{emailBookings.length}</strong> đơn gắn với <strong>{verifiedEmail}</strong> — chọn một đơn để xem chi tiết:
                        </div>
                        <List
                          size="small"
                          bordered
                          style={{ background: "#fff", borderRadius: 8 }}
                          dataSource={emailBookings}
                          renderItem={(item) => {
                            const cfg = getStatusConfig(item.status);
                            const isSelected = selectedBooking && String(selectedBooking._id) === String(item._id);
                            return (
                              <List.Item
                                key={item._id}
                                onClick={() => setSelectedBooking(item)}
                                style={{
                                  cursor: "pointer",
                                  background: isSelected ? "rgba(191, 161, 106, 0.1)" : "#fff",
                                }}
                                actions={[
                                  <Button
                                    key="view"
                                    type="link"
                                    size="small"
                                    style={{ color: "#8B7045", fontWeight: 600 }}
                                    onClick={() => setSelectedBooking(item)}
                                  >
                                    {isSelected ? "Đang xem" : "Xem chi tiết"}
                                  </Button>,
                                ]}
                              >
                                <List.Item.Meta
                                  title={
                                    <Space wrap size={8}>
                                      <Text code style={{ fontWeight: 700 }}>
                                        {formatBookingCodeWithHash(item)}
                                      </Text>
                                      <Tag color={cfg.color} style={{ margin: 0 }}>
                                        {cfg.customerText || cfg.text}
                                      </Tag>
                                    </Space>
                                  }
                                  description={
                                    <span>
                                      Ngày chụp: <strong>{dayjs(item.start_time).format("DD/MM/YYYY")}</strong> ·{" "}
                                      {extractMainServices(item).join(", ")} ·{" "}
                                      <strong>{formatCurrency(item.total_amount)}</strong>
                                    </span>
                                  }
                                />
                              </List.Item>
                            );
                          }}
                        />
                      </div>
                    )}
                  </Form>
                ),
              },
            ]}
          />
        </div>

        {/* Kết quả chi tiết đơn hàng */}
        {selectedBooking && (
          <Card
            style={{ borderRadius: 12, border: "1px solid #E8DED2", boxShadow: "0 6px 24px rgba(0,0,0,0.04)" }}
            title={
              <Space wrap size={10}>
                <span style={{ fontSize: 17, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>
                  Chi tiết đơn đặt lịch
                </span>
                <Text code copyable={{ text: formatBookingCodeWithHash(selectedBooking) }} style={{ fontWeight: 700, fontSize: 14 }}>
                  {formatBookingCodeWithHash(selectedBooking)}
                </Text>
                {statusConfig && (
                  <Tag color={statusConfig.color} style={{ margin: 0, fontWeight: 600 }}>
                    {statusConfig.customerText || statusConfig.text}
                  </Tag>
                )}
                {schedulePhase && (
                  <Tag color={schedulePhase.color} style={{ margin: 0 }}>
                    {schedulePhase.customerText}
                  </Tag>
                )}
              </Space>
            }
            extra={
              lastQuickQuery && (
                <Button icon={<ReloadOutlined />} onClick={handleRefreshSelected} loading={searching}>
                  Làm mới
                </Button>
              )
            }
          >
            {/* Thanh tiến trình 4 bước */}
            {displayStatus !== "CANCELED" && (
              <div
                style={{
                  marginBottom: 24,
                  padding: "16px 20px",
                  background: "#FAF7F2",
                  borderRadius: 10,
                  border: "1px solid #efebe4",
                }}
              >
                <Steps
                  current={currentStep}
                  size="small"
                  items={[
                    { title: "Gửi yêu cầu" },
                    { title: "Hợp đồng & Cọc" },
                    {
                      title: "Đã chốt lịch",
                      description: displayStatus === "CONFIRMED" && schedulePhase ? schedulePhase.customerText : undefined,
                    },
                    { title: "Hoàn tất" },
                  ]}
                />
              </div>
            )}

            {/* 4 ô thống kê chi phí */}
            <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
              <Col xs={24} sm={12} md={6}>
                <Card size="small" style={{ borderRadius: 8 }}>
                  <div style={{ color: "#888", fontSize: 12 }}>Tổng giá trị</div>
                  <strong style={{ fontSize: 19, color: PRIMARY_COLOR }}>
                    {formatCurrency(selectedBooking.total_amount)}
                  </strong>
                </Card>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Card size="small" style={{ borderRadius: 8 }}>
                  <div style={{ color: "#888", fontSize: 12 }}>
                    Tiền cọc ({selectedBooking.deposit_percent ?? 30}%)
                  </div>
                  <strong style={{ fontSize: 19, color: "#2F2F2F" }}>
                    {formatCurrency(
                      selectedBooking.deposit_amount !== undefined && selectedBooking.deposit_amount !== null
                        ? selectedBooking.deposit_amount
                        : Math.round((selectedBooking.total_amount || 0) * 0.3),
                    )}
                  </strong>
                </Card>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Card size="small" style={{ borderRadius: 8 }}>
                  <div style={{ color: "#888", fontSize: 12 }}>Đã thanh toán</div>
                  <strong style={{ fontSize: 19, color: Number(selectedBooking.paid_amount || 0) > 0 ? "#389e0d" : "#2F2F2F" }}>
                    {formatCurrency(selectedBooking.paid_amount)}
                  </strong>
                </Card>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Card size="small" style={{ borderRadius: 8 }}>
                  <div style={{ color: "#888", fontSize: 12 }}>Còn lại</div>
                  <strong style={{ fontSize: 19, color: Number(selectedBooking.remaining_amount || 0) > 0 ? "#cf1322" : "#2F2F2F" }}>
                    {formatCurrency(selectedBooking.remaining_amount)}
                  </strong>
                </Card>
              </Col>
            </Row>

            {/* Bảng chi tiết đầy đủ */}
            <Descriptions bordered column={1} labelStyle={{ fontWeight: 600, width: "220px", color: "#444" }}>
              <Descriptions.Item label="Khách hàng">
                <strong>{selectedBooking.customer_full_name || "Khách hàng"}</strong>
                {selectedBooking.customer_masked_email && (
                  <span style={{ color: "#888", marginLeft: 8, fontSize: 13 }}>
                    ({selectedBooking.customer_masked_email})
                  </span>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="Hình thức chụp">
                {selectedBooking.shooting_type === "STUDIO" ? "Chụp tại Studio" : "Chụp Ngoại cảnh"}
              </Descriptions.Item>
              <Descriptions.Item label="Địa điểm">
                {selectedBooking.location || "Cao Hiển Studio"}
              </Descriptions.Item>
              <Descriptions.Item label="Ngày chụp">
                {dayjs(selectedBooking.start_time).format("DD/MM/YYYY")}
              </Descriptions.Item>
              <Descriptions.Item label="Buổi chụp">
                {formatCustomerSessionLabel(selectedBooking)}
              </Descriptions.Item>
              {selectedBooking.shooting_type === "OUTDOOR" && (
                <Descriptions.Item label="Phụ thu di chuyển">
                  {selectedBooking.travel_surcharge_status === "QUOTE_REQUIRED"
                    ? "Studio xác nhận riêng (chưa gồm trong tổng)"
                    : `${formatCurrency(selectedBooking.travel_surcharge_amount || 0)}${
                        selectedBooking.travel_distance_km != null
                          ? ` (${selectedBooking.travel_distance_km} km một chiều)`
                          : ""
                      }`}
                </Descriptions.Item>
              )}
              {((selectedBooking.reschedule_reason_type && selectedBooking.reschedule_reason_type !== "NONE") ||
                Number(selectedBooking.reschedule_surcharge_amount || 0) > 0) && (
                <Descriptions.Item label="Phụ thu dời lịch">
                  {selectedBooking.reschedule_reason_type === "WEATHER_FORCE_MAJEURE" ? (
                    <Tag color="green" style={{ margin: 0 }}>
                      Miễn phí (0đ) — Thời tiết xấu / Bất khả kháng / Do Studio
                    </Tag>
                  ) : (
                    <span>
                      <strong>{formatCurrency(selectedBooking.reschedule_surcharge_amount || 0)}</strong>
                      <span style={{ color: "#666", marginLeft: 6 }}>(Do khách hàng yêu cầu)</span>
                    </span>
                  )}
                  {selectedBooking.reschedule_reason_note && (
                    <div style={{ fontSize: 12.5, color: "#666", marginTop: 4 }}>
                      Lý do: {selectedBooking.reschedule_reason_note}
                    </div>
                  )}
                </Descriptions.Item>
              )}
              <Descriptions.Item label="Dịch vụ chính">
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {mainServices.map((name, i) => (
                    <div key={i} style={{ fontWeight: 600, padding: "4px 0", borderTop: i === 0 ? "none" : "1px dashed #eee" }}>
                      {name}
                    </div>
                  ))}
                </div>
              </Descriptions.Item>
              <Descriptions.Item label="Các gói đi kèm">
                {addonServices.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    {addonServices.map((name, i) => (
                      <div key={i} style={{ color: "#555", padding: "4px 0", borderTop: i === 0 ? "none" : "1px dashed #eee" }}>
                        + {name}
                      </div>
                    ))}
                  </div>
                ) : (
                  <span style={{ color: "#999", fontStyle: "italic" }}>Chưa chọn</span>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="Ghi chú đơn hàng">
                {selectedBooking.note ? (
                  <span style={{ fontStyle: "italic", color: "#555", whiteSpace: "pre-wrap" }}>"{selectedBooking.note}"</span>
                ) : (
                  <span style={{ color: "#999", fontStyle: "italic" }}>Không có</span>
                )}
              </Descriptions.Item>
              {selectedBooking.contract_note && (
                <Descriptions.Item label="Điều khoản / Ghi chú hợp đồng">
                  <div style={{ whiteSpace: "pre-wrap", color: "#333" }}>{selectedBooking.contract_note}</div>
                </Descriptions.Item>
              )}
              <Descriptions.Item label="Trạng thái thanh toán">
                {renderPaymentStatus(selectedBooking.payment_status_text)}
              </Descriptions.Item>
              {selectedBooking.latest_payment?.payment_method && (
                <Descriptions.Item label="Phương thức thanh toán">
                  {PAYMENT_METHOD_LABELS[selectedBooking.latest_payment.payment_method] ||
                    selectedBooking.latest_payment.payment_method}
                  {selectedBooking.latest_payment.paid_at
                    ? ` · ${dayjs(selectedBooking.latest_payment.paid_at).format("HH:mm DD/MM/YYYY")}`
                    : ""}
                </Descriptions.Item>
              )}
            </Descriptions>

            {Array.isArray(selectedBooking.post_confirm_adjustments) &&
              selectedBooking.post_confirm_adjustments.length > 0 && (
                <div
                  style={{
                    marginTop: 22,
                    background: "#FAF7F2",
                    border: "1px solid #E8DED2",
                    borderRadius: 10,
                    padding: "16px 20px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      marginBottom: 12,
                    }}
                  >
                    <strong style={{ fontSize: 15, color: "#1f1f1f" }}>
                      Bảng kê phát sinh & điều chỉnh sau khi chốt lịch
                    </strong>
                    <Tag color="gold" style={{ margin: 0 }}>
                      {selectedBooking.post_confirm_adjustments.length} mục đã ghi nhận
                    </Tag>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {selectedBooking.post_confirm_adjustments.map((adj, idx) => {
                      const meta = ADJUSTMENT_TYPE_META[adj.type] || { color: "default", tag: adj.label };
                      const delta = Number(adj.amount_delta || 0);
                      const deltaColor = delta > 0 ? "#cf1322" : delta < 0 ? "#389e0d" : "#8c8c8c";
                      return (
                        <div
                          key={`${adj.type || "adj"}-${adj.created_at || idx}-${idx}`}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "flex-start",
                            gap: 12,
                            padding: "10px 12px",
                            background: "#fff",
                            border: "1px solid #EFEAE2",
                            borderRadius: 8,
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                flexWrap: "wrap",
                                gap: 6,
                                marginBottom: 3,
                              }}
                            >
                              <Tag color={meta.color} style={{ margin: 0 }}>
                                {meta.tag}
                              </Tag>
                              <strong style={{ fontSize: 13.5, color: "#222" }}>{adj.label}</strong>
                              {adj.created_at && (
                                <span style={{ fontSize: 11.5, color: "#999" }}>
                                  · {dayjs(adj.created_at).format("HH:mm DD/MM/YYYY")}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 13, color: "#555" }}>
                              {adj.detail ? (
                                adj.detail
                              ) : adj.before || adj.after ? (
                                <>
                                  <span style={{ color: "#8c8c8c" }}>{adj.before || "—"}</span>
                                  <span style={{ margin: "0 6px", color: PRIMARY_COLOR, fontWeight: 700 }}>→</span>
                                  <strong style={{ color: "#1f1f1f" }}>{adj.after || "—"}</strong>
                                </>
                              ) : null}
                            </div>
                          </div>
                          <strong style={{ color: deltaColor, whiteSpace: "nowrap", fontSize: 13.5 }}>
                            {delta !== 0
                              ? formatSignedCurrencyDelta(delta)
                              : adj.type === "RESCHEDULE_SURCHARGE"
                                ? "Miễn phí (0đ)"
                                : "0đ"}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                  <div
                    style={{
                      marginTop: 12,
                      paddingTop: 10,
                      borderTop: "1px dashed #E2D5C3",
                      fontSize: 12.5,
                      color: "#666",
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    <span>
                      Khoản đã thanh toán ({formatCurrency(selectedBooking.paid_amount)}) luôn được giữ nguyên.
                    </span>
                    <span>
                      Còn lại cần tất toán:{" "}
                      <strong
                        style={{
                          color: Number(selectedBooking.remaining_amount || 0) > 0 ? "#cf1322" : "#389e0d",
                        }}
                      >
                        {formatCurrency(selectedBooking.remaining_amount)}
                      </strong>
                    </span>
                  </div>
                </div>
              )}

            {/* Khối hành động theo trạng thái */}
            {canPay && (
              <div
                style={{
                  marginTop: 24,
                  background: "#fffbe6",
                  padding: 20,
                  borderRadius: 8,
                  border: "1px solid #ffe58f",
                }}
              >
                <Alert
                  type="info"
                  showIcon
                  message="Đã gửi hợp đồng, đang chờ thanh toán cọc"
                  description="Vui lòng xem hợp đồng và thanh toán cọc qua mã QR hoặc tiền mặt tại Studio để giữ lịch chính thức."
                  style={{ marginBottom: 16 }}
                />
                <div style={{ textAlign: "center" }}>
                  <Space wrap>
                    {selectedBooking.contract_review_path && (
                      <Button
                        type="primary"
                        size="large"
                        icon={<FileTextOutlined />}
                        onClick={() => navigate(selectedBooking.contract_review_path)}
                        style={{ background: PRIMARY_COLOR, borderColor: PRIMARY_COLOR, height: 44 }}
                      >
                        XEM HỢP ĐỒNG & THANH TOÁN QR
                      </Button>
                    )}
                    {canCancel && (
                      <Button
                        danger
                        size="large"
                        icon={<CloseCircleOutlined />}
                        onClick={openCancelModal}
                        style={{ height: 44 }}
                      >
                        HỦY YÊU CẦU ĐẶT LỊCH
                      </Button>
                    )}
                  </Space>
                </div>
              </div>
            )}

            {displayStatus === "REQUESTED" && (
              <div
                style={{
                  marginTop: 24,
                  background: "#FAF7F2",
                  padding: 20,
                  borderRadius: 8,
                  border: "1px solid #E8DED2",
                }}
              >
                <Alert
                  type="info"
                  showIcon
                  message="Yêu cầu đặt lịch đang chờ Studio liên hệ xác nhận"
                  description="Cao Hiển Studio sẽ sớm liên hệ qua điện thoại/Zalo để tư vấn, chốt buổi chụp và gửi hợp đồng. Bạn có thể hủy yêu cầu nếu đổi kế hoạch."
                  style={{ marginBottom: 16 }}
                />
                <div style={{ textAlign: "center" }}>
                  <Button
                    danger
                    size="large"
                    icon={<CloseCircleOutlined />}
                    onClick={openCancelModal}
                    style={{ height: 42, padding: "0 24px" }}
                  >
                    HỦY YÊU CẦU ĐẶT LỊCH
                  </Button>
                </div>
              </div>
            )}

            {displayStatus === "CONFIRMED" && (
              <div style={{ marginTop: 24 }}>
                <Alert
                  type={schedulePhase?.key === "SHOOTING" ? "success" : "info"}
                  showIcon
                  message={
                    schedulePhase?.key === "SHOOTING"
                      ? "Buổi chụp đang diễn ra"
                      : schedulePhase?.key === "AWAITING_SETTLEMENT"
                        ? "Buổi chụp đã diễn ra — Chờ tất toán & bàn giao sản phẩm"
                        : "Lịch hẹn đã được chốt chính thức"
                  }
                  description={
                    <span>
                      Cao Hiển Studio đã ghi nhận tiền cọc và giữ lịch cho bạn. Nếu cần dời lịch (bảo lưu cọc tối đa 6 tháng, báo trước tối thiểu 24h hoặc 3 ngày với gói xa), vui lòng liên hệ Hotline <strong>0979 7676 02</strong> hoặc{" "}
                      <a onClick={() => navigate("/refund-policy")} style={{ color: "#1677ff", textDecoration: "underline", cursor: "pointer" }}>
                        xem chính sách dời lịch
                      </a>.
                    </span>
                  }
                />
              </div>
            )}

            {displayStatus === "CANCELED" && (
              <div style={{ marginTop: 24 }}>
                <Alert
                  type="error"
                  showIcon
                  message="Đơn đặt lịch đã bị hủy"
                  description="Đơn hàng này đã ở trạng thái hủy. Bạn có thể đặt lịch mới bất cứ lúc nào."
                />
              </div>
            )}

            <Divider />

            <Space wrap>
              {selectedBooking.contract_review_path && displayStatus !== "CANCELED" && !canPay && (
                <Button
                  icon={<FileTextOutlined />}
                  onClick={() => navigate(selectedBooking.contract_review_path)}
                  style={{ borderColor: PRIMARY_COLOR, color: "#8B7045" }}
                >
                  Xem / Tải hợp đồng PDF
                </Button>
              )}
              <Button
                icon={<CalendarOutlined />}
                onClick={() => navigate("/booking")}
                style={{ background: PRIMARY_COLOR, borderColor: PRIMARY_COLOR, color: "#fff" }}
              >
                Đặt lịch mới
              </Button>
            </Space>
          </Card>
        )}
      </div>

      {/* Modal xác nhận hủy đơn cho Guest */}
      <Modal
        open={cancelModalOpen}
        onCancel={() => {
          if (!canceling && !sendingCancelOtp) setCancelModalOpen(false);
        }}
        footer={null}
        centered
        width={480}
        closable={!canceling && !sendingCancelOtp}
        maskClosable={!canceling && !sendingCancelOtp}
      >
        <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
          <ExclamationCircleFilled style={{ fontSize: 48, color: "#ff4d4f", marginBottom: 12 }} />
          <div style={{ fontSize: 18, fontWeight: 700, color: "#1a1a1a", marginBottom: 12 }}>
            Xác nhận hủy yêu cầu đặt lịch?
          </div>
          <div
            style={{
              background: "#fafafa",
              border: "1px solid #f0f0f0",
              borderRadius: 8,
              padding: "12px 16px",
              marginBottom: 16,
              textAlign: "left",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text type="secondary">Mã đơn:</Text>
              <Text code style={{ fontWeight: 700 }}>{formatBookingCodeWithHash(selectedBooking)}</Text>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text type="secondary">Số tiền:</Text>
              <Text strong style={{ color: PRIMARY_COLOR }}>{formatCurrency(selectedBooking?.total_amount)}</Text>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text type="secondary">Trạng thái đơn:</Text>
              <span>
                {statusConfig && (
                  <Tag color={statusConfig.color} style={{ margin: 0 }}>
                    {statusConfig.customerText || statusConfig.text}
                  </Tag>
                )}
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <Text type="secondary">Trạng thái thanh toán:</Text>
              <span>{renderPaymentStatus(selectedBooking?.payment_status_text)}</span>
            </div>
          </div>

          {!selectedBooking?.has_deliverable_email ? (
            <>
              <Alert
                type="warning"
                showIcon
                style={{ textAlign: "left", marginBottom: 18 }}
                message="Đơn này chưa có email để xác thực OTP"
                description="Vui lòng liên hệ trực tiếp Hotline 0979 7676 02 hoặc Zalo Cao Hiển Studio để được hỗ trợ hủy đơn."
              />
              <Button onClick={() => setCancelModalOpen(false)} size="large" icon={<PhoneOutlined />}>
                Đóng
              </Button>
            </>
          ) : (
            <div style={{ textAlign: "left" }}>
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: "#444" }}>
                  Lý do hủy (không bắt buộc)
                </div>
                <Input.TextArea
                  rows={2}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="VD: Thay đổi ngày tổ chức, cần dời sang tháng sau..."
                />
              </div>

              {useVerifiedSessionDirectly ? (
                <div style={{ textAlign: "center", marginTop: 18 }}>
                  <Space>
                    <Button size="large" onClick={() => setCancelModalOpen(false)} disabled={canceling}>
                      Giữ lại đơn
                    </Button>
                    <Button
                      danger
                      type="primary"
                      size="large"
                      icon={<CloseCircleOutlined />}
                      loading={canceling}
                      onClick={() => handleConfirmCancel()}
                    >
                      Xác nhận hủy đơn
                    </Button>
                  </Space>
                </div>
              ) : !cancelOtpSent ? (
                <div style={{ textAlign: "center" }}>
                  <Alert
                    type="info"
                    showIcon
                    style={{ textAlign: "left", marginBottom: 16 }}
                    message="Xác thực chủ sở hữu đơn hàng"
                    description={`Để bảo mật, hệ thống sẽ gửi mã OTP 4 chữ số đến email ${cancelMaskedEmail || "của đơn hàng"} trước khi hủy.`}
                  />
                  <Space>
                    <Button size="large" onClick={() => setCancelModalOpen(false)} disabled={sendingCancelOtp}>
                      Đóng
                    </Button>
                    <Button
                      danger
                      type="primary"
                      size="large"
                      loading={sendingCancelOtp}
                      onClick={handleSendCancelOtp}
                    >
                      Gửi mã OTP xác nhận hủy
                    </Button>
                  </Space>
                </div>
              ) : (
                <Form form={cancelOtpForm} layout="vertical" onFinish={handleConfirmCancel}>
                  <Alert
                    type="success"
                    showIcon
                    style={{ marginBottom: 14 }}
                    message={`Đã gửi mã OTP 4 chữ số đến ${cancelMaskedEmail}`}
                    description="Vui lòng kiểm tra cả hộp thư Rác (Spam) nếu chưa thấy email."
                  />
                  <Form.Item
                    label="Nhập mã OTP xác nhận hủy"
                    name="otp"
                    rules={[
                      { required: true, message: "Vui lòng nhập mã OTP." },
                      { pattern: /^\d{4}$/, message: "Mã OTP gồm 4 chữ số." },
                    ]}
                  >
                    <Input
                      autoFocus
                      maxLength={4}
                      inputMode="numeric"
                      placeholder="----"
                      style={{ textAlign: "center", fontSize: 24, letterSpacing: 10, height: 50 }}
                    />
                  </Form.Item>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <Button type="link" size="small" loading={sendingCancelOtp} onClick={handleSendCancelOtp} style={{ padding: 0 }}>
                      Gửi lại mã OTP
                    </Button>
                    <Space>
                      <Button onClick={() => setCancelModalOpen(false)} disabled={canceling}>
                        Đóng
                      </Button>
                      <Button danger type="primary" htmlType="submit" loading={canceling} icon={<CloseCircleOutlined />}>
                        Xác nhận hủy
                      </Button>
                    </Space>
                  </div>
                </Form>
              )}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};

export default GuestOrderLookup;
