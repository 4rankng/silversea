// SIL-1511 (LCL-03) — tariff identity binding: ONE customer+route identity
// across the tariff save, the tariff list/grid and the quote lookup.
//
// QA repro (board 2060): Admin saved a 15T tariff on the 'KCN ĐÔNG VĂN,
// HÀ NAM' option; the saved row's grid rendered 'KCN Đồng Văn, Ninh Bình'
// and the CUS quote answered 'khách hàng #76, tuyến #9 — cần nhập tay' —
// the route mapping read as broken and the needed record was unnamed.
// Pins (source wiring — the label law itself is pinned behaviorally in
// shared/src/master-data-label.test.ts, the picker→save→grid fixture in
// frontend/src/pages/config/PricingTablesConfigPage.sil1511-route-identity.test.tsx):
//   1. the save binds the route-id (schema + crud mount) and the quote keys
//      BOTH record lookups on the SAME ids — a tariff saved on route A is
//      found for route A and never for a same-name sibling;
//   2. the missing-record diagnostics name the record by business identity
//      (shared label law) and lead to the edit action;
//   3. the name matcher refuses positional first-hits on same-name routes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');

const engine = read('../../services/freight-pricing-engine.service.ts');
const quotationService = read('../../services/quotation.service.ts');
const quotationImport = read('../../services/quotation-import.service.ts');
const pricingCrud = read('../../routes/config/catalog-crud.routes.ts');
const sharedSchemas = read('../../../../shared/src/schemas/index.ts');

describe('SIL-1511 — save và quote dùng cùng khóa route-id', () => {
  test('bảng giá lưu route-id từ request (id-binding ở schema + crud mount)', () => {
    const schema = sharedSchemas.match(/export const pricingTableSchema = z\.object\(\{[\s\S]*?\n\}\);/)?.[0] ?? null;
    assert.ok(schema, 'pricingTableSchema phải còn định nghĩa trong shared schemas');
    assert.match(schema, /customerId: z\.coerce\.number\(\)\.int\(\)\.positive\(\)/);
    assert.match(schema, /routeId: z\.coerce\.number\(\)\.int\(\)\.positive\(\)/);
    assert.match(pricingCrud, /createCrudRouter\(s\.pricingTables, pricingTableSchema/);
  });

  test('quote lookup key cả điều khoản lẫn bảng giá theo ĐÚNG customer-id + route-id đã lưu', () => {
    // Save on route A → resolveFreightRate(customer, A) reads BOTH records by
    // eq(id) — never by name/label/position (two 'KCN Đồng Văn' routes must
    // never swap rows).
    assert.match(engine, /eq\(s\.freightRateTerms\.customerId, customerId\)/);
    assert.match(engine, /eq\(s\.freightRateTerms\.routeId, routeId\)/);
    assert.match(engine, /eq\(s\.pricingTables\.customerId, customerId\)/);
    assert.match(engine, /eq\(s\.pricingTables\.routeId, routeId\)/);
  });
});

describe('SIL-1511 — chẩn đoán nêu tên nghiệp vụ + dẫn tới thao tác sửa', () => {
  test('thiếu điều khoản: tên KH + tuyến theo identity law, kèm lead sửa', () => {
    assert.match(engine, /operationalName\(s\.customers\.shortName, s\.customers\.name\)/);
    assert.match(engine, /identityLabel\(missedRoute, routeRows\)/);
    assert.match(engine, /bổ sung tại danh mục Điều khoản cước theo tuyến/);
    // Raw ids survive ONLY as the documented no-row fallback (a row that no
    // longer exists has no business identity left to name).
    assert.match(engine, /\$\{missedCustomer\?\.name\?\.trim\(\) \|\| `khách hàng #\$\{customerId\}`\}/);
    assert.match(engine, /\$\{missedRoute \? identityLabel\(missedRoute, routeRows\) : `#\$\{routeId\}`\}/);
  });

  test('thiếu giá gốc cũng dẫn tới thao tác sửa (danh mục Bảng giá cước)', () => {
    assert.match(engine, /Thiếu giá gốc cho \$\{priceClassCode\} — cần nhập tay \(bổ sung tại danh mục Bảng giá cước\)/);
  });

  test('probe xem trước + lưới báo giá mang cùng identity law', () => {
    assert.match(quotationService, /const routeLabels = identityLabels\(/);
    assert.match(quotationService, /routeName: routeLabels\.get\(route\.routeId\) \?\? route\.routeName/);
    assert.match(quotationService, /Nhà máy \$\{site\.displayName/);
    assert.match(quotationService, /khách hàng \$\{customer\?\.name/);
  });
});

describe('SIL-1511 — trình khớp tên import: không bắt tuyến theo vị trí', () => {
  test('trùng tên (Đồng Văn Hà Nam vs Ninh Bình) → báo mâu thuẫn nêu danh sách, không chọn bừa', () => {
    // The old matcher chain (`pool.find(exact) ?? pool.find(substring)`) bound
    // whichever same-name row the query returned first.
    assert.doesNotMatch(quotationImport, /return pool\.find/);
    assert.match(quotationImport, /const exact = pool\.filter\(\(entry\)/);
    assert.match(quotationImport, /if \(hits\.length > 1\) return \{ kind: 'ambiguous', candidates: hits \}/);
    assert.match(quotationImport, /Nhiều tuyến khớp/);
    assert.match(quotationImport, /Nhiều khách hàng khớp/);
    // The confirmed match surfaces under the identity label, not the raw name.
    assert.match(quotationImport, /matchedRouteName = identityLabel\(match, routes\)/);
  });
});
