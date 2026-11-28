// SIL-1350 (KB Ch.2 §2.4.3, K2.107) — GET /api/shipments/debit-summary đọc
// THIẾU phụ phí trên Lô 1 của nhóm ghép doanh thu: F-2 để kênh override
// (trip_financial_state.revenue) thắng, mà stamp của merge chỉ mang mặt
// CƯỚC đã định giá lại — phụ phí dầu vẫn nằm trên chân snapshot (ô Phụ ps
// cả 2 bảng đọc), nên freightAuto/receivableTotal của Lô 1 mất phụ phí
// (LG28-E2E-LCL1: 1.200.000 thay vì 1.520.000; W4A-LCL-06: 0 thay vì
// 506.714) trong khi debit-merge + chot-debit trả đúng. Fix: pure rule
// trả surchargeAddend ở NHÁNH override-thắng; dải cộng addend vào
// freightAuto (receivableTotal cộng theo freightAuto). Lô KHÔNG thuộc diện
// (không nhóm doanh thu, không dấu xác nhận) giữ behavior byte-for-byte.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveLclFreight } from '../../services/lcl-effective-freight';

const here = dirname(fileURLToPath(import.meta.url));
const summarySource = readFileSync(join(here, '../../services/shipment-debit-summary.service.ts'), 'utf8');
const loaderSource = readFileSync(join(here, '../../services/revenue-override-read.service.ts'), 'utf8');

describe('SIL-1350 — merged Lô 1 surcharge parity (pure rule)', () => {
  it('LG28-E2E-LCL1: override cước 1.200.000 + phụ phí snapshot 320.000 → freight 1.520.000', () => {
    const out = effectiveLclFreight({
      snapshotChannel: { total: 1_520_000, surcharge: 320_000, formulaNote: null },
      override: { total: 1_200_000, reason: 'Ghép cước thu khách — Lô 1 giữ 100% cước thu nhóm (bảng giá khách × tuyến × C20, ngày 2026-11-18)', stamped: true },
      revGroupId: 'REV-GROUP-1',
      revGroupOrder: 1,
      revPrincipalRef: 'LG28-E2E-LCL1',
      cargoMode: 'LCL',
    });
    // The cước face stays the override's; the fuel face rides OUT as the addend.
    assert.equal(out.value, 1_200_000);
    assert.equal(out.surchargeAddend, 320_000);
    // The parity target: freightAuto = value + addend = debit-merge's
    // revenue.tong (cuoc 1.200.000 + phuPhi 320.000).
    assert.equal(out.value + out.surchargeAddend, 1_520_000);
  });

  it('W4A-LCL-06: override cước 0 (computed, not cited) + phụ phí 506.714 → freight 506.714', () => {
    const out = effectiveLclFreight({
      snapshotChannel: { total: 506_714, surcharge: 506_714, formulaNote: null },
      override: { total: 0, reason: 'Chọn loại xe tính cước thu khách — Xe C20', stamped: true },
      revGroupId: 'REV-GROUP-2',
      revGroupOrder: 1,
      cargoMode: 'LCL',
    });
    // A typed 0 with a real stamp is a VALUE (D02) — the addend still rides.
    assert.equal(out.value, 0);
    assert.equal(out.surchargeAddend, 506_714);
    assert.equal(out.value + out.surchargeAddend, 506_714);
  });

  it('lô KHÔNG gộp bất biến: LG28-E2E-FCL1 (FCL) — total đã gồm phụ phí, addend 0', () => {
    const out = effectiveLclFreight({
      snapshotChannel: { total: 4_462_000, surcharge: 0, formulaNote: null },
      override: null,
      revGroupId: null,
      revGroupOrder: null,
      cargoMode: 'FCL',
    });
    assert.equal(out.value, 4_462_000);
    assert.equal(out.surchargeAddend, 0);
  });

  it('lô KHÔNG gộp bất biến: LG28-LCL-01 (LCL không nhóm, không stamp) — snapshot thắng, addend 0 (không cộng đúp)', () => {
    const out = effectiveLclFreight({
      // The snapshot total ALREADY carries its surcharge — the addend must
      // stay 0 or the receivable would double-count the fuel face.
      snapshotChannel: { total: 2_106_000, surcharge: 210_600, formulaNote: null },
      override: null,
      revGroupId: null,
      revGroupOrder: null,
      cargoMode: 'LCL',
    });
    assert.equal(out.value, 2_106_000);
    assert.equal(out.surchargeAddend, 0);
  });

  it('lô phụ (order > 1) đọc 0₫ đúng luật — không cộng phụ phí vào mặt 0', () => {
    const out = effectiveLclFreight({
      snapshotChannel: { total: 1_520_000, surcharge: 320_000, formulaNote: null },
      override: { total: 1_200_000, reason: 'Ghép cước cùng Bill LG28-E2E-LCL1', stamped: true },
      revGroupId: 'REV-GROUP-1',
      revGroupOrder: 2,
      cargoMode: 'LCL',
    });
    assert.equal(out.value, 0);
    assert.equal(out.surchargeAddend, 0);
  });

  it('stamp awaiting-reprice đọc UNSET — addend 0 (không cộng phụ phí vào Chưa xác định)', () => {
    const out = effectiveLclFreight({
      snapshotChannel: { total: 320_000, surcharge: 320_000, formulaNote: null },
      override: { total: 0, reason: 'Tách khỏi nhóm ghép — chờ định giá lại', stamped: true },
      revGroupId: null,
      revGroupOrder: null,
      cargoMode: 'LCL',
    });
    assert.equal(out.value, null);
    assert.equal(out.surchargeAddend, 0);
  });
});

describe('SIL-1350 wiring — dải debit-summary + kênh snapshot (source pins)', () => {
  it('dải cộng addend vào freightAuto trên kênh auto (ô nhập đè giữ nguyên mặt nhập tay)', () => {
    assert.match(summarySource, /const autoFreight = effectiveFreight\.value == null\r?\n\s*\? null\r?\n\s*: effectiveFreight\.value \+ effectiveFreight\.surchargeAddend;/);
    assert.match(summarySource, /: autoFreight;/);
  });

  it('kênh snapshot đọc surchargeAmount cùng cặp dòng với totalAmount, qua K2.120 computed gate', () => {
    assert.match(loaderSource, /surchargeAmount: s\.freightRateSnapshots\.surchargeAmount/);
    assert.match(loaderSource, /rawSurcharge > 0 \|\| \(row\.fuelNormId !== 0 && row\.fuelPricePeriodId !== 0\)/);
    assert.match(loaderSource, /surcharge: tripLegSurcharge\.get\(lot\) \?\? 0/);
  });
});
