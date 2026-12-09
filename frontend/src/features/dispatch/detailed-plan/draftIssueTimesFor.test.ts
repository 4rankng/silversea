/**
 * draftIssueTimesFor — the issue-time law's edge cases:
 *   • FUTURE CUS-locked schedule rides the appointment unchanged (KP-037:
 *     the full instant, minutes preserved).
 *   • PAST schedule instant anchors to the wall clock (KB LoHangKepKetHop
 *     §3.2, QA 08/12 kẹp 'không nhận được lệnh tiếp theo'): an order issued
 *     after its scheduled slot must land on the day the truck actually runs —
 *     the kẹp legs issued 20:05 on 08/12 carried departure_date 05/12 (the
 *     lot's stale appointment day) and the driver app's date-keyed 'Lệnh ghép'
 *     view (default = today) found nothing. A stored Giờ trả hàng still in
 *     the future keeps through the anchor; a past stored end is ignored.
 */
import { describe, expect, it } from 'vitest';

import { draftIssueTimesFor } from './useIssueOrder';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const row = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-000200',
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-12-02', runHour: 8 },
  customerRoute: { customerName: 'LOG COM', factoryName: 'NEWEB-KHO 1', deliveryPoint: 'Kho', routeName: 'LH' },
  docs: { billNumber: '236600935579', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: 'EITU0073593', containerTypeLabel: "20'DC", cargoWeightKg: '5000.00' },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: { carrierType: 'OWN', carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  isCombined: false,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  lotFullyPlated: false,
  ...overrides,
} as DispatchDetailPlanRow);

const localDate = (value: string): number => new Date(value).getTime();

describe('draftIssueTimesFor — the issue-time anchor law', () => {
  it('a future appointment rides the schedule unchanged (minutes preserved)', () => {
    const future = new Date(Date.now() + 24 * 3600_000 + 7 * 60_000).toISOString();
    const end = new Date(Date.now() + 26 * 3600_000).toISOString();
    const draft = draftIssueTimesFor(row({ time: { deliveryDate: '2026-12-02', runHour: 8, runAt: future }, plannedEndAt: end }));
    // datetime-local strings carry minute precision — the round trip keeps
    // the instant within a minute, never the half-hour wall-clock rounding.
    expect(Math.abs(localDate(draft.plannedStartAt) - new Date(future).getTime())).toBeLessThan(60_000);
    expect(Math.abs(localDate(draft.plannedEndAt) - new Date(end).getTime())).toBeLessThan(60_000);
  });

  it('a past appointment anchors to the wall clock — the run day is the issue day', () => {
    const stale = new Date(Date.now() - 3 * 86400_000).toISOString();
    const draft = draftIssueTimesFor(row({ time: { deliveryDate: '2026-12-02', runHour: 8, runAt: stale } }));
    expect(localDate(draft.plannedStartAt)).toBeGreaterThanOrEqual(Date.now() - 1000);
    expect(localDate(draft.plannedEndAt) - localDate(draft.plannedStartAt)).toBe(2 * 3600_000);
  });

  it('a past appointment keeps a stored Giờ trả hàng that is still in the future, ignores a past one', () => {
    const stale = new Date(Date.now() - 3 * 86400_000).toISOString();
    const futureEnd = new Date(Date.now() + 5 * 3600_000).toISOString();
    const draft = draftIssueTimesFor(row({ time: { deliveryDate: '2026-12-02', runHour: 8, runAt: stale }, plannedEndAt: futureEnd }));
    expect(Math.abs(localDate(draft.plannedEndAt) - new Date(futureEnd).getTime())).toBeLessThan(60_000);
    const pastEnd = new Date(Date.now() - 3600_000).toISOString();
    const anchored = draftIssueTimesFor(row({ time: { deliveryDate: '2026-12-02', runHour: 8, runAt: stale }, plannedEndAt: pastEnd }));
    expect(localDate(anchored.plannedEndAt) - localDate(anchored.plannedStartAt)).toBe(2 * 3600_000);
  });
});
