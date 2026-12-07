// SIL-171 — unit pins for the edit pre-fill mapping (GET /shipments/:id →
// create-form state). UI behavior lives in ClerkShipmentEditPage.test.tsx;
// these cover the branches the page test cannot reach cheaply (LCL kho
// direction mapping, ad-hoc identity, FCL id/version/declaration seed).
import { describe, expect, it } from 'vitest';
import { ShipmentDocumentSetStatus, ShipmentStatus } from '@tingting/shared';
import type { ShipmentDetail } from '../../../api/shipmentClient';
import { buildShipmentEditPrefill, type ShipmentEditDetail } from './shipment-edit-prefill';

function detailFixture(overrides: Partial<ShipmentEditDetail['shipment']>): ShipmentEditDetail {
  const base: ShipmentDetail = {
    shipment: {
      id: 186,
      shipmentCode: 'CUS-0186',
      version: 7,
      customerId: 7,
      responsibleUnitId: null,
      status: ShipmentStatus.READY_FOR_DISPATCH,
      bookingRef: null,
      blNumber: 'BL-001',
      expectedDeliveryDate: null,
      pickupLocation: null,
      deliveryLocation: null,
      contactName: null,
      contactPhone: null,
      tradeDirection: 'IMPORT',
      cargoMode: 'FCL',
      operationalSiteId: null,
      pickupWarehouseSiteId: null,
      additionalPickupWarehouses: [],
      factoryName: null,
      shippingLineName: 'Maersk',
      customsCutoffAt: null,
      closingAt: null,
      plannedReturnAt: null,
      cargoWeightKg: null,
      cargoVolumeCbm: null,
      packageCount: null,
      packageType: null,
      operationalNotes: null,
      createdBy: 1,
      updatedBy: 1,
      createdAt: '2026-10-20T00:00:00.000Z',
      updatedAt: '2026-10-20T00:00:00.000Z',
      pricingProjection: null,
      carrierAllocationSummary: null,
      accountingLock: null,
      customerName: 'Công ty Silver Sea',
      effectiveFactoryName: null,
      pickupWarehouseSiteName: null,
      pickupWarehouseSiteType: null,
      routeName: null,
      ...overrides,
    },
    containers: [],
    documents: [],
    declarations: [],
    statusHistory: [],
    pendingChangeRequests: [],
    podReviews: [],
    carrierAssignments: [],
    hasLiveTrips: false,
    accountingLock: null,
    documentSet: {
      status: ShipmentDocumentSetStatus.MISSING,
      label: 'Còn thiếu',
      missingDocuments: [],
      receiverName: null,
      receivedOn: null,
      changedAt: null,
      changedByName: null,
      editable: false,
    },
  };
  return base as ShipmentEditDetail;
}

