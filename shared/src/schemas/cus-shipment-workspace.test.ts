import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  shipmentCusContainerFlatRowSchema,
  shipmentCusContainerLineUpdateSchema,
  shipmentCusContainerQuerySchema,
  shipmentCusWorkspaceListItemSchema,
  shipmentCusWorkspaceQuerySchema,
  SHIPMENT_CUS_MISSING_FIELD_LABELS,
} from './cus-shipment-workspace';
import {
  ShipmentCusBucket,
  ShipmentDocumentCustody,
  ShipmentStatus,
} from '../constants';

const directField = { mode: 'DIRECT' as const, reason: 'Bạn có thể cập nhật trực tiếp trường này.' };
const workspaceRaw = {
  customerId: 1, factoryName: null, routeId: null, deliveryLocation: null,
  blNumber: null, bookingRef: null, declarationNumber: null, tradeDirection: null,
  shippingLineName: null, packageCount: null, packageType: null, cargoWeightKg: null,
  cargoVolumeCbm: null, customsCutoffAt: null, closingAt: null, plannedReturnAt: null,
  customerNotes: null, operationalNotes: null, declarationId: null,
  declarationIssuedAt: null, declarationScope: null, declarationNote: null,
  isAdHoc: false,
};
const workspaceFieldAccess = {
  customerId: directField, factoryName: directField, routeId: directField,
  deliveryLocation: directField, blNumber: directField, bookingRef: directField,
  declarationNumber: directField, tradeDirection: directField, shippingLineName: directField,
  packageCount: directField, packageType: directField, cargoWeightKg: directField,
  cargoVolumeCbm: directField, customsCutoffAt: directField, closingAt: directField,
  plannedReturnAt: directField, customerNotes: directField, operationalNotes: directField,
};

test('CUS workspace query accepts full numbers, separators, and 4-64 char suffixes', () => {
  // 2026-09-10: real references carry separators (dashes, slashes, dots,
  // spaces) — pasting them whole must validate, not error out.
  // QA2-005 (2026-10-13): the search also covers the customer name, so
  // Vietnamese diacritic letters must validate like ASCII ones.
  for (const searchSuffix of ['aB12C', 'MSCU6639870', 'TK-9ZX4', 'ABC123', 'TK/25/0123', 'AB12 X9', 'no.4.b', 'X'.repeat(64), 'Nguyễn Văn A', 'Công ty Rừng Xanh', 'VẬN TẢI 68321']) {
    const result = shipmentCusWorkspaceQuerySchema.safeParse({
      searchSuffix,
      transportDateFrom: '2026-08-01',
      transportDateTo: '2026-08-11',
      customerId: 7,
      direction: 'IMPORT',
      bucket: ShipmentCusBucket.RUNNING,
    });
    assert.equal(result.success, true, `${searchSuffix} must pass`);
  }
});

test('CUS workspace query rejects invalid suffix search', () => {
  // % and _ are LIKE wildcards (the reads service interpolates the raw value
  // into the suffix ILIKE), so they must stay forbidden along with too-short
  // values and the over-cap 65-char paste.
  for (const suffix of ['A12', 'AB$1', 'AB%1', 'AB_1', 'X'.repeat(65), '   ']) {
    const result = shipmentCusWorkspaceQuerySchema.safeParse({ searchSuffix: suffix });
    assert.equal(result.success, false, `${JSON.stringify(suffix)} must fail`);
  }
});

test('overview query rejects the detail-only informationStatus parameter', () => {
  const result = shipmentCusWorkspaceQuerySchema.safeParse({ informationStatus: 'MISSING' });
  assert.equal(result.success, false);
});

