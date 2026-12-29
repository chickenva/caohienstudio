/**
 * AdminOrders.jsx
 * Quản lý đơn đặt lịch: xem, cập nhật trạng thái, gửi hợp đồng, phân công thợ.
 */
import React, { useEffect, useState, useCallback } from "react";
import {
  Table,
  Tag,
  Select,
  Button,
  Space,
  message,
  Modal,
  Descriptions,
  Typography,
  Alert,
  Divider,
  Input,
  DatePicker,
  Row,
  Col,
  Card,
  Form,
  InputNumber,
  Tooltip,
  Spin,
  Segmented,
} from "antd";
import {
  EyeOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleFilled,
  CheckSquareOutlined,
  SearchOutlined,
  FilterOutlined,
  EditOutlined,
  CopyOutlined,
  QrcodeOutlined,
  BankOutlined,
  DollarOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import axios from "axios";
import { useSearchParams, useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import isSameOrAfter from "dayjs/plugin/isSameOrAfter";
import isSameOrBefore from "dayjs/plugin/isSameOrBefore";
import {
  ADMIN_STATUS_OPTIONS,
  getStatusConfig,
  normalizeBookingStatus,
  getBookingSchedulePhase,
  formatBookingCode,
  formatBookingCodeWithHash,
} from "../../utils/bookingStatus";

dayjs.extend(isSameOrAfter);
dayjs.extend(isSameOrBefore);

const { Title, Text, Paragraph } = Typography;

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");

const getBookingCustomerInfo = (booking) => ({
  full_name: booking?.customer_full_name || booking?.customer_id?.full_name || "Khách hàng",
  email: booking?.customer_email || booking?.customer_id?.email || "",
  phone: booking?.customer_phone || booking?.customer_id?.phone || "",
});

const getServiceId = (service) => String(service?._id || service || "");

const getBookingMainServiceIds = (booking) => new Set([
  ...(booking?.original_service_ids || []),
  booking?.service_id,
].map(getServiceId).filter(Boolean));

// Legacy customer bookings also stored secondary main packages in extra_service_ids.
// Exclude those references wherever the admin UI displays actual addons.
const getBookingAddons = (booking) => {
  const mainServiceIds = getBookingMainServiceIds(booking);
  return (booking?.extra_service_ids || []).filter((service) => {
    if (mainServiceIds.has(getServiceId(service))) return false;
    if (!service || typeof service !== "object" || (!("allow_addon" in service) && !("category" in service))) return true;
    const name = (service.name || "").toLocaleLowerCase("vi");
    return service.allow_addon === true || service.category === "PRINT" ||
      name.includes("gói lẻ lễ tối") || name.includes("gói thêm flycam");
  });
};

const statusOptions = ADMIN_STATUS_OPTIONS;

// Trang admin quản lý toàn bộ vòng đời đơn: yêu cầu, hợp đồng, thanh toán và hoàn thành.
export default function AdminOrders() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Tương thích link cũ: /admin/orders?view=timetable -> trang Thời khóa biểu riêng
  useEffect(() => {
    if (searchParams.get("view") === "timetable") {
      navigate("/admin/timetable", { replace: true });
    }
  }, [searchParams, navigate]);

  const [bookings, setBookings] = useState([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [loading, setLoading] = useState(false);

  const [searchId, setSearchId] = useState(() => searchParams.get("customerName") || "");
  const [dateRange, setDateRange] = useState(null);

  const [selectedBooking, setSelectedBooking] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [updatingId, setUpdatingId] = useState(null);

  // Modal hủy đơn
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);

  // Modal hoàn tất & tất toán
  const [completeModalOpen, setCompleteModalOpen] = useState(false);
  const [completeTarget, setCompleteTarget] = useState(null);
  const [completePaymentMethod, setCompletePaymentMethod] = useState("CASH");
  const [completePaymentNote, setCompletePaymentNote] = useState("");

  // Modal xem lại QR/link hợp đồng
  const [contractViewModalOpen, setContractViewModalOpen] = useState(false);
  const [contractViewTarget, setContractViewTarget] = useState(null);
  const [contractViewData, setContractViewData] = useState(null);
  const [loadingContractView, setLoadingContractView] = useState(false);

  // Modal Cài đặt QR Thanh toán Studio Mặc định
  const [studioQrModalOpen, setStudioQrModalOpen] = useState(false);
  const [studioQrUrl, setStudioQrUrl] = useState("");
  const [loadingStudioQr, setLoadingStudioQr] = useState(false);
  const [savingStudioQr, setSavingStudioQr] = useState(false);

  // Modal xác nhận đã nhận cọc (CASH/TRANSFER)
  const [depositModalOpen, setDepositModalOpen] = useState(false);
  const [depositTarget, setDepositTarget] = useState(null);
  const [confirmingDeposit, setConfirmingDeposit] = useState(false);
  const [depositBillUrl, setDepositBillUrl] = useState("");
  const [uploadingDepositBill, setUploadingDepositBill] = useState(false);
  const [depositForm] = Form.useForm();

  // Lấy JWT admin để gọi API quản trị đơn.
  const getToken = () => localStorage.getItem("token");

  /**
   * Hàm gọi API lấy danh sách toàn bộ đơn hàng của hệ thống.
   */
  const fetchBookings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get(
        `${API_URL}/bookings/admin/all?status=${statusFilter}`,
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );
      setBookings(res.data || []);
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể tải danh sách đơn hàng");
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => { fetchBookings(); }, [fetchBookings]);

  // Render tag trạng thái đơn theo chuẩn 4+1, kèm badge tiến độ thực tế cho đơn CONFIRMED.
  const renderStatus = (status, record = null) => {
    const config = getStatusConfig(status);
    const phase = record ? getBookingSchedulePhase(record) : null;
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
        <Tag color={config.color} style={{ margin: 0 }}>{config.text.toUpperCase()}</Tag>
        {phase && (
          <Tag color={phase.color} style={{ margin: 0, fontSize: 11, lineHeight: "17px" }}>
            {phase.text}
          </Tag>
        )}
      </div>
    );
  };
  const handleViewDetail = (record) => { setSelectedBooking(record); setDetailOpen(true); };
  // Mở modal xác nhận hủy đơn.
  const openCancelModal = (record) => { setCancelTarget(record); setCancelModalOpen(true); };
  // Mở modal xác nhận hoàn tất & tất toán đơn.
  const openCompleteModal = (record) => {
    setCompleteTarget(record);
    setCompletePaymentMethod("CASH");
    setCompletePaymentNote("");
    setCompleteModalOpen(true);
  };

  // Mở modal cài đặt QR Studio
  const openStudioQrModal = async () => {
    setStudioQrModalOpen(true);
    setLoadingStudioQr(true);
    try {
      const res = await axios.get(`${API_URL}/website/payment-qr`);
      const url = res.data.paymentQrUrl || "";
      setStudioQrUrl(url);
    } catch (err) {
      console.error("Lỗi lấy QR studio:", err);
    } finally {
      setLoadingStudioQr(false);
    }
  };

  // Upload ảnh QR Studio thanh toán mặc định từ file
  const handleUploadStudioQr = async (file) => {
    if (!file) return;
    const formData = new FormData();
    formData.append("image", file);
    setSavingStudioQr(true);
    try {
      const uploadRes = await axios.post(`${API_URL}/upload/image`, formData, {
        headers: {
          "Content-Type": "multipart/form-data",
          Authorization: `Bearer ${getToken()}`,
        },
      });
      const imgUrl = uploadRes.data.url;
      await axios.post(
        `${API_URL}/website/admin/payment-qr`,
        { imageUrl: imgUrl },
        { headers: { Authorization: `Bearer ${getToken()}` } }
      );
      setStudioQrUrl(imgUrl);
      message.success("Cập nhật QR thanh toán mặc định của Studio thành công!");
    } catch (err) {
      message.error(err.response?.data?.message || "Lỗi lưu QR thanh toán Studio");
    } finally {
      setSavingStudioQr(false);
    }
  };

  // Upload ảnh bill thanh toán cọc từ máy
  const handleUploadDepositBill = async (file) => {
    if (!file) return;
    const formData = new FormData();
    formData.append("image", file);
    setUploadingDepositBill(true);
    try {
      const res = await axios.post(`${API_URL}/upload/image`, formData, {
        headers: {
          "Content-Type": "multipart/form-data",
          Authorization: `Bearer ${getToken()}`,
        },
      });
      setDepositBillUrl(res.data.url);
      message.success("Tải lên ảnh bill thanh toán thành công!");
    } catch (err) {
      message.error(err.response?.data?.message || "Lỗi upload ảnh bill thanh toán");
    } finally {
      setUploadingDepositBill(false);
    }
  };

  // Mở modal xác nhận đã nhận cọc (CASH/TRANSFER).
  const openDepositModal = (record) => {
    setDepositTarget(record);
    setDepositBillUrl(record.deposit_bill_url || "");
    depositForm.setFieldsValue({
      payment_method: "TRANSFER",
      amount: record.deposit_amount || 0,
      payment_note: "",
    });
    setDepositModalOpen(true);
  };

  // Mở modal xem lại QR/link hợp đồng.
  const openContractViewModal = async (record) => {
    setContractViewTarget(record);
    setContractViewData(null);
    setContractViewModalOpen(true);
    setLoadingContractView(true);
    try {
      const res = await axios.get(
        `${API_URL}/bookings/${record._id}/contract-info`,
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );
      setContractViewData(res.data);
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể tải thông tin hợp đồng");
      setContractViewModalOpen(false);
    } finally {
      setLoadingContractView(false);
    }
  };

  // Gọi API đổi trạng thái đơn theo transition backend cho phép.
  const executeUpdateStatus = async (bookingId, newStatus, onSuccess, extraPayload = {}) => {
    setUpdatingId(bookingId);
    try {
      const res = await axios.put(
        `${API_URL}/bookings/${bookingId}/status`,
        { status: newStatus, ...extraPayload },
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );
      message.success(newStatus === "COMPLETED" ? "Đã hoàn tất & tất toán đơn hàng!" : "Cập nhật trạng thái thành công");
      fetchBookings();
      if (selectedBooking?._id === bookingId) {
        setSelectedBooking(res.data || ((prev) => ({ ...prev, status: newStatus })));
      }
      if (onSuccess) onSuccess();
    } catch (err) {
      message.error(err.response?.data?.message || "Không thể cập nhật trạng thái");
    } finally {
      setUpdatingId(null);
    }
  };

  // Xác nhận hủy đơn và đóng modal liên quan.
  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    await executeUpdateStatus(cancelTarget._id, "CANCELED", () => {
      setCancelModalOpen(false); setCancelTarget(null);
      if (detailOpen && selectedBooking?._id === cancelTarget._id) setDetailOpen(false);
    });
  };

  // Xác nhận hoàn tất & tất toán đơn hàng.
  const handleConfirmComplete = async () => {
    if (!completeTarget) return;
    await executeUpdateStatus(
      completeTarget._id,
      "COMPLETED",
      () => {
        setCompleteModalOpen(false);
        setCompleteTarget(null);
        setCompletePaymentMethod("CASH");
        setCompletePaymentNote("");
      },
      {
        payment_method: completePaymentMethod,
        payment_note: completePaymentNote,
      },
    );
  };

  // Admin xác nhận đã nhận cọc thủ công (CASH/TRANSFER) → booking chuyển CONFIRMED.
  const handleConfirmDeposit = async () => {
    if (!depositTarget) return;
    try {
      const values = await depositForm.validateFields();
      setConfirmingDeposit(true);
      const res = await axios.post(
        `${API_URL}/bookings/${depositTarget._id}/confirm-deposit`,
        {
          payment_method: values.payment_method,
          amount: values.amount,
          payment_note: values.payment_note || "",
          bill_image_url: depositBillUrl || "",
        },
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );
      const emailInfo = res.data?.email_notification;
      message.success(
        emailInfo?.sent
          ? `Xác nhận nhận cọc thành công & đã gửi email xác nhận đến ${emailInfo.recipient}!`
          : "Xác nhận nhận cọc thành công! Đơn đã chuyển sang CONFIRMED."
      );
      setDepositModalOpen(false);
      setDepositTarget(null);
      setDepositBillUrl("");
      depositForm.resetFields();
      fetchBookings();
      if (selectedBooking?._id === depositTarget._id) {
        setSelectedBooking(prev => ({ ...prev, status: "CONFIRMED", deposit_bill_url: depositBillUrl }));
        setDetailOpen(false);
      }
    } catch (err) {
      if (err?.errorFields) return;
      message.error(err.response?.data?.message || "Không thể xác nhận nhận cọc");
    } finally {
      setConfirmingDeposit(false);
    }
  };

  const columns = [
    {
      title: "MÃ ĐƠN",
      dataIndex: "_id",
      key: "_id",
      width: 155,
      render: (id, record) => <Text code style={{ fontWeight: 700 }}>{formatBookingCodeWithHash(record || id)}</Text>,
    },
    {
      title: "KHÁCH HÀNG",
      dataIndex: "customer_id",
      key: "customer_id",
      render: (customer, record) => (
        <div>
          <div style={{ fontWeight: 600 }}>{getBookingCustomerInfo(record).full_name}</div>
          <div style={{ fontSize: 12, color: "#888" }}>{getBookingCustomerInfo(record).phone || getBookingCustomerInfo(record).email}</div>
        </div>
      ),
    },
    {
      title: "DỊCH VỤ",
      key: "services",
      render: (_, record) => {
        const mainServices = record.original_service_ids?.length
          ? record.original_service_ids
          : record.service_id ? [record.service_id] : [];
        const addons = getBookingAddons(record);
        return (
          <div>
            {(mainServices.length > 0 ? mainServices : [{ name: "Dịch vụ" }]).map((service, idx) => (
              <div key={service?._id || idx} style={{ fontWeight: 600 }}>
                {service?.name || "Dịch vụ"}
              </div>
            ))}
            {addons.map((service, idx) => (
              <div key={service?._id || idx} style={{ fontSize: 11, color: "#666", marginTop: 2 }}>
                + {service?.name || "Gói đi kèm"}
              </div>
            ))}
          </div>
        );
      },
    },
    {
      title: "LỊCH CHỤP",
      key: "shoot_time",
      render: (_, record) => (
        <div>
          <div style={{ fontWeight: 600 }}>{dayjs(record.start_time).format("DD/MM/YYYY")}</div>
          <div style={{ fontSize: 12, color: "#555" }}>
            {record.shooting_session
              ? `${dayjs(record.start_time).format("HH:mm")} - ${dayjs(record.end_time).format("HH:mm")}`
              : "Chờ tư vấn chốt buổi/giờ"}
            {record.is_custom_schedule_time && (
              <Tag color="cyan" style={{ marginLeft: 6, fontSize: 10, lineHeight: "15px", padding: "0 4px" }}>
                Đã chỉnh giờ
              </Tag>
            )}
          </div>
          {record.schedule_note && (
            <div style={{ fontSize: 11, color: "#8c6d2f", fontStyle: "italic", marginTop: 2 }}>
              📝 {record.schedule_note}
            </div>
          )}
        </div>
      ),
    },
    {
      title: "TỔNG TIỀN",
      dataIndex: "total_amount",
      key: "total_amount",
      align: "right",
      render: (amount, record) => {
        const hasAdjustments =
          (Array.isArray(record.post_confirm_adjustments) && record.post_confirm_adjustments.length > 0) ||
          Number(record.reschedule_surcharge_amount || 0) > 0;
        const showRemaining =
          normalizeBookingStatus(record.status) === "CONFIRMED" && Number(record.remaining_amount || 0) > 0;
        return (
          <div>
            <strong>{(amount || 0).toLocaleString("vi-VN")}đ</strong>
            {showRemaining && (
              <div style={{ fontSize: 11, color: "#cf1322" }}>
                Còn lại: {Number(record.remaining_amount || 0).toLocaleString("vi-VN")}đ
              </div>
            )}
            {hasAdjustments && (
              <Tag color="gold" style={{ marginTop: 3, marginRight: 0, fontSize: 10.5 }}>
                Có điều chỉnh
              </Tag>
            )}
          </div>
        );
      },
    },
    {
      title: "TRẠNG THÁI",
      dataIndex: "status",
      key: "status",
      render: (status, record) => renderStatus(status, record),
    },
    {
      title: "THAO TÁC",
      key: "action",
      align: "right",
      render: (_, record) => {
        const normalizedStatus = normalizeBookingStatus(record.status);
        return (
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
            {normalizedStatus === "REQUESTED" && (
              <Tooltip title="Chỉnh thông tin đơn & Biên tập hợp đồng">
                <Button icon={<EditOutlined />} size="small" style={{ borderColor: "#BFA16A", color: "#BFA16A" }} onClick={() => navigate(`/admin/orders/${record._id}`)}>Chỉnh sửa</Button>
              </Tooltip>
            )}
            {normalizedStatus === "WAITING_PAYMENT" && (
              <Tooltip title="Xác nhận đã nhận tiền cọc từ khách">
                <Button
                  size="small"
                  type="primary"
                  style={{ background: "#BFA16A", borderColor: "#BFA16A" }}
                  onClick={() => openDepositModal(record)}
                >
                  Xác nhận đã cọc
                </Button>
              </Tooltip>
            )}
            {normalizedStatus === "CONFIRMED" && (
              <Tooltip title="Xác nhận hoàn tất buổi chụp & tất toán phần còn lại">
                <Button
                  size="small"
                  type="primary"
                  icon={<CheckCircleOutlined />}
                  style={{ background: "#52c41a", borderColor: "#52c41a" }}
                  onClick={() => openCompleteModal(record)}
                >
                  Hoàn tất
                </Button>
              </Tooltip>
            )}
            <Button icon={<EyeOutlined />} size="small" onClick={() => handleViewDetail(record)}>Chi tiết</Button>
          </div>
        );
      },
    },
  ];

  // Lọc danh sách đơn theo mã/tên/SĐT/email khách, ngày chụp và trạng thái trên giao diện.
  const filteredBookings = bookings.filter((b) => {
    const keyword = searchId.trim().toLowerCase();
    const codeKeyword = keyword.replace(/[#\s-]+/g, "");
    const customer = getBookingCustomerInfo(b);
    const matchId =
      !keyword ||
      formatBookingCode(b).toLowerCase().includes(codeKeyword) ||
      String(b._id || "").toLowerCase().includes(codeKeyword) ||
      customer.full_name.toLowerCase().includes(keyword) ||
      customer.phone.toLowerCase().includes(keyword) ||
      customer.email.toLowerCase().includes(keyword);
    const matchDate =
      !dateRange || !dateRange[0] || !dateRange[1] ||
      (dayjs(b.start_time).isSameOrAfter(dateRange[0].startOf("day")) &&
        dayjs(b.start_time).isSameOrBefore(dateRange[1].endOf("day")));
    const matchStatus =
      statusFilter === "ALL" ||
      normalizeBookingStatus(b.status) === statusFilter;
    return matchId && matchDate && matchStatus;
  });

  // Kiểm tra có filter đang bật để hiển thị số lượng kết quả.
  const hasActiveFilter = searchId || (dateRange && dateRange[0]) || statusFilter !== "ALL";

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, gap: 16, flexWrap: "wrap" }}>
        <Title level={3} style={{ marginBottom: 0, fontWeight: 700 }}>Quản Lý Đơn Đặt Lịch</Title>
        <Space wrap>
          <Button icon={<QrcodeOutlined />} onClick={openStudioQrModal} style={{ borderColor: "#000", color: "#000", background: "#fff" }}>
            QR Thanh toán Studio
          </Button>
          <Button icon={<ReloadOutlined />} onClick={fetchBookings} loading={loading} />
        </Space>
      </div>

      {(
        <>
          {/* Filter Card */}
          <Card
            bordered={false}
            style={{ marginBottom: 20, boxShadow: "0 2px 10px rgba(0,0,0,0.03)", borderRadius: 12, border: "1px solid #efebe4" }}
            bodyStyle={{ padding: "18px 24px" }}
          >
            <Row gutter={[16, 12]} align="middle">
              <Col xs={24} md={10}>
                <span style={{ fontWeight: 600, display: "block", marginBottom: 6, color: "#595959" }}>
                  Tìm kiếm đơn đặt lịch
                </span>
                <Input
                  placeholder="Nhập mã đơn, tên hoặc số điện thoại..."
                  prefix={<SearchOutlined style={{ color: "#bfbfbf" }} />}
                  value={searchId}
                  onChange={(e) => setSearchId(e.target.value)}
                  allowClear
                  size="large"
                  style={{ borderRadius: 8 }}
                />
              </Col>
              <Col xs={24} md={7}>
                <span style={{ fontWeight: 600, display: "block", marginBottom: 6, color: "#595959" }}>Lọc theo ngày chụp</span>
                <DatePicker.RangePicker
                  style={{ width: "100%", borderRadius: 8 }}
                  value={dateRange}
                  onChange={setDateRange}
                  format="DD/MM/YYYY"
                  size="large"
                  allowClear
                />
              </Col>
              <Col xs={24} md={7}>
                <span style={{ fontWeight: 600, display: "block", marginBottom: 6, color: "#595959" }}>Lọc theo trạng thái</span>
                <Select value={statusFilter} onChange={setStatusFilter} options={statusOptions} style={{ width: "100%" }} size="large" dropdownStyle={{ borderRadius: 8 }} />
              </Col>
            </Row>
            {hasActiveFilter && (
              <div style={{ marginTop: 12, color: "#8c8c8c", fontSize: 13 }}>
                Đang hiển thị <strong>{filteredBookings.length}</strong> / {bookings.length} đơn hàng
              </div>
            )}
          </Card>

          {/* Table Container */}
          <Card
            bordered={false}
            style={{ boxShadow: "0 2px 10px rgba(0,0,0,0.03)", borderRadius: 12, border: "1px solid #efebe4", overflow: "hidden" }}
            bodyStyle={{ padding: 0 }}
          >
            <Table
              columns={columns}
              dataSource={filteredBookings}
              rowKey="_id"
              loading={loading}
              pagination={{ pageSize: 10, showTotal: (total, range) => `Hiển thị ${range[0]}-${range[1]} của ${total} đơn` }}
              scroll={{ x: 1100 }}
              bordered={false}
              style={{ borderRadius: 12 }}
            />
          </Card>
        </>
      )}

      {/* ===== MODAL CHI TIẾT ===== */}
      <Modal
        title={
          <span style={{ fontSize: 16, fontWeight: 700 }}>
            Chi tiết đơn
            {selectedBooking && <Text code style={{ marginLeft: 8, fontSize: 13, fontWeight: 600 }}>{formatBookingCodeWithHash(selectedBooking)}</Text>}
          </span>
        }
        open={detailOpen}
        onCancel={() => setDetailOpen(false)}
        footer={(() => {
          if (!selectedBooking) return [<Button key="close" onClick={() => setDetailOpen(false)}>Đóng</Button>];
          const st = selectedBooking.status;

          if (st === "REQUESTED") {
            return [
              <Button key="cancel" danger icon={<CloseCircleOutlined />} onClick={() => { setDetailOpen(false); openCancelModal(selectedBooking); }}>
                Hủy đơn
              </Button>,
              <Button key="edit" icon={<EditOutlined />} style={{ borderColor: "#BFA16A", color: "#BFA16A" }} onClick={() => { setDetailOpen(false); navigate(`/admin/orders/${selectedBooking._id}`); }}>
                Chỉnh sửa
              </Button>,
              <Button key="close" onClick={() => setDetailOpen(false)}>
                Đóng
              </Button>,
            ];
          }

          if (["CONTRACT_SENT", "WAITING_PAYMENT"].includes(st)) {
            return [
              <Button key="cancel" danger icon={<CloseCircleOutlined />} onClick={() => { setDetailOpen(false); openCancelModal(selectedBooking); }}>
                Hủy đơn
              </Button>,
              <Button key="contract" icon={<QrcodeOutlined />} style={{ color: "#08979c", borderColor: "#08979c" }} onClick={() => { setDetailOpen(false); openContractViewModal(selectedBooking); }}>
                Hợp đồng
              </Button>,
              <Button key="edit" icon={<EditOutlined />} style={{ borderColor: "#BFA16A", color: "#BFA16A" }} onClick={() => { setDetailOpen(false); navigate(`/admin/orders/${selectedBooking._id}`); }}>
                Chỉnh sửa
              </Button>,
              <Button key="close" onClick={() => setDetailOpen(false)}>
                Đóng
              </Button>,
            ];
          }

          if (normalizeBookingStatus(st) === "CONFIRMED") {
            return [
              <Button key="complete" type="primary" icon={<CheckCircleOutlined />} onClick={() => { setDetailOpen(false); openCompleteModal(selectedBooking); }} style={{ background: "#52c41a", borderColor: "#52c41a" }}>
                Hoàn tất & Tất toán
              </Button>,
              <Button key="cancel" danger icon={<CloseCircleOutlined />} onClick={() => { setDetailOpen(false); openCancelModal(selectedBooking); }}>
                Hủy đơn
              </Button>,
              (selectedBooking.contract_token || selectedBooking.contract_file_url) && (
                <Button key="contract" icon={<QrcodeOutlined />} style={{ color: "#08979c", borderColor: "#08979c" }} onClick={() => { setDetailOpen(false); openContractViewModal(selectedBooking); }}>
                  Hợp đồng
                </Button>
              ),
              <Button key="edit" icon={<EditOutlined />} style={{ borderColor: "#BFA16A", color: "#BFA16A" }} onClick={() => { setDetailOpen(false); navigate(`/admin/orders/${selectedBooking._id}`); }}>
                Chỉnh sửa
              </Button>,
              <Button key="close" onClick={() => setDetailOpen(false)}>
                Đóng
              </Button>,
            ].filter(Boolean);
          }

          return [
            (selectedBooking.contract_token || selectedBooking.contract_file_url) && (
              <Button key="contract" icon={<QrcodeOutlined />} style={{ color: "#08979c", borderColor: "#08979c" }} onClick={() => { setDetailOpen(false); openContractViewModal(selectedBooking); }}>
                Hợp đồng
              </Button>
            ),
            <Button key="close" onClick={() => setDetailOpen(false)}>
              Đóng
            </Button>,
          ].filter(Boolean);
        })()}
        width={800}
        style={{ maxWidth: "95vw" }}
      >
        {selectedBooking && (
          <Descriptions bordered column={1} size="small">
            <Descriptions.Item label="Mã đơn">
              <Text code copyable={{ text: formatBookingCodeWithHash(selectedBooking) }} style={{ fontWeight: 700 }}>
                {formatBookingCodeWithHash(selectedBooking)}
              </Text>
            </Descriptions.Item>
            <Descriptions.Item label="Khách hàng">
              <div>
                <strong>{getBookingCustomerInfo(selectedBooking).full_name}</strong>
                <div style={{ fontSize: 12, color: "#666" }}>{getBookingCustomerInfo(selectedBooking).phone}</div>
                <div style={{ fontSize: 12, color: "#666" }}>{getBookingCustomerInfo(selectedBooking).email}</div>
              </div>
            </Descriptions.Item>
            <Descriptions.Item label="Gói chính">
              {(() => {
                const mains = selectedBooking.original_service_ids?.length > 0
                  ? selectedBooking.original_service_ids
                  : selectedBooking.service_id ? [selectedBooking.service_id] : [];
                return mains.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    {mains.map((service, idx) => (
                      <div
                        key={service?._id || idx}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 12,
                          padding: "5px 0",
                          borderTop: idx === 0 ? "none" : "1px dashed #eee",
                        }}
                      >
                        <strong>{service?.name || "Gói chụp"}</strong>
                        {service?.base_price != null && (
                          <span style={{ color: "#666" }}>{Number(service.base_price).toLocaleString("vi-VN")}đ</span>
                        )}
                      </div>
                    ))}
                  </div>
                ) : "—";
              })()}
            </Descriptions.Item>
            <Descriptions.Item label="Gói đi kèm">
              {getBookingAddons(selectedBooking).length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {getBookingAddons(selectedBooking).map((service, idx) => (
                    <div
                      key={service?._id || idx}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 12,
                        padding: "5px 0",
                        borderTop: idx === 0 ? "none" : "1px dashed #eee",
                      }}
                    >
                      <span>+ {service?.name || "Gói đi kèm"}</span>
                      {service?.base_price != null && (
                        <span style={{ color: "#666" }}>{Number(service.base_price).toLocaleString("vi-VN")}đ</span>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                "Không có"
              )}
            </Descriptions.Item>
            <Descriptions.Item label="Ngày / buổi chụp">
              {dayjs(selectedBooking.start_time).format("DD/MM/YYYY")}
              {selectedBooking.shooting_session
                ? ` · ${dayjs(selectedBooking.start_time).format("HH:mm")}–${dayjs(selectedBooking.end_time).format("HH:mm")}`
                : " · Studio sẽ liên hệ để chốt buổi/giờ"}
            </Descriptions.Item>
            <Descriptions.Item label="Địa điểm">{selectedBooking.location}</Descriptions.Item>
            {selectedBooking.shooting_type === "OUTDOOR" && (
              <>
                <Descriptions.Item label="Khoảng cách một chiều">
                  {selectedBooking.travel_distance_km != null ? `${selectedBooking.travel_distance_km} km` : "Studio xác nhận"}
                </Descriptions.Item>
                <Descriptions.Item label="Phụ thu di chuyển">
                  {selectedBooking.travel_surcharge_status === "QUOTE_REQUIRED"
                    ? "Studio xác nhận riêng (chưa gồm trong tổng)"
                    : `${(selectedBooking.travel_surcharge_amount || 0).toLocaleString("vi-VN")}đ`}
                </Descriptions.Item>
              </>
            )}
            {((selectedBooking.reschedule_reason_type && selectedBooking.reschedule_reason_type !== "NONE") ||
              Number(selectedBooking.reschedule_surcharge_amount || 0) > 0) && (
              <Descriptions.Item label="Phụ thu dời lịch">
                {selectedBooking.reschedule_reason_type === "WEATHER_FORCE_MAJEURE" ? (
                  <Tag color="green" style={{ margin: 0 }}>
                    Miễn phí (0đ) — Thời tiết xấu / Bất khả kháng / Do Studio
                  </Tag>
                ) : (
                  <strong>{Number(selectedBooking.reschedule_surcharge_amount || 0).toLocaleString("vi-VN")}đ</strong>
                )}
                {selectedBooking.reschedule_reason_note && (
                  <div style={{ fontSize: 12, color: "#666", marginTop: 4 }}>
                    Lý do: {selectedBooking.reschedule_reason_note}
                  </div>
                )}
              </Descriptions.Item>
            )}
            {Array.isArray(selectedBooking.post_confirm_adjustments) &&
              selectedBooking.post_confirm_adjustments.length > 0 && (
                <Descriptions.Item label="Bảng kê phát sinh sau chốt cọc">
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {selectedBooking.post_confirm_adjustments.map((adj, idx) => {
                      const delta = Number(adj.amount_delta || 0);
                      const deltaText =
                        delta > 0
                          ? `+${delta.toLocaleString("vi-VN")}đ`
                          : delta < 0
                            ? `-${Math.abs(delta).toLocaleString("vi-VN")}đ`
                            : "";
                      return (
                        <div
                          key={`${adj.type || "adj"}-${idx}`}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 10,
                            padding: "5px 0",
                            borderTop: idx === 0 ? "none" : "1px dashed #eee",
                            fontSize: 13,
                          }}
                        >
                          <div>
                            <strong>{adj.label}: </strong>
                            <span>
                              {adj.detail ||
                                (adj.before || adj.after ? `${adj.before || "—"} → ${adj.after || "—"}` : "")}
                            </span>
                          </div>
                          {deltaText && (
                            <strong style={{ color: delta > 0 ? "#cf1322" : "#389e0d", whiteSpace: "nowrap" }}>
                              {deltaText}
                            </strong>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Descriptions.Item>
              )}
            <Descriptions.Item label="Ghi chú">{selectedBooking.note || "Không có"}</Descriptions.Item>
            <Descriptions.Item label="Tổng tiền">
              <strong style={{ fontSize: 15 }}>{selectedBooking.total_amount?.toLocaleString("vi-VN")}đ</strong>
            </Descriptions.Item>
            <Descriptions.Item label="Tiền cọc">
              <strong style={{ fontSize: 15, color: "#BFA16A" }}>
                {(selectedBooking.deposit_amount || 0).toLocaleString("vi-VN")}đ
                <span style={{ fontSize: 12, color: "#888", marginLeft: 6 }}>({selectedBooking.deposit_percent || 30}%)</span>
              </strong>
            </Descriptions.Item>
            <Descriptions.Item label="Đã thanh toán">
              <strong style={{ color: Number(selectedBooking.paid_amount) > 0 ? "#389e0d" : "#000", fontSize: 15 }}>
                {(selectedBooking.paid_amount || 0).toLocaleString("vi-VN")}đ
              </strong>
            </Descriptions.Item>
            <Descriptions.Item label="Còn lại">
              <strong style={{ color: Number(selectedBooking.remaining_amount) > 0 ? "#cf1322" : "#000", fontSize: 15 }}>
                {(selectedBooking.remaining_amount || 0).toLocaleString("vi-VN")}đ
              </strong>
            </Descriptions.Item>
            <Descriptions.Item label="Trạng thái">{renderStatus(selectedBooking.status, selectedBooking)}</Descriptions.Item>
            {selectedBooking.status === "CANCELED" && selectedBooking.cancel_reason && (
              <Descriptions.Item label="Lý do hủy">
                <span style={{ color: "#cf1322", whiteSpace: "pre-wrap" }}>{selectedBooking.cancel_reason}</span>
              </Descriptions.Item>
            )}
            {selectedBooking.contract_sent_at && (
              <Descriptions.Item label="Gửi HĐ lúc">
                {dayjs(selectedBooking.contract_sent_at).format("HH:mm DD/MM/YYYY")}
              </Descriptions.Item>
            )}
            {selectedBooking.deposit_bill_url && (
              <Descriptions.Item label="Ảnh bill cọc">
                <a href={selectedBooking.deposit_bill_url} target="_blank" rel="noreferrer">
                  <img
                    src={selectedBooking.deposit_bill_url}
                    alt="Bill thanh toán"
                    style={{ maxHeight: 120, borderRadius: 6, border: "1px solid #eee" }}
                  />
                </a>
              </Descriptions.Item>
            )}
            {selectedBooking.contract_note && (
              <Descriptions.Item label="Điều khoản HĐ">
                <div style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>{selectedBooking.contract_note}</div>
              </Descriptions.Item>
            )}
          </Descriptions>
        )}
      </Modal>

      {/* ===== MODAL HỦY ĐƠN ===== */}
      <Modal open={cancelModalOpen} onCancel={() => { if (!updatingId) { setCancelModalOpen(false); setCancelTarget(null); } }}
        footer={null} centered width={440} closable={!updatingId} maskClosable={!updatingId}>
        <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
          <ExclamationCircleFilled style={{ fontSize: 56, color: "#ff4d4f", marginBottom: 16 }} />
          <div style={{ fontSize: 18, fontWeight: 700, color: "#1a1a1a", marginBottom: 10 }}>Xác nhận hủy đơn?</div>
          <div style={{ background: "#fafafa", border: "1px solid #f0f0f0", borderRadius: 8, padding: "12px 16px", marginBottom: 20, textAlign: "left" }}>
            <div style={{ marginBottom: 4 }}><Text type="secondary">Khách hàng: </Text><Text strong>{getBookingCustomerInfo(cancelTarget).full_name}</Text></div>
            <div style={{ marginBottom: 4 }}><Text type="secondary">Dịch vụ: </Text><Text strong>{cancelTarget?.service_id?.name}</Text></div>
            <div><Text type="secondary">Mã đơn: </Text><Text code>{formatBookingCodeWithHash(cancelTarget)}</Text></div>
          </div>
          <Alert type="warning" showIcon message="Hành động này không thể hoàn tác." style={{ marginBottom: 20, textAlign: "left" }} />
          <Space>
            <Button size="large" onClick={() => { setCancelModalOpen(false); setCancelTarget(null); }} disabled={!!updatingId} style={{ minWidth: 130 }}>Không, giữ đơn</Button>
            <Button danger type="primary" size="large" icon={<CloseCircleOutlined />} loading={!!updatingId} onClick={handleConfirmCancel} style={{ minWidth: 140 }}>Xác nhận hủy</Button>
          </Space>
        </div>
      </Modal>

      {/* ===== MODAL HOÀN TẤT & TẤT TOÁN ===== */}
      <Modal
        open={completeModalOpen}
        style={{ maxWidth: "95vw" }}
        onCancel={() => { if (!updatingId) { setCompleteModalOpen(false); setCompleteTarget(null); } }}
        footer={null}
        centered
        width={480}
        closable={!updatingId}
        maskClosable={!updatingId}
      >
        <div style={{ padding: "8px 0 4px" }}>
          <div style={{ textAlign: "center", marginBottom: 14 }}>
            <CheckCircleOutlined style={{ fontSize: 44, color: "#52c41a", marginBottom: 10 }} />
            <div style={{ fontSize: 18, fontWeight: 700 }}>Xác nhận hoàn tất & tất toán?</div>
          </div>

          <div style={{ background: "#fafafa", border: "1px solid #f0f0f0", borderRadius: 8, padding: "12px 16px", marginBottom: 16 }}>
            <div style={{ marginBottom: 4 }}>
              <Text type="secondary">Khách hàng: </Text>
              <Text strong>{getBookingCustomerInfo(completeTarget).full_name}</Text>
            </div>
            <div style={{ marginBottom: 4 }}>
              <Text type="secondary">Lịch chụp: </Text>
              <Text strong style={{ color: "#BFA16A" }}>
                {completeTarget?.start_time
                  ? `${dayjs(completeTarget.start_time).format("DD/MM/YYYY")}${completeTarget.shooting_session ? ` (${dayjs(completeTarget.start_time).format("HH:mm")} - ${dayjs(completeTarget.end_time).format("HH:mm")})` : " (Chưa chốt buổi/giờ)"}`
                  : "Chưa chọn lịch"}
              </Text>
            </div>
            <div style={{ marginBottom: 4 }}>
              <Text type="secondary">Mã đơn: </Text>
              <Text code>{formatBookingCodeWithHash(completeTarget)}</Text>
            </div>
            <Divider style={{ margin: "10px 0" }} />
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
              <Text type="secondary">Tổng giá trị đơn:</Text>
              <Text strong>{Number(completeTarget?.total_amount || 0).toLocaleString("vi-VN")}đ</Text>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
              <Text type="secondary">Đã thanh toán:</Text>
              <Text strong style={{ color: "#389e0d" }}>{Number(completeTarget?.paid_amount || 0).toLocaleString("vi-VN")}đ</Text>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <Text type="secondary">Còn lại cần tất toán:</Text>
              <Text strong style={{ color: Number(completeTarget?.remaining_amount || 0) > 0 ? "#cf1322" : "#389e0d", fontSize: 15 }}>
                {Number(completeTarget?.remaining_amount || 0).toLocaleString("vi-VN")}đ
              </Text>
            </div>
            {(Number(completeTarget?.reschedule_surcharge_amount || 0) > 0 ||
              (Array.isArray(completeTarget?.post_confirm_adjustments) && completeTarget.post_confirm_adjustments.length > 0)) && (
              <div style={{ fontSize: 11.5, color: "#8b7045", marginTop: 6 }}>
                * Tổng đơn đã bao gồm phụ thu / phát sinh sau khi chốt cọc.
              </div>
            )}
          </div>

          {Number(completeTarget?.remaining_amount || 0) > 0 ? (
            <div style={{ marginBottom: 18 }}>
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Phương thức nhận phần tất toán</div>
                <Segmented
                  block
                  value={completePaymentMethod}
                  onChange={setCompletePaymentMethod}
                  options={[
                    { label: "💵 Tiền mặt", value: "CASH" },
                    { label: "🏦 Chuyển khoản", value: "TRANSFER" },
                  ]}
                />
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>Ghi chú đối soát (không bắt buộc)</div>
                <Input
                  placeholder="VD: Khách chuyển khoản đủ khi nhận ảnh gốc"
                  value={completePaymentNote}
                  onChange={(e) => setCompletePaymentNote(e.target.value)}
                />
              </div>
            </div>
          ) : (
            <Alert
              type="success"
              showIcon
              message="Đơn hàng đã thanh toán đủ 100% giá trị."
              style={{ marginBottom: 18 }}
            />
          )}

          <div style={{ textAlign: "center" }}>
            <Space>
              <Button size="large" onClick={() => { setCompleteModalOpen(false); setCompleteTarget(null); }} disabled={!!updatingId} style={{ minWidth: 120 }}>Hủy</Button>
              <Button type="primary" size="large" icon={<CheckCircleOutlined />} loading={!!updatingId} onClick={handleConfirmComplete} style={{ minWidth: 180, background: "#52c41a", borderColor: "#52c41a" }}>
                Xác nhận hoàn tất
              </Button>
            </Space>
          </div>
        </div>
      </Modal>

      {/* ===== MODAL XEM LẠI QR/LINK HĐ ===== */}
      <Modal
        title={
          <span>
            <QrcodeOutlined style={{ color: "#08979c", marginRight: 8 }} />
            Xem hợp đồng{" "}
            {contractViewTarget && <Text code style={{ fontSize: 13 }}>{formatBookingCodeWithHash(contractViewTarget)}</Text>}
          </span>
        }
        open={contractViewModalOpen}
        onCancel={() => { setContractViewModalOpen(false); setContractViewTarget(null); setContractViewData(null); }}
        footer={[
          <Button key="close" onClick={() => { setContractViewModalOpen(false); setContractViewTarget(null); setContractViewData(null); }}>Đóng</Button>,
        ]}
        centered
        width={520}
      >
        <Spin spinning={loadingContractView}>
          {contractViewData && (
            <div style={{ textAlign: "center" }}>
              {/* Thông tin đơn */}
              <div style={{ background: "#fafafa", border: "1px solid #f0f0f0", borderRadius: 8, padding: "10px 14px", marginBottom: 16, textAlign: "left", fontSize: 13 }}>
                <div><Text type="secondary">Khách hàng: </Text><Text strong>{contractViewData.customer_name}</Text></div>
                <div><Text type="secondary">Dịch vụ: </Text><Text strong>{contractViewData.service_name}</Text></div>
                <div><Text type="secondary">Trạng thái: </Text>{renderStatus(contractViewData.status)}</div>
              </div>

              {/* QR Code */}
              {contractViewData.qr_code && (
                <div style={{ margin: "0 auto 16px", display: "inline-block", padding: 12, border: "2px solid #d9f7ff", borderRadius: 12 }}>
                  <img src={contractViewData.qr_code} alt="QR Hợp đồng" style={{ width: 180, height: 180, display: "block" }} />
                  <div style={{ fontSize: 11, color: "#aaa", marginTop: 6, textAlign: "center" }}>
                    <QrcodeOutlined style={{ marginRight: 4 }} />Quét QR để xem hợp đồng
                  </div>
                </div>
              )}

              {/* Link hợp đồng */}
              <div style={{ marginBottom: 14, textAlign: "left" }}>
                <div style={{ fontSize: 12, color: "#888", marginBottom: 6 }}>Link hợp đồng trực tuyến:</div>
                <div style={{ display: "flex", gap: 8 }}>
                  <Input value={contractViewData.contract_link} readOnly style={{ borderRadius: 6, fontSize: 12 }} />
                  <Tooltip title="Copy link">
                    <Button icon={<CopyOutlined />} onClick={() => { navigator.clipboard.writeText(contractViewData.contract_link); message.success("Đã copy link!"); }} />
                  </Tooltip>
                </div>
              </div>

              {/* Nút Đi đến trang hợp đồng */}
              {(contractViewData.contract_link || contractViewData.pdf_url) && (
                <div style={{ marginBottom: 14 }}>
                  <a href={contractViewData.contract_link || contractViewData.pdf_url} target="_blank" rel="noreferrer">
                    <Button style={{ width: "100%", height: 44, fontWeight: 600, background: "#fff", borderColor: "#BFA16A", color: "#BFA16A" }}>
                      Đi đến trang hợp đồng
                    </Button>
                  </a>
                </div>
              )}
            </div>
          )}
          {!loadingContractView && !contractViewData && (
            <div style={{ textAlign: "center", color: "#888", padding: 20 }}>Đang tải...</div>
          )}
        </Spin>
      </Modal>

      {/* ===== MODAL XÁC NHẬN ĐÃ NHẬN CỌC ===== */}
      <Modal
        title={
          <span>
            <BankOutlined style={{ color: "#096dd9", marginRight: 8 }} />
            Xác nhận đã nhận cọc{" "}
            {depositTarget && <Text code style={{ fontSize: 13 }}>{formatBookingCodeWithHash(depositTarget)}</Text>}
          </span>
        }
        open={depositModalOpen}
        onCancel={() => { if (!confirmingDeposit) { setDepositModalOpen(false); setDepositTarget(null); } }}
        closable={!confirmingDeposit}
        maskClosable={!confirmingDeposit}
        footer={[
          <Button key="cancel" onClick={() => { setDepositModalOpen(false); setDepositTarget(null); }} disabled={confirmingDeposit}>
            Hủy
          </Button>,
          <Button key="submit" type="primary" loading={confirmingDeposit} onClick={handleConfirmDeposit} style={{ background: "#BFA16A", borderColor: "#BFA16A" }}>
            Xác nhận đã nhận tiền
          </Button>,
        ]}
        width={520}
      >
        {depositTarget && (
          <Form form={depositForm} layout="vertical">

            <div style={{ background: "#fafafa", border: "1px solid #f0f0f0", borderRadius: 8, padding: "12px 16px", marginBottom: 16 }}>
              <div style={{ marginBottom: 4 }}><Text type="secondary">Khách hàng: </Text><Text strong>{getBookingCustomerInfo(depositTarget).full_name}</Text></div>
              <div style={{ marginBottom: 4 }}><Text type="secondary">SĐT/Email: </Text><Text strong>{getBookingCustomerInfo(depositTarget).phone || getBookingCustomerInfo(depositTarget).email}</Text></div>
              <div style={{ marginBottom: 4 }}>
                <Text type="secondary">Tiền cọc quy định ({depositTarget.deposit_percent || 30}%): </Text>
                <Text strong style={{ color: "#BFA16A" }}>{(depositTarget.deposit_amount || 0).toLocaleString("vi-VN")}đ</Text>
              </div>
              <div><Text type="secondary">Tổng hợp đồng: </Text><Text strong>{(depositTarget.total_amount || 0).toLocaleString("vi-VN")}đ</Text></div>
            </div>

            <Row gutter={16}>
              <Col span={12}>
                <Form.Item label="Hình thức thanh toán" name="payment_method" rules={[{ required: true, message: "Chọn hình thức thanh toán" }]}>
                  <Select size="large">
                    <Select.Option value="TRANSFER">Chuyển khoản (QR / STK)</Select.Option>
                    <Select.Option value="CASH">Tiền mặt</Select.Option>
                  </Select>
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item label="Số tiền đã nhận (VND)" name="amount" rules={[{ required: true, message: "Nhập số tiền đã nhận" }]}>
                  <InputNumber
                    style={{ width: "100%" }}
                    size="large"
                    formatter={(val) => `${val}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}
                    parser={(val) => val.replace(/\$\s?|(,*)/g, "")}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item label="Upload Ảnh Bill thanh toán (nếu có)">
              <div style={{ background: "#fafafa", border: "1px dashed #d9d9d9", padding: "12px 14px", borderRadius: 8 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <input
                    type="file"
                    accept="image/*"
                    id="deposit-bill-file-input"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        handleUploadDepositBill(e.target.files[0]);
                      }
                    }}
                  />
                  <Button
                    icon={<UploadOutlined />}
                    loading={uploadingDepositBill}
                    onClick={() => document.getElementById("deposit-bill-file-input")?.click()}
                    style={{ background: "#fff", borderColor: "#d9d9d9", color: "#000" }}
                  >
                    {depositBillUrl ? "Đổi ảnh bill" : "Chọn ảnh bill từ máy"}
                  </Button>
                  {depositBillUrl && (
                    <Button
                      type="text"
                      danger
                      onClick={() => setDepositBillUrl("")}
                    >
                      Xóa ảnh
                    </Button>
                  )}
                </div>
                {depositBillUrl && (
                  <div style={{ marginTop: 10 }}>
                    <a href={depositBillUrl} target="_blank" rel="noreferrer">
                      <img
                        src={depositBillUrl}
                        alt="Bill thanh toán"
                        style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 6, border: "1px solid #d9d9d9" }}
                      />
                    </a>
                  </div>
                )}
              </div>
            </Form.Item>

            <Form.Item label="Ghi chú đối soát" name="payment_note">
              <Input.TextArea rows={2} placeholder="Ví dụ: Khách chuyển tiền cọc qua ứng dụng chuyển khoản lúc 14:30" />
            </Form.Item>
          </Form>
        )}
      </Modal>

      {/* ===== MODAL CÀI ĐẶT QR THANH TOÁN STUDIO MẶC ĐỊNH ===== */}
      <Modal
        title={
          <span>
            <QrcodeOutlined style={{ color: "#BFA16A", marginRight: 8 }} />
            Cài đặt QR Thanh toán Studio Mặc định
          </span>
        }
        open={studioQrModalOpen}
        onCancel={() => setStudioQrModalOpen(false)}
        footer={[
          <Button key="close" onClick={() => setStudioQrModalOpen(false)}>
            Đóng
          </Button>,
        ]}
        width={500}
      >
        <Spin spinning={loadingStudioQr}>
          <div style={{ textAlign: "center", padding: "12px 0" }}>
            {studioQrUrl ? (
              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize: 13, color: "#888", marginBottom: 8 }}>Ảnh QR thanh toán hiện tại:</div>
                <div style={{ display: "inline-block", border: "2px solid #BFA16A", borderRadius: 12, padding: 10, background: "#fff" }}>
                  <img
                    src={studioQrUrl}
                    alt="Studio Payment QR"
                    style={{ width: 200, height: 200, display: "block", objectFit: "contain" }}
                    onError={(e) => {
                      e.target.onerror = null;
                      message.error("Lỗi tải ảnh QR. Vui lòng tải lên file mới.");
                    }}
                  />
                </div>
              </div>
            ) : (
              <Alert type="warning" message="Chưa thiết lập ảnh QR thanh toán mặc định" style={{ marginBottom: 20 }} />
            )}

            {/* Upload file từ máy */}
            <div style={{ background: "#fafafa", padding: 14, borderRadius: 8, border: "1px solid #f0f0f0" }}>
              <input
                type="file"
                accept="image/*"
                id="studio-qr-file-input"
                style={{ display: "none" }}
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    handleUploadStudioQr(e.target.files[0]);
                  }
                }}
              />
              <Button
                type="primary"
                icon={<UploadOutlined />}
                loading={savingStudioQr}
                onClick={() => document.getElementById("studio-qr-file-input")?.click()}
                style={{ background: "#BFA16A", borderColor: "#BFA16A" }}
              >
                {studioQrUrl ? "Tải lên file ảnh QR mới" : "Chọn file ảnh QR từ máy"}
              </Button>
            </div>
          </div>
        </Spin>
      </Modal>
    </div>
  );
}

