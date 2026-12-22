# Cao Hiển Studio — Hệ Thống Đặt Lịch Dịch Vụ & Quản Lý Studio Chụp Ảnh

Tài liệu tổng hợp toàn diện kiến trúc, cơ sở dữ liệu, quy trình nghiệp vụ, đặc tả API, giao diện và kết quả kiểm thử của hệ thống **Cao Hiển Studio** tại thời điểm **chốt chức năng (Feature Freeze)** để phục vụ triển khai thực tế và biên soạn Báo cáo Khóa luận Tốt nghiệp.

> **Cơ sở đào tạo:** Trường Đại học Sư phạm Kỹ thuật TP. Hồ Chí Minh (HCMUTE) — Khoa Công nghệ Thông tin, Bộ môn Công nghệ Phần mềm  
> **Học phần:** Khóa Luận Tốt Nghiệp (KLTN) — Chuyên ngành Kỹ thuật Phần mềm (Khóa 2022 – 2026)  
> **Sinh viên thực hiện:** Hồ Vũ Anh — MSSV: `22110097`  
> **Giảng viên hướng dẫn:** ThS. Trương Thị Ngọc Phượng  
> **Đề tài:** Xây dựng hệ thống đặt lịch dịch vụ và quản lý studio chụp ảnh (**Cao Hiển Studio**)

---

## Mục Lục

