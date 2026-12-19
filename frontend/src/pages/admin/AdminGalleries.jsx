/**
 * AdminGalleries.jsx
 * Quản lý album ảnh: tạo/sửa/xóa album liên kết Google Drive.
 */
import React, { useEffect, useState } from "react";
import {
  Table,
  Tag,
  Button,
  Space,
  message,
  Modal,
  Image,
  Typography,
  Select,
  Input,
  Row,
  Col,
  Card,
  Tooltip,
  Alert,
} from "antd";
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  CloudSyncOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
  SearchOutlined,
  PictureOutlined,
  MenuOutlined,
  InfoCircleOutlined,
  ShareAltOutlined,
  FacebookOutlined,
  CopyOutlined,
} from "@ant-design/icons";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import {
  FALLBACK_GALLERY_IMAGE,
  getGalleryImageUrl,
  getImageErrorHandler,
  buildGalleryShareUrl,
} from "../../utils/imageUtils";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

const { Title, Text } = Typography;

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");


const statusOptions = [
  { value: "ALL", label: "Tất cả trạng thái" },
  { value: "ACTIVE", label: "Đang hiển thị" },
  { value: "HIDDEN", label: "Đã ẩn" },
];

const DragIndexContext = React.createContext({
  setActivatorNodeRef: null,
  listeners: null,
});

// Nút kéo thả dòng trong bảng sắp xếp thứ tự.
const DragHandle = () => {
  const { setActivatorNodeRef, listeners } = React.useContext(DragIndexContext);
  return (
    <Button
      type="text"
      size="small"
      icon={<MenuOutlined />}
      style={{ cursor: "grab", color: "#999" }}
      ref={setActivatorNodeRef}
      {...listeners}
    />
  );
};