test('retired `team` query key parses and drops on both CUS workboards; other unknown keys still fail', () => {
  // SIL-1526 retired the flag (mọi lô đều thấy), but an older client (cached
  // page, bookmark) may still send ?team=… — the shape's comment promises it
  // keeps working, so the key is declared-and-dropped rather than rejected by
  // .strict(). Any OTHER undeclared key still 400s exactly as before.
  const overview = shipmentCusWorkspaceQuerySchema.safeParse({ team: 'true', page: 2 });
  assert.equal(overview.success, true, '?team=true must not 400 the overview workboard');
  assert.equal(overview.data?.team, undefined);
  assert.equal(overview.data?.page, 2);

  const containers = shipmentCusContainerQuerySchema.safeParse({ team: 'false', informationStatus: 'MISSING' });
  assert.equal(containers.success, true, '?team=false must not 400 the container workboard');
  assert.equal(containers.data?.team, undefined);

  assert.equal(shipmentCusWorkspaceQuerySchema.safeParse({ obsoleteFlag: 'x' }).success, false);
});

test('container query accepts informationStatus=MISSING and defaults are shared', () => {
  const result = shipmentCusContainerQuerySchema.safeParse({ informationStatus: 'MISSING' });
  assert.equal(result.success, true);
  assert.equal(result.data?.page, 1);
  assert.equal(result.data?.limit, 20);
});

test('container query rejects unknown informationStatus values', () => {
  for (const value of ['COMPLETE', 'missing', 'ALL', '']) {
    const result = shipmentCusContainerQuerySchema.safeParse({ informationStatus: value });
    assert.equal(result.success, false, `${value} must fail`);
  }
});

test('container query keeps the shared transport-date order refinement', () => {
  const result = shipmentCusContainerQuerySchema.safeParse({
    informationStatus: 'MISSING',
    transportDateFrom: '2026-08-10',
    transportDateTo: '2026-08-01',
  });
  assert.equal(result.success, false);
  assert.equal(result.error?.issues[0]?.path[0], 'transportDateTo');
});

test('every missing-field code has a non-empty Vietnamese label', () => {
  for (const label of Object.values(SHIPMENT_CUS_MISSING_FIELD_LABELS)) {
    assert.equal(typeof label, 'string');
    assert.ok(label.length > 0);
  }
});

test('CUS workspace list item supports explicit unavailable custody state', () => {
  assert.equal(shipmentCusWorkspaceListItemSchema.safeParse({
    id: 1,
    version: 2,
    status: ShipmentStatus.READY_FOR_DISPATCH,
    cargoMode: 'FCL',
    bucket: ShipmentCusBucket.PENDING_LOCK,
    bucketLabel: 'Chờ khóa',
    customerName: 'Công ty A',
    // Ticket 18/11 Task 1.2 — creator rides the wire; fixture owns none.
    creatorName: null,
    creatorCode: null,
    factoryName: 'Nhà máy A',
    effectiveFactoryNames: ['Nhà máy A'],
    billOrBookNumber: 'BL12345',
    declarationNumber: null,
    shippingLineName: 'Maersk',
    routeName: 'Hải Phòng - Hà Nội',
    isCombined: false,
    direction: 'IMPORT',
    containerSummary: '1x40HC',
    packageCount: null,
    packageType: null,
    weightKg: '12500.00',
    volumeCbm: '32.500',
    transportDate: '2026-08-11',
    customsCutoffAt: '2026-08-10T08:00:00.000Z',
    closingAt: '2026-08-11T03:00:00.000Z',
    plannedReturnAt: null,
    deliveryLocation: 'Kho Hà Nội',
    liftSiteNames: ['Cảng Đình Vũ'],
    dropoffSiteNames: ['Bãi Tân Vũ'],
    customerAppointmentAts: ['2026-08-11T02:00:00.000Z'],
    appointmentGroups: [{ at: '2026-08-11T02:00:00.000Z', localDate: '2026-08-11', factoryName: 'Nhà máy A', factoryShortName: 'Nhà máy A', factoryFullName: 'Nhà máy A', containerSummary: '1x40HC' }],
    carrierAssignments: [{ carrierName: 'Nhà xe An Phát', plateNumber: '15C-123.45' }],
    customerNotes: null,
    operationalNotes: null,
    raw: { ...workspaceRaw, customerId: 1, factoryName: 'Nhà máy A', blNumber: 'BL12345', declarationNumber: null, tradeDirection: 'IMPORT', shippingLineName: 'Maersk', cargoWeightKg: '12500.00', cargoVolumeCbm: '32.500', customsCutoffAt: '2026-08-10T08:00:00.000Z', closingAt: '2026-08-11T03:00:00.000Z', deliveryLocation: 'Kho Hà Nội' },
    fieldAccess: workspaceFieldAccess,
    operational: {
      scheduleReadiness: 'SCHEDULED',
      vehicleReadiness: 'WAITING_PLATE',
      totalContainers: 1,
      assignedContainers: 1,
      externalContainers: 1,
      plateAssignedContainers: 0,
      missingCarrierContainers: 0,
      missingPlateContainers: 1,
      dispatchLabelPlatedContainers: 0,
      dispatchLabelContainersWithoutPlate: 1,
      orderIssuedContainers: 0,
      transportDateEditable: true,
      deletable: true,
    },
    finance: {
      customerInvoiceTotal: null,
      customerNoInvoiceTotal: null,
      totalCost: '900000',
      isLoss: null,
      hasPendingRecovery: true,
      customerChargeTotalsAvailable: false,
      totalCostAvailable: true,
      customerTotalsAuthority: 'UNAVAILABLE',
    },
    debitNote: {
      available: false,
      billingDocumentId: null,
      documentNumber: null,
      issuedAt: null,
      debitNoteStatus: null,
      disabledReason: 'Chưa có Debit Note hiện hành đủ điều kiện.',
    },
    documentCustody: {
      status: ShipmentDocumentCustody.SUBMITTED_TO_ACCOUNTING,
      label: 'Đã nộp Kế toán',
      available: true,
      editable: false,
    },
    accountingConfirmation: {
      status: 'PENDING',
      confirmationId: null,
      checksum: null,
      billingDocumentId: null,
      confirmedAt: null,
      confirmedByName: null,
    },
    activeLock: null,
    action: {
      kind: 'LOCK',
      label: 'Khóa lô',
      enabled: false,
      disabledReason: 'Chờ xác nhận',
    },
  }).success, true);
});