1. [Tổng Quan & Phạm Vi Hệ Thống (Feature Freeze)](#1-tổng-quan--phạm-vi-hệ-thống-feature-freeze)
2. [Tiến Độ Thực Hiện Dự Án (Lộ Trình Đầy Đủ & Chi Tiết)](#2-tiến-độ-thực-hiện-dự-án-lộ-trình-đầy-đủ--chi-tiết)
3. [Kiến Trúc Tổng Thể & Công Nghệ Sử Dụng](#3-kiến-trúc-tổng-thể--công-nghệ-sử-dụng)
4. [Cấu Trúc Thư Mục Mã Nguồn](#4-cấu-trúc-thư-mục-mã-nguồn)
5. [Thiết Kế Cơ Sở Dữ Liệu (13 Mongoose Schemas)](#5-thiết-kế-cơ-sở-dữ-liệu-13-mongoose-schemas)
6. [Vòng Đời Đơn Hàng & Các Luồng Nghiệp Vụ Trọng Tâm](#6-vòng-đời-đơn-hàng--các-luồng-nghiệp-vụ-trọng-tâm)
7. [Đặc Tả Hệ Thống REST API (Backend)](#7-đặc-tả-hệ-thống-rest-api-backend)
8. [Danh Mục Tuyến Đường & Màn Hình Giao Diện (Frontend)](#8-danh-mục-tuyến-đường--màn-hình-giao-diện-frontend)
9. [Cơ Chế Bảo Mật & Kiểm Soát Truy Cập](#9-cơ-chế-bảo-mật--kiểm-soát-truy-cập)
10. [Cài Đặt, Biến Môi Trường, Docker & CI/CD](#10-cài-đặt-biến-môi-trường-docker--cicd)
11. [Kết Quả Kiểm Thử, Phân Tích Tĩnh & Build Thực Đo](#11-kết-quả-kiểm-thử-phân-tích-tĩnh--build-thực-đo)

---

## 1. Tổng Quan & Phạm Vi Hệ Thống (Feature Freeze)

**Cao Hiển Studio** là studio nhiếp ảnh chuyên nghiệp hoạt động tại khu vực **Bến Tre – Vĩnh Long**, các tỉnh **Đồng bằng Sông Cửu Long (Tây Nam Bộ)** và **TP. Hồ Chí Minh**. Hệ thống được xây dựng theo kiến trúc Web Monorepo gồm 2 phân hệ chính:

### 1.1 Phân hệ Khách hàng (Customer Portal)
* **Giới thiệu thương hiệu & Danh mục dịch vụ:** Trang chủ, Giới thiệu, Câu hỏi thường gặp (FAQ), Chính sách hoàn/hủy cọc, Điều khoản hợp đồng mẫu, Banner khuyến mãi có thời hạn (`PromoBanner`), Danh mục gói chụp chính & gói đi kèm (truyền thống, phóng sự cưới, lễ tối/nhóm họ, lạy công cô, flycam, in ấn...).
* **Thư viện ảnh (Galleries) & Chia sẻ Mạng xã hội:** Đồng bộ album trực tiếp từ thư mục Google Drive kèm cache phía server, lazy-load và proxy chống lỗi CORS/403 trên mobile; hỗ trợ chia sẻ link đẹp `/album/:id` sinh thẻ **Open Graph động** (ảnh bìa, tiêu đề, mô tả) cho Facebook/Zalo.
* **Đặt lịch thông minh (Smart Booking Engine):**
  * Chọn hình thức **Tại Studio** hoặc **Ngoại cảnh**.
  * Lịch tháng trực quan hiển thị **Lịch Âm Việt Nam**, **Ngày lễ quốc gia**, **Ngày Studio tạm nghỉ (khóa chọn)**, **Dự báo thời tiết (Open-Meteo API)** và **Tình trạng lịch trống ẩn danh** đồng bộ mềm từ Thời khóa biểu Admin (`GET /api/bookings/public-schedule`).
  * Định tuyến đường bộ thực tế bằng **Photon Geocoding + OSRM Routing API** từ trung tâm TP. Bến Tre để áp dụng **bảng phụ thu di chuyển 7 bậc**.
  * Lưu nháp phiên làm việc trong `sessionStorage` để khách không mất dữ liệu khi đăng nhập/đăng ký, hoặc hỗ trợ **Đặt lịch không cần tài khoản (Guest Booking)** qua xác thực OTP email (tự động liên kết đơn cũ nếu khách đăng ký tài khoản cùng email về sau).
* **Tra cứu Hợp đồng Điện tử bằng Token/QR (`/contract-review/:bookingId`):** Xem trực tuyến hợp đồng PDF đã sinh tự động, tải file PDF, quét mã QR thanh toán cọc của Studio và xem hướng dẫn chuyển khoản gợi ý.
* **Quản lý Tài khoản & Đơn đặt lịch:** Theo dõi tiến độ đơn theo luồng 4+1, tự hủy yêu cầu khi còn ở trạng thái chờ xử lý/chờ cọc, đặt lại đơn cũ, cập nhật hồ sơ & đổi email/mật khẩu có xác thực OTP.
* **Hỗ trợ & Tư vấn:** Trợ lý ảo **AI Chatbot (Google Gemini)** lấy ngữ cảnh dịch vụ & album thực tế từ MongoDB; form Liên hệ tư vấn có xác thực OTP email.

### 1.2 Phân hệ Quản trị (Admin & Super Admin Portal)
* **Tổng quan (Dashboard):** Thống kê doanh thu, số lượng đơn theo trạng thái và hiệu suất vận hành.
* **Thời khóa biểu Lịch chụp (`/admin/timetable` & `TimetableWidget`):** Lưới 7 ngày có lịch âm & ngày lễ, trạng thái 3 ca (Sáng/Chiều/Tối), thanh timeline trực quan trong ngày, phát hiện trùng giờ/lấn ca, gợi ý cộng thêm giờ di chuyển cho ca ngoại cảnh theo cự ly OSRM, chỉnh giờ nhanh trực tiếp từng đơn; tích hợp widget nổi toàn màn hình ngay trong trang tạo đơn và chi tiết đơn.
* **Quản lý Đơn đặt lịch & Biên tập Hợp đồng hợp nhất (`/admin/orders`, `/admin/orders/:id`, `/admin/orders/create`):**
  * Tạo đơn đặt hộ cho khách vãng lai hoặc khách có tài khoản, hỗ trợ xem trước PDF hợp đồng nháp trước khi lưu.
  * Trang chi tiết hợp nhất: nửa trên chỉnh sửa toàn bộ thông số đơn (khách hàng, gói chụp, ngày/buổi, địa điểm OSRM, phụ thu, cọc, ghi chú, mẫu hợp đồng); nửa dưới xem trước **Live PDF Preview** tức thời sinh bằng LibreOffice headless.
  * 1-click **Tạo hợp đồng + link/QR**, duyệt nhận cọc thủ công (**Tiền mặt / Chuyển khoản** kèm upload ảnh bill), dời lịch đơn đã chốt, phân công ekip nội bộ/freelancer, hoàn tất & tất toán công nợ.
* **Quản lý Mẫu Hợp đồng động (`/admin/contract-templates`):** Hỗ trợ upload nhiều mẫu `.docx` và `.xlsx` theo loại hợp đồng (tối đa 15 MB), tự động kiểm tra tính hợp lệ (`PLACEHOLDER` cho DOCX/XLSX và `AUTO_LABEL` nhận diện nhãn tiếng Việt cho XLSX), tải về, cập nhật hoặc xóa mẫu chưa được đơn hàng tham chiếu.
* **Quản trị Nội dung & Vận hành:** Quản lý Thư viện ảnh Google Drive (làm mới cache, kéo thả thứ tự), Gói dịch vụ, Danh mục, Banner khuyến mãi, Hình ảnh website (Home/About/Gallery + QR thanh toán mặc định), Ngày lễ & Ngày nghỉ studio.
* **Quản trị Tài khoản & Chế độ Bảo trì (Super Admin):** Quản lý khách hàng, tạo/khóa/xóa tài khoản Admin, bật/tắt chế độ **SiteLock** bảo trì toàn website.

### 1.3 Các hạng mục loại trừ khỏi phạm vi chốt (Out of Scope)
* **Không triển khai dịch vụ Cho thuê thiết bị / Máy ảnh (Camera Rental):** Đã gỡ bỏ hoàn toàn để tập trung đúng nghiệp vụ cốt lõi của Cao Hiển Studio (chụp ảnh, quay phim cưới hỏi/sự kiện).
* **Không tích hợp cổng thanh toán trực tuyến bên thứ ba (VNPay, PayOS):** Thanh toán vận hành theo thực tế studio qua **Tiền mặt tại studio** hoặc **Chuyển khoản ngân hàng theo mã QR cố định**, có đối soát bill và Admin xác nhận thủ công.
* **Không dùng upload file PDF hợp đồng thủ công / PDFKit cũ:** Mọi hợp đồng đều được sinh tự động từ template DOCX/XLSX thông qua LibreOffice headless để bảo đảm định dạng chuẩn và đồng bộ dữ liệu.

---

## 2. Tiến Độ Thực Hiện Dự Án (Lộ Trình Đầy Đủ & Chi Tiết)

Toàn bộ quá trình xây dựng hệ thống **Cao Hiển Studio** được ghi nhận trung thực theo lịch sử Git, các buổi họp định kỳ với Giảng viên hướng dẫn (ThS. Trương Thị Ngọc Phượng) và bộ 14 báo cáo tuần Khóa luận Tốt nghiệp (`doc/bao_cao_tuan/`).

### 2.1 Bảng Tổng Hợp Tiến Độ Toàn Dự Án

| Giai đoạn / Tuần | Thời gian | Mốc họp GVHD / Định hướng | Commit Git tiêu biểu | Nội dung thực hiện chính | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **Giai đoạn nền tảng (Tiền KLTN)** | `23/04 – 12/08/2026` | Xây dựng bản MVP & triển khai thực tế | `806e8b5`, `159b181`, `0be3c54`, `c5faec6`, `d44d0c4`, `f727461` | Khởi tạo monorepo React + Express + MongoDB; hoàn thiện phân hệ khách hàng & quản trị cơ bản; tích hợp AI Chatbot Gemini, FAQ, chính sách & hợp đồng mẫu; triển khai lên Render; thêm Super Admin, chế độ bảo trì `SiteLock`, trang 404; gỡ bỏ VNPay, chuyển sang thanh toán thủ công tiền mặt/QR. | Hoàn thành |
| **Tuần 2 (BC Tuần 2)** | `17/09 – 23/09/2026` | Meet `16/09/2026` | `24d9cef`, `5545671` | Phân tích nghiệp vụ cưới hỏi Tây Nam Bộ (lễ tối/nhóm họ/xuất giá, lạy công cô, flycam); đề xuất khung phân vùng cự ly 5 bậc ban đầu; triển khai quản lý & hiển thị Banner quảng cáo. | Hoàn thành |
| **Tuần 3 (BC Tuần 3)** | `24/09 – 30/09/2026` | Meet `25/09/2026` | `94d6a30`, `aa4b474` | Tích hợp Cloudinary thay ổ đĩa tạm Render; đồng bộ album Google Drive; cải tiến bố cục Trang chủ & Thư viện ảnh; bổ sung quyền xóa tài khoản Admin cho Super Admin; tối ưu thẻ meta SEO & `sitemap.xml`. | Hoàn thành |
| **Tuần 4 (BC Tuần 4)** | `01/10 – 07/10/2026` | Theo góp ý `25/09` | `158e87a`, `bb52447` | Hoàn thành báo cáo khảo sát & đối sánh 4 studio (Gạo Nâu, HThao Studio, Ảnh Tiệc Vĩnh Long, Cao Hiển); sửa lỗi tải album trên di động; cập nhật ảnh đại diện chia sẻ & kênh liên hệ Fanpage; chuẩn hóa địa chỉ studio. | Hoàn thành |
| **Tuần 5 (BC Tuần 5)** | `08/10 – 14/10/2026` | Meet `09/10/2026` | `e5a591e`, `39add99` | Xây dựng module quản lý ngày lễ quốc gia & ngày nghỉ studio (`Holiday`); bổ sung Âm lịch & tô màu trạng thái ngày, chặn ngày studio nghỉ; bỏ bắt buộc đăng nhập trước khi đặt lịch và bỏ bắt buộc chọn buổi cố định; lập bộ đặc tả Use Cases trang Đặt lịch (`doc/Bao_cao_use_case_trang_dat_lich.docx`). | Hoàn thành |
| **Tuần 6 (BC Tuần 6)** | `15/10 – 21/10/2026` | Theo góp ý `09/10` | `d8b8a0f`, `649c364` | Chuẩn hóa **bảng phụ thu di chuyển đường bộ 7 bậc** từ trung tâm TP. Bến Tre tích hợp OSRM Routing API (`travelPricing.js`); lưu nháp đặt lịch bằng `sessionStorage` xuyên luồng Đăng nhập/Đăng ký/Guest OTP; chuẩn hóa cấu trúc thư mục & tài liệu. | Hoàn thành |
| **Tuần 7 (BC Tuần 7)** | `22/10 – 28/10/2026` | Meet `28/10/2026` | `3384e59` | Tối ưu biểu mẫu quản trị đơn (bổ sung cụm thông tin khách hàng, tối giản ô phụ thu di chuyển, chuẩn hóa `addonAfter="đ"`); khắc phục logic giờ chụp; chốt hướng giải quyết lỗi gửi OTP trên Render & sinh hợp đồng tự động. | Hoàn thành |
| **Tuần 8 (BC Tuần 8)** | `29/10 – 04/11/2026` | Meet `03/11/2026` | `2ee75e4` | Chuyển 100% gửi mail từ Nodemailer SMTP sang **Resend REST API (HTTPS)** khắc phục triệt để chặn cổng SMTP trên Render; xây dựng cơ chế sinh hợp đồng PDF tự động từ mẫu DOCX/XLSX bằng **LibreOffice headless**; đóng gói `Dockerfile` (Node 22 + LibreOffice + font tiếng Việt); gỡ bỏ upload PDF thủ công & PDFKit cũ. | Hoàn thành |
| **Tuần 9 (BC Tuần 9)** | `05/11 – 11/11/2026` | Meet `06/11/2026` | `db6be79`, `8093eb7` | Hợp nhất Chỉnh sửa đơn & Xem trước hợp đồng PDF trực tiếp trên 1 trang duy nhất `/admin/orders/:id` (`AdminOrderDetail.jsx`); mở rộng quản lý **nhiều mẫu hợp đồng theo loại** (`ContractTemplate`); bổ sung DNS SRV fallback (`1.1.1.1, 8.8.8.8`); dọn schema cũ `Order.js` & thư viện thừa. | Hoàn thành |
| **Tuần 10 (BC Tuần 10)** | `12/11 – 18/11/2026` | Theo góp ý `06/11` | `ba8c264` | Khắc phục lỗi 401 ACL Cloudinary khi mở PDF qua proxy xác thực token `/api/bookings/contract/:bookingId/pdf`; xây dựng phân hệ **Thời khóa biểu 7 ngày** (`/admin/timetable`), Widget nổi (`TimetableWidget`) & đồng bộ mềm sang lịch khách (`public-schedule`); chuẩn hóa đồng bộ giao diện Tài khoản Khách/Admin & hiển thị gói dịch vụ theo dòng. | Hoàn thành |
| **Tuần 11 (BC Tuần 11)** | `19/11 – 25/11/2026` | Theo tiến độ Khoa | `0eb5039` (gộp đẩy) | Sửa lỗi mã hóa tên file tiếng Việt Multer (`defParamCharset: "utf8"` + `normalizeFilename`); tái cấu trúc **vòng đời đơn hàng chuẩn 4+1** kèm **Derived Schedule Phase** (`UPCOMING` / `SHOOTING` / `AWAITING_SETTLEMENT`); sửa lỗi ghi nhận `Payment` tất toán khi `COMPLETED`; hoàn thiện báo cáo Mục tiêu đề tài. | Hoàn thành |
| **Tuần 12 (BC Tuần 12)** | `26/11 – 02/12/2026` | Meet `27/11` & `02/12/2026` | `0eb5039` (gộp đẩy) | Xây dựng bộ kiểm thử tự động đầu tiên (25 tests); phát hiện & sửa lỗi tính lệch 1 năm Âm lịch trong `lunarSolar.js`; cấu hình ESLint Backend & sửa sạch lỗi Frontend; thiết lập pipeline CI/CD GitHub Actions (`.github/workflows/ci.yml`); viết `benchmarkAiChat.js`; hoàn thiện báo cáo Phạm vi đề tài & hướng dẫn 13 mục minh chứng. | Hoàn thành |
| **Tuần 13 (BC Tuần 13)** | `03/12 – 09/12/2026` | Theo góp ý `02/12` | `0eb5039`, `a6ab400` | Đẩy mã nguồn hoàn thiện lên `main`, thẩm định & cấu hình `.gitleaksignore` cho 6 cảnh báo lịch sử cũ đưa toàn bộ 3 job GitHub Actions CI về trạng thái xanh; hoàn tất nộp đầy đủ 13 mục minh chứng KLTN và bộ báo cáo tuần có khai báo AI minh bạch. | Hoàn thành |
| **Tuần 14 (Chốt phạm vi & Hoàn thiện)** | `10/12 – 19/12/2026` | Chốt chức năng (Feature Freeze) | `b0ef859`, `a162fd3` | Nâng cấp hoàn thiện **Tạo đơn đặt hộ** (xem trước PDF nháp + chốt cọc trực tiếp kèm QR) & **Thời khóa biểu**; gỡ bỏ hoàn toàn chức năng **Thuê máy ảnh (Camera Rental)** để tập trung nghiệp vụ cốt lõi; hoàn thiện chức năng **Chia sẻ Album Open Graph (`/album/:id`)** kèm unit test (`galleryShare.test.js`, `adminCreateBooking.test.js`). | Hoàn thành |
| **Đợt Rà Soát Cuối (Final Audit & Sync)** | `19/12 – 20/12/2026` | Kiểm toán toàn bộ mã nguồn trước báo cáo cuối | *(Đợt rà soát cuối trên workspace)* | Sửa toàn bộ lỗi đồng bộ FE↔BE (`public-schedule`, `Profile.jsx`, `AdminProfile.jsx` + `PUT /api/auth/change-password`, hủy đơn `REQUESTED`, sửa album ẩn); vá bảo mật OTP bắt buộc (`register`, `reset-password`), bỏ lưu mật khẩu plaintext `localStorage`, chống XSS `AIChatWidget`, gỡ PII `getStudioBusySlots`, chặn ngày nghỉ ở backend, chuẩn hóa múi giờ UTC+7; **đồng bộ mã đơn `#XXXXXXXX` (8 ký tự)** toàn hệ thống; dọn sạch mã thừa; nâng tổng test lên **38/38 BE + 5/5 FE**; cập nhật `README.md` & `AGENTS.md`. | Hoàn thành |
| **Tuần 15 (Hoàn thiện báo cáo & Bảo vệ)** | `20/12 – 23/12/2026` | Chuẩn bị phản biện & bảo vệ KLTN | — | Biên soạn hoàn chỉnh Báo cáo Khóa luận Tốt nghiệp bản cuối theo [WORD_RUBRIC.md](WORD_RUBRIC.md), kiểm tra trùng lặp, thiết kế slide thuyết trình và diễn tập demo toàn luồng trên môi trường triển khai công khai. | Đang thực hiện |

---

### 2.2 Diễn Giải Chi Tiết Các Mốc Phát Triển Chính

#### Giai đoạn 1 — Khởi tạo Nền tảng & Chốt Mô hình Vận hành Thực tế (`04/2026 – 08/2026`)
* Xây dựng bộ khung Monorepo (`backend/` + `frontend/`), xác thực JWT, phân quyền 3 cấp (`CUSTOMER` < `ADMIN` < `SUPER_ADMIN`), trang chủ Light Luxury, danh mục gói dịch vụ, thư viện ảnh Google Drive, trang FAQ, điều khoản hợp đồng và chính sách hoàn/hủy cọc.
* Tích hợp **AI Chatbot (Google Gemini)** đọc trực tiếp ngữ cảnh dịch vụ/album từ MongoDB, triển khai thử nghiệm lên Render, bổ sung chế độ bảo trì **SiteLock** và trang 404.
* Điều chỉnh luồng thanh toán sát thực tế vận hành studio cưới hỏi tại địa phương: **loại bỏ cổng thanh toán trực tuyến VNPay/PayOS**, áp dụng thanh toán **Tiền mặt tại studio** hoặc **Chuyển khoản theo mã QR cố định** do Admin kiểm tra bill và xác nhận thủ công.

#### Giai đoạn 2 — Khảo sát Thị trường, Lịch Âm–Dương & Phụ thu Di chuyển OSRM (`Tuần 2 – Tuần 7`)
* Khảo sát đặc thù nghi thức cưới hỏi Nam Bộ (lễ tối/nhóm họ/xuất giá, lạy công cô, quay phóng sự, flycam) và đối sánh trực tiếp 4 đơn vị studio (*Gạo Nâu*, *HThao Studio*, *Ảnh Tiệc Vĩnh Long*, *Cao Hiển Studio*).
* Chuyển toàn bộ lưu trữ ảnh upload sang **Cloudinary**, khắc phục tải ảnh Google Drive trên thiết bị di động (mobile/WebView), bổ sung quản lý Banner khuyến mãi có thời hạn và tối ưu SEO.
* Xây dựng **Calendar Engine** hiển thị song song Dương lịch – Âm lịch Việt Nam, ngày lễ quốc gia, ngày nghỉ studio (`Holiday.is_closed`), dự báo thời tiết Open-Meteo; mở luồng đặt lịch linh hoạt không bắt buộc đăng nhập trước kết hợp **Guest Booking OTP** và lưu nháp `sessionStorage`.
* Chuẩn hóa **khung phụ thu di chuyển đường bộ 7 bậc** xuất phát từ trung tâm TP. Bến Tre (`10.2433, 106.3756`), tích hợp **Photon Geocoding + OSRM Routing API** làm tròn lên kilomet nguyên (`0–30 km` miễn phí đến `>250 km` báo phí riêng).

#### Giai đoạn 3 — Email Resend, Tự động hóa Hợp đồng Đa mẫu & Thời khóa biểu (`Tuần 8 – Tuần 11`)
* Khắc phục triệt để lỗi timeout email trên Render (do chặn cổng SMTP 25/465/587) bằng việc chuyển 100% sang **Resend REST API qua HTTPS**.
* Tự động hóa hoàn toàn quy trình hợp đồng: quản trị nhiều mẫu `.docx` / `.xlsx` (`ContractTemplate`, hỗ trợ `PLACEHOLDER` và `AUTO_LABEL`), biên tập đơn & **Live PDF Preview** hợp nhất trên 1 trang (`/admin/orders/:id`), chuyển đổi PDF qua **LibreOffice headless** trong container Docker có sẵn font tiếng Việt, phân phối PDF an toàn qua proxy token `/api/bookings/contract/:bookingId/pdf` và sinh mã QR tra cứu `/contract-review/:bookingId`.
* Xây dựng phân hệ **Thời khóa biểu 7 ngày** (`/admin/timetable`), Widget nổi toàn màn hình (`TimetableWidget`) trong trang tạo/sửa đơn, gợi ý cộng giờ di chuyển ngoại cảnh theo km OSRM và đồng bộ cảnh báo mềm ẩn danh sang trang Đặt lịch khách (`public-schedule`).
* Sửa triệt để lỗi mã hóa tên file tiếng Việt Multer 2 (`defParamCharset: "utf8"` + `normalizeFilename`), tái cấu trúc **vòng đời đơn hàng chuẩn 4+1** (`REQUESTED` → `WAITING_PAYMENT` → `CONFIRMED` → `COMPLETED` + `CANCELED`) kết hợp **Derived Schedule Phase** và sửa thứ tự tạo `Payment` tất toán khi hoàn tất đơn.

#### Giai đoạn 4 — Kiểm thử Tự động, CI/CD, Chốt Phạm vi & Rà soát Cuối (`Tuần 12 – Tuần 15`)
* Xây dựng hệ thống kiểm thử tự động (`node --test` + `--experimental-test-coverage`), phát hiện và sửa lỗi lệch 1 năm Âm lịch trong `lunarSolar.js`, đưa ESLint backend & frontend về 0 lỗi, thiết lập GitHub Actions CI/CD 3 job (Backend Lint/Test, Frontend Lint/Test/Build, Gitleaks Secret Scan).
* Hoàn thiện **Tạo đơn đặt hộ** (xem trước PDF nháp, chốt lịch kèm QR), hoàn thiện tính năng **Chia sẻ Album Open Graph (`/album/:id`)**, đồng thời **gỡ bỏ hoàn toàn Camera Rental** khỏi hệ thống để chốt gọn phạm vi cốt lõi.
* Thực hiện **Đợt rà soát toàn diện mã nguồn & logic trước khi viết báo cáo cuối (`19–20/12/2026`)**:
  * Khắc phục triệt để lỗi lệch tên trường `public-schedule` trên `Booking.jsx`, sửa lỗi đổi email/mật khẩu ở `Profile.jsx` và `AdminProfile.jsx` (thêm `PUT /api/auth/change-password` + hỗ trợ Super Admin ở `/auth/me`), cho phép khách hủy đơn `REQUESTED` trên `BookingDetail.jsx`, thêm `GET /api/galleries/admin/:id` để sửa album đang ẩn.
  * Gia cố bảo mật: bắt buộc xác thực OTP ở backend cho `register` (tự liên kết đơn vãng lai cũ cùng email) & `reset-password`, gỡ lưu mật khẩu plaintext khỏi `localStorage`, escape HTML chống XSS trong `AIChatWidget.jsx`, gỡ PII khỏi `getStudioBusySlots`, chặn ngày nghỉ `Holiday.is_closed` ở backend, sửa khóa phụ thu `STUDIO`, chuẩn hóa múi giờ UTC+7 cho email & cronjob.
  * **Đồng bộ 100% mã đơn `#XXXXXXXX` (8 ký tự cuối)** trên toàn bộ luồng Khách hàng, Quản trị, Email, nội dung chuyển khoản và Hợp đồng PDF (`bookingCode.js` + `bookingStatus.js`).
  * Dọn sạch 17 file/asset không sử dụng, đạt **0 errors / 0 warnings** ESLint backend, **0 errors / 0 `no-unused-vars`** ESLint frontend, **38/38 backend tests + 5/5 frontend tests** đều pass và build sản xuất Vite thành công.

---

## 3. Kiến Trúc Tổng Thể & Công Nghệ Sử Dụng

Hệ thống theo kiến trúc **Client–Server (SPA + RESTful API)** kết hợp dịch vụ đám mây:

```mermaid
flowchart LR
    U["Khách hàng / Admin<br/>(Trình duyệt Web & Mobile)"] -->|HTTPS| FE["Frontend SPA<br/>React 19 + Vite 8 + Ant Design 6"]
    FE -->|REST JSON / JWT| BE["Backend API<br/>Node.js 22 + Express 5 (Docker/Render)"]
    BE --> DB[("MongoDB Atlas<br/>Mongoose 9")]
    BE --> LO["LibreOffice Headless<br/>(DOCX/XLSX → PDF)"]
    BE --> CLD["Cloudinary<br/>(Ảnh, Template, Hợp đồng PDF)"]
    BE --> DRV["Google Drive API<br/>(Album ảnh dung lượng lớn)"]
    BE --> RES["Resend REST API<br/>(OTP & Email giao dịch)"]
    BE --> GEM["Google Gemini API<br/>(AI Chatbot CSKH)"]
    BE --> OSRM["OSRM Routing API<br/>(Cự ly đường bộ 7 bậc)"]
    FE --> PHO["Photon Geocoding & Open-Meteo<br/>(Gợi ý địa chỉ & Thời tiết)"]
```

### 3.1 Frontend Stack (`frontend/package.json`)
| Thành phần | Công nghệ & Phiên bản | Vai trò |
| :--- | :--- | :--- |
| Core UI & Build | `react ^19.2.5`, `react-dom ^19.2.5`, `vite ^8.0.9` | SPA React 19 + bundler Vite 8 |
| Routing | `react-router-dom ^7.14.2` | Điều hướng phân hệ Public / Customer / Admin |
| Component Library | `antd ^6.3.6`, `@ant-design/icons ^6.1.1` | Hệ UI Light Luxury kết hợp Vanilla CSS (không dùng TailwindCSS) |
| HTTP Client | `axios ^1.15.2` | Gọi REST API với Bearer JWT |
| Ngày giờ & Lịch âm | `dayjs ^1.11.20` + `lunarSolar.js` | Xử lý ngày giờ, chuyển đổi Dương lịch ↔ Âm lịch Việt Nam |
| Kéo thả sắp xếp | `@dnd-kit/core ^6.3.1`, `@dnd-kit/sortable ^10.0.0` | Sắp xếp thứ tự Album, Dịch vụ, Danh mục, Banner |
| Static Analysis & Test | `eslint ^9.39.4`, `node --test` | Kiểm tra chất lượng mã & unit test tiện ích frontend |

### 3.2 Backend Stack (`backend/package.json`)
| Thành phần | Công nghệ & Phiên bản | Vai trò |
| :--- | :--- | :--- |
| Runtime & Framework | Node.js `>=20.19` (Docker: Node 22), `express ^5.2.1` | RESTful API server (CommonJS) |
| Database & ODM | MongoDB + `mongoose ^9.5.0` | Lưu trữ 13 collections, hỗ trợ DNS SRV fallback (`1.1.1.1, 8.8.8.8`) |
| Xác thực & Mã hóa | `jsonwebtoken ^9.0.3`, `bcryptjs ^3.0.3` | JWT (hiệu lực 1 ngày), hash mật khẩu bcrypt (salt 10), RBAC |
| Sinh Hợp đồng & QR | `docxtemplater ^3.71.1`, `pizzip ^3.3.0`, `exceljs ^4.4.0`, `qrcode ^1.5.4`, LibreOffice CLI | Điền dữ liệu DOCX/XLSX, chuyển đổi PDF, sinh QR tra cứu |
| Cloud Storage | `cloudinary ^2.11.0`, `googleapis ^171.4.0`, `multer ^2.1.1` | Upload ảnh/template/PDF (memoryStorage → Cloudinary), đọc folder Google Drive |
| Email & Lịch ngầm | Resend REST API (`fetch` HTTPS), `node-cron ^4.6.0`, `moment ^2.30.1` | Gửi OTP & email transactional; Cron 07:00 hằng ngày (`Asia/Ho_Chi_Minh`) |
| AI Chatbot | `@google/generative-ai ^0.24.1` | Trợ lý ảo Gemini Flash có fallback model và rate limit 20 req/phút/IP |

---

## 4. Cấu Trúc Thư Mục Mã Nguồn

```text
caohienstudio/
├── Dockerfile                         # Container Node 22 + LibreOffice Writer/Calc + Font tiếng Việt
├── .github/workflows/ci.yml           # GitHub Actions CI: ESLint, Test+Coverage, Build, Gitleaks
├── AGENTS.md                          # Quy chuẩn kỹ thuật & nhật ký tiến độ phát triển dự án
├── README.md                          # Tài liệu tổng hợp kỹ thuật phục vụ báo cáo KLTN
├── WORD_RUBRIC.md                     # Tiêu chuẩn chấm báo cáo Word học phần KLTN
├── backend/
│   ├── server.js                      # Entry point Express, kết nối MongoDB (có DNS fallback), mount routes & cron
│   ├── eslint.config.js               # Cấu hình ESLint backend (Node/CommonJS)
│   ├── config/
│   │   └── cloudinary.js              # Cấu hình Cloudinary SDK
│   ├── middleware/
│   │   └── authMiddleware.js          # verifyToken, optionalAuth, verifyAdmin (hỗ trợ Super Admin & SiteLock)
│   ├── models/                        # 13 Mongoose Schemas
│   │   ├── Banner.js                  ├── Booking.js                 ├── Category.js
│   │   ├── Contact.js                 ├── ContractTemplate.js        ├── Holiday.js
│   │   ├── OTP.js                     ├── Payment.js                 ├── PublicGallery.js
│   │   ├── Service.js                 ├── SiteLock.js                ├── User.js
│   │   └── WebsiteImage.js
│   ├── controllers/                   # 14 Controllers nghiệp vụ
│   │   ├── aiChatController.js        ├── authController.js          ├── bannerController.js
│   │   ├── bookingController.js       ├── categoryController.js      ├── contactController.js
│   │   ├── contractTemplateController.js ├── dashboardController.js  ├── galleryController.js
│   │   ├── holidayController.js       ├── serviceController.js       ├── uploadController.js
│   │   ├── userController.js          └── websiteController.js
│   ├── routes/                        # 13 Express Routers
│   │   ├── aiChatRoutes.js            ├── authRoutes.js              ├── bannerRoutes.js
│   │   ├── bookingRoutes.js           ├── categoryRoutes.js          ├── contactRoutes.js
│   │   ├── dashboardRoutes.js         ├── galleryRoutes.js           ├── holidayRoutes.js
│   │   ├── serviceRoutes.js           ├── uploadRoutes.js            ├── userRoutes.js
│   │   └── websiteRoutes.js
│   ├── services/
│   │   ├── contractTemplateService.js # Validate & render DOCX/XLSX, LibreOffice PDF, upload Cloudinary
│   │   ├── emailSender.js             # Gửi email qua Resend REST API (HTTPS)
│   │   ├── googleDriveService.js      # Đọc danh sách ảnh Drive, cache server-side, chuẩn hóa URL
│   │   └── mailService.js             # Template email transactional chuẩn múi giờ UTC+7
│   ├── utils/
│   │   ├── bookingCode.js             # Chuẩn hóa mã đơn #XXXXXXXX (8 ký tự cuối) thống nhất toàn hệ thống
│   │   ├── qrCode.js                  # Sinh QR PNG Data URL cho link hợp đồng
│   │   └── travelPricing.js           # Định tuyến OSRM & bảng phụ thu di chuyển 7 bậc từ Bến Tre
│   ├── jobs/
│   │   └── cronJobs.js                # Cron 07:00 VN hằng ngày nhắc lịch chụp khách & admin
│   ├── templates/
│   │   └── contract-template.xlsx     # Template hợp đồng mặc định fallback
│   ├── scripts/
│   │   └── benchmarkAiChat.js         # Script đo thời gian phản hồi AI Chatbot
│   └── tests/                         # 7 bộ Unit Test (37 test cases)
│       ├── adminCreateBooking.test.js ├── authAndBookingAudit.test.js ├── authMiddleware.test.js
│       ├── contractAndQr.test.js      ├── contractTemplateFilename.test.js
│       ├── galleryShare.test.js       └── travelPricing.test.js
└── frontend/
    ├── index.html & public/           # Metadata SEO, sitemap.xml, robots.txt, og-image.jpg
    ├── eslint.config.js & vite.config.js
    ├── tests/
    │   └── frontendUtils.test.js      # Unit test bookingStatus, shootingLocations, lunarSolar (4 test cases)
    └── src/
        ├── App.jsx & main.jsx         # Cấu hình toàn bộ routes & khởi chạy React
        ├── config/api.js              # Chuẩn hóa API_URL theo môi trường
        ├── components/
        │   ├── AIChatWidget.jsx       # Widget Chatbot AI (chống XSS, quick actions, maximize)
        │   ├── Logo.jsx               # Nhận diện thương hiệu Cao Hiển Studio
        │   ├── PromoBanner.jsx        # Popup & thanh banner khuyến mãi có thời hạn
        │   ├── admin/
        │   │   ├── StudioTimetable.jsx # Lưới thời khóa biểu 7 ngày, cảnh báo trùng giờ, gợi ý di chuyển
        │   │   └── TimetableWidget.jsx # Widget thời khóa biểu nổi (nhúng trong OrderDetail & CreateOrder)
        │   └── layout/
        │       ├── CustomerLayout.jsx # Header, Footer, Mobile Drawer, SiteLock check, AIChatWidget
        │       └── AdminLayout.jsx    # Sidebar quản trị, phân quyền Super Admin & SiteLock toggle
        ├── pages/
        │   ├── auth/                  # Login, Register, ForgotPassword
        │   ├── customer/              # Home, About, Services, ServiceDetail, Galleries, GalleryDetail,
        │   │                          # Booking, BookingConfirm, MyBookings, BookingDetail,
        │   │                          # ContractReview, Profile, Contact, FAQ
        │   ├── policies/              # Contract, RefundPolicy
        │   ├── admin/                 # AdminDashboard, AdminTimetable, AdminOrders, AdminOrderDetail,
        │   │                          # CreateOrder, AdminContractTemplates, AdminGalleries, GalleryForm,
        │   │                          # AdminServices, ServiceForm, AdminCategories, AdminBanners,
        │   │                          # AdminHolidays, AdminCustomers, AdminAccountsList,
        │   │                          # AdminWebsiteImages, AdminProfile
        │   ├── MaintenancePage.jsx    # Trang tạm khóa bảo trì (SiteLock)
        │   └── NotFound.jsx           # Trang 404 Luxury
        └── utils/
            ├── bookingStatus.js       # Chuẩn hóa trạng thái 4+1 & tính Derived Schedule Phase
            ├── imageUtils.js          # Chuẩn hóa ảnh Drive/Cloudinary, proxy fallback, share URL
            ├── lunarSolar.js          # Thuật toán quy đổi Dương lịch → Âm lịch Việt Nam
            └── shootingLocations.js   # 20 mốc địa điểm & khung phụ thu 7 bậc đồng bộ backend
```

---

## 5. Thiết Kế Cơ Sở Dữ Liệu (13 Mongoose Schemas)

| # | Model (Collection) | Các trường chính & Kiểu dữ liệu | Quan hệ (`ref`) & Index đặc biệt |
| :-: | :--- | :--- | :--- |
| 1 | **`User`** (`users`) | `email` (unique), `password_hash`, `full_name`, `phone`, `role` (`ADMIN` \| `CUSTOMER`), `is_active` | Unique index `email`. Super Admin đọc trực tiếp từ biến môi trường (`.env`) không lưu DB. |
| 2 | **`OTP`** (`otps`) | `email`, `otp`, `createdAt` | **TTL Index** `expires: 300` (MongoDB tự động xóa sau 5 phút). |
| 3 | **`Category`** (`categories`) | `name`, `slug`, `type` (`SERVICE` \| `GALLERY`), `description`, `is_active`, `order` | Compound unique index `{ slug: 1, type: 1 }`. |
| 4 | **`Service`** (`services`) | `name`, `category` (slug), `base_price`, `thumbnail`, `features[]`, `is_active`, `booking_mode` (`SINGLE_DAY` \| `MULTI_DAY`), `allow_addon`, `order` | Xóa mềm qua `is_active: false`. |
| 5 | **`PublicGallery`** (`publicgalleries`) | `title`, `description`, `category`, `location`, `drive_folder_id`, `drive_folder_url`, `coverImage`, `service_ids[]`, `featured`, `is_active`, `order` | `service_ids` → `Service`. Tự lấy ảnh đầu tiên trên Drive nếu trống `coverImage`. |
| 6 | **`Booking`** (`bookings`) | `customer_id`, `customer_full_name`, `customer_email`, `customer_phone`, `service_id`, `original_service_ids[]`, `extra_service_ids[]`, `assigned_staff_ids[]`, `external_staff[]`, `shooting_type` (`STUDIO` \| `OUTDOOR`), `shooting_session` (`MORNING` \| `AFTERNOON` \| `EVENING` \| `FULL_DAY` \| `CUSTOM`), `start_time`, `end_time`, `is_custom_schedule_time`, `schedule_note`, `use_custom_time_on_contract`, `location`, cụm `travel_*` (destination, distance_km, surcharge_amount, surcharge_status, coordinates), `total_amount`, `deposit_percent` (30), `deposit_amount`, `status` (4+1 + legacy), `hold_expires_at`, `note`, `contract_token`, `contract_sent_at`, `contract_confirmed_at`, `contract_note`, `contract_type`, `contract_template_id`, `contract_file_url`, `contract_original_name`, `deposit_bill_url` | `customer_id`, `assigned_staff_ids` → `User`; `service_id`, `original_service_ids`, `extra_service_ids` → `Service`; `contract_template_id` → `ContractTemplate`. |
| 7 | **`Payment`** (`payments`) | `reference_id`, `reference_type` (`BOOKING`), `amount`, `payment_method` (`CASH` \| `TRANSFER` \| `MANUAL`), `payment_type` (`DEPOSIT` \| `FULL` \| `ADMIN_COMPLETE_REMAINING`), `transaction_id`, `payment_note`, `bill_image_url`, `status` (`PENDING` \| `SUCCESS` \| `FAILED` \| `EXPIRED`), `paid_at`, `expires_at` | `reference_id` → `Booking`. |
| 8 | **`ContractTemplate`** (`contracttemplates`) | `key` (unique), `contract_type`, `contract_type_name`, `display_name`, `original_name`, `file_type` (`docx` \| `xlsx`), `template_mode` (`PLACEHOLDER` \| `AUTO_LABEL`), `field_mapping`, `file_url`, `public_id`, `is_active`, `updated_by` | `updated_by` → `User`. Partial unique index `{ contract_type: 1 }` với `{ is_active: true }`. |
| 9 | **`Holiday`** (`holidays`) | `name`, `type` (`NATIONAL` \| `STUDIO` \| `OTHER`), `start_date`, `end_date` (`YYYY-MM-DD`), `is_recurring_yearly`, `is_closed`, `color`, `surcharge_note`, `description`, `is_active` | Tự động seed 5 dịp lễ chuẩn Việt Nam nếu collection rỗng. |
| 10 | **`Banner`** (`banners`) | `imageUrl`, `linkUrl`, `start_date`, `end_date`, `is_active`, `order` | Chỉ hiển thị public khi `is_active: true` và nằm trong khoảng `[start_date, end_date]`. |
| 11 | **`WebsiteImage`** (`websiteimages`) | `page` (`HOME` \| `ABOUT` \| `GALLERY` \| `SETTINGS`), `key`, `title`, `description`, `imageUrl`, `altText`, `order`, `isActive` | Index `{ page: 1, key: 1 }`. Lưu cả ảnh QR thanh toán studio (`page: "SETTINGS", key: "payment_qr"`). |
| 12 | **`Contact`** (`contacts`) | `name`, `phone`, `email`, `message`, `service_names`, `addon_names`, `location_area`, `location_detail`, `shoot_date`, `shoot_time`, `status` (`UNREAD` \| `READ` \| `CONTACTED`) | Lưu yêu cầu tư vấn từ trang `/contact` kèm gửi email thông báo về Studio. |
| 13 | **`SiteLock`** (`sitelocks`) | `isLocked`, `lockedAt`, `lockedBy`, `reason` | Singleton document quản lý chế độ tạm khóa bảo trì của Super Admin. |

---

## 6. Vòng Đời Đơn Hàng & Các Luồng Nghiệp Vụ Trọng Tâm

### 6.1 Máy Trạng Thái Đơn Hàng (Booking State Machine — Chuẩn 4+1)

```mermaid
stateDiagram-v2
    [*] --> REQUESTED: Khách gửi yêu cầu / Admin tạo đơn hộ
    REQUESTED --> WAITING_PAYMENT: Admin tạo & gửi Hợp đồng PDF + Link/QR
    REQUESTED --> CONFIRMED: Admin xác nhận đã nhận cọc trực tiếp
    REQUESTED --> CANCELED: Khách hoặc Admin hủy

    WAITING_PAYMENT --> CONFIRMED: Admin duyệt cọc (CASH / TRANSFER)
    WAITING_PAYMENT --> CANCELED: Khách hoặc Admin hủy

    CONFIRMED --> COMPLETED: Admin xác nhận Hoàn tất & Tất toán 100%
    CONFIRMED --> CANCELED: Admin hủy đơn

    COMPLETED --> [*]
    CANCELED --> [*]
```

* **Derived Schedule Phase (Tiến độ tự động cho đơn `CONFIRMED`):** Không cần cron job đổi trạng thái trung gian. Hệ thống tự tính theo `start_time` và `end_time`:
  * `now < start_time` → **`UPCOMING`** (*Sắp chụp*)
  * `start_time <= now <= end_time` → **`SHOOTING`** (*Đang diễn ra*)
  * `now > end_time` → **`AWAITING_SETTLEMENT`** (*Đã chụp · Chờ tất toán*)
* **Tương thích ngược dữ liệu cũ (Legacy Mapping):** `CONTRACT_SENT` / `PENDING` → `WAITING_PAYMENT`; `IN_PROGRESS` / `DEPOSITED` → `CONFIRMED`.

### 6.2 Chính Sách Phụ Thu Di Chuyển 7 Bậc (OSRM Road Routing)
* **Điểm xuất phát chuẩn:** Trung tâm TP. Bến Tre (`lat: 10.2433, lon: 106.3756`).
* **Quy tắc tính (`backend/utils/travelPricing.js` & `frontend/src/utils/shootingLocations.js`):** Khoảng cách đường bộ một chiều lấy từ **OSRM Routing API**, làm tròn lên kilomet nguyên (`Math.ceil`), áp dụng 1 lần cho mỗi đơn ngoại cảnh; tự động khóa về `0đ` (`NOT_APPLICABLE`) khi chụp tại Studio.

| Bậc cự ly (1 chiều) | Mức phụ thu | Khu vực tiêu biểu |
| :--- | :---: | :--- |
| `0 – 30 km` | **Miễn phí (0đ)** | Bến Tre, Tiền Giang (Mỹ Tho) |
| `31 – 70 km` | **300.000đ** | Long An (Tân An), Trà Vinh |
| `71 – 100 km` | **500.000đ** | Vĩnh Long, TP. Hồ Chí Minh |
| `101 – 150 km` | **800.000đ** | Cần Thơ, Đồng Tháp (Cao Lãnh), An Giang (Long Xuyên), Hậu Giang (Vị Thanh), Bình Dương, Đồng Nai |
| `151 – 200 km` | **1.200.000đ** | Tây Ninh, Sóc Trăng, Bà Rịa – Vũng Tàu, Kiên Giang (Rạch Giá), Châu Đốc |
| `201 – 250 km` | **1.500.000đ** | Bạc Liêu, Cà Mau, Bình Thuận (Phan Thiết) |
| `> 250 km` hoặc địa hình đèo | **Báo phí riêng (`QUOTE_REQUIRED`)** | Lâm Đồng (Đà Lạt, Bảo Lộc) — Studio xác nhận chi phí thực tế, xe riêng & lưu trú trước khi chốt |

### 6.3 Tự Động Hóa Hợp Đồng Đa Định Dạng (DOCX / XLSX → PDF + QR)
1. **Upload & Kiểm tra mẫu (`ContractTemplate`):** Chấp nhận `.docx` và `.xlsx` (≤ 15 MB), tự sửa lỗi tên file tiếng Việt mojibake (`normalizeFilename`), lưu trữ vĩnh viễn trên Cloudinary (`caohienstudio/templates`).
   * **DOCX:** Phân tích bằng `PizZip` + `Docxtemplater` (`InspectModule`), chỉ chấp nhận tập placeholder được hỗ trợ (`{customer_name}`, `{customer_phone}`, `{customer_email}`, `{shoot_date}`, `{shooting_session}`, `{location}`, `{main_services}`, `{addons}`, `{travel_surcharge}`, `{total_amount}`, `{deposit_amount}`, `{remaining_amount}`, `{contract_note}`, `{item_1_name}`...`{item_5_amount}`, `{services_text}`).
   * **XLSX:** Hỗ trợ cả chế độ `PLACEHOLDER` (`{field}` / `{{field}}`) và chế độ `AUTO_LABEL` (tự động nhận diện nhãn tiếng Việt trong trang tính cùng bảng dịch vụ 5 dòng).
2. **Xem trước tức thì & Xuất bản:** `contractTemplateService.js` điền dữ liệu → chuyển đổi sang PDF qua **LibreOffice headless** (trong thư mục tạm `os.tmpdir()` có isolation profile) → upload PDF lên Cloudinary (`caohienstudio/contracts`) → sinh `contract_token` (32 bytes random hex) và mã QR tra cứu `/contract-review/:bookingId?token=...` → gửi email qua Resend REST API.
3. **Phân phối PDF an toàn:** Endpoint `GET /api/bookings/contract/:bookingId/pdf?token=...` xác thực token và stream PDF từ backend để tránh lộ raw ACL URL Cloudinary.

### 6.4 Thời Khóa Biểu & Đồng Bộ Mềm Lịch Khách Hàng
* **Admin Timetable (`GET /api/bookings/admin/timetable`, `PUT /api/bookings/:id/schedule`):** Gợi ý cộng thêm thời gian di chuyển theo cự ly OSRM (`16–40 km: +1h`, `41–80 km: +2h`, `81–130 km: +3h`, `131–200 km: +4h`, `>200 km: +5h`), kiểm tra trùng khung giờ thực tế `[start_time, end_time]`, tùy chọn có in giờ tùy chỉnh lên hợp đồng PDF hay không (`use_custom_time_on_contract`).
* **Đồng bộ mềm (`GET /api/bookings/public-schedule`):** Trả về khung giờ đã có ca chụp theo tháng (`start_time_label`, `end_time_label`, `shooting_type`, `is_confirmed`, `is_extended`, `isNearlyFull`) **hoàn toàn ẩn danh khách hàng**. Khách vẫn được chọn ngày có ca trống để gửi yêu cầu, nhưng bị chặn ở cả Frontend và Backend đối với các ngày Studio đánh dấu nghỉ (`Holiday.is_closed: true`).

### 6.5 Hệ Thống Email & Tác Vụ Tự Động (Cron Jobs)
* **Resend REST API (`emailSender.js`, `mailService.js`):** 100% gửi qua HTTPS (tránh việc Render chặn cổng SMTP 25/465/587). Toàn bộ ngày/giờ trong email định dạng chuẩn múi giờ **UTC+7 (`Asia/Ho_Chi_Minh`)**.
* **Cron Job (`jobs/cronJobs.js`):** Chạy hằng ngày lúc **07:00 sáng (giờ Việt Nam, `timezone: "Asia/Ho_Chi_Minh"`)**:
  * Gửi email nhắc lịch cho khách hàng có đơn đã chốt diễn ra vào **ngày mai**.
  * Gửi email tổng hợp nhắc lịch cho Admin về các đơn diễn ra vào **hôm nay**.

---

## 7. Đặc Tả Hệ Thống REST API (Backend)

> Base URL local: `http://localhost:5000` | Health check: `GET /health`  
> Trang Open Graph chia sẻ album: `GET /album/:id`, `GET /share/galleries/:id`

### 7.1 Xác thực & Hồ sơ (`/api/auth`)
| Method | Endpoint | Quyền | Chức năng |
| :--- | :--- | :---: | :--- |
| `POST` | `/api/auth/send-register-otp` | Public | Gửi mã OTP 4 số đăng ký tài khoản (TTL 5 phút) |
| `POST` | `/api/auth/register` | Public | Xác thực OTP, đăng ký `CUSTOMER` & tự liên kết đơn vãng lai cùng email |
| `POST` | `/api/auth/login` | Public | Đăng nhập (`CUSTOMER`, `ADMIN`, `Super Admin` env), trả JWT 1 ngày |
| `POST` | `/api/auth/forgot-password` | Public | Gửi OTP khôi phục mật khẩu |
| `POST` | `/api/auth/verify-otp` | Public | Kiểm tra tính hợp lệ của mã OTP |
| `POST` | `/api/auth/reset-password` | Public | Đặt lại mật khẩu (bắt buộc xác thực OTP hợp lệ) |
| `GET` | `/api/auth/me` | JWT | Lấy thông tin người dùng hiện tại (hỗ trợ cả Super Admin) |
| `POST` | `/api/auth/send-update-otp` | JWT | Gửi OTP xác nhận đổi email hoặc đổi mật khẩu |
| `PUT` | `/api/auth/update-profile` | JWT | Cập nhật họ tên, SĐT và email (đổi email bắt buộc có OTP) |
| `PUT` | `/api/auth/change-password` | JWT | Đổi mật khẩu bằng mật khẩu hiện tại (`AdminProfile`) |
| `PUT` | `/api/auth/reset-password-profile` | JWT | Đổi mật khẩu qua xác thực OTP (`Profile` khách hàng) |

### 7.2 Đặt lịch, Hợp đồng & Thời khóa biểu (`/api/bookings`)
| Method | Endpoint | Quyền | Chức năng |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/bookings/studio-busy-slots` | Public | Danh sách khung giờ bận theo ngày (ẩn danh, không lộ PII) |
| `GET` | `/api/bookings/public-schedule` | Public | Lịch bận ẩn danh theo tháng đồng bộ từ Thời khóa biểu Admin |
| `POST` | `/api/bookings/travel-estimate` | Public | Tính cự ly OSRM và báo giá phụ thu di chuyển 7 bậc |
| `GET` | `/api/bookings/contract/:bookingId` | Public (Token) | Khách xem thông tin hợp đồng & hướng dẫn cọc qua `token` |
| `GET` | `/api/bookings/contract/:bookingId/pdf` | Public (Token) | Xem trực tuyến / tải file PDF hợp đồng có kiểm tra `token` |
| `POST` | `/api/bookings/request` | Optional JWT | Gửi yêu cầu đặt lịch (đã đăng nhập hoặc Guest OTP; chặn ngày nghỉ Studio) |
| `POST` | `/api/bookings/:id/confirm-contract` | Public (Token) | Xác nhận hợp đồng (tương thích client cũ) |
| `GET` | `/api/bookings/my-bookings` | JWT | Khách xem danh sách đơn đặt lịch của mình |
| `GET` | `/api/bookings/:id` | JWT | Khách xem chi tiết đơn của mình |
| `GET` | `/api/bookings/:id/check-status` | JWT | Kiểm tra trạng thái đơn & tổng hợp thanh toán |
| `POST` | `/api/bookings/:id/cancel` | JWT | Khách tự hủy đơn khi còn ở trạng thái `REQUESTED` / `WAITING_PAYMENT` |
| `GET` | `/api/bookings/admin/all` | Admin | Lấy toàn bộ đơn đặt lịch (hỗ trợ lọc `status`) |
| `GET` | `/api/bookings/admin/timetable` | Admin | Dữ liệu Thời khóa biểu theo khoảng ngày kèm ngày lễ & cảnh báo trùng giờ |
| `POST` | `/api/bookings/admin/create` | Admin | Admin tạo đơn đặt hộ (hỗ trợ tạo kèm chốt cọc `CONFIRMED`) |
| `POST` | `/api/bookings/admin/preview-draft-contract-pdf` | Admin | Xem trước PDF hợp đồng từ dữ liệu nháp chưa lưu DB |
| `GET` | `/api/bookings/admin/:id/contract-editor` | Admin | Lấy dữ liệu chi tiết phục vụ trang biên tập đơn & hợp đồng |
| `GET` | `/api/bookings/:id/contract-info` | Admin | Lấy lại link, mã QR và URL PDF của đơn đã phát hành hợp đồng |
| `PUT` | `/api/bookings/:id/info` | Admin | Cập nhật toàn diện thông tin đơn (khách, gói, lịch, địa điểm, tài chính, mẫu HĐ) |
| `PUT` | `/api/bookings/:id/schedule` | Admin | Điều chỉnh nhanh ngày/buổi/giờ tùy chỉnh trên Thời khóa biểu |
| `POST` | `/api/bookings/:id/preview-contract-pdf` | Admin | Sinh bản PDF xem trước trực tiếp từ template của đơn |
| `POST` | `/api/bookings/:id/generate-contract-pdf` | Admin | Sinh và lưu file PDF hợp đồng lên Cloudinary |
| `POST` | `/api/bookings/:id/send-contract` | Admin | Xuất PDF, tạo token/QR, gửi email & chuyển đơn sang `WAITING_PAYMENT` |
| `POST` | `/api/bookings/:id/confirm-deposit` | Admin | Ghi nhận nhận cọc (`CASH`/`TRANSFER`), tạo `Payment` & chuyển `CONFIRMED` |
| `PUT` | `/api/bookings/:id/status` | Admin | Chuyển trạng thái đơn (gồm Hoàn tất & tất toán `COMPLETED` hoặc `CANCELED`) |
| `PUT` | `/api/bookings/:id/staff` | Admin | Phân công ekip nội bộ (`assigned_staff_ids`) hoặc freelancer (`external_staff`) |
| `PUT` | `/api/bookings/:id/reschedule` | Admin | Dời lịch/địa điểm đơn `CONFIRMED`, tự tạo lại PDF & gửi email thông báo |

### 7.3 Dịch vụ, Thư viện ảnh & Danh mục
| Nhóm | Method & Endpoints | Quyền |
| :--- | :--- | :--- |
| **Services** (`/api/services`) | `GET /`, `GET /:id` (Public)<br>`GET /admin/all`, `GET /admin/:id`, `POST /admin`, `PUT /admin/reorder`, `PUT /admin/:id`, `PATCH /admin/:id/toggle-active`, `DELETE /admin/:id` | Public / Admin |
| **Galleries** (`/api/galleries`) | `GET /`, `GET /:id`, `GET /:id/share` (Public)<br>`GET /admin/all`, `GET /admin/:id`, `POST /admin`, `PUT /admin/reorder`, `PUT /admin/:id`, `PATCH /admin/:id/toggle-active`, `DELETE /admin/:id`, `POST /admin/:id/refresh-images` | Public / Admin |
| **Categories** (`/api/categories`) | `GET /` (Public)<br>`POST /admin`, `PUT /admin/reorder`, `PUT /admin/:id`, `DELETE /admin/:id` | Public / Admin |

### 7.4 Nội dung Website, Mẫu Hợp đồng, Ngày nghỉ, Tài khoản & Tiện ích
| Nhóm | Method & Endpoints | Quyền |
| :--- | :--- | :--- |
| **Website & Templates** (`/api/website`) | `GET /images`, `GET /site-lock`, `GET /payment-qr` (Public)<br>`GET /admin/images`, `POST /admin/images`, `PUT /admin/images/:id`, `PATCH /admin/images/:id/toggle`, `DELETE /admin/images/:id`, `POST /admin/payment-qr`<br>`GET /admin/contract-templates`, `GET /admin/contract-templates/:id/download`, `POST /admin/contract-templates`, `PATCH /admin/contract-templates/:id`, `DELETE /admin/contract-templates/:id`<br>`POST /admin/site-lock` (Super Admin only) | Public / Admin / Super Admin |
| **Banners** (`/api/banners`) | `GET /` (Public)<br>`GET /admin/all`, `POST /admin`, `PUT /admin/reorder`, `PUT /admin/:id`, `PATCH /admin/:id/toggle`, `DELETE /admin/:id` | Public / Admin |
| **Holidays** (`/api/holidays`) | `GET /` (Public)<br>`POST /`, `PUT /:id`, `DELETE /:id`, `POST /seed` | Public / Admin |
| **Users** (`/api/users`) | `GET /admin/customers`, `GET /admin/customers/search`, `GET /admin/customers/:id`, `PATCH /admin/customers/:id/toggle-active`<br>`GET /admin/accounts`, `POST /admin/accounts`, `PATCH /admin/accounts/:id/toggle-active`, `DELETE /admin/accounts/:id` (Super Admin only) | Admin / Super Admin |
| **Dashboard** (`/api/dashboard`) | `GET /admin/overview` | Admin |
| **Upload & Proxy** (`/api/upload`) | `POST /image` (Admin, ≤ 20 MB → Cloudinary), `GET /drive-proxy/:fileId` (Public proxy ảnh Drive có validate `fileId`/`sz`) | Admin / Public |
| **Contacts** (`/api/contacts`) | `POST /send-otp`, `POST /verify-otp`, `POST /` | Public |
| **AI Chat** (`/api/ai-chat`) | `POST /` (Rate limit 20 tin/phút/IP, fallback `gemini-flash-latest` → `gemini-2.5-flash` → `gemini-2.0-flash`) | Public |

---

## 8. Danh Mục Tuyến Đường & Màn Hình Giao Diện (Frontend)

### 8.1 Phân hệ Khách hàng (`CustomerLayout`)
* **Công khai:** `/` (`Home`), `/about` (`About`), `/services` (`Services`), `/services/:id` (`ServiceDetail`), `/galleries` (`Galleries`), `/galleries/:id` (`GalleryDetail`), `/album/:id` (chuyển hướng chia sẻ), `/booking` (`Booking`), `/booking/confirm` (`BookingConfirm`), `/track-booking` (`GuestOrderLookup`), `/contact` (`Contact`), `/faq` (`FAQ`), `/refund-policy` (`RefundPolicy`), `/contract-review/:bookingId` (`ContractReview`).
* **Xác thực:** `/login`, `/register`, `/forgot-password`.
* **Khách hàng đã đăng nhập:** `/customer/profile` (`Profile`), `/customer/my-bookings` (`MyBookings`), `/customer/my-bookings/:id` (`BookingDetail`).
* **Hệ thống:** `/maintenance` (`MaintenancePage`), `*` (`NotFound`).

### 8.2 Phân hệ Quản trị (`AdminLayout`)
* `/admin` → tự động chuyển hướng sang `/admin/dashboard`
* `/admin/dashboard` (`AdminDashboard`) — Tổng quan doanh thu & đơn hàng
* `/admin/timetable` (`AdminTimetable`) — Thời khóa biểu lịch chụp 7 ngày
* `/admin/orders` (`AdminOrders`) — Danh sách đơn, lọc, chốt cọc & cài đặt QR thanh toán Studio
* `/admin/orders/:id` (và alias `/admin/orders/:id/contract`) (`AdminOrderDetail`) — Chỉnh sửa đơn & Live PDF Preview hợp đồng
* `/admin/orders/create` (`CreateOrder`) — Tạo đơn đặt hộ & xem trước hợp đồng nháp
* `/admin/contract-templates` (`AdminContractTemplates`) — Quản lý mẫu hợp đồng DOCX/XLSX
* `/admin/galleries`, `/admin/galleries/create`, `/admin/galleries/edit/:id` (`AdminGalleries`, `GalleryForm`)
* `/admin/services`, `/admin/services/add`, `/admin/services/edit/:id` (`AdminServices`, `ServiceForm`)
* `/admin/categories/:type` (`AdminCategories`) — Quản lý danh mục `gallery` & `service`
* `/admin/banners` (`AdminBanners`), `/admin/holidays` (`AdminHolidays`)
* `/admin/customers` (`AdminCustomers`), `/admin/accounts` (`AdminAccountsList`), `/admin/profile` (`AdminProfile`)
* `/admin/website/home-images`, `/admin/website/about-images`, `/admin/website/gallery-images` (`AdminWebsiteImages`)

---

## 9. Cơ Chế Bảo Mật & Kiểm Soát Truy Cập

* **Xác thực mật khẩu & OTP:** Mật khẩu băm bằng `bcryptjs` (salt rounds = 10) và kiểm tra chính sách độ mạnh (`PASSWORD_REGEX`: 8–16 ký tự gồm chữ thường, chữ hoa, số và ký tự đặc biệt). Mọi thao tác nhạy cảm (đăng ký, quên mật khẩu, đổi mật khẩu khách, đổi email, đặt lịch khách vãng lai) đều bắt buộc xác thực **OTP 4 số còn hiệu lực** (TTL 5 phút trong MongoDB) ngay tại backend trước khi ghi dữ liệu.
* **Phân quyền 3 cấp (RBAC):** `CUSTOMER` < `ADMIN` (xác thực lại từ DB trong `verifyAdmin` để chặn ngay tài khoản bị khóa) < `SUPER_ADMIN` (cấu hình qua biến môi trường, độc quyền xóa tài khoản Admin và bật/tắt `SiteLock`).
* **Bảo mật Client & Chống lỗ hổng phổ biến:**
  * Không lưu mật khẩu dạng plaintext trong `localStorage` (trang Đăng nhập chỉ cho phép ghi nhớ email).
  * Escape HTML trước khi render Markdown trong `AIChatWidget` để chống XSS.
  * Escape ký tự đặc biệt RegExp khi tìm kiếm khách hàng; kiểm tra `ObjectId.isValid` trên các route `:id`; kiểm tra định dạng `fileId`/`sz` trên Drive proxy để chống SSRF/request bất hợp lệ; ẩn hoàn toàn dữ liệu cá nhân (PII) trên các API lịch công khai (`studio-busy-slots`, `public-schedule`).
  * Quét bí mật tự động bằng **Gitleaks** trên toàn bộ lịch sử Git trong quy trình CI.

---

## 10. Cài Đặt, Biến Môi Trường, Docker & CI/CD

### 10.1 Yêu cầu môi trường
* **Node.js:** `>= 20.19.0` (khuyến nghị Node.js 22 LTS).
* **MongoDB:** Local hoặc MongoDB Atlas.
* **LibreOffice:** Cài đặt LibreOffice Writer & Calc trên Windows local để xuất PDF hợp đồng (backend tự dò `soffice.exe` hoặc đọc `LIBREOFFICE_PATH`). Trên production/Render sử dụng sẵn `Dockerfile` gốc dự án.

### 10.2 Cấu hình biến môi trường
* **Backend (`backend/.env` — tham khảo [`backend/.env.example`](backend/.env.example)):**
  * Bắt buộc: `PORT`, `MONGO_URI`, `JWT_SECRET`, `FRONTEND_URL`, `BACKEND_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `RESEND_API_KEY`, `EMAIL_FROM`.
  * Tích hợp dịch vụ: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_DRIVE_ROOT_FOLDER_ID`, `GEMINI_API_KEY`, `OSRM_ROUTER_URL`, `STUDIO_ORIGIN_LAT`, `STUDIO_ORIGIN_LON`, `LIBREOFFICE_PATH`, `MONGODB_DNS_SERVERS`.
* **Frontend (`frontend/.env` — tham khảo [`frontend/.env.example`](frontend/.env.example)):**
  * `VITE_API_URL=http://localhost:5000/api`
  * `VITE_ENV=development`
  * `VITE_ZALO_PHONE`, `VITE_ZALO_URL`, và tùy chọn `VITE_SHARE_BASE_URL`.

### 10.3 Khởi chạy local
```bash
# 1. Cài đặt dependencies
cd backend && npm install
cd ../frontend && npm install

# 2. Khởi động Backend (Port 5000)
cd backend && npm run dev

# 3. Khởi động Frontend (Port 5173)
cd frontend && npm run dev
```

### 10.4 Triển khai Docker & CI/CD
* **Docker Production (`Dockerfile`):** Base image `node:22-bookworm-slim`, cài sẵn `libreoffice-calc`, `libreoffice-writer`, `fonts-liberation`, `fonts-noto-core`, cài đặt `npm ci --omit=dev` và chạy trên port `5000`.
* **GitHub Actions CI (`.github/workflows/ci.yml`):** Tự động chạy trên mỗi lần push/PR vào `main` gồm 3 job độc lập:
  1. `backend-checks`: `npm ci` → ESLint backend → `npm run test:coverage`.
  2. `frontend-checks`: `npm ci` → ESLint frontend → `npm run test:coverage` → `npm run build`.
  3. `secret-scan`: Quét toàn bộ lịch sử commit với `Gitleaks v8.21.2`.

---

## 11. Kết Quả Kiểm Thử, Phân Tích Tĩnh & Build Thực Đo

Kết quả đo đạc thực tế trên nhánh chốt chức năng sau đợt rà soát toàn diện mã nguồn (Audit Final):

| Hạng mục kiểm tra | Lệnh thực thi | Kết quả thực đo |
| :--- | :--- | :--- |
| **Backend ESLint** | `eslint --config backend/eslint.config.js backend/` | **0 errors, 0 warnings** |
| **Backend Unit Tests** | `cd backend && npm run test:coverage` | **38/38 passed** — 7 test suites (`travelPricing`, `authMiddleware`, `contractAndQr`, `contractTemplateFilename`, `galleryShare`, `adminCreateBooking`, `authAndBookingAudit`) |
| **Backend Coverage (các file được kiểm thử)** | Node Test Runner `--experimental-test-coverage` | **47.23% lines / 54.99% branches / 40.00% funcs** (trong đó `bookingCode.js`: 100%, `qrCode.js`: 100%, `travelPricing.js`: 98.47%, `googleDriveService.js`: 67.36%, `authMiddleware.js`: 65.03%, `galleryController.js`: 55.09%) |
| **Frontend Unit Tests** | `cd frontend && npm run test:coverage` | **5/5 passed** — **92.16% lines / 81.19% branches / 95.83% funcs** (`shootingLocations.js`: 100%, `bookingStatus.js`: 95.03%, `lunarSolar.js`: 84.62%) |
| **Frontend ESLint** | `cd frontend && npm run lint` | **0 errors**, **0 `no-unused-vars` warnings** (chỉ còn 53 cảnh báo gợi ý tối ưu React 19 hooks) |
| **Frontend Production Build** | `cd frontend && npm run build` (`vite build`) | **Thành công** — 3.114 modules, bundle JS `2,117.94 kB` (gzip `606.38 kB`), CSS `28.10 kB` (gzip `5.97 kB`) |

---

## Bản Quyền
Dự án được xây dựng phục vụ Khóa Luận Tốt Nghiệp ngành Kỹ thuật Phần mềm (HCMUTE) và hoạt động vận hành thực tế của **Cao Hiển Studio**.
