/**
 * ContractReview.jsx
 * Trang xem hợp đồng online qua token bảo mật (không cần login).
 * Flow: Khách xem hợp đồng PDF do Admin upload & chuyển khoản cọc qua QR Studio.
 */
import React, { useState, useEffect } from "react";
import { useParams, useSearchParams, useNavigate } from "react-router-dom";
import {
  Spin,
  Button,
  Tag,
  Alert,
  Typography,
} from "antd";
import {
  CheckCircleFilled,
  WarningOutlined,
  SafetyCertificateOutlined,
  DownloadOutlined,
  PhoneOutlined,
} from "@ant-design/icons";
import axios from "axios";
import dayjs from "dayjs";
import "../../Home.css";
import {
  getStatusConfig,
  normalizeBookingStatus,
  formatBookingCode,
  ADJUSTMENT_TYPE_META,
  formatSignedCurrencyDelta,
} from "../../utils/bookingStatus";

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PRIMARY_COLOR = "#BFA16A";
const PAYMENT_QR_URL = import.meta.env.VITE_PAYMENT_QR_URL || null;

const formatCurrency = (val) => `${Number(val || 0).toLocaleString("vi-VN")}đ`;

const ContractReview = () => {
  const { bookingId } = useParams();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token");
  const hasInvalidContractLink = !bookingId || !token;
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [booking, setBooking] = useState(null);
  const [pdfUrl, setPdfUrl] = useState(null);
  const [paymentQrUrl, setPaymentQrUrl] = useState(null);
  const [error, setError] = useState(null);
  const versionParam = booking?.updatedAt ? `&v=${new Date(booking.updatedAt).getTime()}` : "";
  const pdfViewUrl = (pdfUrl || booking) && bookingId && token
    ? `${API_URL}/bookings/contract/${bookingId}/pdf?token=${encodeURIComponent(token)}${versionParam}`
    : null;

  useEffect(() => {
    if (hasInvalidContractLink) return;

    const fetchContract = async () => {
      try {
        const res = await axios.get(
          `${API_URL}/bookings/contract/${bookingId}?token=${token}`
        );
        setBooking(res.data.booking);
        setPdfUrl(res.data.pdf_url);
        setPaymentQrUrl(res.data.payment_qr_url || PAYMENT_QR_URL);
      } catch (err) {
        setError(
          err.response?.data?.message ||
            "Không thể tải hợp đồng. Link có thể đã hết hạn hoặc không đúng."
        );
      } finally {
        setLoading(false);
      }
    };

    fetchContract();
  }, [bookingId, token, hasInvalidContractLink]);

  if (loading && !hasInvalidContractLink) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", justifyContent: "center", alignItems: "center", background: "#FAF7F2" }}>
        <div style={{ textAlign: "center" }}>
          <Spin size="large" />
          <div style={{ marginTop: 16, color: "#888" }}>Đang tải hợp đồng...</div>
        </div>
      </div>
    );
  }

  if (error || hasInvalidContractLink) {
    const errorMessage = hasInvalidContractLink
      ? "Link hợp đồng không hợp lệ hoặc đã hết hạn."
      : error;
    return (
      <div style={{ minHeight: "100vh", display: "flex", justifyContent: "center", alignItems: "center", background: "#FAF7F2", padding: "0 24px" }}>
        <div style={{ maxWidth: 500, textAlign: "center" }}>
          <WarningOutlined style={{ fontSize: 56, color: "#ff4d4f", marginBottom: 16 }} />
          <h2 style={{ fontSize: 22, color: "#2F2F2F", marginBottom: 12 }}>Không thể tải hợp đồng</h2>
          <p style={{ color: "#888", lineHeight: 1.8, marginBottom: 24 }}>{errorMessage}</p>
          <Button onClick={() => navigate("/")} style={{ borderRadius: 8 }}>Về trang chủ</Button>
        </div>
      </div>
    );
  }

  if (!booking) return null;

  const totalAmount = Number(booking.total_amount || 0);
  const depositAmount =
    booking.deposit_amount !== undefined && booking.deposit_amount !== null
      ? Number(booking.deposit_amount)
      : Math.round((totalAmount * (booking.deposit_percent || 30)) / 100);
  const isAlreadyConfirmed = ["CONFIRMED", "COMPLETED"].includes(normalizeBookingStatus(booking.status));
  const paidAmount =
    booking.paid_amount !== undefined && booking.paid_amount !== null
      ? Number(booking.paid_amount)
      : (isAlreadyConfirmed ? depositAmount : 0);
  const remainingAmount =
    booking.remaining_amount !== undefined && booking.remaining_amount !== null
      ? Number(booking.remaining_amount)
      : Math.max(0, totalAmount - paidAmount);
  const hasRescheduleInfo =
    (booking.reschedule_reason_type && booking.reschedule_reason_type !== "NONE") ||
    Number(booking.reschedule_surcharge_amount || 0) > 0;
  const adjustments = Array.isArray(booking.post_confirm_adjustments)
    ? booking.post_confirm_adjustments
    : [];
  const currentStatus = getStatusConfig(booking.status);
  const bookingCode = formatBookingCode(booking);
  const qrImageSrc = paymentQrUrl || PAYMENT_QR_URL;
  const storedUser = (() => {
    try {
      return JSON.parse(localStorage.getItem("user") || "null");
    } catch {
      return null;
    }
  })();
  const isLoggedIn = Boolean(localStorage.getItem("token"));
  const isAdminRole = ["ADMIN", "SUPER_ADMIN"].includes(storedUser?.role);

  return (
    <div style={{ minHeight: "100vh", background: "#FAF7F2", padding: "80px 0 60px" }}>
      <div style={{ maxWidth: 840, margin: "0 auto", padding: "0 24px" }}>

        {/* Header Eyebrow đồng bộ website */}
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "4px 16px",
              background: "rgba(191, 161, 106, 0.08)",
              border: "1px solid rgba(191, 161, 106, 0.25)",
              borderRadius: 20,
              marginBottom: 16,
            }}
          >
            <SafetyCertificateOutlined style={{ color: PRIMARY_COLOR, fontSize: 12 }} />
            <span
              style={{
                fontSize: 11,
                letterSpacing: 3,
                textTransform: "uppercase",
                color: PRIMARY_COLOR,
                fontWeight: 600,
              }}
            >
              Hợp Đồng Đặt Lịch
            </span>
          </div>
          <h1
            className="font-serif-luxury"
            style={{
              fontSize: "clamp(24px, 4vw, 36px)",
              color: "#2F2F2F",
              fontWeight: 300,
              margin: 0,
            }}
          >
            Hợp Đồng{" "}
            <span style={{ fontStyle: "italic", color: PRIMARY_COLOR, fontWeight: 400 }}>
              Dịch Vụ Nhiếp Ảnh
            </span>
          </h1>
        </div>

        <div className="glass-panel" style={{ borderRadius: 12, overflow: "hidden" }}>
          {/* Studio Info Header */}
          <div
            style={{
              background: "linear-gradient(135deg, #2F2F2F 0%, #1A1A1A 100%)",
              padding: "24px 32px",
              color: "#fff",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 16,
            }}
          >
            <div>
              <div style={{ fontSize: 22, fontFamily: '"Playfair Display", serif', marginBottom: 6 }}>
                Cao Hiển Studio
              </div>
              <div>
                <Tag color="gold" style={{ borderRadius: 4 }}>
                  Mã đơn: #{bookingCode}
                </Tag>
                <Tag color={currentStatus.color} style={{ borderRadius: 4, marginLeft: 6 }}>{currentStatus.text}</Tag>
              </div>
            </div>

            {pdfViewUrl && (
              <a href={`${pdfViewUrl}&download=1`} target="_blank" rel="noreferrer">
                <Button icon={<DownloadOutlined />} style={{ borderRadius: 6, fontWeight: 500 }}>
                  Tải file PDF hợp đồng
                </Button>
              </a>
            )}
          </div>

          <div style={{ padding: "32px 32px" }}>
            {/* Embed PDF hợp đồng */}
            {pdfViewUrl ? (
              <div style={{
                border: "1px solid #e0e0e0",
                borderRadius: 8,
                overflow: "hidden",
                marginBottom: 28,
                height: "620px",
                background: "#f0f2f5"
              }}>
                <iframe
                  title="Hợp đồng PDF"
                  src={pdfViewUrl}
                  width="100%"
                  height="100%"
                  style={{ border: 0, display: "block" }}
                />
              </div>
            ) : (
              <Alert
                type="warning"
                message="File hợp đồng PDF đang được cập nhật."
                style={{ marginBottom: 28 }}
              />
            )}

            {/* Thông tin tài chính đồng bộ 100% với PDF & bảng Payment */}
            {isAlreadyConfirmed ? (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                  gap: 12,
                  background: "rgba(191, 161, 106, 0.08)",
                  border: "1px solid rgba(191, 161, 106, 0.25)",
                  borderRadius: 8,
                  padding: "16px 20px",
                  marginBottom: 22,
                }}
              >
                <div>
                  <div style={{ fontSize: 12.5, color: "#777" }}>Tổng giá trị hợp đồng</div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: "#2F2F2F", marginTop: 2 }}>
                    {formatCurrency(totalAmount)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: "#777" }}>Đã thanh toán</div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: "#389e0d", marginTop: 2 }}>
                    {formatCurrency(paidAmount)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: "#777" }}>Còn lại cần tất toán</div>
                  <div
                    style={{
                      fontSize: 20,
                      fontWeight: 700,
                      color: remainingAmount > 0 ? "#cf1322" : "#389e0d",
                      marginTop: 2,
                    }}
                  >
                    {formatCurrency(remainingAmount)}
                  </div>
                </div>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  background: "rgba(191, 161, 106, 0.08)",
                  border: "1px solid rgba(191, 161, 106, 0.25)",
                  borderRadius: 8,
                  padding: "18px 24px",
                  marginBottom: 28,
                  flexWrap: "wrap",
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 15, color: "#2F2F2F" }}>
                    Số tiền cọc thanh toán ({booking.deposit_percent || 30}%)
                  </div>
                  <div style={{ fontSize: 13, color: "#777", marginTop: 4 }}>
                    Tổng giá trị hợp đồng: <strong>{formatCurrency(totalAmount)}</strong>
                  </div>
                </div>
                <div>
                  <span style={{ fontSize: 26, fontWeight: 700, color: PRIMARY_COLOR }}>
                    {formatCurrency(depositAmount)}
                  </span>
                </div>
              </div>
            )}

            {/* Phụ thu dời lịch & Bảng kê phát sinh sau chốt cọc (nếu có) */}
            {(hasRescheduleInfo || adjustments.length > 0) && (
              <div
                style={{
                  background: "#FAF7F2",
                  border: "1px solid #E8DED2",
                  borderRadius: 10,
                  padding: "16px 20px",
                  marginBottom: 24,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    marginBottom: 10,
                  }}
                >
                  <strong style={{ fontSize: 14.5, color: "#1f1f1f" }}>
                    Bảng kê phát sinh & điều chỉnh sau khi chốt lịch
                  </strong>
                  {hasRescheduleInfo && (
                    booking.reschedule_reason_type === "WEATHER_FORCE_MAJEURE" ? (
                      <Tag color="green" style={{ margin: 0 }}>
                        Dời lịch miễn phí (0đ) — Thời tiết / Bất khả kháng / Do Studio
                      </Tag>
                    ) : (
                      <Tag color="gold" style={{ margin: 0 }}>
                        Phụ thu dời lịch: {formatCurrency(booking.reschedule_surcharge_amount || 0)}
                      </Tag>
                    )
                  )}
                </div>

                {hasRescheduleInfo && booking.reschedule_reason_note && (
                  <div style={{ fontSize: 12.5, color: "#666", marginBottom: 10 }}>
                    Lý do dời lịch: <em>{booking.reschedule_reason_note}</em>
                  </div>
                )}

                {adjustments.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {adjustments.map((adj, idx) => {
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
                            padding: "8px 12px",
                            background: "#fff",
                            border: "1px solid #EFEAE2",
                            borderRadius: 8,
                          }}
                        >
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 2 }}>
                              <Tag color={meta.color} style={{ margin: 0 }}>{meta.tag}</Tag>
                              <strong style={{ fontSize: 13, color: "#222" }}>{adj.label}</strong>
                              {adj.created_at && (
                                <span style={{ fontSize: 11, color: "#999" }}>
                                  · {dayjs(adj.created_at).format("HH:mm DD/MM/YYYY")}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 12.5, color: "#555" }}>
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
                          <strong style={{ color: deltaColor, whiteSpace: "nowrap", fontSize: 13 }}>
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
                )}
              </div>
            )}

            {/* ĐÃ XÁC NHẬN CỌC */}
            {isAlreadyConfirmed ? (
              <div style={{ textAlign: "center", padding: "20px 0" }}>
                <CheckCircleFilled style={{ fontSize: 48, color: "#52c41a", marginBottom: 14 }} />
                <h2 style={{ fontSize: 22, color: "#2F2F2F", marginBottom: 8 }}>
                  Hợp đồng đã được xác nhận giữ lịch!
                </h2>
                <p style={{ color: "#666", lineHeight: 1.8, marginBottom: 20 }}>
                  Cao Hiển Studio đã ghi nhận khoản đã thanh toán ({formatCurrency(paidAmount)}) và xác nhận lịch chụp của bạn.
                  {remainingAmount > 0 && ` Phần còn lại (${formatCurrency(remainingAmount)}) sẽ thanh toán khi bàn giao sản phẩm.`}
                </p>
                <Button
                  type="primary"
                  size="large"
                  onClick={() =>
                    navigate(
                      isLoggedIn && isAdminRole
                        ? "/admin/orders"
                        : isLoggedIn
                          ? "/customer/my-bookings"
                          : "/"
                    )
                  }
                  style={{ background: "#2F2F2F", borderColor: "#2F2F2F", borderRadius: 8 }}
                >
                  {isLoggedIn && isAdminRole
                    ? "Về quản lý đơn đặt lịch"
                    : isLoggedIn
                      ? "Xem đơn hàng của tôi"
                      : "Về trang chủ"}
                </Button>
              </div>
            ) : (
              /* CHƯA XÁC NHẬN CỌC -> HIỂN THỊ HÌNH QR TO VÀ DÒNG LƯU Ý */
              <div
                style={{
                  background: "#fff",
                  border: "1px solid #e8dcc8",
                  borderRadius: 12,
                  padding: "36px 24px 28px",
                  boxShadow: "0 4px 20px rgba(0,0,0,0.04)",
                  textAlign: "center",
                }}
              >
                {/* Hình QR To & Rõ */}
                {qrImageSrc ? (
                  <div style={{ marginBottom: 24 }}>
                    <div
                      style={{
                        border: "3px solid #e8dcc8",
                        borderRadius: 16,
                        padding: 16,
                        background: "#fff",
                        display: "inline-block",
                        boxShadow: "0 8px 24px rgba(0,0,0,0.08)",
                      }}
                    >
                      <img
                        src={qrImageSrc}
                        alt="QR Thanh Toán Studio"
                        style={{
                          width: 320,
                          height: 320,
                          maxWidth: "100%",
                          display: "block",
                          borderRadius: 8,
                          objectFit: "contain",
                        }}
                      />
                    </div>
                    <div style={{ fontSize: 13, color: "#888", marginTop: 12, fontWeight: 500 }}>
                      Quét mã QR để chuyển khoản cọc ({formatCurrency(depositAmount)})
                    </div>
                  </div>
                ) : (
                  <Alert type="warning" message="Chưa có ảnh QR thanh toán." style={{ marginBottom: 20 }} />
                )}

                {/* Dòng lưu ý Zalo */}
                <div
                  style={{
                    background: "#fffbe6",
                    border: "1px solid #ffe58f",
                    borderRadius: 8,
                    padding: "16px 20px",
                    fontSize: 14,
                    color: "#876800",
                    lineHeight: 1.7,
                    textAlign: "left",
                    maxWidth: 640,
                    margin: "0 auto",
                  }}
                >
                  <PhoneOutlined style={{ marginRight: 8, color: "#faad14", fontSize: 16 }} />
                  <strong>Lưu ý:</strong> Sau khi chuyển khoản, quý khách vui lòng <strong>gửi bill / ảnh màn hình giao dịch qua Zalo của Cao Hiển Studio</strong> để đối soát và xác nhận giữ lịch chính thức.
                </div>
              </div>
            )}

          </div>
        </div>
      </div>
    </div>
  );
};

export default ContractReview;
