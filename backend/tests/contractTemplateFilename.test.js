const test = require("node:test");
const assert = require("node:assert/strict");
const { _normalizeFilename: normalizeFilename } = require("../controllers/contractTemplateController");

test("normalizeFilename: khôi phục đúng tên file tiếng Việt bị giải mã nhầm latin1 (mojibake)", () => {
  const utf8Name = "Hợp đồng chụp ảnh cưới truyền thống.docx";
  const mojibake = Buffer.from(utf8Name, "utf8").toString("latin1");
  assert.notEqual(mojibake, utf8Name);
  assert.equal(normalizeFilename(mojibake), utf8Name);
});

test("normalizeFilename: giữ nguyên tên file UTF-8 hợp lệ, kể cả tên chỉ có dấu trong dải Latin-1", () => {
  assert.equal(normalizeFilename("Hợp đồng chụp ảnh.docx"), "Hợp đồng chụp ảnh.docx");
  assert.equal(normalizeFilename("Báo giá.docx"), "Báo giá.docx");
  assert.equal(normalizeFilename("contract-template.xlsx"), "contract-template.xlsx");
});

test("normalizeFilename: chuẩn hóa chuỗi NFD (macOS) về NFC và xử lý đầu vào rỗng", () => {
  const nfd = "Hợp đồng lễ gia tiên.xlsx".normalize("NFD");
  assert.equal(normalizeFilename(nfd), "Hợp đồng lễ gia tiên.xlsx");
  assert.equal(normalizeFilename(""), "");
  assert.equal(normalizeFilename(null), "");
});
