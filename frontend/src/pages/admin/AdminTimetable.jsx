/**
 * AdminTimetable.jsx
 * Trang Thời khóa biểu: xem lịch chụp theo tuần, tư vấn giờ rảnh/bận và chỉnh giờ từng đơn.
 */
import React from "react";
import { Typography } from "antd";
import { useSearchParams } from "react-router-dom";
import StudioTimetable from "../../components/admin/StudioTimetable";

const { Title, Text } = Typography;

const AdminTimetable = () => {
  const [searchParams] = useSearchParams();
  const dateParam = searchParams.get("date");

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <Title level={3} style={{ margin: 0 }}>
          Thời khóa biểu
        </Title>
        <Text type="secondary">
          Quản lý lịch chụp theo tuần, xem ca trống để tư vấn khách và chỉnh giờ kết thúc dự kiến của từng đơn.
        </Text>
      </div>

      <StudioTimetable variant="page" initialDate={dateParam} />
    </div>
  );
};

export default AdminTimetable;