test('CUS accounting confirmation response includes the Debit Note identity', () => {
  const parsed = shipmentCusWorkspaceListItemSchema.safeParse({
    id: 1,
    version: 1,
    status: ShipmentStatus.PENDING_DATE,
    cargoMode: null,
    bucket: ShipmentCusBucket.PENDING_LOCK,
    bucketLabel: 'Chờ khóa',
    customerName: null,
    // Ticket 18/11 Task 1.2 — creator rides the wire; fixture owns none.
    creatorName: null,
    creatorCode: null,
    factoryName: null,
    effectiveFactoryNames: [],
    billOrBookNumber: null,
    declarationNumber: null,
    shippingLineName: null,
    routeName: null,
    isCombined: false,
    direction: null,
    containerSummary: '',
    packageCount: null,
    packageType: null,
    weightKg: null,
    volumeCbm: null,
    transportDate: null,
    customsCutoffAt: null,
    closingAt: null,
    plannedReturnAt: null,
    deliveryLocation: null,
    liftSiteNames: [],
    dropoffSiteNames: [],
    customerAppointmentAts: [],
    appointmentGroups: [],
    carrierAssignments: [],
    customerNotes: null,
    operationalNotes: null,
    raw: workspaceRaw,
    fieldAccess: workspaceFieldAccess,
    operational: {
      scheduleReadiness: 'WAITING_DATE',
      vehicleReadiness: 'NO_CONTAINERS',
      totalContainers: 0,
      assignedContainers: 0,
      externalContainers: 0,
      plateAssignedContainers: 0,
      missingCarrierContainers: 0,
      missingPlateContainers: 0,
      dispatchLabelPlatedContainers: 0,
      dispatchLabelContainersWithoutPlate: 0,
      orderIssuedContainers: 0,
      transportDateEditable: true,
      deletable: true,
    },
    finance: {
      customerInvoiceTotal: null,
      customerNoInvoiceTotal: null,
      totalCost: null,
      isLoss: null,
      hasPendingRecovery: false,
      customerChargeTotalsAvailable: false,
      totalCostAvailable: false,
      customerTotalsAuthority: 'UNAVAILABLE',
    },
    debitNote: {
      available: true,
      billingDocumentId: 42,
      documentNumber: 'Debit Note #42',
      issuedAt: '2026-08-12T00:00:00.000Z',
      debitNoteStatus: 'SENT',
      disabledReason: null,
    },
    documentCustody: { status: null, label: null, available: false, editable: false },
    accountingConfirmation: {
      status: 'CONFIRMED',
      confirmationId: 9,
      checksum: 'checksum',
      billingDocumentId: 42,
      confirmedAt: '2026-08-12T00:00:00.000Z',
      confirmedByName: 'Kế toán',
    },
    activeLock: null,
    action: { kind: 'NONE', label: 'Đã xác nhận', enabled: false, disabledReason: null },
  });
  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.accountingConfirmation.billingDocumentId, 42);
});

