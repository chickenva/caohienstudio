/**
 * BookingDetail.jsx
 * Trang chi tiết đơn đặt lịch của khách hàng.
 */
import React, { useState, useEffect, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Tag,
  Button,
  message,
  Descriptions,
  Spin,
  Space,
  Alert,
  Statistic,
  Modal,
  Row,
  Col,
  Divider,
  Typography,
  Steps,
} from "antd";
import {
  CreditCardOutlined,
  ArrowLeftOutlined,
  CloseCircleOutlined,
  ReloadOutlined,
  ExclamationCircleFilled,
  CalendarOutlined,
  FileTextOutlined,
} from "@ant-design/icons";
import axios from "axios";
import dayjs from "dayjs";
import {
  getStatusConfig,
  normalizeBookingStatus,
  getBookingSchedulePhase,
} from "../../utils/bookingStatus";

const { Countdown } = Statistic;
const { Text, Paragraph } = Typography;

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PRIMARY_COLOR = "#BFA16A";

// Định dạng tiền VND trong chi tiết đơn.
const formatCurrency = (value) => {
  return `${Number(value || 0).toLocaleString("vi-VN")}đ`;
};

// Nhận diện đơn PENDING legacy đã quá hạn thanh toán.
const isExpiredPendingBooking = (booking) => {
  if (!booking || booking.status !== "PENDING") return false;
  if (!booking.expires_at) return true;

  return dayjs(booking.expires_at).isSame(dayjs()) ||
    dayjs(booking.expires_at).isBefore(dayjs());
};

// Kiểm tra đơn hiện tại có hợp đồng chờ xem/xác nhận hoặc chờ cọc không.
const isPayableBooking = (booking) => {
  if (!booking) return false;
  return ["CONTRACT_SENT", "WAITING_PAYMENT"].includes(booking.status);
};

// Quy đổi trạng thái legacy/lỗi thanh toán về chuẩn 4+1 để hiển thị.
const getDisplayOrderStatus = (booking) => {
  if (isExpiredPendingBooking(booking)) {
    return "CANCELED";
  }

  return normalizeBookingStatus(booking?.status);
};

// Chuẩn hóa text thanh toán để khách không thấy trạng thái kỹ thuật cũ.
const getDisplayPaymentStatus = (booking) => {
  if (isExpiredPendingBooking(booking)) {
    return "Chưa thanh toán";
  }

  if (booking?.payment_status_text === "Đã hết hạn") {
    return "Chưa thanh toán";
  }

  return booking?.payment_status_text || "Chưa thanh toán";
};

// Render tag trạng thái đơn trong màn chi tiết, kèm tiến độ thời gian thực cho đơn CONFIRMED.
const renderOrderStatus = (status, booking = null) => {
  const item = getStatusConfig(status);
  const phase = booking ? getBookingSchedulePhase(booking) : null;

  return (
    <Space wrap size={6}>
      <Tag color={item.color} style={{ margin: 0 }}>{item.customerText || item.text}</Tag>
      {phase && (
        <Tag color={phase.color} style={{ margin: 0 }}>{phase.customerText}</Tag>
      )}
    </Space>
  );
};

const STEP_INDEX_MAP = {
  REQUESTED: 0,
  WAITING_PAYMENT: 1,
  CONFIRMED: 2,
  COMPLETED: 3,
};

// Render tag trạng thái thanh toán trong màn chi tiết.
const renderPaymentStatus = (text) => {
  const finalText = text === "Đã hết hạn" ? "Chưa thanh toán" : text;

  let color = "orange";

  if (finalText === "Đã thanh toán") color = "blue";
  if (finalText === "Đã tất toán") color = "green";

  return <Tag color={color}>{finalText || "Chưa thanh toán"}</Tag>;
};

// Chọn màu cho số tiền đã thanh toán.
const getPaidAmountColor = (amount) => {
  return Number(amount || 0) > 0 ? "#389e0d" : "#000";
};

