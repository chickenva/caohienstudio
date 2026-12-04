# ==============================================================================
# Dockerfile — Cao Hiển Studio (Backend)
# Chức năng:
#   - Đóng gói ứng dụng Backend (Node.js 22 + Express) để triển khai lên Render.
#   - Cài sẵn LibreOffice (Writer/Calc headless) và bộ font tiếng Việt (Liberation,
#     Noto) để chuyển đổi template hợp đồng DOCX/XLSX sang PDF chuẩn xác, không lỗi font.
# ==============================================================================

# Base image Node.js 22 trên nền Debian Bookworm tối giản
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV NODE_ENV=production

# Cài đặt LibreOffice (chuyển đổi DOCX/XLSX -> PDF) và bộ font hỗ trợ tiếng Việt
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    libreoffice-calc \
    libreoffice-writer \
    fonts-liberation \
    fonts-noto-core \
  && rm -rf /var/lib/apt/lists/*

# Thư mục làm việc của backend trong container
WORKDIR /app/backend

# Cài đặt dependencies production trước để tận dụng Docker layer cache
COPY backend/package*.json ./
RUN npm ci --omit=dev

# Sao chép toàn bộ mã nguồn backend vào container
COPY backend/ ./

# Mở cổng chạy Express API và khởi động server
EXPOSE 5000
CMD ["npm", "start"]