test('CUS container-line update accepts inline new external carrier input', () => {
  assert.equal(shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    carrierType: 'EXTERNAL',
    newExternalCarrier: {
      name: 'Nhà xe Minh Phát',
      plateNumber: '51H-123.45',
    },
  }).success, true);
});

test('CUS container-line update accepts a container-specific customer appointment', () => {
  const appointment = '2026-08-14T03:30:00.000Z';
  const parsed = shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    customerAppointmentAt: appointment,
  });

  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.customerAppointmentAt, appointment);
  assert.equal(shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    closeOrReturnAt: appointment,
  }).success, false);
});

// The ledger's schedule editor sends Vietnam-offset ISO (localDateTimeToIso),
// not a Z instant. Bare `.datetime()` rejected it and leaked the raw Zod
// message "Invalid datetime (customerAppointmentAt)" into the CUS dialog.
test('CUS container-line update accepts the +07:00 offset appointment the ledger editor sends', () => {
  const parsed = shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    customerAppointmentAt: '2026-09-08T08:00:00+07:00',
  });

  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.customerAppointmentAt, '2026-09-08T08:00:00+07:00');
});

test('CUS container-line update rejects a malformed appointment with a Vietnamese message', () => {
  const parsed = shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    customerAppointmentAt: '08/09/2026 08:00',
  });

  assert.equal(parsed.success, false);
  if (!parsed.success) {
    assert.equal(parsed.error.issues[0]?.message, 'Ngày giờ đóng/trả hàng không hợp lệ.');
  }
});

test('CUS container-line update accepts only normalized container identity and cargo fields', () => {
  const parsed = shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    containerNumber: 'MSCU6639870',
    cargoWeightKg: '1200.5',
    cargoVolumeCbm: '21.4',
  });
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.cargoWeightKg, '1200.50');
    assert.equal(parsed.data.cargoVolumeCbm, '21.400');
  }
});

test('CUS container-line update rejects every finance field at the strict operational boundary', () => {
  for (const financeInput of [
    { outboundCharges: { transportAmount: '1200000' } },
    { inboundCharges: { handlingAmount: '45000' } },
    { expectedFactVersion: 0 },
  ]) {
    assert.equal(shipmentCusContainerLineUpdateSchema.safeParse({
      expectedShipmentVersion: 3,
      ...financeInput,
    }).success, false);
  }
});

test('CUS container-line update rejects mixed existing and new external carrier input', () => {
  const result = shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    carrierType: 'EXTERNAL',
    externalCarrierId: 88,
    newExternalCarrier: {
      name: 'Nhà xe Minh Phát',
      plateNumber: '51H-123.45',
    },
  });
  assert.equal(result.success, false);
  assert.match(result.error.issues[0]?.message ?? '', /không được gửi đồng thời/i);
});

test('CUS container-line update rejects inline external carrier for OWN carrier type', () => {
  const result = shipmentCusContainerLineUpdateSchema.safeParse({
    expectedShipmentVersion: 3,
    carrierType: 'OWN',
    newExternalCarrier: {
      name: 'Nhà xe Minh Phát',
      plateNumber: '51H-123.45',
    },
  });
  assert.equal(result.success, false);
  assert.match(result.error.issues[0]?.message ?? '', /chỉ dùng khi loại nhà xe là EXTERNAL/i);
});

