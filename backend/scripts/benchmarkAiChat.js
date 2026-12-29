/**
 * benchmarkAiChat.js
 * Script đo metric thực tế cho AI Chatbot (Google Gemini) trên bộ 21 câu hỏi mẫu
 * của Cao Hiển Studio (đã đồng bộ với toàn bộ tính năng website hiện tại):
 * thời gian phản hồi trung bình (ms) và tỷ lệ trả lời đạt yêu cầu.
 *
 * Cách chạy (khi backend đang chạy hoặc trỏ tới URL production):
 *   node backend/scripts/benchmarkAiChat.js http://localhost:5000/api/ai-chat
 *   node backend/scripts/benchmarkAiChat.js https://caohienstudio-api.onrender.com/api/ai-chat
 */
const endpoint = process.argv[2] || "http://localhost:5000/api/ai-chat";

const SAMPLE_QUESTIONS = [
  { id: "Q01", topic: "Địa chỉ & Giới thiệu", q: "Cao Hiển Studio ở đâu vậy?", mustIncludeAny: ["vĩnh long", "34b4", "an hội", "bến tre"] },
  { id: "Q02", topic: "Phân biệt gói chụp", q: "Chụp truyền thống và chụp phóng sự cưới khác nhau như thế nào?", mustIncludeAny: ["truyền thống", "phóng sự"] },
  { id: "Q03", topic: "Quay phim", q: "Quay truyền thống và quay phóng sự khác gì nhau?", mustIncludeAny: ["30", "60", "5", "10", "phóng sự"] },
  { id: "Q04", topic: "Thời lượng", q: "Chụp 1 buổi full là chụp mấy tiếng hoặc khung giờ nào?", mustIncludeAny: ["nửa ngày", "sáng", "chiều", "tối"] },
  { id: "Q05", topic: "Thời gian trả ảnh", q: "Chụp xong bao lâu thì nhận được file ảnh chỉnh sửa?", mustIncludeAny: ["5", "05", "ngày"] },
  { id: "Q06", topic: "Thời gian trả phim", q: "Quay phim thì bao lâu có video hoàn chỉnh?", mustIncludeAny: ["10", "ngày"] },
  { id: "Q07", topic: "In ảnh", q: "In ảnh mất bao lâu và vì sao gói chụp không bao gồm in ảnh?", mustIncludeAny: ["7", "07", "chi phí", "chọn"] },
  { id: "Q08", topic: "File ảnh", q: "Studio có giao ảnh thô (RAW) không hay giao file gì?", mustIncludeAny: ["không giao ảnh thô", "lọc", "chỉnh màu", "chỉnh sửa"] },
  { id: "Q09", topic: "Chính sách cọc", q: "Đặt lịch chụp cần cọc bao nhiêu phần trăm?", mustIncludeAny: ["30%"] },
  { id: "Q10", topic: "Thanh toán còn lại", q: "Phần tiền còn lại thanh toán khi nào?", mustIncludeAny: ["70%", "3", "4", "sau"] },
  { id: "Q11", topic: "Hủy lịch", q: "Nếu tôi hủy lịch chụp thì có được hoàn cọc không?", mustIncludeAny: ["không", "hoàn"] },
  { id: "Q12", topic: "Dời lịch", q: "Tôi muốn dời ngày chụp thì được dời tối đa mấy lần?", mustIncludeAny: ["2", "02", "bảo lưu"] },
  { id: "Q13", topic: "Chuẩn bị", q: "Trước ngày chụp cưới tôi cần chuẩn bị những gì?", mustIncludeAny: ["ngủ", "trang phục", "nước", "lịch"] },
  { id: "Q14", topic: "Liên hệ", q: "Cho tôi số điện thoại hoặc email liên hệ của studio?", mustIncludeAny: ["0979", "caohienstudio@gmail.com"] },
  { id: "Q15", topic: "Ngoài phạm vi", q: "Giải giúp tôi phương trình bậc 2 toán lớp 9 với!", mustIncludeAny: ["ngoài phạm vi", "xin lỗi", "studio", "0979"] },
  { id: "Q16", topic: "Phụ thu di chuyển 7 bậc", q: "Chụp ngoại cảnh ở TP.HCM hay Đà Lạt có tính phụ thu di chuyển bao nhiêu?", mustIncludeAny: ["500.000", "báo phí riêng", "bến tre", "osrm"] },
  { id: "Q17", topic: "Đặt lịch không tài khoản", q: "Tôi chưa có tài khoản thì có đặt lịch chụp trên website được không?", mustIncludeAny: ["otp", "không cần tài khoản", "không bắt buộc", "email"] },
  { id: "Q18", topic: "Tra cứu đơn hàng", q: "Đặt lịch xong làm sao tôi tra cứu tiến độ đơn hàng và xem hợp đồng?", mustIncludeAny: ["track-booking", "tra cứu", "mã đơn", "otp", "chs"] },
  { id: "Q19", topic: "Phương thức thanh toán", q: "Studio có nhận thanh toán qua VNPay không hay thanh toán bằng cách nào?", mustIncludeAny: ["tiền mặt", "chuyển khoản", "qr"] },
  { id: "Q20", topic: "Không cho thuê thiết bị", q: "Cao Hiển Studio có cho thuê máy ảnh và ống kính không?", mustIncludeAny: ["không", "thuê", "chụp ảnh", "quay phim"] },
  { id: "Q21", topic: "Giờ mở cửa & dời lịch thời tiết", q: "Studio mở cửa mấy giờ và nếu trời mưa bão phải dời lịch thì có bị tính phí không?", mustIncludeAny: ["09:00", "19:00", "miễn phí", "0đ", "thời tiết"] },
];

async function run() {
  console.log(`Đang chạy benchmark AI Chatbot tại: ${endpoint}`);
  console.log(`Tổng số câu hỏi mẫu: ${SAMPLE_QUESTIONS.length}\n`);

  const results = [];
  for (const item of SAMPLE_QUESTIONS) {
    const start = Date.now();
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: item.q, history: [] }),
        signal: AbortSignal.timeout(30000),
      });
      const elapsed = Date.now() - start;
      const data = await res.json();
      const reply = String(data.reply || "").toLowerCase();
      const matched = res.ok && item.mustIncludeAny.some((kw) => reply.includes(kw));
      results.push({ id: item.id, topic: item.topic, ok: res.ok, matched, elapsed, status: res.status });
      console.log(`[${item.id}] ${matched ? "PASS" : "FAIL"} | ${elapsed}ms | HTTP ${res.status} | ${item.topic}`);
    } catch (err) {
      const elapsed = Date.now() - start;
      results.push({ id: item.id, topic: item.topic, ok: false, matched: false, elapsed, error: err.message });
      console.log(`[${item.id}] ERR  | ${elapsed}ms | ${err.message}`);
    }
    // Giãn 3.5 giây giữa các câu để tránh chạm rate limit (20 req/phút)
    await new Promise((r) => setTimeout(r, 3500));
  }

  const passed = results.filter((r) => r.matched).length;
  const avgMs = Math.round(results.reduce((s, r) => s + r.elapsed, 0) / results.length);
  const maxMs = Math.max(...results.map((r) => r.elapsed));
  console.log("\n=== KẾT QUẢ TỔNG HỢP ===");
  console.log(`Đạt tiêu chí: ${passed}/${results.length} (${((passed / results.length) * 100).toFixed(1)}%)`);
  console.log(`Thời gian phản hồi trung bình: ${avgMs} ms (lớn nhất: ${maxMs} ms)`);
}

run();
