/**
 * MyBookings.jsx
 * Trang lịch sử đặt lịch của khách hàng đã đăng nhập.
 */
import React, { useState, useEffect, useMemo, useCallback } from "react";
import { Table, Tag, Button, message, Space, Select, Card, Row, Col, Alert, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import { EyeOutlined, ReloadOutlined, FileTextOutlined } from "@ant-design/icons";
import axios from "axios";
import dayjs from "dayjs";
import "../../Home.css";
import {
  CUSTOMER_STATUS_OPTIONS,
  getStatusConfig,
  normalizeBookingStatus,
  getBookingSchedulePhase,
  formatBookingCodeWithHash,
  formatCustomerSessionLabel,
} from "../../utils/bookingStatus";

const { Text } = Typography;

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PRIMARY_COLOR = "#9a8a78";

const STATUS_OPTIONS = CUSTOMER_STATUS_OPTIONS;

// Định dạng tiền VND trong bảng đơn của khách.
const formatCurrency = (value) => {
  return `${Number(value || 0).toLocaleString("vi-VN")}đ`;
};

// Render tag trạng thái đơn theo luồng chuẩn 4+1, kèm nhãn tiến độ thực tế cho đơn CONFIRMED.
const renderOrderStatus = (status, record = null) => {
  const item = getStatusConfig(status);
  const phase = record ? getBookingSchedulePhase(record) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
      <Tag color={item.color} style={{ borderRadius: 0, letterSpacing: "1px", margin: 0 }}>
        {(item.customerText || item.text).toUpperCase()}
      </Tag>
      {phase && (
        <Tag color={phase.color} style={{ borderRadius: 0, fontSize: 11, margin: 0 }}>
          {phase.customerText}
        </Tag>
      )}
    </div>
  );
};

// Render tag trạng thái thanh toán từ text backend đã tổng hợp.
const renderPaymentStatus = (text) => {
  let color = "orange";
  if (text === "Đã thanh toán") color = "blue";
  if (text === "Đã tất toán") color = "green";

  return (
    <Tag color={color} style={{ borderRadius: 0, letterSpacing: "1px" }}>
      {(text || "Chưa thanh toán").toUpperCase()}
    </Tag>
  );
};

