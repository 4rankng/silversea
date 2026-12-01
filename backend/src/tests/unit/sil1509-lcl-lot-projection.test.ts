// SIL-1509 — the SAVED LCL lot's pricing projection rides the lot's OWN law
// (previewShipmentFreightRate: grounds → classifyLotPricingBasis → engine),
// never the trip-family cargo×weight lookup whose cargoTypeId gate answered
// the false 'Chọn loại hàng' gap on every reopened lot. Pins: missing grounds
// keep their named gaps (K2.24), a missing price is the SIL-933 answer naming
// the class (thiếu giá ≠ 0 ₫), the engine's AUTO answer projects READY money.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { lotFreightPricingProjection } from '../../services/shipment-detail-reads.service';
import type { ResolvedFreightRate } from '../../services/freight-pricing-engine.service';
import type { FreightPreviewMissingBody } from '../../services/freight-preview-query';

const engineManual: ResolvedFreightRate = {
  freight: 0,
  surcharge: 0,
  total: 0,
  fuelDelta: 0,
  fuelPricePeriodId: 0,
  rateTermsId: 12,
  pricingTableId: 0,
  fuelNormId: 0,
  billedKm: 0,
  liters: 0,
  sharePct: 1,
  source: 'MANUAL',
  formula: 'Thiếu giá gốc cho 15T — cần nhập tay',
};

const engineAuto: ResolvedFreightRate = {
  freight: 2_300_000,
  surcharge: 300_000,
  total: 2_600_000,
  fuelDelta: 9_817.4074,
  fuelPricePeriodId: 2,
  rateTermsId: 12,
  pricingTableId: 33,
  fuelNormId: 4,
  billedKm: 200,
  liters: 64,
  sharePct: 2,
  source: 'AUTO',
  formula: '2.300.000 × (1 + 2%)',
};

describe('SIL-1509 — lotFreightPricingProjection: chiếu cước lô LCL theo luật lô', () => {
  test('thiếu giá gốc 15T (engine MANUAL) → MISSING_AUTHORITY "Chưa có bảng giá — cần nhập tay" + công thức 15T, không tiền', () => {
    const projection = lotFreightPricingProjection(engineManual, '2026-12-02');
    assert.equal(projection.readiness, 'MISSING_AUTHORITY');
    assert.equal(projection.message, 'Chưa có bảng giá — cần nhập tay');
    assert.equal(projection.missingInput, 'giá gốc');
    assert.equal(projection.freightSource, 'MANUAL');
    assert.equal(projection.freightFormula, 'Thiếu giá gốc cho 15T — cần nhập tay');
    // Thiếu giá ≠ cước 0 ₫: câu trả lời không mang con số nào.
    assert.equal(projection.freightPrice, null);
    assert.equal(projection.expectedFuelSurcharge, null);
    assert.equal(projection.expectedFuelLiters, null);
  });

  test('thiếu căn cứ (K2.24 body) → MISSING_INPUT giữ nguyên message + missingInput đã đặt tên', () => {
    const gap: FreightPreviewMissingBody = {
      readiness: 'MISSING_INPUT',
      message: 'Thiếu loại xe tính cước để xem cước dự kiến.',
      missingInput: 'loại xe tính cước',
    };
    const projection = lotFreightPricingProjection(gap, null);
    assert.equal(projection.readiness, 'MISSING_INPUT');
    assert.equal(projection.message, gap.message);
    assert.equal(projection.missingInput, 'loại xe tính cước');
    assert.equal(projection.freightPrice, null);
  });

  test('engine AUTO → READY mang tiền + công thức + breakdown, thiếu giá không bao giờ thành 0 ₫', () => {
    const projection = lotFreightPricingProjection(engineAuto, '2026-12-02');
    assert.equal(projection.readiness, 'READY');
    assert.equal(projection.freightPrice, 2_300_000);
    assert.equal(projection.freightSource, 'TABLE');
    assert.equal(projection.freightFormula, '2.300.000 × (1 + 2%)');
    assert.equal(projection.expectedFuelSurcharge, 300_000);
    assert.equal(projection.expectedFuelLiters, 64);
    assert.equal(projection.estimationDate, '2026-12-02');
    assert.equal(projection.breakdown.length, 1);
    assert.match(projection.message, /2\.300\.000 ₫/);
  });

  test('buildShipmentPricingProjection điều khiển lô LCL qua previewShipmentFreightRate (một luật với preview ?shipmentId=)', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, '../../services/shipment-detail-reads.service.ts'), 'utf8');
    assert.match(
      source,
      /cargoMode === CARGO_MODE\.LCL[\s\S]{0,160}previewShipmentFreightRate\(shipment\.id\)/,
    );
  });
});
