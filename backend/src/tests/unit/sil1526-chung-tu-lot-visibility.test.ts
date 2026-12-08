// SIL-1526 (CTO 08/12) — LUẬT MỚI: mọi lô đều thấy trên cả 2 màn Chứng từ
// (Tổng quan /shipments + Chi tiết /shipments-detail). Two halves, both
// pinned here:
//   1. ĐIỀU KIỆN TRUY VẤN (cả 2 màn dùng chung một mảng conditions): không
//      có bất kỳ lọc created_by/visibility nào — một lô không được biến mất
//      khỏi màn Chứng từ vì ai là người tạo.
//   2. DÒNG PHẲNG (Chi tiết): mỗi lô KHÔNG container luôn có một dòng cấp-lô
//      bất kể cargo_mode (FCL/LCL/legacy-null) — thay cho gate chỉ-LCL cũ đã
//      drop mọi lô FCL/null chưa có container.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { Role } from '@tingting/shared';
import type { AuthUser } from '../../middleware/auth';
import {
  buildLotFlatRow,
  buildShipmentPageConditions,
  lotRowClassificationFallback,
} from '../../services/cus-shipment-workspace-reads.service';
import type { ShipmentListRow, WorkspaceSupport } from '../../services/cus-shipment-workspace-reads.service';

const dialect = new PgDialect();

function render(chunk: SQL): string {
  return dialect.sqlToQuery(chunk).sql;
}

function cusActor(userId: number): AuthUser {
  return { userId, role: Role.CUS } as AuthUser;
}

function emptySupport(): WorkspaceSupport {
  return {
    containersByShipment: new Map(),
    declarationByShipment: new Map(),
    declarationsByShipment: new Map(),
    locksByShipment: new Map(),
    costLockedByShipment: new Set(),
    debitNotesByShipment: new Map(),
    custodyByShipment: new Map(),
    documentSetByShipment: new Map(),
    tripsByShipment: new Map(),
    billingLinesByShipment: new Map(),
    assignmentsByContainer: new Map(),
    assignmentsByShipment: new Map(),
    paymentTermWarningByCarrierId: new Map(),
    recoveryFactsByShipment: new Map(),
    factoryNameBySiteId: new Map(),
    portsById: new Map(),
    vehicleClassCodeById: new Map(),
    creatorByShipment: new Map(),
  } as unknown as WorkspaceSupport;
}

function lotRow(overrides: Partial<ShipmentListRow['shipment']>): ShipmentListRow {
  return {
    shipment: {
      id: 200,
      version: 1,
      customerId: 76,
      isAdHoc: false,
      cargoMode: null,
      isCombined: false,
      blNumber: 'SIL1526-REPRO',
      bookingRef: null,
      tradeDirection: null,
      expectedDeliveryDate: null,
      closingAt: null,
      plannedReturnAt: null,
      cargoWeightKg: null,
      cargoVolumeCbm: null,
      customerNotes: null,
      operationalNotes: null,
      revGroupId: null,
      revGroupOrder: null,
      costGroupId: null,
      costGroupOrder: null,
      revVehicleClassId: null,
      costVehicleClassId: null,
      factoryNameSnapshot: null,
      operationalSiteId: null,
      pickupWarehouseSiteId: null,
      factoryName: null,
      pickupLocation: null,
      deliveryLocation: null,
      shippingLineName: null,
      actualTruckNo: null,
      billingTruckNo: null,
      ...overrides,
    } as ShipmentListRow['shipment'],
    customerName: 'Khách hàng',
    routeName: null,
  };
}

describe('SIL-1526 — điều kiện truy vấn 2 màn Chứng từ: mọi lô đều thấy', () => {
  it('không lọc created_by/visibility ở bất kỳ chế độ nào (Tổng quan + Chi tiết)', () => {
    for (const searchMode of ['shipment', 'container'] as const) {
      const conditions = buildShipmentPageConditions({ page: 1, limit: 20 } as never, searchMode);
      assert.ok(conditions.length >= 2, 'luôn có điều kiện deletedAt + status');
      for (const condition of conditions) {
        assert.doesNotMatch(render(condition), /created_by/i);
      }
    }
  });

  it('điều kiện phụ thuộc BỘ LỌC chứ không phụ thuộc người xem: cùng input → cùng SQL', () => {
    // Hai vai CUS khác nhau phải nhận đúng một tập điều kiện — mọi lô thấy
    // như nhau trên cả 2 màn. (Hàm không còn nhận actor: đó chính là luật.)
    const a = buildShipmentPageConditions({ page: 1, limit: 20 } as never, 'shipment').map(render);
    const b = buildShipmentPageConditions({ page: 1, limit: 20 } as never, 'shipment').map(render);
    assert.deepEqual(a, b);
  });

  it('vẫn giữ lọc xóa/hủy + điều kiện bucket ngày (luật vận hành cũ)', () => {
    const conditions = buildShipmentPageConditions({ page: 1, limit: 20 } as never, 'shipment').map(render);
    assert.ok(conditions.some((sql) => /deleted_at/.test(sql)));
    assert.ok(conditions.some((sql) => /status/.test(sql)));
  });
});

describe('SIL-1526 — dòng cấp-lô trên Chi tiết: mọi lô không container đều có dòng', () => {
  it('lô FCL chưa có container vẫn ra dòng cấp-lô (isLotLevel)', () => {
    const row = buildLotFlatRow(
      lotRow({ cargoMode: 'FCL' }),
      cusActor(18),
      emptySupport(),
      null,
      { cost: new Map(), rev: new Map() },
    );
    assert.equal(row.isLotLevel, true);
    assert.equal(row.shipmentId, 200);
    assert.equal(row.containerNumber, null);
    assert.equal(row.classification, 'SINGLE');
    assert.equal(row.informationStatus, 'MISSING');
    for (const key of ['containerNumber', 'containerTypeId', 'routeId'] as const) {
      assert.equal(row.fieldAccess[key].mode, 'READ_ONLY');
    }
  });

  it('lô legacy-null cargoMode và lô kết hợp đọc đúng PHÂN LOẠI dự phòng', () => {
    const legacy = buildLotFlatRow(
      lotRow({ cargoMode: null }),
      cusActor(18),
      emptySupport(),
      null,
      { cost: new Map(), rev: new Map() },
    );
    assert.equal(legacy.classification, 'SINGLE');
    const combined = buildLotFlatRow(
      lotRow({ cargoMode: 'FCL', isCombined: true }),
      cusActor(18),
      emptySupport(),
      null,
      { cost: new Map(), rev: new Map() },
    );
    assert.equal(combined.classification, 'COMBINED');
  });

  it('lotRowClassificationFallback là luật dùng chung cho cả hai mặt hàng', () => {
    assert.equal(lotRowClassificationFallback('LCL', false), 'LCL');
    assert.equal(lotRowClassificationFallback('FCL', false), 'SINGLE');
    assert.equal(lotRowClassificationFallback('FCL', true), 'COMBINED');
    assert.equal(lotRowClassificationFallback(null, true), 'COMBINED');
    assert.equal(lotRowClassificationFallback(null, false), 'SINGLE');
  });
});