describe('buildShipmentEditPrefill', () => {
  // SIL-688 r2: the delete gate reads the BE's live-trip law (detail wire
  // `hasLiveTrips`), never the fulfillment-plan count. An LCL lot always
  // carries ≥1 plan fulfillment (LCL_SHIPMENT) — counting those disabled the
  // Xóa lô button for every LCL lot forever; a live trip is what blocks.
  it('SIL-688 r2: hasDispatchedLegs = hasLiveTrips; carrierAssignments (plan) KHÔNG chặn', () => {
    const detail = detailFixture({});
    expect(buildShipmentEditPrefill(detail).seed.hasDispatchedLegs).toBe(false);
    // A planned fulfillment alone (no live trip) must NOT arm the block —
    // the LCL-every-lot regression.
    detail.carrierAssignments = [{
      fulfillmentId: 9, fulfillmentVersion: 1, shipmentContainerId: 55,
      containerTypeCode: '40HC', containerTypeName: '40HC',
      carrierType: 'OWN', externalCarrierId: null, externalCarrierName: null,
    }];
    expect(buildShipmentEditPrefill(detail).seed.hasDispatchedLegs).toBe(false);
    detail.hasLiveTrips = true;
    expect(buildShipmentEditPrefill(detail).seed.hasDispatchedLegs).toBe(true);
  });

  it('SIL-688 r4: trạng thái lô KHÔNG bao giờ chặn — DISPATCHED/IN_TRANSIT/COMPLETED không có chuyến sống vẫn armed', () => {
    // QA fail build 8f29bea4 + re-open 07/11: SIL-653's commit 04627a9a ORed
    // lot status into this seed, so a lot whose status read DISPATCHED or
    // COMPLETED but whose containers carry no issued order (stale status,
    // canceled legs) had its Xóa lô dead while the BE admits DELETE 200.
    // Owner law: block on whether the CHUYẾN XE issued orders (a live trip),
    // never on the lot's own status.
    for (const status of [ShipmentStatus.DISPATCHED, ShipmentStatus.IN_TRANSIT, ShipmentStatus.COMPLETED]) {
      const detail = detailFixture({ status });
      expect(detail.hasLiveTrips).toBe(false);
      expect(buildShipmentEditPrefill(detail).seed.hasDispatchedLegs).toBe(false);
    }
    // A live trip still blocks at any status — order issued is the only block.
    const dispatched = detailFixture({ status: ShipmentStatus.DISPATCHED });
    dispatched.hasLiveTrips = true;
    expect(buildShipmentEditPrefill(dispatched).seed.hasDispatchedLegs).toBe(true);
  });

  it('FCL: seed mang id/version + declaration ids, container giữ persisted id', () => {
    const detail = detailFixture({});
    detail.containers = [{
      id: 55, shipmentId: 186, containerTypeId: 31, containerNumber: 'CONT-001',
      sealNumber: null, cargoWeightKg: '12000', customerAppointmentAt: '2026-10-20T08:30:00+07:00',
      pickupPortId: 21, dropoffPortId: 22, routeId: 11, operationalSiteId: 41, notes: null,
      declarationNumber: 'TK-001',
    } as ShipmentEditDetail['containers'][number]];
    detail.declarations = [
      { id: 66, shipmentId: 186, declarationNumber: 'TK-001', scope: 'SINGLE', issuedAt: null, note: null, createdBy: null, createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z' },
      { id: 67, shipmentId: 186, declarationNumber: 'TK-002', scope: 'SINGLE', issuedAt: null, note: null, createdBy: null, createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z' },
    ];

    const prefill = buildShipmentEditPrefill(detail);

    // SIL-521: seed không còn declaration state — tờ khai per-cont only.
    // SIL-660 (ruling 02/11): `declarationNumber` trở lại như MỘT TRƯỜNG của
    // form state (bắt buộc vì ShipmentCreateFormState là record cố định hình
    // dạng), nhưng luật FCL không đổi: giá trị luôn rỗng và seed KHÔNG mang
    // declaration state — FCL vẫn per-cont (SIL-600), workflow không đụng
    // entity shipment_declarations cho lô FCL.
    expect(prefill.seed).toEqual({
      shipmentId: 186,
      version: 7,
      hasDispatchedLegs: false,
      // SIL-1160: the detail's carrier assignments carry no live trip here —
      // an empty per-container trip-id list.
      liveTripContainerIds: [],
      fclContainers: true,
      // SIL-1089 (K2.24): the seed carries the detail's pricing projection so
      // the cước block can show "Chưa xác định" + phần thiếu.
      pricingProjection: null,
    });
    expect(prefill.form.declarationNumber).toBe('');
    expect(prefill.seed).not.toHaveProperty('declaration');
    expect(prefill.form).not.toHaveProperty('declarationNumbers');
    expect(prefill.containers).toHaveLength(1);
    expect(prefill.containers[0].id).toBe(55);
    expect(prefill.containers[0].containerTypeId).toBe('31');
    // SIL-701: per-cont số tờ khai round-trips through edit mode — the form
    // shows what the row stores, and a save re-asserts it unchanged (an edit
    // save re-sends the shown value, never silently clears it).
    expect(prefill.containers[0].declarationNumber).toBe('TK-001');
    // +07:00 ISO → local datetime input (inverse of localDateTimeToIso).
    expect(prefill.containers[0].customerAppointmentAt).toBe('2026-10-20T08:30');
    // A row without a stored number seeds an EMPTY entry cell (never 'null').
    detail.containers = [{ ...detail.containers[0], declarationNumber: null } as ShipmentEditDetail['containers'][number]];
    expect(buildShipmentEditPrefill(detail).containers[0].declarationNumber).toBe('');
  });

  it('SIL-1089 (K2.24): seed mang nguyên pricingProjection của detail — readiness thiếu điều khoản đi qua nguyên vẹn', () => {
    const projection = {
      readiness: 'MISSING_INPUT' as const,
      message: 'Chọn loại hàng để xem cước LCL dự kiến.',
      missingInput: 'loại hàng',
      freightPrice: null,
      freightSource: null,
      freightFormula: null,
      expectedFuelSurcharge: null,
      expectedFuelLiters: null,
      estimationDate: null,
      breakdown: [],
    };
    const detail = detailFixture({ cargoMode: 'LCL', pricingProjection: projection });
    expect(buildShipmentEditPrefill(detail).seed.pricingProjection).toEqual(projection);
  });

  it('LCL: pre-fill Hình thức XNK, kho theo chiều hướng, các trường hàng lẻ + không reconcile container', () => {
    const detail = detailFixture({
      cargoMode: 'LCL',
      tradeDirection: 'EXPORT',
      bookingRef: 'BOOK-9',
      blNumber: null,
      operationalSiteId: 41,
      pickupWarehouseSiteId: null,
      factoryName: 'Nhà máy Long Minh',
      routeId: 11,
      cargoTypeId: 32,
      expectedDeliveryDate: '2026-10-22',
      // Xuất khẩu: kho là điểm GIAO → đọc từ deliveryLocation (FB-105 §3).
      deliveryLocation: 'Kho Cát Lái',
      pickupLocation: 'Nhà máy Long Minh',
      cargoWeightKg: '1500',
      cargoVolumeCbm: '2.5',
      packageCount: 30,
      packageType: 'Pallet',
      closingAt: '2026-10-21T09:00:00+07:00',
    });

    const prefill = buildShipmentEditPrefill(detail);

    expect(prefill.form.tradeDirection).toBe('EXPORT');
    expect(prefill.form.bookingRef).toBe('BOOK-9');
    expect(prefill.form.operationalSiteId).toBe('41');
    expect(prefill.form.routeId).toBe('11');
    expect(prefill.form.expectedDeliveryDate).toBe('2026-10-22');
    expect(prefill.form.pickupWarehouseName).toBe('Kho Cát Lái');
    expect(prefill.form.packageCount).toBe('30');
    expect(prefill.form.closingAt).toBe('2026-10-21T09:00');
    // SIL-587: the LCL "Ngày giờ đóng trả" prefills from the lot's
    // direction-correct instant — EXPORT reads closingAt here.
    expect(prefill.form.lclClosingAt).toBe('2026-10-21T09:00');
    expect(prefill.containers).toEqual([]);
    expect(prefill.seed.fclContainers).toBe(false);
  });

  // SIL-878 — the cược tick reflects its persisted state: the linked hoàn-cược
  // tracker row rides the detail wire (BE derives it), so the identity form
  // renders the box CHECKED with KT's amount instead of a stale unchecked box.
  it('SIL-878: hasDeposit + tiền cược prefill from the wire (tick đã sync render đúng trạng thái)', () => {
    const ticked = buildShipmentEditPrefill(detailFixture({ hasDeposit: true, depositAmount: 5000000 }));
    expect(ticked.form.hasDeposit).toBe(true);
    expect(ticked.form.depositAmount).toBe('5.000.000');
    // No linked tracker row → the box stays unchecked and the field stays
    // empty (lots whose sweep removed the row, or lots created before the tick).
    const plain = buildShipmentEditPrefill(detailFixture({}));
    expect(plain.form.hasDeposit).toBe(false);
    expect(plain.form.depositAmount).toBe('');
  });

  it('SIL-587: LCL IMPORT prefills Ngày giờ đóng trả from plannedReturnAt; legacy EDD-only lot prefills empty', () => {
    const importLot = buildShipmentEditPrefill(detailFixture({
      cargoMode: 'LCL',
      tradeDirection: 'IMPORT',
      blNumber: 'BL-IMP',
      expectedDeliveryDate: '2026-10-22',
      plannedReturnAt: '2026-10-22T15:45:00+07:00',
    }));
    // IMPORT → plannedReturnAt (the quick-edit law), rendered as VN input.
    expect(importLot.form.lclClosingAt).toBe('2026-10-22T15:45');
    expect(importLot.form.expectedDeliveryDate).toBe('2026-10-22');

    // Legacy lot with only an EDD: the field opens EMPTY — no fabricated
    // 00:00 — and the stored day still satisfies the schedule requirement.
    const legacy = buildShipmentEditPrefill(detailFixture({
      cargoMode: 'LCL',
      tradeDirection: 'EXPORT',
      bookingRef: 'BOOK-LEGACY',
      expectedDeliveryDate: '2026-10-22',
    }));
    expect(legacy.form.lclClosingAt).toBe('');
    expect(legacy.form.expectedDeliveryDate).toBe('2026-10-22');

    // An ICT edge instant keeps its VN wall-clock on prefill
    // (17:00Z = 00:00 next day ICT).
    const edge = buildShipmentEditPrefill(detailFixture({
      cargoMode: 'LCL',
      tradeDirection: 'EXPORT',
      bookingRef: 'BOOK-EDGE',
      closingAt: '2026-10-28T17:00:00.000Z',
    }));
    expect(edge.form.lclClosingAt).toBe('2026-10-29T00:00');
  });

  it('ad-hoc: customerId rỗng + isAdHoc/rawCustomerName; customer note đi theo form', () => {
    const detail = detailFixture({
      isAdHoc: true,
      rawCustomerName: 'Khách chạy ngoài',
      rawRouteName: 'Tuyến riêng',
      customerNotes: 'Ghi chú khách',
      tradeDirection: 'IMPORT',
      cargoMode: 'LCL',
    });
    (detail.shipment as { customerId: number | null }).customerId = null;

    const prefill = buildShipmentEditPrefill(detail);

    expect(prefill.form.customerId).toBe('');
    expect(prefill.form.isAdHoc).toBe(true);
    expect(prefill.form.rawCustomerName).toBe('Khách chạy ngoài');
    expect(prefill.customerNotes).toBe('Ghi chú khách');
  });

  it('FCL không có container row nào vẫn mở 1 dòng trống để sửa', () => {
    const prefill = buildShipmentEditPrefill(detailFixture({}));
    expect(prefill.containers).toHaveLength(1);
    expect(prefill.containers[0].id).toBeUndefined();
  });

  // SIL-660 (owner ruling 02/11): lô LCL có entity declaration đã lưu thì
  // edit prefill phải hiện lại giá trị + seed rowId để save đi PUT (không
  // POST thêm row trùng).
  it('SIL-660: LCL có tờ khai cấp lô → prefill giá trị + seed declaration rowId', () => {
    const detail = detailFixture({ cargoMode: 'LCL', tradeDirection: 'IMPORT', blNumber: 'BL-660' });
    detail.declarations = [
      { id: 91, shipmentId: 186, declarationNumber: 'TK-LCL-660', scope: 'SINGLE', issuedAt: null, note: null, createdBy: null, createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z' },
    ];

    const prefill = buildShipmentEditPrefill(detail);

    expect(prefill.form.declarationNumber).toBe('TK-LCL-660');
    expect(prefill.seed.fclContainers).toBe(false);
    expect(prefill.seed.declaration).toEqual({ rowId: 91, declarationNumber: 'TK-LCL-660' });
  });

  it('SIL-660: LCL chưa có row declarations → form rỗng, seed rowId null (save có số sẽ POST)', () => {
    const prefill = buildShipmentEditPrefill(detailFixture({
      cargoMode: 'LCL',
      tradeDirection: 'IMPORT',
      blNumber: 'BL-660-EMPTY',
    }));
    expect(prefill.form.declarationNumber).toBe('');
    expect(prefill.seed.declaration).toEqual({ rowId: null, declarationNumber: null });
  });

  it('SIL-660: nhiều row legacy → chọn row đầu (id nhỏ nhất) làm row đại diện', () => {
    const detail = detailFixture({ cargoMode: 'LCL', tradeDirection: 'IMPORT', blNumber: 'BL-660-MULTI' });
    detail.declarations = [
      { id: 77, shipmentId: 186, declarationNumber: 'TK-B', scope: 'SINGLE', issuedAt: null, note: null, createdBy: null, createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z' },
      { id: 66, shipmentId: 186, declarationNumber: 'TK-A', scope: 'SINGLE', issuedAt: null, note: null, createdBy: null, createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z' },
    ];

    const prefill = buildShipmentEditPrefill(detail);

    expect(prefill.form.declarationNumber).toBe('TK-A');
    expect(prefill.seed.declaration).toEqual({ rowId: 66, declarationNumber: 'TK-A' });
  });
});

// SIL-765 — additional "Kho lấy hàng" points round-trip through the edit
// form: a site row maps to its catalog id (picker resolves the label), a
// typed row keeps its text, and an FCL lot carries none (mode-scoped state).
describe('SIL-765 — extra pickup warehouses edit prefill', () => {
  it('LCL: site rows map to id + empty text; typed rows keep their name', () => {
    const detail = detailFixture({
      cargoMode: 'LCL',
      tradeDirection: 'IMPORT',
      pickupWarehouseSiteId: 42,
      additionalPickupWarehouses: [
        { id: 1, siteId: 44, siteName: 'Kho Cát Lái', name: null, position: 1 },
        { id: 2, siteId: null, siteName: null, name: 'Kho gõ tay Q7', position: 2 },
      ],
    });
    const prefill = buildShipmentEditPrefill(detail);
    expect(prefill.form.extraPickupWarehouses).toEqual([
      { siteId: '44', name: '' },
      { siteId: '', name: 'Kho gõ tay Q7' },
    ]);
    // The primary point keeps its own slot untouched.
    expect(prefill.form.pickupWarehouseSiteId).toBe('42');
  });

  it('FCL: extras luôn rỗng — trạng thái LCL-only không rò vào form FCL', () => {
    const detail = detailFixture({ cargoMode: 'FCL' });
    expect(buildShipmentEditPrefill(detail).form.extraPickupWarehouses).toEqual([]);
  });
});

describe('SIL-846 — Trọng tải (Loại xe tính cước) edit prefill', () => {
  it('LCL round-trips the stored revVehicleClassId onto the form', () => {
    const detail = detailFixture({ cargoMode: 'LCL', tradeDirection: 'IMPORT', blNumber: 'BL-846', revVehicleClassId: 14 });
    expect(buildShipmentEditPrefill(detail).form.revVehicleClassId).toBe('14');
  });

  it('a lot without a class prefills empty; FCL never carries one', () => {
    const lclBlank = detailFixture({ cargoMode: 'LCL', tradeDirection: 'IMPORT', blNumber: 'BL-846-B' });
    expect(buildShipmentEditPrefill(lclBlank).form.revVehicleClassId).toBe('');
    const fcl = detailFixture({ cargoMode: 'FCL', revVehicleClassId: 14 });
    expect(buildShipmentEditPrefill(fcl).form.revVehicleClassId).toBe('');
  });
});

// CTO 02/12 (SIL-1523): the LCL input enters KG uniformly (the 24/11 tấn
// hydration is superseded) — the edit form seeds the stored kg with dead
// decimals stripped ("15000.00" → "15000"), the FB-069 edit-input contract.
describe('CTO 02/12 — LCL weight prefills as kg', () => {
  it('seeds the stored kg as-is ("5000" → "5000", "1922" → "1922", "1200000" → "1200000", "15000.00" → "15000")', () => {
    expect(buildShipmentEditPrefill(detailFixture({ cargoMode: 'LCL', cargoWeightKg: '5000' })).form.cargoWeightKg).toBe('5000');
    expect(buildShipmentEditPrefill(detailFixture({ cargoMode: 'LCL', cargoWeightKg: '1922' })).form.cargoWeightKg).toBe('1922');
    expect(buildShipmentEditPrefill(detailFixture({ cargoMode: 'LCL', cargoWeightKg: '1200000' })).form.cargoWeightKg).toBe('1200000');
    expect(buildShipmentEditPrefill(detailFixture({ cargoMode: 'LCL', cargoWeightKg: '15000.00' })).form.cargoWeightKg).toBe('15000');
  });

  it('null weight hydrates empty; a non-numeric legacy value is echoed, not zeroed', () => {
    expect(buildShipmentEditPrefill(detailFixture({ cargoMode: 'LCL', cargoWeightKg: null })).form.cargoWeightKg).toBe('');
    expect(buildShipmentEditPrefill(detailFixture({ cargoMode: 'LCL', cargoWeightKg: 'n/a' })).form.cargoWeightKg).toBe('n/a');
  });
});

// SIL-1133 (KB Chương 3 §3.2.4): "Mô tả hàng hóa" round-trips through its own
// cargo_description column — the detail wire carries it, the edit form
// hydrates the textarea from it.
describe('SIL-1133 — Mô tả hàng hóa hydrates from the cargo_description column', () => {
  it('an LCL lot hydrates the textarea from the stored description', () => {
    const prefill = buildShipmentEditPrefill(detailFixture({
      cargoMode: 'LCL',
      cargoDescription: 'Hàng dễ vỡ, đóng pallet',
      operationalNotes: 'Giao buổi sáng',
    }));
    expect(prefill.form.cargoDescription).toBe('Hàng dễ vỡ, đóng pallet');
    expect(prefill.form.operationalNotes).toBe('Giao buổi sáng');
  });

  it('a null column hydrates empty; the note is never re-parsed for the field', () => {
    const prefill = buildShipmentEditPrefill(detailFixture({
      cargoMode: 'LCL',
      cargoDescription: null,
      operationalNotes: 'Mô tả hàng hóa: tay viết giữ nguyên trong ghi chú',
    }));
    expect(prefill.form.cargoDescription).toBe('');
    expect(prefill.form.operationalNotes).toBe('Mô tả hàng hóa: tay viết giữ nguyên trong ghi chú');
  });
});
