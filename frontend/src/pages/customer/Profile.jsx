/**
 * Profile.jsx
 * Trang hồ sơ cá nhân khách hàng: xem/sửa thông tin và đổi mật khẩu.
 * Định dạng đồng bộ với trang Tài khoản Admin (Banner thông tin phía trên, 2 form nằm ngang).
 */
import React, { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  Card,
  Form,
  Input,
  Button,
  Row,
  Col,
  Avatar,
  Modal,
  message,
  Typography,
  Tag,
} from "antd";
import {
  SaveOutlined,
  LockOutlined,
  MailOutlined,
  PhoneOutlined,
  UserOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import axios from "axios";
import "../../Home.css";

const { Title } = Typography;
const API_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:5000/api" : "https://caohienstudio-api.onrender.com/api");

const Profile = () => {
  const navigate = useNavigate();
  const [formInfo] = Form.useForm();
  const [formPass] = Form.useForm();

  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [isOtpModalVisible, setIsOtpModalVisible] = useState(false);
  const [pendingData, setPendingData] = useState(null);
  const [originalData, setOriginalData] = useState({});

  const [isInfoChanged, setIsInfoChanged] = useState(false);
  const [isPassFilled, setIsPassFilled] = useState(false);

  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("user")) || {};
    } catch {
      return {};
    }
  });

  const nameRegex =
    /^[a-zA-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠàáâãèéêìíòóôõùúăđĩũơƯĂẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼỀỀỂẾưăạảấầẩẫậắằẳẵặẹẻẽềềểếỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦỨỪễệỉịọỏốồổỗộớờởỡợụủứừỮỰỲỴÝỶỸửữựỳỵỷỹ\s]+$/;
  const phoneRegex = /^0[0-9]{9,10}$/;
  const passRegex =
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()>.]).{8,16}$/;

  const fetchUserData = useCallback(async () => {
    const token = localStorage.getItem("token");
    if (!token) {
      navigate("/login", { replace: true, state: { returnTo: "/customer/profile" } });
      return;
    }

    setFetching(true);
    try {
      const res = await axios.get(`${API_URL}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      const currentUser = res.data.user || res.data;
      const userData = {
        fullName: currentUser.full_name || currentUser.fullName || currentUser.name || "",
        phone: currentUser.phone || "",
        email: currentUser.email || "",
      };

      formInfo.setFieldsValue(userData);
      setOriginalData(userData);

      setUser((prev) => {
        const normalizedUser = {
          ...prev,
          ...currentUser,
          full_name: userData.fullName,
        };
        localStorage.setItem("user", JSON.stringify(normalizedUser));
        return normalizedUser;
      });
    } catch (err) {
      if (err.response?.status === 401) {
        navigate("/login", { replace: true, state: { returnTo: "/customer/profile" } });
        return;
      }
      message.error("Không thể tải thông tin tài khoản");
    } finally {
      setFetching(false);
    }
  }, [formInfo, navigate]);

  useEffect(() => {
    fetchUserData();
  }, [fetchUserData]);

  const handleRequestOtp = (values, type) => {
    if (type === "INFO") {
      const dataToSend = {};
      if (values.fullName) dataToSend.full_name = values.fullName;
      if (values.phone) dataToSend.phone = values.phone;
      if (values.email) dataToSend.email = values.email;

      const isEmailChanged =
        values.email && values.email !== originalData.email;

      if (!isEmailChanged) {
        handleDirectInfoUpdate(dataToSend);
        return;
      }

      setPendingData({ type, ...dataToSend });
      requestOtpAndVerify(values.email);
      return;
    }

    setPendingData({ type, ...values });
    requestOtpAndVerify();
  };

  const handleDirectInfoUpdate = async (values) => {
    setLoading(true);
    try {
      const token = localStorage.getItem("token");
      const res = await axios.put(
        `${API_URL}/auth/update-profile`,
        values,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );

      const updatedUser = {
        ...user,
        ...res.data.user,
        full_name: res.data.user?.full_name || values.full_name || user.full_name,
        name: res.data.user?.full_name || values.full_name || user.name,
        phone: res.data.user?.phone || values.phone || user.phone,
        email: res.data.user?.email || values.email || user.email,
      };

      localStorage.setItem("user", JSON.stringify(updatedUser));
      setUser(updatedUser);

      setOriginalData({
        fullName: updatedUser.full_name,
        phone: updatedUser.phone,
        email: updatedUser.email,
      });
      message.success("Cập nhật thông tin thành công!");
      setIsInfoChanged(false);
    } catch (err) {
      message.error(err.response?.data?.message || "Cập nhật thất bại!");
    } finally {
      setLoading(false);
    }
  };

  const requestOtpAndVerify = (targetEmail = null) => {
    setIsOtpModalVisible(true);
    message.loading({ content: "Đang gửi mã OTP...", key: "sending_otp" });

    const token = localStorage.getItem("token");
    axios
      .post(
        `${API_URL}/auth/send-update-otp`,
        targetEmail ? { email: targetEmail } : {},
        { headers: { Authorization: `Bearer ${token}` } },
      )
      .then(() => {
        message.success({
          content: "Đã gửi mã OTP thành công!",
          key: "sending_otp",
          duration: 2,
        });
      })
      .catch(() => {
        message.error({ content: "Gửi mã OTP thất bại!", key: "sending_otp" });
        setIsOtpModalVisible(false);
      });
  };

  const handleVerifyAndSave = async (formValues) => {
    setLoading(true);
    try {
      const token = localStorage.getItem("token");
      const emailCurrent = originalData.email;
      const otpCode = typeof formValues === "object" ? formValues.otp : formValues;
      const targetEmail = pendingData.type === "INFO"
        ? (pendingData.email || emailCurrent)
        : emailCurrent;

      await axios.post(
        `${API_URL}/auth/verify-otp`,
        { email: targetEmail, otp: otpCode },
      );

      if (pendingData.type === "INFO") {
        const res = await axios.put(
          `${API_URL}/auth/update-profile`,
          { ...pendingData, otp: otpCode },
          { headers: { Authorization: `Bearer ${token}` } },
        );

        const updatedUser = {
          ...user,
          ...res.data.user,
          full_name: res.data.user?.full_name || pendingData.full_name || user.full_name,
          name: res.data.user?.full_name || pendingData.full_name || user.name,
          phone: res.data.user?.phone || pendingData.phone || user.phone,
          email: res.data.user?.email || pendingData.email || user.email,
        };

        localStorage.setItem("user", JSON.stringify(updatedUser));
        setUser(updatedUser);

        setOriginalData({
          fullName: updatedUser.full_name,
          phone: updatedUser.phone,
          email: updatedUser.email,
        });
        message.success("Cập nhật thông tin thành công!");
        setIsInfoChanged(false);
      } else {
        await axios.put(
          `${API_URL}/auth/reset-password-profile`,
          { email: emailCurrent, newPassword: pendingData.newPassword, otp: otpCode },
          { headers: { Authorization: `Bearer ${token}` } },
        );
        message.success("Đổi mật khẩu thành công!");
        formPass.resetFields();
        setIsPassFilled(false);
      }
      setIsOtpModalVisible(false);
    } catch (err) {
      message.error(err.response?.data?.message || "Mã OTP không chính xác hoặc đã hết hạn!");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ maxWidth: "1200px", margin: "70px auto 40px", padding: "0 24px" }}>
      {/* Tiêu đề trang Luxury */}
      <div style={{ textAlign: "center", marginBottom: "36px" }}>
        <span style={{ color: "#BFA16A", letterSpacing: "3px", fontSize: "11px", fontWeight: "600", textTransform: "uppercase", display: "block", marginBottom: "12px" }}>
          MY ACCOUNT
        </span>
        <h1
          className="font-serif-luxury"
          style={{
            color: "#1F1F1F",
            fontSize: "clamp(26px, 3.5vw, 38px)",
            fontWeight: 300,
            lineHeight: 1.2,
            margin: "0 0 14px 0",
            letterSpacing: "-0.5px",
          }}
        >
          Quản lý{" "}
          <span className="text-gold" style={{ fontStyle: "italic", fontWeight: 400 }}>Tài Khoản</span>
        </h1>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, margin: "0 auto 16px" }}>
          <div style={{ width: 40, height: 1, background: "#BFA16A" }} />
          <div style={{ width: 6, height: 6, background: "#BFA16A", transform: "rotate(45deg)" }} />
          <div style={{ width: 40, height: 1, background: "#BFA16A" }} />
        </div>
        <p style={{ color: "#777", fontSize: 14, lineHeight: 1.8, maxWidth: 460, margin: "0 auto", fontWeight: 300 }}>
          Cập nhật thông tin cá nhân và bảo mật tài khoản của bạn.
        </p>
      </div>

      <Row gutter={[24, 24]}>
        {/* Banner tóm tắt thông tin tài khoản (ngang, tương tự AdminProfile) */}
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
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 24, flexWrap: "wrap", flex: 1 }}>
                <Avatar
                  size={88}
                  src={user.avatar || user.portfolio?.avatar}
                  icon={<UserOutlined />}
                  style={{ backgroundColor: "#BFA16A", flexShrink: 0 }}
                />
                <div style={{ minWidth: 200 }}>
                  <Title level={4} style={{ marginBottom: 6, fontWeight: 700 }}>
                    {user.full_name || user.fullName || user.name || "Khách hàng"}
                  </Title>
                  <Tag color="gold" style={{ borderRadius: 4, fontWeight: 600, padding: "2px 10px", marginRight: 0 }}>
                    {user.role === "ADMIN" ? "QUẢN TRỊ VIÊN" : "KHÁCH HÀNG"}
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

              <Button
                icon={<ReloadOutlined />}
                onClick={fetchUserData}
                loading={fetching}
                style={{ borderRadius: 8 }}
              >
                Làm mới
              </Button>
            </div>
          </Card>
        </Col>

        {/* Form 1: Cập nhật thông tin cá nhân */}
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
            <Form
              form={formInfo}
              layout="vertical"
              onFinish={(v) => handleRequestOtp(v, "INFO")}
              onValuesChange={() => setIsInfoChanged(true)}
            >
              <Form.Item
                label="Họ và tên"
                name="fullName"
                rules={[
                  { required: true, message: "Vui lòng nhập họ và tên" },
                  { pattern: nameRegex, message: "Họ và tên không hợp lệ!" },
                ]}
              >
                <Input
                  prefix={<UserOutlined />}
                  placeholder="Nhập họ và tên"
                  size="large"
                  style={{ borderRadius: 8 }}
                />
              </Form.Item>

              <Form.Item
                label="Số điện thoại"
                name="phone"
                rules={[
                  { required: true, message: "Vui lòng nhập số điện thoại" },
                  { pattern: phoneRegex, message: "Số điện thoại không hợp lệ!" },
                ]}
              >
                <Input
                  prefix={<PhoneOutlined />}
                  placeholder="Nhập số điện thoại"
                  size="large"
                  style={{ borderRadius: 8 }}
                />
              </Form.Item>

              <Form.Item
                label="Email"
                name="email"
                rules={[
                  { required: true, message: "Vui lòng nhập email" },
                  { type: "email", message: "Email không hợp lệ!" },
                ]}
              >
                <Input
                  prefix={<MailOutlined />}
                  placeholder="Nhập email"
                  size="large"
                  style={{ borderRadius: 8 }}
                />
              </Form.Item>

              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                loading={loading}
                disabled={!isInfoChanged}
                style={{
                  background: isInfoChanged ? "#BFA16A" : "#d9d9d9",
                  borderColor: isInfoChanged ? "#BFA16A" : "#d9d9d9",
                  borderRadius: 8,
                  height: 40,
                  padding: "0 24px",
                  fontWeight: 600,
                }}
              >
                Lưu thông tin
              </Button>
            </Form>
          </Card>
        </Col>

        {/* Form 2: Đổi mật khẩu */}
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
            <Form
              form={formPass}
              layout="vertical"
              onFinish={(v) => handleRequestOtp(v, "PASSWORD")}
              onValuesChange={(changed, all) =>
                setIsPassFilled(!!all.newPassword && !!all.confirmPassword)
              }
            >
              <Form.Item
                label="Mật khẩu mới"
                name="newPassword"
                extra={
                  <span style={{ fontSize: "11px", color: "#8c8c8c" }}>
                    8-16 ký tự, có chữ hoa, thường, số, ký tự đặc biệt.
                  </span>
                }
                rules={[
                  { required: true, message: "Nhập mật khẩu mới!" },
                  { pattern: passRegex, message: "Mật khẩu chưa đủ mạnh!" },
                ]}
              >
                <Input.Password
                  prefix={<LockOutlined />}
                  placeholder="Nhập mật khẩu mới"
                  size="large"
                  style={{ borderRadius: 8 }}
                />
              </Form.Item>

              <Form.Item
                label="Xác nhận mật khẩu mới"
                name="confirmPassword"
                dependencies={["newPassword"]}
                rules={[
                  { required: true, message: "Xác nhận lại mật khẩu!" },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      return !value || getFieldValue("newPassword") === value
                        ? Promise.resolve()
                        : Promise.reject(new Error("Mật khẩu không khớp!"));
                    },
                  }),
                ]}
              >
                <Input.Password
                  prefix={<LockOutlined />}
                  placeholder="Nhập lại mật khẩu mới"
                  size="large"
                  style={{ borderRadius: 8 }}
                />
              </Form.Item>

              <Button
                type="primary"
                htmlType="submit"
                icon={<LockOutlined />}
                loading={loading}
                disabled={!isPassFilled}
                style={{
                  background: isPassFilled ? "#BFA16A" : "#d9d9d9",
                  borderColor: isPassFilled ? "#BFA16A" : "#d9d9d9",
                  borderRadius: 8,
                  height: 40,
                  padding: "0 24px",
                  fontWeight: 600,
                }}
              >
                Xác nhận đổi mật khẩu
              </Button>
            </Form>
          </Card>
        </Col>
      </Row>

      {/* Modal xác thực OTP */}
      <Modal
        title={<span style={{ fontWeight: 700 }}>Xác thực thay đổi</span>}
        open={isOtpModalVisible}
        footer={null}
        centered
        onCancel={() => setIsOtpModalVisible(false)}
        maskClosable={false}
        destroyOnClose
      >
        <div style={{ textAlign: "center", padding: "10px 0" }}>
          <p style={{ marginBottom: 20, color: "#595959" }}>
            Nhập mã OTP vừa được gửi vào email của bạn để xác nhận.<br />
            <span style={{ fontSize: "12px", color: "#8c8c8c", fontStyle: "italic" }}>
              * Vui lòng kiểm tra hộp thư Rác (Spam) nếu không nhận được email.
            </span>
          </p>
          <Form onFinish={handleVerifyAndSave}>
            <Form.Item
              name="otp"
              rules={[{ required: true, message: "Bắt buộc nhập OTP" }]}
            >
              <Input
                placeholder="****"
                maxLength={4}
                style={{
                  textAlign: "center",
                  fontSize: "24px",
                  letterSpacing: "10px",
                  borderRadius: 8,
                  height: "50px",
                }}
              />
            </Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              loading={loading}
              block
              style={{
                background: "#BFA16A",
                borderColor: "#BFA16A",
                height: "42px",
                borderRadius: 8,
                fontWeight: 600,
              }}
            >
              XÁC NHẬN
            </Button>
          </Form>
        </div>
      </Modal>
    </div>
  );
};

export default Profile;