// Bọc một dòng bảng để hỗ trợ kéo thả bằng dnd-kit.
const SortableRow = ({ children, ...props }) => {
  const id = props["data-row-key"];
  const sortable = useSortable({
    id: id || "empty-row",
  });

  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = sortable;

  const contextValue = React.useMemo(
    () => ({ setActivatorNodeRef, listeners }),
    [setActivatorNodeRef, listeners]
  );

  if (!id) {
    return <tr {...props}>{children}</tr>;
  }

  const style = {
    ...props.style,
    transform: CSS.Transform.toString(transform && { ...transform, scaleY: 1 })?.replace(
      /translate3d\(([^,]+),/,
      "translate3d(0,"
    ),
    transition,
    ...(isDragging ? { position: "relative", zIndex: 9999, background: "#fafafa" } : {}),
  };

  return (
    <DragIndexContext.Provider value={contextValue}>
      <tr {...props} ref={setNodeRef} style={style} {...attributes}>
        {children}
      </tr>
    </DragIndexContext.Provider>
  );
};

// Trang admin quản lý album public liên kết Google Drive.
const AdminGalleries = () => {
  const navigate = useNavigate();

  const [galleries, setGalleries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [searchText, setSearchText] = useState("");
  const [categoryFilter, setCategoryFilter] = useState([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [categories, setCategories] = useState([]);
  const [shareTarget, setShareTarget] = useState(null);

  useEffect(() => {
    fetchCategories();
    fetchGalleries();
  }, []);

  const fetchCategories = async () => {
    try {
      const res = await axios.get(`${API_URL}/categories?type=GALLERY`);
      setCategories(res.data.categories || []);
    } catch (error) {
      console.error("Lỗi tải danh mục:", error);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const onDragEnd = async ({ active, over }) => {
    if (active.id !== over?.id) {
      const activeIndex = galleries.findIndex((i) => i._id === active.id);
      const overIndex = galleries.findIndex((i) => i._id === over?.id);
      const newGalleries = arrayMove(galleries, activeIndex, overIndex);

      const reorderedItems = newGalleries.map((item, index) => ({
        _id: item._id,
        order: index,
      }));

      setGalleries(newGalleries);

      try {
        await axios.put(
          `${API_URL}/galleries/admin/reorder`,
          { items: reorderedItems },
          { headers: { Authorization: `Bearer ${getToken()}` } }
        );
        message.success("Cập nhật thứ tự thành công");
      } catch (err) {
        message.error("Lỗi cập nhật thứ tự, đang tải lại...");
        fetchGalleries();
      }
    }
  };

  const getToken = () => localStorage.getItem("token");

  const fetchGalleries = async () => {
    setLoading(true);

    try {
      // Dùng admin endpoint để lấy cả album đang ẩn
      const res = await axios.get(`${API_URL}/galleries/admin/all`, {
        headers: {
          Authorization: `Bearer ${getToken()}`,
        },
      });
      setGalleries(res.data || []);
    } catch (err) {
      message.error(
        err.response?.data?.message || "Không thể tải danh sách album",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleToggleActive = async (record) => {
    setActionLoadingId(record._id);

    try {
      await axios.patch(
        `${API_URL}/galleries/admin/${record._id}/toggle-active`,
        {},
        {
          headers: {
            Authorization: `Bearer ${getToken()}`,
          },
        },
      );

      message.success("Cập nhật trạng thái album thành công");
      fetchGalleries();
    } catch (err) {
      message.error(
        err.response?.data?.message || "Không thể cập nhật trạng thái album",
      );
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleRefreshImages = async (record) => {
    setActionLoadingId(record._id);

    try {
      const res = await axios.post(
        `${API_URL}/galleries/admin/${record._id}/refresh-images`,
        {},
        {
          headers: {
            Authorization: `Bearer ${getToken()}`,
          },
        },
      );

      message.success(res.data?.message || "Đã làm mới ảnh từ Google Drive");
      fetchGalleries();
    } catch (err) {
      message.error(
        err.response?.data?.message || "Không thể làm mới ảnh từ Drive",
      );
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleDelete = (record) => {
    Modal.confirm({
      title: "Xóa album khỏi hệ thống?",
      content:
        "Thao tác này chỉ xóa thông tin album trong MongoDB, không xóa folder và ảnh trên Google Drive.",
      okText: "Xóa",
      okButtonProps: { danger: true },
      cancelText: "Hủy",
      onOk: async () => {
        setActionLoadingId(record._id);

        try {
          await axios.delete(`${API_URL}/galleries/admin/${record._id}`, {
            headers: {
              Authorization: `Bearer ${getToken()}`,
            },
          });

          message.success("Xóa album thành công");
          fetchGalleries();
        } catch (err) {
          message.error(err.response?.data?.message || "Không thể xóa album");
        } finally {
          setActionLoadingId(null);
        }
      },
    });
  };

  const handleCopyShareLink = async (gallery) => {
    const shareUrl = buildGalleryShareUrl(gallery);
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      message.success("Đã sao chép link chia sẻ album kèm ảnh nổi bật!");
    } catch {
      message.warning("Trình duyệt không hỗ trợ sao chép tự động, vui lòng copy trực tiếp ô bên dưới.");
    }
  };

  const handleShareToFacebook = (gallery) => {
    const shareUrl = buildGalleryShareUrl(gallery);
    if (!shareUrl) return;
    const fbSharer = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;
    window.open(fbSharer, "_blank", "noopener,noreferrer,width=680,height=640");
  };

  const totalCount = Array.isArray(galleries) ? galleries.length : 0;
  const activeCount = Array.isArray(galleries)
    ? galleries.filter((g) => g?.is_active).length
    : 0;
  const hiddenCount = totalCount - activeCount;

  const filteredGalleries = (Array.isArray(galleries) ? galleries : []).filter(
    (gallery) => {
      if (!gallery) return false;
      const matchSearch =
        !searchText ||
        (gallery?.title &&
          gallery.title.toLowerCase().includes(searchText.toLowerCase())) ||
        (gallery?.location &&
          gallery.location.toLowerCase().includes(searchText.toLowerCase()));
      const catSlug =
        typeof gallery?.category === "object"
          ? gallery.category?.slug
          : gallery?.category;
      const matchCategory =
        categoryFilter.length === 0 || categoryFilter.includes(catSlug);
      const matchStatus =
        statusFilter === "ALL" ||
        (statusFilter === "ACTIVE" && gallery?.is_active) ||
        (statusFilter === "HIDDEN" && !gallery?.is_active);
      return matchSearch && matchCategory && matchStatus;
    },
  );

  const isFiltering = searchText !== "" || categoryFilter.length > 0 || statusFilter !== "ALL";

  const columns = [
    {
      title: (
        <Tooltip title="Nhấn giữ và kéo thả icon ở mỗi dòng để thay đổi thứ tự hiển thị">
          <InfoCircleOutlined style={{ color: "#BFA16A", cursor: "pointer" }} />
        </Tooltip>
      ),
      key: "sort",
      width: 50,
      align: "center",
      render: () => isFiltering ? (
        <Tooltip title="Vui lòng xóa bộ lọc để sắp xếp">
          <Button type="text" size="small" icon={<MenuOutlined />} disabled style={{ color: "#d9d9d9" }} />
        </Tooltip>
      ) : (
        <DragHandle />
      ),
    },
    {
      title: "ẢNH BÌA",
      dataIndex: "coverImage",
      key: "coverImage",
      width: 110,
      render: (_, record) => {
        const coverUrl = getGalleryImageUrl(
          record,
          "thumb",
          FALLBACK_GALLERY_IMAGE,
        );

        return (
          <Image
            src={coverUrl}
            width={78}
            height={58}
            style={{ objectFit: "cover", borderRadius: 6, boxShadow: "0 2px 6px rgba(0,0,0,0.1)" }}
            preview={false}
            loading="lazy"
            decoding="async"
            onError={getImageErrorHandler(FALLBACK_GALLERY_IMAGE)}
          />
        );
      },
    },
    {
      title: "ALBUM",
      dataIndex: "title",
      key: "title",
      render: (_, record) => (
        <div>
          <div style={{ fontWeight: 700, color: "#262626", fontSize: "14px" }}>{record?.title || "Chưa có tiêu đề"}</div>
          <div
            style={{
              fontSize: 12,
              color: "#8c8c8c",
              marginTop: 4,
            }}
          >
            {record.location || "Chưa cập nhật địa điểm"}
          </div>
        </div>
      ),
    },
    {
      title: "DANH MỤC",
      dataIndex: "category",
      key: "category",
      width: 140,
      render: (category) => {
        const catSlug = typeof category === 'object' ? category?.slug : category;
        const cat = categories.find((c) => c.slug === catSlug);
        const displayName = cat ? cat.name : (typeof category === 'object' ? category?.name : category);
        return (
          <Tag style={{ color: "#8C6B2D", background: "#FAF6EF", borderColor: "#E8DFD1", fontWeight: 600, borderRadius: 4 }}>
            {typeof displayName === 'string' ? displayName : "KHÁC"}
          </Tag>
        );
      },
    },
    {
      title: "GÓI DỊCH VỤ",
      dataIndex: "service_ids",
      key: "service_ids",
      width: 200,
      render: (services) =>
        (services && services.length > 0) ? services.map(s => s.name).join(", ") : <span style={{ color: "#999" }}>Chưa gắn</span>,
    },

    {
      title: "TRẠNG THÁI",
      dataIndex: "is_active",
      key: "is_active",
      width: 150,
      render: (isActive) =>
        isActive ? (
          <Tag color="green" style={{ fontWeight: 600, borderRadius: 4 }}>
            ĐANG HIỂN THỊ
          </Tag>
        ) : (
          <Tag color="default" style={{ fontWeight: 600, borderRadius: 4 }}>
            ĐÃ ẨN
          </Tag>
        ),
    },
    {
      title: "THAO TÁC",
      key: "action",
      align: "right",
      width: 340,
      render: (_, record) => (
        <Space>
          <Tooltip title="Chia sẻ album lên Facebook / Zalo kèm ảnh nổi bật">
            <Button
              icon={<ShareAltOutlined />}
              onClick={() => setShareTarget(record)}
              style={{ color: "#1877F2", borderColor: "#1877F2" }}
            >
              Chia sẻ
            </Button>
          </Tooltip>

          <Button
            icon={<EyeOutlined />}
            onClick={() => window.open(`/galleries/${record._id}`, "_blank")}
          >
            Xem
          </Button>

          <Button
            type="primary"
            ghost
            icon={<EditOutlined />}
            onClick={() => navigate(`/admin/galleries/edit/${record._id}`)}
            style={{ color: "#BFA16A", borderColor: "#BFA16A" }}
          >
            Sửa
          </Button>

          <Tooltip title="Làm mới ảnh từ Google Drive">
            <Button
              icon={<CloudSyncOutlined />}
              loading={actionLoadingId === record._id}
              onClick={() => handleRefreshImages(record)}
              style={{ color: "#1890ff", borderColor: "#1890ff" }}
            />
          </Tooltip>

          <Button
            danger={record.is_active}
            icon={record.is_active ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            loading={actionLoadingId === record._id}
            onClick={() => handleToggleActive(record)}
          >
            {record.is_active ? "Ẩn" : "Hiện"}
          </Button>

          <Button
            danger
            icon={<DeleteOutlined />}
            loading={actionLoadingId === record._id}
            onClick={() => handleDelete(record)}
          />
        </Space>
      ),
    },
  ];

  return (
    <div>
      {/* Title block */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 24,
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <Title level={3} style={{ marginBottom: 0, fontWeight: 700 }}>
            Quản lý thư viện ảnh
          </Title>
        </div>

        <Space>
          <Button icon={<ReloadOutlined />} onClick={fetchGalleries} />
        </Space>
      </div>

      {/* Stats Cards */}
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24} sm={8}>
          <Card
            bordered={false}
            style={{
              background: "linear-gradient(135deg, #BFA16A 0%, #9A8A78 100%)",
              color: "#fff",
              borderRadius: 12,
              boxShadow: "0 4px 14px rgba(191,161,106,0.25)",
            }}
            bodyStyle={{ padding: "20px 24px" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ opacity: 0.9, fontSize: 13, textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 600 }}>
                  Tổng số album
                </div>
                <div style={{ fontSize: 30, fontWeight: 700, marginTop: 4 }}>{totalCount}</div>
              </div>
              <PictureOutlined style={{ fontSize: 38, opacity: 0.85 }} />
            </div>
          </Card>
        </Col>

        <Col xs={24} sm={8}>
          <Card
            bordered={false}
            style={{
              background: "linear-gradient(135deg, #52c41a 0%, #389e0d 100%)",
              color: "#fff",
              borderRadius: 12,
              boxShadow: "0 4px 14px rgba(82,196,26,0.2)",
            }}
            bodyStyle={{ padding: "20px 24px" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ opacity: 0.9, fontSize: 13, textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 600 }}>
                  Album đang hiển thị
                </div>
                <div style={{ fontSize: 30, fontWeight: 700, marginTop: 4 }}>{activeCount}</div>
              </div>
              <EyeOutlined style={{ fontSize: 38, opacity: 0.85 }} />
            </div>
          </Card>
        </Col>

        <Col xs={24} sm={8}>
          <Card
            bordered={false}
            style={{
              background: "linear-gradient(135deg, #bfbfbf 0%, #8c8c8c 100%)",
              color: "#fff",
              borderRadius: 12,
              boxShadow: "0 4px 14px rgba(140,140,140,0.2)",
            }}
            bodyStyle={{ padding: "20px 24px" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ opacity: 0.9, fontSize: 13, textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 600 }}>
                  Album đang ẩn
                </div>
                <div style={{ fontSize: 30, fontWeight: 700, marginTop: 4 }}>{hiddenCount}</div>
              </div>
              <EyeInvisibleOutlined style={{ fontSize: 38, opacity: 0.85 }} />
            </div>
          </Card>
        </Col>
      </Row>

      {/* Filter panel */}
      <Card
        bordered={false}
        style={{ marginBottom: 20, boxShadow: "0 2px 10px rgba(0,0,0,0.03)", borderRadius: 12, border: "1px solid #efebe4" }}
        bodyStyle={{ padding: "18px 24px" }}
      >
        <Row gutter={[16, 16]} align="middle">
          <Col xs={24} md={10}>
            <span style={{ fontWeight: 600, display: "block", marginBottom: 6, color: "#595959" }}>Tìm kiếm album</span>
            <Input
              placeholder="Nhập tên album hoặc địa điểm..."
              prefix={<SearchOutlined style={{ color: "#bfbfbf" }} />}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              allowClear
              size="large"
              style={{ borderRadius: 8 }}
            />
          </Col>
          <Col xs={24} sm={12} md={7}>
            <span style={{ fontWeight: 600, display: "block", marginBottom: 6, color: "#595959" }}>Lọc theo danh mục</span>
            <Select
              mode="multiple"
              placeholder="Tất cả danh mục"
              style={{ width: "100%" }}
              value={categoryFilter}
              onChange={setCategoryFilter}
              options={categories.map((c) => ({
                value: c?.slug,
                label: c?.name,
              }))}
              maxTagCount="responsive"
              allowClear
              size="large"
              dropdownStyle={{ borderRadius: 8 }}
            />
          </Col>
          <Col xs={24} sm={12} md={7}>
            <span style={{ fontWeight: 600, display: "block", marginBottom: 6, color: "#595959" }}>Lọc theo trạng thái</span>
            <Select
              placeholder="Tất cả trạng thái"
              style={{ width: "100%" }}
              value={statusFilter}
              onChange={setStatusFilter}
              options={statusOptions}
              size="large"
              dropdownStyle={{ borderRadius: 8 }}
            />
          </Col>
        </Row>
      </Card>

      {/* Main Table */}
      <Card
        bordered={false}
        style={{ boxShadow: "0 2px 10px rgba(0,0,0,0.03)", borderRadius: 12, border: "1px solid #efebe4", overflow: "hidden" }}
        bodyStyle={{ padding: "0px" }}
      >
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext
            items={filteredGalleries.map((i) => i._id)}
            strategy={verticalListSortingStrategy}
          >
            <Table
              components={{
                body: {
                  row: SortableRow,
                },
              }}
              columns={columns}
              dataSource={filteredGalleries}
              rowKey="_id"
              loading={loading}
              bordered={false}
              scroll={{ x: 1200 }}
              pagination={false}
              style={{ borderRadius: 12, overflow: "hidden" }}
            />
          </SortableContext>
        </DndContext>
      </Card>

      {/* Modal Chia sẻ Album lên Facebook / Zalo kèm ảnh nổi bật */}
      <Modal
        open={Boolean(shareTarget)}
        onCancel={() => setShareTarget(null)}
        title={
          <Space>
            <ShareAltOutlined style={{ color: "#BFA16A" }} />
            <span>Chia sẻ Album lên Facebook / Zalo</span>
          </Space>
        }
        footer={[
          <Button key="close" onClick={() => setShareTarget(null)}>
            Đóng
          </Button>,
          <Button
            key="copy"
            icon={<CopyOutlined />}
            onClick={() => handleCopyShareLink(shareTarget)}
            style={{ borderColor: "#BFA16A", color: "#8B7045", fontWeight: 600 }}
          >
            Sao chép link
          </Button>,
          <Button
            key="fb"
            type="primary"
            icon={<FacebookOutlined />}
            onClick={() => handleShareToFacebook(shareTarget)}
            disabled={!shareTarget?.is_active}
            style={{ backgroundColor: "#1877F2", borderColor: "#1877F2", fontWeight: 600 }}
          >
            Chia sẻ lên Facebook
          </Button>,
        ]}
        centered
        width={560}
      >
        {shareTarget && (() => {
          const shareUrl = buildGalleryShareUrl(shareTarget);
          const coverUrl = getGalleryImageUrl(shareTarget, "cover", FALLBACK_GALLERY_IMAGE);
          const catSlug = typeof shareTarget.category === "object" ? shareTarget.category?.slug : shareTarget.category;
          const catObj = categories.find((c) => c.slug === catSlug);
          const catLabel = catObj?.name || catSlug || "Album ảnh";
          const previewDesc =
            shareTarget.description?.trim() ||
            `Album ${catLabel}${shareTarget.location ? ` tại ${shareTarget.location}` : ""} – Thực hiện bởi Cao Hiển Studio.`;

          return (
            <div style={{ paddingTop: 6 }}>
              {!shareTarget.is_active && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 14 }}
                  message="Album này đang ở trạng thái ĐÃ ẨN"
                  description="Hãy bấm nút Hiện trên bảng danh sách trước khi chia sẻ để Facebook/Zalo và khách hàng xem được ảnh nổi bật của album."
                />
              )}

              {/* Thẻ mô phỏng hiển thị khi dán lên Facebook */}
              <div
                style={{
                  border: "1px solid #E8DED2",
                  borderRadius: 10,
                  overflow: "hidden",
                  background: "#FAF7F2",
                  marginBottom: 16,
                }}
              >
                <div style={{ width: "100%", height: 240, overflow: "hidden", background: "#1a1a1a" }}>
                  <img
                    src={coverUrl}
                    alt={shareTarget.title}
                    onError={getImageErrorHandler(FALLBACK_GALLERY_IMAGE)}
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                </div>
                <div style={{ padding: "12px 16px", background: "#fff", borderTop: "1px solid #E8DED2" }}>
                  <div style={{ fontSize: 11, color: "#8c8c8c", letterSpacing: "0.5px", textTransform: "uppercase" }}>
                    CAOHIENSTUDIO.VN
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "#1F1F1F", marginTop: 2 }}>
                    {shareTarget.title} | Cao Hiển Studio
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "#595959",
                      marginTop: 4,
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {previewDesc}
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: 12 }}>
                <Text strong style={{ fontSize: 12.5, display: "block", marginBottom: 6 }}>
                  Link chia sẻ hiển thị ảnh nổi bật của album:
                </Text>
                <Space.Compact style={{ width: "100%" }}>
                  <Input value={shareUrl} readOnly />
                  <Tooltip title="Sao chép link chia sẻ">
                    <Button icon={<CopyOutlined />} onClick={() => handleCopyShareLink(shareTarget)} />
                  </Tooltip>
                </Space.Compact>
              </div>

              <div style={{ fontSize: 12, color: "#666", lineHeight: 1.6 }}>
                💡 Dùng link chia sẻ ở trên (hoặc nút <strong>Chia sẻ lên Facebook</strong>) để bài viết luôn hiển thị đúng{" "}
                <strong>ảnh nổi bật &amp; tiêu đề album</strong> thay vì logo mặc định của website. Khi người xem bấm vào bài viết sẽ mở thẳng trang album.{" "}
                <a
                  href={`https://developers.facebook.com/tools/debug/?q=${encodeURIComponent(shareUrl)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "#BFA16A", fontWeight: 600 }}
                >
                  Kiểm tra trên Facebook Debugger →
                </a>
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
};

export default AdminGalleries;