// Trang khách theo dõi toàn bộ đơn đặt lịch của mình.
const MyBookings = () => {
  const navigate = useNavigate();

  const [bookings, setBookings] = useState([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [loading, setLoading] = useState(false);

  // Lấy danh sách booking của user đang đăng nhập.
  const fetchBookings = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      navigate("/login", { replace: true, state: { returnTo: "/customer/my-bookings" } });
      return;
    }

    try {
      const storedUser = JSON.parse(localStorage.getItem("user") || "null");
      if (["ADMIN", "SUPER_ADMIN"].includes(storedUser?.role)) {
        navigate("/admin/orders", { replace: true });
        return;
      }
    } catch {
      // ignore parse error
    }

    setLoading(true);

    try {
      const res = await axios.get(`${API_URL}/bookings/my-bookings`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      setBookings(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      if (err.response?.status === 401) {
        navigate("/login", { replace: true, state: { returnTo: "/customer/my-bookings" } });
        return;
      }
      message.error(
        err.response?.data?.message || "Không thể tải danh sách lịch chụp",
      );
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    fetchBookings();
  }, [fetchBookings]);

  // Lọc đơn theo trạng thái đang chọn trên giao diện (tự động gộp trạng thái legacy).
  const filteredBookings = useMemo(() => {
    if (statusFilter === "ALL") return bookings;
    return bookings.filter((booking) => normalizeBookingStatus(booking.status) === statusFilter);
  }, [bookings, statusFilter]);

  const columns = [
    {
      title: "MÃ ĐƠN",
      dataIndex: "_id",
      key: "_id",
      width: 130,
      render: (_, record) => (
        <Text code style={{ fontWeight: 700 }}>
          {formatBookingCodeWithHash(record)}
        </Text>
      ),
    },
    {
      title: "NGÀY/BUỔI CHỤP",
      key: "shoot_time",
      render: (_, record) => (
        <div>
          <div style={{ fontWeight: "bold", color: "#333" }}>
            {dayjs(record.start_time).format("DD/MM/YYYY")}
          </div>
          <div style={{ fontSize: "12px", color: "#888" }}>
            {formatCustomerSessionLabel(record)}
          </div>
        </div>
      ),
    },
    {
      title: "GÓI DỊCH VỤ",
      key: "services",
      render: (_, record) => {
        const mainNames = record.original_service_ids?.length
          ? record.original_service_ids.map((s) => (typeof s === "object" ? s?.name : null)).filter(Boolean)
          : [];
        const mains = mainNames.length > 0 ? mainNames : [record.service_id?.name || "Dịch vụ"];
        const mainIds = (record.original_service_ids || []).map((s) => (typeof s === "object" ? s?._id : s));
        if (record.service_id?._id) mainIds.push(record.service_id._id);
        const addons = (record.extra_service_ids || [])
          .filter((s) => !mainIds.includes(typeof s === "object" ? s?._id : s))
          .map((s) => (typeof s === "object" ? s?.name : null))
          .filter(Boolean);
        return (
          <div>
            {mains.map((name, i) => (
              <div key={i} style={{ fontWeight: 600, color: PRIMARY_COLOR }}>
                {name}
              </div>
            ))}
            {addons.map((name, i) => (
              <div key={i} style={{ fontSize: "12px", color: "#666", marginTop: i === 0 ? 4 : 2 }}>
                + {name}
              </div>
            ))}
          </div>
        );
      },
    },
    {
      title: "TRẠNG THÁI",
      key: "status",
      render: (_, record) => (
        <div>
          {renderOrderStatus(record.status, record)}
          {normalizeBookingStatus(record.status) === "WAITING_PAYMENT" && (
            <div style={{ fontSize: 11, color: "#d46b08", marginTop: 4 }}>
              ⏳ Vui lòng thanh toán cọc để giữ lịch
            </div>
          )}
        </div>
      ),
    },
    {
      title: "THANH TOÁN",
      key: "payment_status_text",
      render: (_, record) => renderPaymentStatus(record.payment_status_text),
    },
    {
      title: "TỔNG GIÁ TRỊ",
      dataIndex: "total_amount",
      key: "total_amount",
      render: (amount, record) => {
        const hasAdjustments =
          (Array.isArray(record.post_confirm_adjustments) && record.post_confirm_adjustments.length > 0) ||
          Number(record.reschedule_surcharge_amount || 0) > 0;
        const showRemaining =
          normalizeBookingStatus(record.status) === "CONFIRMED" && Number(record.remaining_amount || 0) > 0;
        return (
          <div>
            <div style={{ fontWeight: "bold" }}>{formatCurrency(amount)}</div>
            {showRemaining && (
              <div style={{ fontSize: 11.5, color: "#cf1322", marginTop: 2 }}>
                Còn lại: {formatCurrency(record.remaining_amount)}
              </div>
            )}
            {hasAdjustments && (
              <Tag color="gold" style={{ marginTop: 4, fontSize: 10.5, borderRadius: 0 }}>
                Có điều chỉnh / phát sinh
              </Tag>
            )}
          </div>
        );
      },
    },
    {
      title: "",
      key: "action",
      align: "right",
      render: (_, record) => (
        <Space>
          <Button
            icon={<EyeOutlined />}
            onClick={() => navigate(`/customer/my-bookings/${record._id}`)}
            style={{
              borderRadius: 0,
              fontSize: "12px",
              letterSpacing: "1px",
            }}
          >
            CHI TIẾT
          </Button>
        </Space>
      ),
    },
  ];

  const total = bookings.length;
  const requested = bookings.filter((item) => normalizeBookingStatus(item.status) === "REQUESTED").length;
  const waitingPayment = bookings.filter((item) => normalizeBookingStatus(item.status) === "WAITING_PAYMENT").length;
  const confirmed = bookings.filter((item) => normalizeBookingStatus(item.status) === "CONFIRMED").length;
  const completed = bookings.filter((item) => normalizeBookingStatus(item.status) === "COMPLETED").length;

  return (
    <div style={{ maxWidth: "1250px", margin: "80px auto 40px", padding: "0 20px" }}>
      <div style={{ textAlign: "center", marginBottom: "48px" }}>
        <span style={{ color: "#BFA16A", letterSpacing: "3px", fontSize: "11px", fontWeight: "600", textTransform: "uppercase", display: "block", marginBottom: "15px" }}>
          MY BOOKINGS
        </span>
        <h1
          className="font-serif-luxury"
          style={{
            color: "#1F1F1F",
            fontSize: "clamp(28px, 4vw, 42px)",
            fontWeight: 300,
            lineHeight: 1.2,
            margin: "0 0 16px 0",
            letterSpacing: "-0.5px",
          }}
        >
          Quản lý{" "}
          <span className="text-gold" style={{ fontStyle: "italic", fontWeight: 400 }}>Đơn Đặt Lịch</span>
        </h1>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, margin: "0 auto 20px" }}>
          <div style={{ width: 40, height: 1, background: "#BFA16A" }} />
          <div style={{ width: 6, height: 6, background: "#BFA16A", transform: "rotate(45deg)" }} />
          <div style={{ width: 40, height: 1, background: "#BFA16A" }} />
        </div>
        <p style={{ color: "#777", fontSize: 14, lineHeight: 1.8, maxWidth: 520, margin: "0 auto", fontWeight: 300 }}>
          Theo dõi trạng thái yêu cầu đặt lịch, hợp đồng và thông tin thanh toán.
        </p>
      </div>

      {/* Hướng dẫn thanh toán cho các đơn đã gửi hợp đồng, kể cả dữ liệu legacy. */}
      {waitingPayment > 0 && (
        <Alert
          type="info"
          showIcon
          icon={<FileTextOutlined />}
          message="Bạn có hợp đồng đang chờ thanh toán cọc"
          description="Mở hợp đồng để xem thông tin và thanh toán cọc bằng tiền mặt tại studio hoặc chuyển khoản qua mã QR. Studio sẽ đối soát và xác nhận lịch sau khi nhận cọc."
          style={{ marginBottom: 24, borderRadius: 8 }}
        />
      )}

      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={12} md={6}>
          <Card size="small">
            <div style={{ color: "#888" }}>Tổng đơn</div>
            <strong style={{ fontSize: 24 }}>{total}</strong>
          </Card>
        </Col>

        <Col xs={12} md={6}>
          <Card size="small">
            <div style={{ color: "#888" }}>Chờ xử lý</div>
            <strong style={{ fontSize: 24, color: "orange" }}>{requested}</strong>
          </Card>
        </Col>

        <Col xs={12} md={6}>
          <Card size="small">
            <div style={{ color: "#888" }}>Đã chốt lịch</div>
            <strong style={{ fontSize: 24, color: "#1677ff" }}>{confirmed}</strong>
          </Card>
        </Col>

        <Col xs={12} md={6}>
          <Card size="small">
            <div style={{ color: "#888" }}>Hoàn tất</div>
            <strong style={{ fontSize: 24, color: "#52c41a" }}>{completed}</strong>
          </Card>
        </Col>
      </Row>

      <div
        style={{
          marginBottom: 16,
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          options={STATUS_OPTIONS}
          style={{ minWidth: 220 }}
        />

        <Button icon={<ReloadOutlined />} onClick={fetchBookings} loading={loading}>

        </Button>
      </div>

      <Table
        columns={columns}
        dataSource={filteredBookings}
        rowKey="_id"
        loading={loading}
        pagination={{ pageSize: 5 }}
        scroll={{ x: 900 }}
        style={{
          background: "#fff",
          border: "1px solid #eaeaea",
          boxShadow: "0 5px 15px rgba(0,0,0,0.02)",
        }}
      />
    </div>
  );
};

export default MyBookings;
