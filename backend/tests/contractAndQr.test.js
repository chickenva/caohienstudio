const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const PizZip = require("pizzip");
const { generateQrDataUrl } = require("../utils/qrCode");
const { validateTemplateBuffer, getLibreOfficeExecutable } = require("../services/contractTemplateService");
const { resolveGoogleCredentialsPath } = require("../services/googleDriveService");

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

test("getLibreOfficeExecutable: tự dò đường dẫn chuẩn Linux/Windows và bỏ qua đường dẫn Windows copy nhầm lên Linux", () => {
  assert.equal(
    getLibreOfficeExecutable({
      envPath: "",
      platform: "linux",
      existsSync: (candidate) => candidate === "/usr/bin/soffice",
    }),
    "/usr/bin/soffice",
  );

  assert.equal(
    getLibreOfficeExecutable({
      envPath: "C:/Program Files/LibreOffice/program/soffice.exe",
      platform: "linux",
      existsSync: (candidate) => candidate === "/usr/bin/soffice",
    }),
    "/usr/bin/soffice",
  );

  assert.equal(
    getLibreOfficeExecutable({
      envPath: "\"/custom/bin/soffice\"",
      platform: "linux",
      existsSync: (candidate) => candidate === "/custom/bin/soffice",
    }),
    "/custom/bin/soffice",
  );

  assert.equal(
    getLibreOfficeExecutable({
      envPath: "/missing/soffice",
      platform: "linux",
      existsSync: (candidate) => candidate === "/usr/bin/libreoffice",
    }),
    "/usr/bin/libreoffice",
  );

  assert.equal(
    getLibreOfficeExecutable({
      envPath: "",
      platform: "win32",
      existsSync: (candidate) => candidate === "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
    }),
    "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
  );
});

test("resolveGoogleCredentialsPath: tự fallback sang /etc/secrets trên Render Docker runtime", () => {
  assert.equal(
    resolveGoogleCredentialsPath("./google-service-account.json", (p) => p === "/etc/secrets/google-service-account.json"),
    "/etc/secrets/google-service-account.json",
  );

  assert.equal(
    resolveGoogleCredentialsPath("./google-service-account.json", (p) => p === "./google-service-account.json"),
    "./google-service-account.json",
  );

  assert.equal(
    resolveGoogleCredentialsPath("", (p) => p === "/etc/secrets/google-service-account.json"),
    "/etc/secrets/google-service-account.json",
  );
});
