// SIL-1365 (DSP-02 retest, QA-R12-QUICK) — the selection key is THE
// INDIVIDUAL CONTAINER. The first DSP-02 fix joined fulfillment+container id,
// which still collides on the pre-decompose wire shape: two container rows of
// one bill (QATU1721314 + QATU1721320) whose rows carry NO shipmentContainerId
// (and either no fulfillment or a shared lot-level one). One tick lit BOTH
// rows, the count and the saved carrier held one, and clicking the second row
// cleared both. The container number joins the key wherever the container id
// is absent, so two container rows can never share a key again.
import { describe, expect, it } from 'vitest';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';
import { detailRowKey } from './DispatchPlanCellValues';

function containerRow(over: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow {
  return {
    fulfillmentId: null as unknown as number,
    version: 3,
    shipmentId: 11,
    shipmentVersion: 5,
    shipmentCode: 'SS-000200',
    shipmentContainerId: null,
    isCombined: false,
    fulfillmentType: 'FCL_CONTAINER',
    cargoMode: 'FCL',
    taskStatus: 'READY',
    time: { deliveryDate: '2026-11-28', runHour: 8 },
    customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: 'Kho' },
    docs: { billNumber: 'QA-R12-QUICK', tradeDirection: 'EXPORT', declarationNumbers: [] },
    container: { containerNumber: 'QATU1721314', containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' },
    notes: { vehicleNote: null, customerNote: null },
    dispatch: null,
    ports: { pickupPortId: null, pickupPortName: null, dropoffId: null, dropoffPortName: null },
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    classification: 'SINGLE',
    lotFullyPlated: false,
    plannedEndAt: null,
    ...over,
  } as DispatchDetailPlanRow;
}

describe('detailRowKey — SIL-1365 the individual container is the selection key', () => {
  it('two container rows of one bill with NO container id on the wire get distinct keys', () => {
    const a = containerRow({ container: { containerNumber: 'QATU1721314', containerTypeLabel: "20'GP", cargoWeightKg: null } });
    const b = containerRow({ container: { containerNumber: 'QATU1721320', containerTypeLabel: "20'GP", cargoWeightKg: null } });
    expect(detailRowKey(a)).not.toBe(detailRowKey(b));
    expect(detailRowKey(a)).toContain('QATU1721314');
    expect(detailRowKey(b)).toContain('QATU1721320');
  });

  it('two container rows sharing a lot-level fulfillment with NO container id stay distinct', () => {
    const a = containerRow({ fulfillmentId: 500, container: { containerNumber: 'QATU1721314', containerTypeLabel: "20'GP", cargoWeightKg: null } });
    const b = containerRow({ fulfillmentId: 500, container: { containerNumber: 'QATU1721320', containerTypeLabel: "20'GP", cargoWeightKg: null } });
    expect(detailRowKey(a)).not.toBe(detailRowKey(b));
  });

  it('the previously fixed shapes keep their keys (container id present)', () => {
    const withContainerId = containerRow({ fulfillmentId: 500, shipmentContainerId: 41, container: { containerNumber: 'QATU1296010', containerTypeLabel: "20'GP", cargoWeightKg: null } });
    expect(detailRowKey(withContainerId)).toBe('f-500-c-41');
    const branchRow = containerRow({ shipmentContainerId: 41, container: { containerNumber: 'QATU1296010', containerTypeLabel: "20'GP", cargoWeightKg: null } });
    expect(detailRowKey(branchRow)).toBe('c-41');
  });

  it('an LCL lot row without a container keeps the shipment-namespace key', () => {
    const lclLot = containerRow({ cargoMode: 'LCL', container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: null } });
    expect(detailRowKey(lclLot)).toBe('s-11-SS-000200');
    const codelessLot = containerRow({ cargoMode: 'LCL', shipmentCode: null, container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: null } });
    expect(detailRowKey(codelessLot)).toBe('s-11-lot');
  });
});