test('FCL factory update accepts the real site reference and rejects invalid ids', () => {
  const input = { expectedShipmentVersion: 1, operationalSiteId: 42 };
  assert.equal(shipmentCusContainerLineUpdateSchema.parse(input).operationalSiteId, 42);
  assert.equal(shipmentCusContainerLineUpdateSchema.parse({ ...input, operationalSiteId: null }).operationalSiteId, null);
  for (const operationalSiteId of [0, -1, 1.5, 'wrong']) {
    assert.equal(shipmentCusContainerLineUpdateSchema.safeParse({ ...input, operationalSiteId }).success, false);
  }
});

// SIL-592 (id 692) — the Chi tiết lô hàng flat row must carry the staff-close
// gating triple (tripId/tripStatus/carrierType) so the CUS "Hoàn thành" action
// for live EXTERNAL trips can be gated from the list wire without a per-row
// fetch. Required nullable like the container line's twin fields (2026-09-08):
// both flat-row producers emit them in the same landing.
test('container flat row carries the SIL-592 staff-close gating fields', () => {
  const flatRow = {
    id: 11,
    shipmentId: 1,
    shipmentVersion: 1,
    ordinal: 1,
    customerId: 1,
    isAdHoc: false,
    customerName: 'Long Minh',
    // Ticket 18/11 Task 1.2 — creator rides the wire; fixture owns none.
    creatorName: null,
    creatorCode: null,
    factoryName: null,
    routeName: 'KCN Quế Võ',
    billOrBookNumber: 'EGLV149607019409',
    declarationNumber: null,
    shippingLineName: null,
    isCombined: false,
    classification: 'SINGLE',
    direction: null,
    containerNumber: 'MSKU1234567',
    containerTypeLabel: "20'DC",
    dispatchStatus: 'IN_TRANSIT',
    carrierName: 'Nhà xe Minh Phát',
    carrierType: 'EXTERNAL',
    plateNumber: '30A-123.45',
    actualTruckNo: null,
    billingTruckNo: null,
    revVehicleClassCode: null,
    costVehicleClassCode: null,
    liftSite: null,
    dropoffSite: null,
    transportDate: null,
    closingAt: null,
    plannedReturnAt: null,
    customerAppointmentAt: null,
    customerNotes: null,
    operationalNotes: null,
    tripId: 55,
    tripStatus: 'IN_TRANSIT',
    tripDepartureDate: '2026-10-31',
    raw: { containerNumber: 'MSKU1234567', containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null },
    fieldAccess: {
      operationalSiteId: directField,
      containerNumber: directField,
      containerTypeId: directField,
      cargoWeightKg: directField,
      cargoVolumeCbm: directField,
      routeId: directField,
      liftSiteId: directField,
      dropoffSiteId: directField,
    },
    shipmentFieldAccess: workspaceFieldAccess,
    informationStatus: 'COMPLETE',
    missingFields: [],
    shipmentScheduleEditable: true,
    shipmentNotesEditable: true,
    carrierEditable: true,
    plateEditable: true,
    liftSiteEditable: true,
    dropoffSiteEditable: true,
    routeEditable: true,
    customerAppointmentEditable: true,
    scheduleEditable: true,
  };
  const parsed = shipmentCusContainerFlatRowSchema.safeParse(flatRow);
  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.data.tripId, 55);
  assert.equal(parsed.success && parsed.data.tripStatus, 'IN_TRANSIT');
  // Retest 30/10 — the departure half rides the row too: the gate hides the
  // staff close while the trip's planned departure is still in the future.
  assert.equal(parsed.success && parsed.data.tripDepartureDate, '2026-10-31');
  // A planned line (no live trip yet) must also validate — null is the wire's
  // "no completable trip" reading the gate consumes.
  const planned = shipmentCusContainerFlatRowSchema.safeParse({
    ...flatRow,
    dispatchStatus: 'PLANNED',
    tripId: null,
    tripStatus: null,
    tripDepartureDate: null,
    carrierType: null,
  });
  assert.equal(planned.success, true);
});
