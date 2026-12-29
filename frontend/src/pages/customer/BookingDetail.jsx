/**
 * BookingDetail.jsx
 * Trang chi tiết đơn đặt lịch của khách hàng.
 */
import React, { useState, useEffect, useMemo, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Tag,
  Button,
  Input,
  message,
  Descriptions,
  Spin,
  Space,
  Alert,
  Modal,
  Row,
  Col,
  Divider,
  Typography,
  Steps,
} from "antd";
import {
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
  formatBookingCodeWithHash,
  formatCustomerSessionLabel,
  ADJUSTMENT_TYPE_META,
  formatSignedCurrencyDelta,
} from "../../utils/bookingStatus";

const { Text, Paragraph } = Typography;

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PRIMARY_COLOR = "#BFA16A";

const PAYMENT_METHOD_LABELS = {
  CASH: "Tiền mặt tại Studio",
  TRANSFER: "Chuyển khoản ngân hàng",
  MANUAL: "Thanh toán thủ công",
};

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
  const [loading, setLoading] = useState(true);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  // Lấy chi tiết booking từ backend.
  const fetchBooking = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      navigate("/login", { replace: true, state: { returnTo: `/customer/my-bookings/${id}` } });
      return;
    }

    try {
      const storedUser = JSON.parse(localStorage.getItem("user") || "null");
      if (["ADMIN", "SUPER_ADMIN"].includes(storedUser?.role)) {
        navigate(`/admin/orders/${id}`, { replace: true });
        return;
      }
    } catch {
      // ignore parse error
    }

    setLoading(true);

    try {
      const res = await axios.get(`${API_URL}/bookings/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      setBooking(res.data.booking);
    } catch (err) {
      if (err.response?.status === 401) {
        navigate("/login", { replace: true, state: { returnTo: `/customer/my-bookings/${id}` } });
        return;
      }
      message.error(
        err.response?.data?.message || "Không thể tải chi tiết đơn hàng",
      );
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => {
    fetchBooking();
  }, [fetchBooking]);

  // Điều hướng tới trang hợp đồng & hướng dẫn thanh toán.
  const handleGoToContract = () => {
    if (booking?.contract_token) {
      navigate(`/contract-review/${id}?token=${booking.contract_token}`);
    } else {
      message.error("Không tìm thấy thông tin hợp đồng.");
    }
  };

  // Mở modal xác nhận hủy yêu cầu đặt lịch
  const openCancelModal = () => {
    setCancelReason("");
    setCancelModalOpen(true);
  };

  const closeCancelModal = () => {
    if (cancelLoading) return;
    setCancelModalOpen(false);
    setCancelReason("");
  };

  // Gửi yêu cầu hủy đơn khi trạng thái còn được phép hủy.
  const handleCancelBooking = async () => {
    setCancelLoading(true);

    try {
      const token = localStorage.getItem("token");

      const res = await axios.post(
        `${API_URL}/bookings/${id}/cancel`,
        { reason: cancelReason.trim() },
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );

      message.success(res.data.message || "Hủy yêu cầu đặt lịch thành công");
      setCancelModalOpen(false);
      setCancelReason("");
      fetchBooking();
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể hủy yêu cầu đặt lịch");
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
              <div style={{ color: "#888", fontSize: 12 }}>
                Tiền cọc ({booking.deposit_percent || 30}%)
              </div>
              <strong style={{ fontSize: 20, color: "#2F2F2F" }}>
                {formatCurrency(
                  booking.deposit_amount !== undefined && booking.deposit_amount !== null
                    ? booking.deposit_amount
                    : Math.round((booking.total_amount || 0) * 0.3),
                )}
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
            <Text code copyable={{ text: formatBookingCodeWithHash(booking) }} style={{ fontWeight: 700, fontSize: 15 }}>
              {formatBookingCodeWithHash(booking)}
            </Text>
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
            {formatCustomerSessionLabel(booking)}
          </Descriptions.Item>

          {booking.shooting_type === "OUTDOOR" && (
            <Descriptions.Item label="Phụ thu di chuyển">
              {booking.travel_surcharge_status === "QUOTE_REQUIRED"
                ? "Studio xác nhận riêng (chưa gồm trong tổng)"
                : `${formatCurrency(booking.travel_surcharge_amount || 0)}${
                    booking.travel_distance_km != null ? ` (${booking.travel_distance_km} km một chiều)` : ""
                  }`}
            </Descriptions.Item>
          )}

          {((booking.reschedule_reason_type && booking.reschedule_reason_type !== "NONE") ||
            Number(booking.reschedule_surcharge_amount || 0) > 0) && (
            <Descriptions.Item label="Phụ thu dời lịch">
              {booking.reschedule_reason_type === "WEATHER_FORCE_MAJEURE" ? (
                <Tag color="green" style={{ margin: 0 }}>
                  Miễn phí (0đ) — Thời tiết xấu / Bất khả kháng / Do Studio
                </Tag>
              ) : (
                <span>
                  <strong>{formatCurrency(booking.reschedule_surcharge_amount || 0)}</strong>
                  <span style={{ color: "#666", marginLeft: 6 }}>(Do khách hàng yêu cầu)</span>
                </span>
              )}
              {booking.reschedule_reason_note && (
                <div style={{ fontSize: 12.5, color: "#666", marginTop: 4 }}>
                  Lý do: {booking.reschedule_reason_note}
                </div>
              )}
            </Descriptions.Item>
          )}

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

          <Descriptions.Item label="Ghi chú đơn hàng">
            {booking.note ? (
              <span style={{ fontStyle: "italic", color: "#555", whiteSpace: "pre-wrap" }}>"{booking.note}"</span>
            ) : (
              <span style={{ color: "#999", fontStyle: "italic" }}>Không có</span>
            )}
          </Descriptions.Item>

          {booking.contract_note && (
            <Descriptions.Item label="Điều khoản / Ghi chú hợp đồng">
              <div style={{ whiteSpace: "pre-wrap", color: "#333" }}>{booking.contract_note}</div>
            </Descriptions.Item>
          )}

          <Descriptions.Item label="Trạng thái đơn">
            {renderOrderStatus(displayOrderStatus, booking)}
          </Descriptions.Item>

          <Descriptions.Item label="Trạng thái thanh toán">
            {renderPaymentStatus(displayPaymentStatus)}
          </Descriptions.Item>

          <Descriptions.Item label="Phương thức thanh toán">
            {booking.latest_payment?.payment_method
              ? (PAYMENT_METHOD_LABELS[booking.latest_payment.payment_method] || booking.latest_payment.payment_method)
              : "Chưa có"}
          </Descriptions.Item>

          <Descriptions.Item label="Thời gian thanh toán">
            {booking.latest_payment?.paid_at ? (
              dayjs(booking.latest_payment.paid_at).format("HH:mm DD/MM/YYYY")
            ) : (
              renderPaymentStatus("Chưa thanh toán")
            )}
          </Descriptions.Item>
        </Descriptions>

        {Array.isArray(booking.post_confirm_adjustments) && booking.post_confirm_adjustments.length > 0 && (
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
                {booking.post_confirm_adjustments.length} mục đã ghi nhận
              </Tag>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {booking.post_confirm_adjustments.map((adj, idx) => {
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
                      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 3 }}>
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
                Khoản đã thanh toán ({formatCurrency(booking.paid_amount)}) luôn được giữ nguyên.
              </span>
              <span>
                Còn lại cần tất toán:{" "}
                <strong style={{ color: getRemainingAmountColor(booking.remaining_amount) }}>
                  {formatCurrency(booking.remaining_amount)}
                </strong>
              </span>
            </div>
          </div>
        )}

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

                {canCancelBooking && (
                  <Button
                    danger
                    size="large"
                    icon={<CloseCircleOutlined />}
                    loading={cancelLoading}
                    onClick={openCancelModal}
                    style={{
                      height: "46px",
                      padding: "0 28px",
                    }}
                  >
                    HỦY YÊU CẦU ĐẶT LỊCH
                  </Button>
                )}
              </Space>
            </div>
          </div>
        )}

        {displayOrderStatus === "REQUESTED" && (
          <div
            style={{
              marginTop: 30,
              background: "#FAF7F2",
              padding: "20px",
              borderRadius: "8px",
              border: "1px solid #E8DED2",
            }}
          >
            <Alert
              type="info"
              showIcon
              message="Yêu cầu đặt lịch đang chờ Studio liên hệ xác nhận"
              description="Cao Hiển Studio sẽ sớm liên hệ qua điện thoại/Zalo để tư vấn, chốt buổi chụp và gửi hợp đồng. Nếu đổi kế hoạch, bạn có thể hủy yêu cầu ngay bên dưới."
              style={{ marginBottom: 16 }}
            />
            <div style={{ textAlign: "center" }}>
              <Button
                danger
                size="large"
                icon={<CloseCircleOutlined />}
                loading={cancelLoading}
                onClick={openCancelModal}
                style={{ height: "42px", padding: "0 24px" }}
              >
                HỦY YÊU CẦU ĐẶT LỊCH
              </Button>
            </div>
          </div>
        )}

        {/* Modal xác nhận hủy yêu cầu đặt lịch (dùng chung cho REQUESTED & WAITING_PAYMENT) */}
        <Modal
          open={canCancelBooking && cancelModalOpen}
          onCancel={closeCancelModal}
          footer={null}
          centered
          width={460}
          closable={!cancelLoading}
          maskClosable={!cancelLoading}
        >
          <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
            <ExclamationCircleFilled
              style={{
                fontSize: 52,
                color: "#ff4d4f",
                marginBottom: 14,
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
              Xác nhận hủy yêu cầu đặt lịch?
            </div>

            <Paragraph
              style={{
                color: "#595959",
                fontSize: 14,
                marginBottom: 10,
              }}
            >
              Thông tin yêu cầu đặt lịch sẽ bị hủy:
            </Paragraph>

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
                <Text code style={{ fontWeight: 700 }}>{formatBookingCodeWithHash(booking || id)}</Text>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text type="secondary">Số tiền:</Text>
                <Text strong style={{ color: PRIMARY_COLOR }}>{formatCurrency(booking?.total_amount)}</Text>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text type="secondary">Trạng thái đơn:</Text>
                <span>{renderOrderStatus(displayOrderStatus, booking)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text type="secondary">Trạng thái thanh toán:</Text>
                <span>{renderPaymentStatus(displayPaymentStatus)}</span>
              </div>
            </div>

            <div style={{ textAlign: "left", marginBottom: 20 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: "#444" }}>
                Lý do hủy (không bắt buộc)
              </div>
              <Input.TextArea
                rows={2}
                maxLength={500}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="VD: Thay đổi ngày tổ chức, cần dời sang thời gian khác..."
                disabled={cancelLoading}
              />
            </div>

            <Space style={{ width: "100%", justifyContent: "center" }}>
              <Button
                size="large"
                onClick={closeCancelModal}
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
                    : (
                      <span>
                        Cao Hiển Studio đã ghi nhận cọc và chốt lịch hẹn của bạn. Vui lòng đến đúng giờ; nếu cần dời lịch (bảo lưu cọc tối đa 6 tháng, báo trước tối thiểu 24h hoặc 3 ngày với gói xa), hãy liên hệ Hotline <strong>0979 7676 02</strong> hoặc{" "}
                        <a onClick={() => navigate("/refund-policy")} style={{ color: "#1677ff", textDecoration: "underline", cursor: "pointer" }}>
                          xem chính sách dời lịch
                        </a>.
                      </span>
                    )
              }
            />
          </div>
        )}

        <Divider />

        <Space wrap>
          <Button
            icon={<ArrowLeftOutlined />}
            onClick={() => navigate("/customer/my-bookings")}
          >
            Quay lại danh sách
          </Button>

          {booking.contract_token && displayOrderStatus !== "CANCELED" && !canPay && (
            <Button
              icon={<FileTextOutlined />}
              onClick={handleGoToContract}
              style={{
                borderColor: PRIMARY_COLOR,
                color: "#8B7045",
              }}
            >
              Xem / Tải hợp đồng PDF
            </Button>
          )}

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
