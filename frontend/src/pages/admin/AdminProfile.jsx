/**
 * AdminProfile.jsx
 * Trang hồ sơ Admin: xem/chỉnh thông tin cá nhân và đổi mật khẩu.
 */
import React, { useState, useEffect, useCallback } from "react";
import {
  Card,
  Form,
  Input,
  Button,
  Row,
  Col,
  Avatar,
  message,
  Typography,
  Tag,
  Alert,
} from "antd";
import {
  UserOutlined,
  LockOutlined,
  MailOutlined,
  PhoneOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import axios from "axios";

const { Title } = Typography;

const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");
const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()>.]).{8,16}$/;

// Trang admin cập nhật thông tin hồ sơ cá nhân.
const AdminProfile = () => {
  const [form] = Form.useForm();
  const [passwordForm] = Form.useForm();

  const [loading, setLoading] = useState(false);
  const [passLoading, setPassLoading] = useState(false);
  const [fetching, setFetching] = useState(false);

  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("user")) || {};
    } catch {
      return {};
    }
  });

  const getToken = () => localStorage.getItem("token");

  const fillForm = useCallback((userData) => {
    form.setFieldsValue({
      full_name: userData?.full_name || userData?.fullName || "",
      email: userData?.email || "",
      phone: userData?.phone || "",
    });
  }, [form]);

  const saveUserToLocal = useCallback((userData) => {
    setUser((prev) => {
      const normalizedUser = {
        ...prev,
        ...userData,
        full_name: userData.full_name || userData.fullName || prev.full_name,
      };
      localStorage.setItem("user", JSON.stringify(normalizedUser));
      fillForm(normalizedUser);
      return normalizedUser;
    });
  }, [fillForm]);

  const fetchCurrentUser = useCallback(async () => {
    setFetching(true);

    try {
      const res = await axios.get(`${API_URL}/auth/me`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });

      const currentUser = res.data?.user || res.data?.data || res.data;

      if (currentUser) {
        saveUserToLocal(currentUser);
      }
    } catch {
      // Không báo đỏ nếu chỉ lỗi fetch profile, vì localStorage vẫn có user để hiển thị
    } finally {
      setFetching(false);
    }
  }, [saveUserToLocal]);

  useEffect(() => {
    fillForm(user);
    fetchCurrentUser();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isSuperAdmin = Boolean(user?.isSuperAdmin || user?.id === "super-admin");

  const handleUpdateProfile = async (values) => {
    setLoading(true);

    try {
      const payload = {
        full_name: values.full_name,
        phone: values.phone,
      };

      const res = await axios.put(
        `${API_URL}/auth/update-profile`,
        payload,
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );

      const updatedUser = res.data?.user || res.data?.data || res.data;
      if (updatedUser) {
        saveUserToLocal(updatedUser);
      }

      message.success(res.data?.message || "Cập nhật thông tin tài khoản thành công");
    } catch (error) {
      message.error(
        error.response?.data?.message || "Lỗi cập nhật thông tin tài khoản",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleChangePassword = async (values) => {
    setPassLoading(true);

    try {
      const res = await axios.put(
        `${API_URL}/auth/change-password`,
        {
          oldPassword: values.oldPassword,
          newPassword: values.newPassword,
        },
        { headers: { Authorization: `Bearer ${getToken()}` } },
      );

      message.success(res.data?.message || "Đổi mật khẩu thành công");
      passwordForm.resetFields();
    } catch (error) {
      message.error(
        error.response?.data?.message ||
        "Đổi mật khẩu thất bại. Vui lòng kiểm tra mật khẩu cũ.",
      );
    } finally {
      setPassLoading(false);
    }
  };

  return (
    <div>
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
          <Title level={3} style={{ marginBottom: 0 }}>
            Tài khoản quản trị
          </Title>
        </div>

        <Button
          icon={<ReloadOutlined />}
          onClick={fetchCurrentUser}
          loading={fetching}
        >
        </Button>
      </div>

      {isSuperAdmin && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 20, borderRadius: 10 }}
          message="Tài khoản Super Admin (cấu hình từ biến môi trường)"
          description="Thông tin đăng nhập của tài khoản Super Admin được quản lý trực tiếp trong cấu hình hệ thống (.env / Render Environment)."
        />
      )}

      <Row gutter={[24, 24]}>
        <Col xs={24}>
          <Card
            bordered={false}
            style={{
              borderRadius: 12,
              border: "1px solid #efebe4",
              boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
              background: "#ffffff",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 24, flexWrap: "wrap" }}>
              <Avatar
                size={96}
                src={user.avatar || user.portfolio?.avatar}
                icon={<UserOutlined />}
                style={{ backgroundColor: "#BFA16A", flexShrink: 0 }}
              />
              <div style={{ flex: 1, minWidth: 220 }}>
                <Title level={4} style={{ marginBottom: 6, fontWeight: 700 }}>
                  {user.full_name || user.fullName || "Admin"}
                </Title>
                <Tag color="gold" style={{ borderRadius: 4, fontWeight: 600, padding: "2px 10px", marginRight: 0 }}>
                  {user.role === "ADMIN" ? "QUẢN TRỊ VIÊN" : user.role || "ADMIN"}
                </Tag>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, color: "#595959" }}>
                <span>
                  <MailOutlined style={{ marginRight: 8, color: "#BFA16A" }} />
                  {user.email || "Chưa có email"}
                </span>
                <span>
                  <PhoneOutlined style={{ marginRight: 8, color: "#BFA16A" }} />
                  {user.phone || "Chưa cập nhật số điện thoại"}
                </span>
              </div>
            </div>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card
            title={<span style={{ fontWeight: 700 }}>Cập nhật thông tin</span>}
            bordered={false}
            style={{
              height: "100%",
              borderRadius: 12,
              border: "1px solid #efebe4",
              boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
            }}
          >
            <Form form={form} layout="vertical" onFinish={handleUpdateProfile}>
              <Form.Item
                label="Họ và tên"
                name="full_name"
                rules={[{ required: true, message: "Vui lòng nhập họ tên" }]}
              >
                <Input prefix={<UserOutlined />} placeholder="Nhập họ và tên" size="large" style={{ borderRadius: 8 }} />
              </Form.Item>

              <Form.Item label="Số điện thoại" name="phone">
                <Input prefix={<PhoneOutlined />} placeholder="Nhập số điện thoại" size="large" style={{ borderRadius: 8 }} />
              </Form.Item>

              <Form.Item label="Email" name="email">
                <Input prefix={<MailOutlined />} disabled size="large" style={{ borderRadius: 8 }} />
              </Form.Item>

              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                loading={loading}
                disabled={isSuperAdmin}
                style={{ background: "#BFA16A", borderColor: "#BFA16A", borderRadius: 8, height: 40, padding: "0 24px" }}
              >
                Lưu thay đổi
              </Button>
            </Form>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card
            title={<span style={{ fontWeight: 700 }}>Đổi mật khẩu</span>}
            bordered={false}
            style={{
              height: "100%",
              borderRadius: 12,
              border: "1px solid #efebe4",
              boxShadow: "0 2px 10px rgba(0,0,0,0.03)",
            }}
          >
            <Form form={passwordForm} layout="vertical" onFinish={handleChangePassword}>
              <Form.Item
                label="Mật khẩu hiện tại"
                name="oldPassword"
                rules={[{ required: true, message: "Vui lòng nhập mật khẩu hiện tại" }]}
              >
                <Input.Password prefix={<LockOutlined />} placeholder="Nhập mật khẩu hiện tại" size="large" style={{ borderRadius: 8 }} />
              </Form.Item>

              <Form.Item
                label="Mật khẩu mới"
                name="newPassword"
                extra={
                  <span style={{ fontSize: 11, color: "#8c8c8c" }}>
                    8-16 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt.
                  </span>
                }
                rules={[
                  { required: true, message: "Vui lòng nhập mật khẩu mới" },
                  {
                    pattern: PASSWORD_REGEX,
                    message: "Mật khẩu mới chưa đủ mạnh (8-16 ký tự, có chữ hoa, thường, số và ký tự đặc biệt)",
                  },
                ]}
              >
                <Input.Password prefix={<LockOutlined />} placeholder="Nhập mật khẩu mới" size="large" style={{ borderRadius: 8 }} />
              </Form.Item>

              <Form.Item
                label="Xác nhận mật khẩu mới"
                name="confirmPassword"
                dependencies={["newPassword"]}
                rules={[
                  { required: true, message: "Vui lòng xác nhận mật khẩu mới" },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      if (!value || getFieldValue("newPassword") === value) {
                        return Promise.resolve();
                      }
                      return Promise.reject(new Error("Mật khẩu xác nhận không khớp"));
                    },
                  }),
                ]}
              >
                <Input.Password prefix={<LockOutlined />} placeholder="Nhập lại mật khẩu mới" size="large" style={{ borderRadius: 8 }} />
              </Form.Item>

              <Button
                type="primary"
                htmlType="submit"
                icon={<LockOutlined />}
                loading={passLoading}
                disabled={isSuperAdmin}
                style={{ background: "#BFA16A", borderColor: "#BFA16A", borderRadius: 8, height: 40, padding: "0 24px" }}
              >
                Cập nhật mật khẩu
              </Button>
            </Form>
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default AdminProfile;

