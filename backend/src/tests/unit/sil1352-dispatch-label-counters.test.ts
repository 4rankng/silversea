/**
 * SIL-1352 — Dòng lô dùng nhãn sai bộ 3 trạng thái phân xe (KB Ch.3 §3.7.4).
 *
 * Root cause: the /shipments row label read the LCL≡1-mAPPED totalContainers
 * minus plateAssignedContainers — a counter that skipped carrier-less
 * containers entirely — and named the ISSUE flow ('Toàn bộ chờ phân xe' /
 * 'N cont chờ phân xe' / 'Đã điều xe', the last of which means phát lệnh, not
 * gán đủ biển số). QA's QF lot: 2 containers, none with any BKS, row said
 * "1 cont chờ phân xe".
 *
 * Fix: buildOperationalSummary exposes dispatchLabelPlatedContainers /
 * dispatchLabelContainersWithoutPlate — BKS presence over the lot's live
 * container rows, carrier state irrelevant (a plate on an unassigned carrier
 * is still a BKS), canceled fulfillments never read (the assignment feed
 * filters isNull(canceledAt), pinned below). An LCL lot without container
 * rows folds its lot-level fulfillment in as the ONE unit — the same arm
 * deriveVehicleReadiness reads. The FE label builder maps the pair onto the
 * KB's exactly-three labels ('Chưa phân xe' / 'Còn X cont chưa phân xe' /
 * 'Đã phân xe') and is pinned in the frontend suite.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Role, ShipmentCusBucket } from '@tingting/shared';
import { buildOperationalSummary } from '../../services/cus-workspace-builders.service';
import type { AssignmentRow, ContainerRow, ShipmentListRow, WorkspaceSupport } from '../../services/cus-shipment-workspace-reads.service';
import type { AuthUser } from '../../middleware/auth';

const here = path.dirname(fileURLToPath(import.meta.url));
const readsSource = readFileSync(
  path.join(here, '../../services/cus-shipment-workspace-reads.service.ts'),
  'utf8',
);

const actor = { role: Role.CUS } as unknown as AuthUser;

function supportWith(
  containers: ContainerRow[],
  assignmentsByContainer: Map<number, AssignmentRow>,
  lotAssignment: AssignmentRow | null,
): WorkspaceSupport {
  return {
    containersByShipment: new Map([[1, containers]]),
    assignmentsByContainer,
    assignmentsByShipment: new Map(lotAssignment ? [[1, lotAssignment]] : []),
    locksByShipment: new Map(),
    tripsByShipment: new Map(),
  } as unknown as WorkspaceSupport;
}

function containerRow(id: number): ContainerRow {
  return { id, shipmentId: 1 } as unknown as ContainerRow;
}

function plateAssignment(containerId: number, plate: string | null): AssignmentRow {
  return {
    shipmentContainerId: containerId,
    shipmentId: 1,
    plannedCarrierType: 'OWN',
    plannedVehiclePlateNumber: plate,
  } as unknown as AssignmentRow;
}

function fclRow(): ShipmentListRow {
  return { shipment: { id: 1, cargoMode: 'FCL' } } as unknown as ShipmentListRow;
}

function lclRow(): ShipmentListRow {
  return { shipment: { id: 1, cargoMode: 'LCL' } } as unknown as ShipmentListRow;
}

function counters(item: { dispatchLabelPlatedContainers: number; dispatchLabelContainersWithoutPlate: number }) {
  return [item.dispatchLabelPlatedContainers, item.dispatchLabelContainersWithoutPlate] as const;
}

describe('SIL-1352 — the row-label counters count BKS presence over live container rows', () => {
  it('a 0/partial/full plated matrix lands (0,2) / (1,1) / (2,0)', () => {
    const containers = [containerRow(11), containerRow(12)];
    const unplated = supportWith(containers, new Map([
      [11, plateAssignment(11, null)],
      [12, plateAssignment(12, null)],
    ]), null);
    assert.deepEqual(counters(buildOperationalSummary(fclRow(), unplated, ShipmentCusBucket.NEW, actor)), [0, 2]);

    const halfPlated = supportWith(containers, new Map([
      [11, plateAssignment(11, '15H-111.11')],
      [12, plateAssignment(12, null)],
    ]), null);
    assert.deepEqual(counters(buildOperationalSummary(fclRow(), halfPlated, ShipmentCusBucket.NEW, actor)), [1, 1]);

    const fullyPlated = supportWith(containers, new Map([
      [11, plateAssignment(11, '15H-111.11')],
      [12, plateAssignment(12, '15H-222.22')],
    ]), null);
    assert.deepEqual(counters(buildOperationalSummary(fclRow(), fullyPlated, ShipmentCusBucket.NEW, actor)), [2, 0]);
  });

  it('a plate on a carrier-less container still counts as a BKS', () => {
    // Carrier assignment state drives WAITING_CARRIER readiness, not the
    // label: the container HAS a BKS, the carrier cell is what is missing.
    const support = supportWith(
      [containerRow(11)],
      new Map([[11, plateAssignment(11, '15H-333.33')]]),
      null,
    );
    assert.deepEqual(counters(buildOperationalSummary(fclRow(), support, ShipmentCusBucket.NEW, actor)), [1, 0]);
  });

  it('an LCL lot without container rows folds its lot-level fulfillment in as ONE unit', () => {
    const platedLot = supportWith([], new Map(), plateAssignment(0, '15H-444.44'));
    assert.deepEqual(counters(buildOperationalSummary(lclRow(), platedLot, ShipmentCusBucket.NEW, actor)), [1, 0]);

    const unplatedLot = supportWith([], new Map(), plateAssignment(0, null));
    assert.deepEqual(counters(buildOperationalSummary(lclRow(), unplatedLot, ShipmentCusBucket.NEW, actor)), [0, 1]);
  });

  it('an FCL lot with no container rows keeps (0, 0) — no lot-level fold for FCL', () => {
    const support = supportWith([], new Map(), null);
    assert.deepEqual(counters(buildOperationalSummary(fclRow(), support, ShipmentCusBucket.NEW, actor)), [0, 0]);
  });
});

describe('SIL-1352 — the ± hủy law upstream of the counters', () => {
  it('the assignment feed drops canceled fulfillments, so a canceled plate never counts', () => {
    // The map the counters read is this query's output: isNull(canceledAt)
    // means a container whose fulfillment was canceled reads UNPLATED.
    assert.match(readsSource, /isNull\(s\.shipmentFulfillments\.canceledAt\)/);
  });
});
