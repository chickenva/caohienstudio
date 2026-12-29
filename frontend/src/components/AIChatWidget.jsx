/**
 * AIChatWidget.jsx
 * Widget chatbot AI nổi góc màn hình, tích hợp Gemini API qua backend.
 * Đồng bộ đầy đủ với luồng website hiện tại: điều hướng SPA trực tiếp khi khách bấm link nội bộ,
 * lọc lịch sử chat sạch, hỗ trợ làm mới cuộc trò chuyện và phím Escape.
 */
import React, { useState, useRef, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  SendOutlined,
  CloseOutlined,
  UserOutlined,
  ExclamationCircleOutlined,
  FullscreenOutlined,
  FullscreenExitOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import axios from "axios";
import { API_URL as BASE_API_URL } from "../config/api";
import { renderChatMarkdown } from "../utils/chatMarkdown";
import "./AIChatWidget.css";

// ==========================================
// Các câu hỏi nhanh đồng bộ với tính năng website hiện tại
// ==========================================
const QUICK_ACTIONS = [
  { label: "📸 Gói dịch vụ & giá", message: "Studio có những gói chụp ảnh, quay phim nào và giá cả thế nào?" },
  { label: "🚗 Phụ thu di chuyển", message: "Chụp ngoại cảnh có tính phụ thu di chuyển thế nào?" },
  { label: "🗓️ Cách đặt lịch", message: "Hướng dẫn cách đặt lịch chụp và thanh toán cọc tại studio" },
  { label: "🔍 Tra cứu đơn", message: "Làm sao để tra cứu đơn đặt lịch và xem hợp đồng điện tử?" },
  { label: "🛡️ Cọc & dời lịch", message: "Chính sách đặt cọc, hủy lịch và dời lịch của studio như thế nào?" },
  { label: "🎨 Concept & chuẩn bị", message: "Gợi ý concept chụp ảnh cưới đẹp và cần chuẩn bị gì trước buổi chụp?" },
];

const createWelcomeMessage = () => ({
  role: "assistant",
  content:
    "Xin chào! 👋 Tôi là **Trợ lý Cao Hiển**, luôn sẵn sàng hỗ trợ bạn.\n\nTôi có thể tư vấn nhanh cho bạn về:\n- 📸 Các gói chụp/quay & bảng giá chi tiết\n- 🚗 Phụ thu di chuyển ngoại cảnh (7 bậc) & địa điểm chụp\n- 🗓️ Đặt lịch online (không cần tài khoản), xem hợp đồng & [Tra cứu đơn](/track-booking)\n- 🛡️ Chính sách đặt cọc 30%, hủy/dời lịch & thời gian nhận ảnh/phim\n- 🎨 Gợi ý concept, ngày tốt & checklist chuẩn bị trước buổi chụp\n\nBạn cần tư vấn nội dung nào ạ? 😊",
  timestamp: new Date().toISOString(),
});

const CHAT_API_URL = `${BASE_API_URL}/ai-chat`;

// ==========================================
// Component chính của widget chat AI
// ==========================================
const AIChatWidget = () => {
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [messages, setMessages] = useState(() => [createWelcomeMessage()]);
  const [inputValue, setInputValue] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [showBadge, setShowBadge] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const messagesContainerRef = useRef(null);

  // Giữ trạng thái mở chat trong ref để callback async không bị stale state
  const isOpenRef = useRef(isOpen);
  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  // Tự cuộn xuống tin nhắn mới nhất
  const scrollToBottom = useCallback(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading, scrollToBottom]);

  // Focus ô nhập khi mở khung chat
  useEffect(() => {
    if (isOpen && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 350);
    }
  }, [isOpen]);

  // Nhóm hàm mở/đóng khung chat
  const handleOpen = useCallback(() => {
    setIsOpen(true);
    setIsClosing(false);
    setShowBadge(false);
  }, []);

  const handleClose = useCallback(() => {
    setIsClosing(true);
    setTimeout(() => {
      setIsOpen(false);
      setIsClosing(false);
      setIsMaximized(false);
    }, 250);
  }, []);

  const handleToggle = () => {
    if (isOpen) {
      handleClose();
    } else {
      handleOpen();
    }
  };

  // Bắt đầu cuộc trò chuyện mới
  const handleResetChat = () => {
    if (isLoading) return;
    setMessages([createWelcomeMessage()]);
    setHasInteracted(false);
    setInputValue("");
    setTimeout(() => inputRef.current?.focus(), 100);
  };

  // Hỗ trợ phím Escape để thu nhỏ hoặc đóng khung chat
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        if (isMaximized) {
          setIsMaximized(false);
        } else {
          handleClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isMaximized, handleClose]);

  // Xử lý click link nội bộ trong nội dung phản hồi AI bằng React Router (SPA navigation)
  const handleMessagesClick = (e) => {
    const link = e.target.closest("a[data-internal-link]");
    if (!link) return;
    const targetPath = link.getAttribute("data-internal-link");
    if (!targetPath) return;

    e.preventDefault();
    navigate(targetPath);

    // Nếu đang phóng to toàn màn hình hoặc trên màn hình nhỏ thì đóng/thu gọn chat để thấy ngay trang đích
    if (isMaximized) {
      setIsMaximized(false);
    }
    if (window.innerWidth <= 768) {
      handleClose();
    }
  };

  // Gửi tin nhắn user lên backend và thêm câu trả lời AI vào hội thoại
  const sendMessage = async (text) => {
    const trimmed = (text || inputValue).trim();
    if (!trimmed || isLoading) return;

    setHasInteracted(true);
    setInputValue("");

    // Chỉ giữ lịch sử hợp lệ (bỏ lời chào ban đầu & bỏ các thông báo lỗi)
    const history = messages
      .filter((m, idx) => idx > 0 && (m.role === "user" || m.role === "assistant"))
      .map((m) => ({ role: m.role, content: m.content }));

    // Add user message
    const userMsg = {
      role: "user",
      content: trimmed,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);

    try {
      const response = await axios.post(CHAT_API_URL, {
        message: trimmed,
        history,
      });

      const assistantMsg = {
        role: "assistant",
        content: response.data.reply,
        timestamp: response.data.timestamp || new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (!isOpenRef.current) {
        setShowBadge(true);
      }
    } catch (error) {
      const errorMsg =
        error.response?.data?.message ||
        "Xin lỗi, đã có lỗi xảy ra. Vui lòng thử lại sau.";

      setMessages((prev) => [
        ...prev,
        {
          role: "error",
          content: errorMsg,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  // Gửi tin khi nhấn Enter, xuống dòng khi Shift+Enter.
  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  // Gửi nội dung mẫu khi khách bấm câu hỏi nhanh.
  const handleQuickAction = (action) => {
    sendMessage(action.message);
  };

  // Format giờ gửi tin theo ngôn ngữ Việt Nam
  const formatTime = (timestamp) => {
    if (!timestamp) return "";
    const d = new Date(timestamp);
    return d.toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <>
      {/* Mobile overlay */}
      {isOpen && !isClosing && <div className="ai-chat-overlay" onClick={handleClose} />}

      {/* Chat Window */}
      {isOpen && (
        <div className={`ai-chat-window ${isClosing ? "closing" : ""} ${isMaximized ? "maximized" : ""}`}>
          {/* Header */}
          <div className="ai-chat-header">
            <div className="ai-chat-header-avatar">✨</div>
            <div className="ai-chat-header-info">
              <div className="ai-chat-header-title">Trợ lý Cao Hiển</div>
              <div className="ai-chat-header-subtitle">
                <span className="ai-chat-header-dot" />
                <span>Luôn sẵn sàng hỗ trợ</span>
              </div>
            </div>
            {hasInteracted && (
              <button
                className="ai-chat-header-reset"
                onClick={handleResetChat}
                disabled={isLoading}
                aria-label="Cuộc trò chuyện mới"
                title="Cuộc trò chuyện mới"
              >
                <ReloadOutlined />
              </button>
            )}
            <button
              className="ai-chat-header-maximize"
              onClick={() => setIsMaximized(!isMaximized)}
              aria-label={isMaximized ? "Thu nhỏ" : "Phóng to"}
              title={isMaximized ? "Thu nhỏ" : "Phóng to"}
            >
              {isMaximized ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            </button>
            <button
              className="ai-chat-header-close"
              onClick={handleClose}
              aria-label="Đóng chat"
              title="Đóng chat"
            >
              <CloseOutlined />
            </button>
          </div>

          {/* Messages */}
          <div
            className="ai-chat-messages"
            ref={messagesContainerRef}
            onClick={handleMessagesClick}
          >
            {/* Welcome block (only if no interaction yet) */}
            {!hasInteracted && (
              <div className="ai-chat-welcome">
                <div className="ai-chat-welcome-icon">✨</div>
                <h3>Xin chào!</h3>
                <p>
                  Tôi là trợ lý AI của Cao Hiển Studio.
                  <br />
                  Hãy hỏi tôi bất cứ điều gì về dịch vụ, đặt lịch &amp; chính sách studio nhé!
                </p>
              </div>
            )}

            {messages.map((msg, idx) => {
              if (msg.role === "error") {
                return (
                  <div key={idx} className="ai-chat-error">
                    <ExclamationCircleOutlined />
                    <span>{msg.content}</span>
                  </div>
                );
              }

              return (
                <div key={idx} className={`ai-chat-msg ${msg.role}`}>
                  <div className="ai-chat-msg-avatar">
                    {msg.role === "assistant" ? "✨" : <UserOutlined />}
                  </div>
                  <div>
                    <div
                      className="ai-chat-msg-bubble"
                      dangerouslySetInnerHTML={{
                        __html: renderChatMarkdown(msg.content),
                      }}
                    />
                    <div className="ai-chat-msg-time">
                      {formatTime(msg.timestamp)}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Typing indicator */}
            {isLoading && (
              <div className="ai-chat-typing">
                <div className="ai-chat-msg-avatar" style={{ background: "linear-gradient(135deg, #BFA16A, #D4B97A)" }}>
                  ✨
                </div>
                <div className="ai-chat-typing-bubble">
                  <div className="ai-typing-dot" />
                  <div className="ai-typing-dot" />
                  <div className="ai-typing-dot" />
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Quick Actions */}
          {!hasInteracted && (
            <div className="ai-chat-quick-actions">
              {QUICK_ACTIONS.map((action, idx) => (
                <button
                  key={idx}
                  className="ai-chat-quick-btn"
                  onClick={() => handleQuickAction(action)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          )}

          {/* Input Area */}
          <div className="ai-chat-input-area">
            <div className="ai-chat-input-wrapper">
              <textarea
                ref={inputRef}
                className="ai-chat-input"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Nhập câu hỏi của bạn..."
                maxLength={1000}
                rows={1}
                disabled={isLoading}
              />
            </div>
            <button
              className="ai-chat-send-btn"
              onClick={() => sendMessage()}
              disabled={!inputValue.trim() || isLoading}
              aria-label="Gửi tin nhắn"
            >
              <SendOutlined />
            </button>
          </div>
        </div>
      )}

      {/* Floating Action Button (ẩn khi đang phóng to toàn màn hình để không che nút gửi) */}
      {!(isOpen && isMaximized) && (
        <button
          className={`ai-chat-fab ${isOpen ? "ai-chat-fab-open" : ""}`}
          onClick={handleToggle}
          aria-label={isOpen ? "Đóng chat" : "Mở chat tư vấn AI"}
          id="ai-chat-fab"
        >
          {isOpen ? (
            <CloseOutlined className="fab-close-icon" />
          ) : (
            <>
              <span className="fab-icon">✨</span>
              {showBadge && <span className="ai-chat-fab-badge" />}
            </>
          )}
        </button>
      )}
    </>
  );
};

export default AIChatWidget;