// Chọn màu cảnh báo cho số tiền còn lại.
const getRemainingAmountColor = (amount) => {
  return Number(amount || 0) > 0 ? "#cf1322" : "#000";
};

// Trang khách xem chi tiết một đơn, thanh toán lại hoặc hủy khi còn cho phép.
const BookingDetail = () => {
  const { id } = useParams();
  const navigate = useNavigate();

  const [booking, setBooking] = useState(null);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [repayLoading, setRepayLoading] = useState(false);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);

  useEffect(() => {
    fetchBooking();
  }, [id]);

  // Lấy chi tiết booking và lịch sử payment từ backend.
  const fetchBooking = async () => {
    setLoading(true);

    try {
      const token = localStorage.getItem("token");

      const res = await axios.get(`${API_URL}/bookings/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      setBooking(res.data.booking);
      setPayments(res.data.payments || res.data.booking?.payments || []);
    } catch (err) {
      message.error(
        err.response?.data?.message || "Không thể tải chi tiết đơn hàng",
      );
    } finally {
      setLoading(false);
    }
  };

  // Điều hướng tới trang hợp đồng & hướng dẫn thanh toán.
  const handleGoToContract = () => {
    if (booking?.contract_token) {
      navigate(`/contract-review/${id}?token=${booking.contract_token}`);
    } else {
      message.error("Không tìm thấy thông tin hợp đồng.");
    }
  };

  // Gửi yêu cầu hủy đơn khi trạng thái còn được phép hủy.
  const handleCancelBooking = async () => {
    setCancelLoading(true);

    try {
      const token = localStorage.getItem("token");

      const res = await axios.post(
        `${API_URL}/bookings/${id}/cancel`,
        {},
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );

      message.success(res.data.message || "Hủy đơn thành công");
      fetchBooking();
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể hủy đơn");
      setCancelModalOpen(false);
    } finally {
      setCancelLoading(false);
    }
  };

  // Đặt lại bằng cách mang các gói/địa điểm cũ sang form booking.
  const handleRebook = () => {
    // Map các ID dịch vụ chính (bao gồm cả original_service_ids nếu có)
    const mainServiceIds = booking.original_service_ids?.length
      ? booking.original_service_ids.map(s => typeof s === "string" ? s : s._id).filter(Boolean)
      : booking.service_id?._id ? [booking.service_id._id] : [];

    // Map các ID dịch vụ đi kèm
    const addonIds = (booking.extra_service_ids || [])
      .filter(s => !mainServiceIds.includes(typeof s === "string" ? s : s._id))
      .map(s => typeof s === "string" ? s : s._id)
      .filter(Boolean);

    navigate("/booking", {
      state: {
        service_id: mainServiceIds[0] || booking.service_id?._id,
        serviceIds: mainServiceIds,
        addonIds: addonIds,
        location: booking.location,
      },
    });
  };

  // Tính deadline đếm ngược cho đơn PENDING legacy.
  const deadline = useMemo(() => {
    if (!booking?.expires_at) return null;
    const expiresAt = dayjs(booking.expires_at);
    return expiresAt.isAfter(dayjs()) ? expiresAt.valueOf() : null;
  }, [booking]);

  // Lấy danh sách dịch vụ chính (không có dấu +)
  const mainServicesList = useMemo(() => {
    if (!booking) return [];
    if (booking.original_service_ids && booking.original_service_ids.length > 0) {
      return booking.original_service_ids.map(s => typeof s === "object" ? s.name : s).filter(Boolean);
    }
    if (booking.service_id) {
      return [typeof booking.service_id === "object" ? booking.service_id.name : booking.service_id];
    }
    return [booking.serviceName || "Dịch vụ chính"];
  }, [booking]);

  // Lấy danh sách dịch vụ đi kèm (có dấu +)
  const addonServicesList = useMemo(() => {
    if (!booking || !booking.extra_service_ids || booking.extra_service_ids.length === 0) {
      return [];
    }
    const mainIds = (booking.original_service_ids || []).map(s => typeof s === "object" ? s._id : s);
    if (booking.service_id) {
      mainIds.push(typeof booking.service_id === "object" ? booking.service_id._id : booking.service_id);
    }
    return booking.extra_service_ids
      .filter(s => {
        const id = typeof s === "object" ? s._id : s;
        return !mainIds.includes(id);
      })
      .map(s => typeof s === "object" ? s.name : s)
      .filter(Boolean);
  }, [booking]);

  const canPay = isPayableBooking(booking);
  const canCancelBooking = ["REQUESTED", "WAITING_PAYMENT", "CONTRACT_SENT", "PENDING"].includes(booking?.status);
  const isPendingExpired = isExpiredPendingBooking(booking);
  const displayOrderStatus = getDisplayOrderStatus(booking);
  const displayPaymentStatus = getDisplayPaymentStatus(booking);
  const schedulePhase = getBookingSchedulePhase(booking);
  const currentStep = STEP_INDEX_MAP[displayOrderStatus] ?? 0;

  if (loading) return <Spin fullscreen tip="Đang tải..." />;

  if (!booking) {
    return (
      <div style={{ textAlign: "center", padding: "50px" }}>
        Không tìm thấy đơn hàng
      </div>
    );
  }

  // Khi hết giờ thanh toán, gọi backend kiểm tra và cập nhật trạng thái.
  const handleCountdownFinish = async () => {
    message.warning("Đơn hàng đã quá hạn thanh toán. Đang cập nhật trạng thái...");

    try {
      const token = localStorage.getItem("token");

      await axios.get(`${API_URL}/bookings/${id}/check-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      fetchBooking();
    } catch (err) {
      fetchBooking();
    }
  };

  return (
    <div style={{ maxWidth: "1000px", margin: "40px auto", padding: "0 20px" }}>
      <Card
        title={<span style={{ fontSize: "20px", textTransform: "uppercase", letterSpacing: 1 }}>CHI TIẾT ĐƠN ĐẶT LỊCH</span>}
        extra={
          <Button icon={<ReloadOutlined />} onClick={fetchBooking}>
          </Button>
        }
      >
        {/* Thanh tiến trình đơn hàng chuẩn 4 bước */}
        {displayOrderStatus !== "CANCELED" && (
          <div style={{ marginBottom: 28, padding: "16px 20px", background: "#FAF7F2", borderRadius: 10, border: "1px solid #efebe4" }}>
            <Steps
              current={currentStep}
              size="small"
              items={[
                { title: "Gửi yêu cầu" },
                { title: "Hợp đồng & Cọc" },
                {
                  title: "Đã chốt lịch",
                  description: displayOrderStatus === "CONFIRMED" && schedulePhase ? schedulePhase.customerText : undefined,
                },
                { title: "Hoàn tất" },
              ]}
            />
          </div>
        )}

        {/* Hàng 4 ô thống kê chi phí đồng bộ */}
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={24} sm={12} md={6}>
            <Card size="small" style={{ borderRadius: 8 }}>
              <div style={{ color: "#888", fontSize: 12 }}>Tổng giá trị</div>
              <strong style={{ fontSize: 20, color: PRIMARY_COLOR }}>
                {formatCurrency(booking.total_amount)}
              </strong>
            </Card>
          </Col>

          <Col xs={24} sm={12} md={6}>
            <Card size="small" style={{ borderRadius: 8 }}>
              <div style={{ color: "#888", fontSize: 12 }}>Tiền cọc (30%)</div>
              <strong style={{ fontSize: 20, color: "#2F2F2F" }}>
                {formatCurrency(Math.round((booking.total_amount || 0) * 0.3))}
              </strong>
            </Card>
          </Col>

          <Col xs={24} sm={12} md={6}>
            <Card size="small" style={{ borderRadius: 8 }}>
              <div style={{ color: "#888", fontSize: 12 }}>Đã thanh toán</div>
              <strong style={{ fontSize: 20, color: getPaidAmountColor(booking.paid_amount) }}>
                {formatCurrency(booking.paid_amount)}
              </strong>
            </Card>
          </Col>

          <Col xs={24} sm={12} md={6}>
            <Card size="small" style={{ borderRadius: 8 }}>
              <div style={{ color: "#888", fontSize: 12 }}>Còn lại</div>
              <strong
                style={{
                  fontSize: 20,
                  color: getRemainingAmountColor(booking.remaining_amount)
                }}
              >
                {formatCurrency(booking.remaining_amount)}
              </strong>
              {booking.remaining_amount > 0 && (
                <div style={{ fontSize: 11, color: "#888", fontStyle: "italic", marginTop: 4, lineHeight: "1.2" }}>
                  * Thanh toán khi nhận ảnh (3-4 ngày sau chụp)
                </div>
              )}
            </Card>
          </Col>
        </Row>

        {/* Bảng chi tiết đơn đặt lịch chuẩn thứ tự flow booking */}
        <Descriptions bordered column={1} labelStyle={{ fontWeight: 600, width: "220px", color: "#444" }}>
          <Descriptions.Item label="Mã đơn hàng">
            <span style={{ fontFamily: "monospace", fontWeight: 600 }}>{booking._id}</span>
          </Descriptions.Item>

          <Descriptions.Item label="Hình thức chụp">
            {booking.shooting_type === "STUDIO" ? "Chụp tại Studio" : "Chụp Ngoại cảnh"}
          </Descriptions.Item>

          <Descriptions.Item label="Địa điểm">
            {booking.location || "Tại Studio"}
          </Descriptions.Item>

          <Descriptions.Item label="Ngày chụp">
            {dayjs(booking.start_time || booking.shoot_date).format("DD/MM/YYYY")}
          </Descriptions.Item>

          <Descriptions.Item label="Buổi chụp">
            {booking.shooting_session === "MORNING" ? "Buổi sáng (08:00–12:00)" :
              booking.shooting_session === "AFTERNOON" ? "Buổi chiều (13:00–17:00)" :
                booking.shooting_session === "EVENING" ? "Buổi tối (17:30–21:30)" :
                  booking.shooting_session === "FULL_DAY" ? "Cả ngày (08:00–17:00)" :
                    booking.shooting_session === "CUSTOM" && booking.start_time && booking.end_time
                      ? `Khung giờ riêng (${dayjs(booking.start_time).format("HH:mm")}–${dayjs(booking.end_time).format("HH:mm")})` :
                      "Studio sẽ liên hệ để tư vấn và chốt buổi/giờ"}
          </Descriptions.Item>

          <Descriptions.Item label="Dịch vụ chính">
            {mainServicesList.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {mainServicesList.map((name, i) => (
                  <div
                    key={i}
                    style={{
                      fontWeight: 600,
                      padding: "6px 0",
                      borderTop: i === 0 ? "none" : "1px dashed #eee",
                    }}
                  >
                    {name}
                  </div>
                ))}
              </div>
            ) : "Dịch vụ chính"}
          </Descriptions.Item>

          <Descriptions.Item label="Các gói đi kèm">
            {addonServicesList.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {addonServicesList.map((name, i) => (
                  <div
                    key={i}
                    style={{
                      color: "#555",
                      padding: "6px 0",
                      borderTop: i === 0 ? "none" : "1px dashed #eee",
                    }}
                  >
                    + {name}
                  </div>
                ))}
              </div>
            ) : (
              <span style={{ color: "#999", fontStyle: "italic" }}>Chưa chọn</span>
            )}
          </Descriptions.Item>

          <Descriptions.Item label="Ghi chú">
            {booking.note ? (
              <span style={{ fontStyle: "italic", color: "#555" }}>"{booking.note}"</span>
            ) : (
              <span style={{ color: "#999", fontStyle: "italic" }}>Không có</span>
            )}
          </Descriptions.Item>

          <Descriptions.Item label="Trạng thái đơn">
            {renderOrderStatus(displayOrderStatus, booking)}
          </Descriptions.Item>

          <Descriptions.Item label="Trạng thái thanh toán">
            {renderPaymentStatus(displayPaymentStatus)}
          </Descriptions.Item>

          <Descriptions.Item label="Phương thức thanh toán">
            {booking.latest_payment?.payment_method || "Chưa có"}
          </Descriptions.Item>

          <Descriptions.Item label="Thời gian thanh toán">
            {booking.latest_payment?.paid_at ? (
              dayjs(booking.latest_payment.paid_at).format("HH:mm DD/MM/YYYY")
            ) : (
              renderPaymentStatus("Chưa thanh toán")
            )}
          </Descriptions.Item>
        </Descriptions>

        {canPay && (
          <div
            style={{
              marginTop: 30,
              background: "#fffbe6",
              padding: "22px",
              borderRadius: "8px",
              border: "1px solid #ffe58f",
            }}
          >
            <Alert
              type="info"
              showIcon
              message="Đã gửi hợp đồng, đang chờ thanh toán cọc"
              description="Vui lòng xem hợp đồng và thanh toán tiền cọc bằng tiền mặt tại studio hoặc chuyển khoản qua QR. Studio sẽ kiểm tra và xác nhận đơn của bạn."
              style={{ marginBottom: 18 }}
            />

            <div style={{ textAlign: "center" }}>
              <Space wrap style={{ marginTop: 10 }}>
                {booking.contract_token && (
                  <Button
                    type="primary"
                    size="large"
                    icon={<FileTextOutlined />}
                    onClick={handleGoToContract}
                    style={{
                      background: PRIMARY_COLOR,
                      borderColor: PRIMARY_COLOR,
                      height: "46px",
                      padding: "0 32px",
                    }}
                  >
                    XEM HƯỚNG DẪN THANH TOÁN & HỢP ĐỒNG
                  </Button>
                )}

                <Button
                  danger
                  size="large"
                  icon={<CloseCircleOutlined />}
                  loading={cancelLoading}
                  onClick={() => setCancelModalOpen(true)}
                  style={{
                    display: canCancelBooking ? undefined : "none",
                    height: "46px",
                    padding: "0 28px",
                  }}
                >
                  HỦY ĐƠN
                </Button>

                {/* Modal xác nhận hủy đơn */}
                <Modal
                  open={canCancelBooking && cancelModalOpen}
                  onCancel={() => setCancelModalOpen(false)}
                  footer={null}
                  centered
                  width={440}
                  closable={!cancelLoading}
                  maskClosable={!cancelLoading}
                >
                  <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
                    {/* Icon cảnh báo */}
                    <ExclamationCircleFilled
                      style={{
                        fontSize: 56,
                        color: "#ff4d4f",
                        marginBottom: 16,
                      }}
                    />

                    <div
                      style={{
                        fontSize: 18,
                        fontWeight: 700,
                        color: "#1a1a1a",
                        marginBottom: 10,
                      }}
                    >
                      Xác nhận hủy đơn đặt lịch?
                    </div>

                    <Paragraph
                      style={{
                        color: "#595959",
                        fontSize: 14,
                        marginBottom: 6,
                      }}
                    >
                      Bạn đang yêu cầu hủy đơn:
                    </Paragraph>

                    <div
                      style={{
                        background: "#fafafa",
                        border: "1px solid #f0f0f0",
                        borderRadius: 8,
                        padding: "12px 16px",
                        marginBottom: 20,
                        textAlign: "left",
                      }}
                    >
                      <div style={{ marginBottom: 6 }}>
                        <Text type="secondary">Dịch vụ: </Text>
                        <div style={{ marginTop: 2 }}>
                          {[...mainServicesList, ...addonServicesList.map((n) => `+ ${n}`)].map((name, i) => (
                            <div key={i}>
                              <Text strong>{name}</Text>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div style={{ marginBottom: 6 }}>
                        <Text type="secondary">Ngày chụp: </Text>
                        <Text strong>
                          {booking?.start_time
                            ? dayjs(booking.start_time).format("DD/MM/YYYY")
                            : "—"}
                        </Text>
                      </div>
                      <div>
                        <Text type="secondary">Mã đơn: </Text>
                        <Text code>#{id?.slice(-8).toUpperCase()}</Text>
                      </div>
                    </div>

                    <Space style={{ width: "100%", justifyContent: "center" }}>
                      <Button
                        size="large"
                        onClick={() => setCancelModalOpen(false)}
                        disabled={cancelLoading}
                        style={{ minWidth: 120 }}
                      >
                        Không, giữ đơn
                      </Button>
                      <Button
                        danger
                        type="primary"
                        size="large"
                        icon={<CloseCircleOutlined />}
                        loading={cancelLoading}
                        onClick={handleCancelBooking}
                        style={{ minWidth: 140 }}
                      >
                        Xác nhận hủy
                      </Button>
                    </Space>
                  </div>
                </Modal>
              </Space>
            </div>
          </div>
        )}

        {isPendingExpired && (
          <div
            style={{
              marginTop: 30,
              background: "#fff1f0",
              padding: "20px",
              borderRadius: "8px",
              border: "1px solid #ffa39e",
            }}
          >
            <Alert
              type="error"
              showIcon
              message="Đơn hàng đã quá hạn thanh toán"
              description="Đơn này đã quá hạn thanh toán nên không thể tiếp tục thanh toán. Vui lòng đặt lại nếu bạn vẫn muốn sử dụng dịch vụ."
            />
          </div>
        )}

        {displayOrderStatus === "CANCELED" && !isPendingExpired && (
          <div
            style={{
              marginTop: 30,
              background: "#fff1f0",
              padding: "20px",
              borderRadius: "8px",
              border: "1px solid #ffa39e",
            }}
          >
            <Alert
              type="error"
              showIcon
              message="Đơn đã hủy"
              description="Đơn này đã bị hủy do khách hủy thanh toán, hủy trên website hoặc quá hạn thanh toán."
            />
          </div>
        )}

        {displayOrderStatus === "CONFIRMED" && (
          <div
            style={{
              marginTop: 30,
              background: schedulePhase?.key === "SHOOTING" ? "#f6ffed" : "#e6f4ff",
              padding: "20px",
              borderRadius: "8px",
              border: `1px solid ${schedulePhase?.key === "SHOOTING" ? "#b7eb8f" : "#91caff"}`,
            }}
          >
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
                schedulePhase?.key === "SHOOTING"
                  ? "Buổi chụp của bạn đang được tiến hành. Cảm ơn bạn đã lựa chọn Cao Hiển Studio!"
                  : schedulePhase?.key === "AWAITING_SETTLEMENT"
                    ? "Studio đang xử lý hậu kỳ sản phẩm ảnh. Phần chi phí còn lại sẽ được tất toán khi bàn giao sản phẩm."
                    : "Cao Hiển Studio đã ghi nhận cọc và chốt lịch hẹn của bạn. Vui lòng đến đúng giờ; nếu cần dời lịch hãy liên hệ Fanpage hoặc Hotline."
              }
            />
          </div>
        )}

        <Divider />

        <Space>
          <Button
            icon={<ArrowLeftOutlined />}
            onClick={() => navigate("/customer/my-bookings")}
          >
            Quay lại danh sách
          </Button>

          {(displayOrderStatus === "CANCELED" || displayOrderStatus === "COMPLETED") && (
            <Button
              icon={<CalendarOutlined />}
              onClick={handleRebook}
              style={{
                background: PRIMARY_COLOR,
                borderColor: PRIMARY_COLOR,
                color: "#fff",
              }}
            >
              Đặt lại
            </Button>
          )}
        </Space>
      </Card>
    </div>
  );
};

export default BookingDetail;
