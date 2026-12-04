const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const PizZip = require("pizzip");
const { generateQrDataUrl } = require("../utils/qrCode");
const { validateTemplateBuffer } = require("../services/contractTemplateService");

const createMinimalDocxBuffer = (bodyXml) => {
  const zip = new PizZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>${bodyXml}</w:body>
    </w:document>`,
  );
  return zip.generate({ type: "nodebuffer" });
};

test("generateQrDataUrl tạo ảnh PNG dạng base64 data URL hợp lệ", async () => {
  const dataUrl = await generateQrDataUrl("https://caohienstudio.vn/contract-review/123?token=abc");
  assert.ok(dataUrl.startsWith("data:image/png;base64,"));
  assert.ok(dataUrl.length > 200);
});

test("validateTemplateBuffer (XLSX): nhận diện chế độ PLACEHOLDER hợp lệ", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("HopDong");
  ws.getCell("A1").value = "Khách hàng:";
  ws.getCell("B1").value = "{customer_name}";
  ws.getCell("B2").value = "{{total_amount}}";
  const buffer = await wb.xlsx.writeBuffer();

  const res = await validateTemplateBuffer(Buffer.from(buffer), "xlsx");
  assert.equal(res.mode, "PLACEHOLDER");
});

test("validateTemplateBuffer (XLSX): tự nhận diện nhãn tiếng Việt ở chế độ AUTO_LABEL", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("HopDong");
  ws.getCell("A2").value = "Họ và tên:";
  ws.getCell("B2").value = "";
  ws.getCell("A3").value = "Số điện thoại:";
  ws.getCell("A4").value = "Tổng tiền:";
  ws.getCell("A6").value = "STT";
  ws.getCell("B6").value = "Nội dung";
  ws.getCell("C6").value = "Thành tiền";
  const buffer = await wb.xlsx.writeBuffer();

  const res = await validateTemplateBuffer(Buffer.from(buffer), "xlsx");
  assert.equal(res.mode, "AUTO_LABEL");
  assert.equal(res.fieldMapping.fields.customer_name, "B2");
  assert.equal(res.fieldMapping.fields.customer_phone, "B3");
  assert.equal(res.fieldMapping.table.startRow, 7);
});

test("validateTemplateBuffer (XLSX - ca lỗi): từ chối placeholder không hỗ trợ và file trống", async () => {
  const wbBadTag = new ExcelJS.Workbook();
  wbBadTag.addWorksheet("HopDong").getCell("A1").value = "{unknown_tag}";
  const bufBadTag = await wbBadTag.xlsx.writeBuffer();
  await assert.rejects(
    () => validateTemplateBuffer(Buffer.from(bufBadTag), "xlsx"),
    /Placeholder chưa hỗ trợ: unknown_tag/,
  );

  const wbEmpty = new ExcelJS.Workbook();
  wbEmpty.addWorksheet("HopDong").getCell("A1").value = "Nội dung bất kỳ";
  const bufEmpty = await wbEmpty.xlsx.writeBuffer();
  await assert.rejects(
    () => validateTemplateBuffer(Buffer.from(bufEmpty), "xlsx"),
    /Không tự nhận diện được trường họ tên/,
  );
});

test("validateTemplateBuffer (DOCX): chấp nhận placeholder hợp lệ và chặn placeholder sai / thiếu", async () => {
  const validDocx = createMinimalDocxBuffer(
    "<w:p><w:r><w:t>Khách hàng: {customer_name} - Ngày chụp: {shoot_date} - Tổng: {total_amount}</w:t></w:r></w:p>",
  );
  await assert.doesNotReject(() => validateTemplateBuffer(validDocx, "docx"));

  const badTagDocx = createMinimalDocxBuffer(
    "<w:p><w:r><w:t>Khách hàng: {customer_name} {invalid_field}</w:t></w:r></w:p>",
  );
  await assert.rejects(
    () => validateTemplateBuffer(badTagDocx, "docx"),
    /Placeholder chưa hỗ trợ: invalid_field/,
  );

  const noTagDocx = createMinimalDocxBuffer(
    "<w:p><w:r><w:t>Hợp đồng không có placeholder</w:t></w:r></w:p>",
  );
  await assert.rejects(
    () => validateTemplateBuffer(noTagDocx, "docx"),
    /cần có ít nhất một placeholder/,
  );
});

test("validateTemplateBuffer (ca lỗi): từ chối buffer hỏng không phải ZIP/DOCX", async () => {
  await assert.rejects(
    () => validateTemplateBuffer(Buffer.from("not-a-valid-zip-file"), "docx"),
    /Template không hợp lệ/,
  );
});
