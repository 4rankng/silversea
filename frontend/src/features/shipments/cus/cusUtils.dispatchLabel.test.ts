// SIL-1352 (KB Ch.3 §3.7.4) — the lot row's dispatch label is EXACTLY one of
// three, counted by BKS presence over the lot's live containers. The backend
// counts (dispatchLabelPlatedContainers / dispatchLabelContainersWithoutPlate
// — pinned backend-side in sil1352-dispatch-label-counters.test.ts, including
// the ± hủy law: a canceled fulfillment's plate never feeds the counters);
// this suite pins the label mapping per the QA matrix 0 / partial / full.
import { describe, expect, it } from 'vitest';
import type { ShipmentCusWorkspaceListItem } from '@tingting/shared';
import { vehicleReadinessLabel } from './cusUtils';

function itemWithCounters(
  plated: number,
  withoutPlate: number,
  vehicleReadiness: 'NO_CONTAINERS' | 'WAITING_CARRIER' | 'WAITING_PLATE' | 'READY' = 'WAITING_PLATE',
): ShipmentCusWorkspaceListItem {
  return {
    operational: {
      dispatchLabelPlatedContainers: plated,
      dispatchLabelContainersWithoutPlate: withoutPlate,
      vehicleReadiness,
    },
  } as unknown as ShipmentCusWorkspaceListItem;
}

describe('vehicleReadinessLabel — the 3-label phân xe law (SIL-1352)', () => {
  it('0 of 2 containers plated → Chưa phân xe', () => {
    expect(vehicleReadinessLabel(itemWithCounters(0, 2))).toBe('Chưa phân xe');
  });

  it('1 of 2 containers plated → Còn 1 cont chưa phân xe', () => {
    expect(vehicleReadinessLabel(itemWithCounters(1, 1))).toBe('Còn 1 cont chưa phân xe');
  });

  it('2 of 2 containers plated → Đã phân xe', () => {
    expect(vehicleReadinessLabel(itemWithCounters(2, 0))).toBe('Đã phân xe');
  });

  it('± hủy: a canceled fulfillment holds no BKS, so the lot stays Chưa phân xe', () => {
    // What the assignment feed produces for a 2-cont lot where one
    // fulfillment was canceled while carrying a plate: (0, 2).
    expect(vehicleReadinessLabel(itemWithCounters(0, 2))).toBe('Chưa phân xe');
  });

  it('an LCL lot folded to one plated unit → Đã phân xe', () => {
    expect(vehicleReadinessLabel(itemWithCounters(1, 0))).toBe('Đã phân xe');
  });

  it('a containerless lot keeps the Không áp dụng điều xe carve', () => {
    expect(vehicleReadinessLabel(itemWithCounters(0, 0, 'NO_CONTAINERS'))).toBe('Không áp dụng điều xe');
  });
});
