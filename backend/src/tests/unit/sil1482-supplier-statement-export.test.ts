// SIL-1482 (EXP-02) — bảng kê NCC xuất Excel: (A) không chèn dữ liệu lạ khi
// id sổ cái (expenses.id) va chạm trip_expenses.id — biển số/tuyến của chuyến
// khác không được vào file; (B) mẫu bên NCC — NCC là bên CUNG CẤP dịch vụ,
// Silver Sea là bên THUÊ dịch vụ (AR giữ nguyên); (C) VAT theo thuế chứng từ
// TỰ MANG — nguồn không có thuế thì ô thuế TRỐNG, không bịa suất 8% (luật
// 0-vs-missing). Preview = workbook: dòng không định danh không gộp, ô thiếu
// nguồn để trống. Backend unit = không import db → source-scan wiring (pattern
// debit-note-live-bks / lcl-gop-hang-money-wiring).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');
const templated = read('../../services/billing-export-templated-xlsx.service.ts');
const shared = read('../../services/billing-export-shared.service.ts');
const draft = read('../../services/billing-document-draft.service.ts');

const supplierFn = () => draft.slice(
  draft.indexOf('async function buildSupplierPaymentLines'),
  draft.indexOf('type ContainerRenderInfo'),
);
const introBlock = () => templated.slice(
  templated.indexOf('const apRoles = perspective'),
  templated.indexOf('for (const item of introRows)'),
);
const vatBlock = () => templated.slice(
  templated.indexOf('const vatDeclared = doc.lines.some'),
  templated.indexOf('const customerName ='),
);
const totalsBlock = () => templated.slice(
  templated.indexOf("ws.getCell(subtotalRow, 1).value = 'CỘNG'"),
  templated.indexOf('ws.getCell(wordsRow'),
);

// ─── (A) Dữ liệu lạ: biển số 15H-174.23 + tuyến KCN Đồng Văn từ chuyến khác ──

test('dòng khấu hao NCC khai báo renderData TRỐNG — biển số/tuyến/mã = null khi nguồn không có', () => {
  assert.match(supplierFn(), /renderData:\s*\{\s*truckPlate:\s*null,\s*vehicleType:\s*null,\s*documentCode:\s*null\s*\}/);
  assert.match(supplierFn(), /routeName:\s*null,\s*containerNumbers:\s*null/);
});

test('enrich: bên AP không tra trip_expenses theo sourceId sổ cái — va chạm id không còn gắn biển số/tuyến lạ', () => {
  // AP: sourceId dòng khấu hao NCC là id bảng expenses — bảng trip_expenses
  // không bao giờ là nguồn hợp lệ của nó.
  assert.match(shared, /const expenseIds = perspective === 'AP' \? \[\] : Array\.from\(new Set\(normalizedLines/);
  // AR giữ luật sửa dòng phí legacy (sourceId = trip_expenses.id).
  assert.match(shared, /\.from\(s\.tripExpenses\)/);
  assert.match(shared, /if \(doc\.entityType === 'VENDOR'\) return 'AP';/);
});

test('documentCode: bản khai null giữ trống — `??` không trám mã từ bảng sai khi id va chạm', () => {
  assert.match(shared, /const stampedDocumentCode = liveLine\.renderData\?\.documentCode;/);
  assert.match(shared, /documentCode: stampedDocumentCode !== undefined \? stampedDocumentCode : documentCode,/);
});

test('renderColumnValue: dòng không có định danh nguồn → biển số/tuyến/điểm đi về TRỐNG', () => {
  assert.match(shared, /case 'truckPlate': return data\.truckPlate \?\? null;/);
  assert.match(shared, /case 'vehicleType': return data\.vehicleType \?\? null;/);
  assert.match(shared, /case 'origin': return data\.origin \?\? routeParts\?\.origin \?\? null;/);
  assert.match(shared, /case 'routeName': return line\.routeName \?\? null;/);
});

test('preview = workbook: dòng không định danh không gộp — mỗi khoản mục giữ một dòng', () => {
  // Nguồn không có dữ kiện "cùng chuyến" thì không được đoán chúng là một
  // chuyến (gộp sẽ mất diễn giải của các dòng sau).
  assert.match(templated, /const canGroup = \(line\.sourceType === 'TRIP' \|\| line\.sourceType === 'EXPENSE'\)\s*&& keyParts\.some\(\(part\) => part !== ''\);/);
});

// ─── (B) Đảo vai trò: mẫu bên NCC ───────────────────────────────────────────

test('vai trò bên NCC (AP): NCC = BÊN CUNG CẤP, Silver Sea = BÊN THUÊ; AR giữ nguyên', () => {
  const intro = introBlock();
  assert.match(intro, /\? 'BÊN B \(BÊN CUNG CẤP DỊCH VỤ\): \{customerName\}' : 'BÊN A \(BÊN THUÊ DỊCH VỤ\): \{customerName\}'/);
  assert.match(intro, /\? 'BÊN A \(BÊN THUÊ DỊCH VỤ\): \{issuerName\}' : 'BÊN B \(BÊN CUNG CẤP DỊCH VỤ\): \{issuerName\}'/);
  // Ghép vai theo cấu trúc hợp đồng (A = thuê, B = cung cấp) — câu đối chiếu
  // "Bên B đã hoàn thành cung cấp/thực hiện cho Bên A" đúng cả hai chiều.
  assert.match(intro, /Bên B đã hoàn thành cung cấp\/thực hiện cho Bên A/);
});

// ─── (C) VAT theo nguồn — không bịa suất 8% ─────────────────────────────────

test('VAT theo nguồn: không còn *0.08 / nhãn "THUẾ GTGT 8%" chết cứng', () => {
  assert.doesNotMatch(templated, /\*0\.08/);
  assert.doesNotMatch(templated, /THUẾ GTGT 8%/);
  const vat = vatBlock();
  assert.match(vat, /const vatDeclared = doc\.lines\.some\(\(line\) => !line\.excluded && line\.taxAmount != null\);/);
  assert.match(vat, /const vatAmount = vatDeclared \? documentVatTotals\(doc\.lines\)\.tax : 0;/);
  assert.match(vat, /const grandTotal = amountSubtotal \+ vatAmount;/);
  // Nhãn suất lấy từ thuế suất chứng từ tự mang — nguồn không mang thì không
  // khẳng định suất.
  assert.match(vat, /const vatLabel = vatDeclared/);
  assert.match(vat, /line\.vatRate != null/);
});

test('nguồn không có thuế → ô thuế TRỐNG (nhãn + giá trị + biến mẫu); nguồn có thuế → thuế tổng chứng từ', () => {
  const totals = totalsBlock();
  assert.match(totals, /ws\.getCell\(vatRow, 1\)\.value = vatLabel;/);
  assert.match(totals, /if \(vatDeclared\) \{\s*ws\.getCell\(vatRow, amountIdx\)\.value = vatAmount;/);
  assert.doesNotMatch(totals, /\*0\.08/);
  // Tổng thanh toán = CỘNG + ô thuế (ô trống = 0) — không nhân suất.
  assert.match(totals, /\$\{subtotalRow\}\+\$\{colLetter\(amountIdx\)\}\$\{vatRow\}/);
  assert.match(templated, /vatAmount: vatDeclared \? vatAmount\.toLocaleString\('en-US'\) : '',/);
});
