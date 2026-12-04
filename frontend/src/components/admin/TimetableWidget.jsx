/**
 * TimetableWidget.jsx
 * Widget Thời khóa biểu toàn màn hình dành cho Admin khi tạo / sửa đơn hàng.
 * - Chỉ có một kích thước: phủ toàn màn hình khi mở.
 * - Nút "-" để ẩn widget về nút tròn nổi; widget cũng tự ẩn khi rời trang
 *   (trạng thái không được lưu giữa các trang).
 * - Chọn ca trống sẽ điền vào form đơn rồi tự ẩn widget để Admin tiếp tục chỉnh sửa.
 */
import React, { useState, useEffect } from "react";
import { Button, Tooltip } from "antd";
import { CalendarOutlined, MinusOutlined } from "@ant-design/icons";
import StudioTimetable from "./StudioTimetable";

/** Hook quản lý trạng thái bật/ẩn widget (mặc định ẩn mỗi khi vào trang). */
export function useTimetableWidgetState() {
  return useState(false);
}

export default function TimetableWidget({
  open,
  onOpenChange,
  initialDate = null,
  highlightBookingId = null,
  onSelectSlot = null,
  onScheduleUpdated = null,
}) {
  const [hasBeenOpened, setHasBeenOpened] = useState(Boolean(open));

  useEffect(() => {
    if (open) {
      setHasBeenOpened(true);
    }
  }, [open]);

  // Cho phép bấm phím Escape để ẩn nhanh widget
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange]);

  return (
    <>
      {/* Nút tròn nổi mở widget (có hiệu ứng thu nhỏ / mờ dần khi mở widget) */}
      <Tooltip title="Mở Thời khóa biểu" placement="left">
        <button
          type="button"
          onClick={() => onOpenChange(true)}
          style={{
            position: "fixed",
            right: 24,
            bottom: 24,
            zIndex: 950,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "11px 18px",
            borderRadius: 999,
            border: "1px solid #a98c55",
            background: "linear-gradient(135deg, #cdb07a 0%, #BFA16A 100%)",
            color: "#fff",
            fontWeight: 600,
            fontSize: 13.5,
            cursor: open ? "default" : "pointer",
            boxShadow: "0 8px 22px rgba(191, 161, 106, 0.45)",
            opacity: open ? 0 : 1,
            transform: open ? "scale(0.8) translateY(12px)" : "scale(1) translateY(0)",
            pointerEvents: open ? "none" : "auto",
            transition: "opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1), transform 0.28s cubic-bezier(0.16, 1, 0.3, 1)",
          }}
        >
          <CalendarOutlined style={{ fontSize: 16 }} />
          Thời khóa biểu
        </button>
      </Tooltip>

      {/* Widget toàn màn hình với hiệu ứng bung ra / thu về từ góc dưới phải */}
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 960,
          display: "flex",
          flexDirection: "column",
          background: "#FAF7F2",
          overflow: "hidden",
          transformOrigin: "bottom right",
          opacity: open ? 1 : 0,
          visibility: open ? "visible" : "hidden",
          pointerEvents: open ? "auto" : "none",
          transform: open ? "scale(1) translate(0, 0)" : "scale(0.88) translate(30px, 30px)",
          transition:
            "opacity 0.3s cubic-bezier(0.16, 1, 0.3, 1), transform 0.32s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.32s cubic-bezier(0.16, 1, 0.3, 1)",
          boxShadow: open ? "0 20px 60px rgba(0,0,0,0.35)" : "none",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 20px",
            background: "linear-gradient(135deg, #2b251d 0%, #1f1f1f 100%)",
            color: "#fff",
            flexShrink: 0,
            boxShadow: "0 2px 10px rgba(0,0,0,0.15)",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 600, fontSize: 15 }}>
            <CalendarOutlined style={{ color: "#BFA16A" }} />
            Thời khóa biểu
          </span>
          <Tooltip title="Ẩn widget (-)">
            <Button
              type="text"
              icon={<MinusOutlined />}
              style={{ color: "#d9d0c3", fontSize: 16 }}
              onClick={() => onOpenChange(false)}
            />
          </Tooltip>
        </div>

        <div style={{ flex: 1, overflow: "auto", padding: 16 }}>
          {hasBeenOpened && (
            <StudioTimetable
              variant="page"
              columnMinWidth={170}
              initialDate={initialDate}
              highlightBookingId={highlightBookingId}
              onSelectSlot={
                onSelectSlot
                  ? (payload) => {
                      onSelectSlot(payload);
                      onOpenChange(false);
                    }
                  : null
              }
              onScheduleUpdated={onScheduleUpdated}
            />
          )}
        </div>
      </div>
    </>
  );
}
