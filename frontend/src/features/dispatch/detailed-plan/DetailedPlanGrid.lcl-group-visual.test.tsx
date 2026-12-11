import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { MonthProvider } from '../../../hooks/useMonth';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const useTaskTagsMock = vi.fn(() => ({ tags: [], isLoading: false, error: null }));
vi.mock('./useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => useTaskTagsMock(),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(), isCreating: false }),
}));

import { DetailedPlanGrid } from './DetailedPlanGrid';
import { DispatchPlanCardList } from './DispatchPlanCardList';
import { EMPTY_DETAILED_PLAN_FILTERS } from './useDispatchDetailPlan';
import {
  LCL_MERGE_GROUP_PALETTE,
  clusterLclMergeGroups,
  lclMergeGroupColor,
  lclMergeGroupKey,
} from './lclMergeGroupVisual';

const makeRow = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 501,
  version: 1,
  shipmentId: 501,
  shipmentVersion: 1,
  shipmentCode: 'SS-000501',
  fulfillmentType: 'LCL_SHIPMENT',
  cargoMode: 'LCL',
  classification: 'LCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-12-10', runHour: 8 },
  customerRoute: { customerName: 'Khách hàng Lẻ', factoryName: 'Kho A', deliveryPoint: 'Kho A', routeName: null },
  docs: { billNumber: 'BL-LCL-501', tradeDirection: 'IMPORT', declarationNumbers: [] },
  container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '1200.00' },
  lcl: {
    packageCount: 3,
    packageType: 'PALLET',
    cargoVolumeCbm: '2.500',
    group: null,
  },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  isCombined: false,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  lotFullyPlated: false,
  ...overrides,
} as DispatchDetailPlanRow);

const groupedLclRow = (
  id: number,
  bill: string,
  groupId: string,
  order: number,
  memberCount: number,
  dimension: 'COST' | 'REV' = 'COST',
): DispatchDetailPlanRow => makeRow({
  fulfillmentId: id,
  shipmentId: id,
  shipmentCode: `SS-${id}`,
  docs: { billNumber: bill, tradeDirection: 'IMPORT', declarationNumbers: [] },
  lcl: {
    packageCount: 2,
    packageType: 'PALLET',
    cargoVolumeCbm: '1.500',
    group: {
      dimension,
      groupId,
      order,
      memberCount,
      actualTruckNo: '15C-111.11',
      billingTruckNo: null,
      vehicleClassCode: '3.5T',
      vehicleClassName: 'Xe 3.5 tấn',
    },
  },
});

const fclRow = (id: number, containerNumber: string): DispatchDetailPlanRow => makeRow({
  fulfillmentId: id,
  shipmentId: id,
  shipmentCode: `SS-${id}`,
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  classification: 'SINGLE',
  docs: { billNumber: `BL-${id}`, tradeDirection: 'IMPORT', declarationNumbers: [] },
  container: { containerNumber, containerTypeLabel: '20DC', cargoWeightKg: '18000.00' },
  lcl: null,
});

function renderGrid(items: DispatchDetailPlanRow[], extraProps: Record<string, unknown> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <MonthProvider>
          <DetailedPlanGrid
            filters={EMPTY_DETAILED_PLAN_FILTERS}
            onFilterChange={vi.fn()}
            loadDeliveryPointFacets={vi.fn().mockResolvedValue([])}
            loadPickupPortFacets={vi.fn().mockResolvedValue([])}
            loadDropoffPortFacets={vi.fn().mockResolvedValue([])}
            items={items}
            loading={false}
            error={null}
            onRetry={vi.fn()}
            assignmentError={null}
            lotBanner={null}
            onClearLotBanner={vi.fn()}
            presence={null}
            zones={[]}
            sortKey={null}
            sortDirection="asc"
            onToggleSort={vi.fn()}
            onAtomicSave={vi.fn()}
            onCompleteExternalTrip={vi.fn()}
            onIssueOrder={vi.fn()}
            {...extraProps}
          />
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('LCL merge-group clustering and stable color helpers', () => {
  it('clusters interleaved members of each merge group contiguously in ascending group order while keeping ungrouped rows intact', () => {
    const fcl = fclRow(1, 'MSCU0000001');
    const g1Lot2 = groupedLclRow(2, 'BL-G1-2', 'grp-alpha', 2, 2);
    const solo = makeRow({ fulfillmentId: 3, shipmentId: 3, docs: { billNumber: 'BL-SOLO', tradeDirection: 'IMPORT', declarationNumbers: [] } });
    const g2Lot3 = groupedLclRow(4, 'BL-G2-3', 'grp-beta', 3, 3);
    const g1Lot1 = groupedLclRow(5, 'BL-G1-1', 'grp-alpha', 1, 2);
    const g2Lot1 = groupedLclRow(6, 'BL-G2-1', 'grp-beta', 1, 3);
    const g2Lot2 = groupedLclRow(7, 'BL-G2-2', 'grp-beta', 2, 3);

    const clustered = clusterLclMergeGroups([fcl, g1Lot2, solo, g2Lot3, g1Lot1, g2Lot1, g2Lot2]);
    expect(clustered.map((r) => r.docs.billNumber)).toEqual([
      'BL-1',
      'BL-G1-1',
      'BL-G1-2',
      'BL-SOLO',
      'BL-G2-1',
      'BL-G2-2',
      'BL-G2-3',
    ]);
    // Idempotent when already clustered.
    expect(clusterLclMergeGroups(clustered).map((r) => r.fulfillmentId)).toEqual(
      clustered.map((r) => r.fulfillmentId),
    );
  });

  it('produces one deterministic color per groupId independent of surrounding rows or call order', () => {
    const idA = '6b6d331d-9a7d-42e9-aa82-05e57f573373';
    const idB = '3325c8eb-ff25-49eb-a549-ec1233ff0ae8';
    const colorA1 = lclMergeGroupColor(idA);
    const colorB1 = lclMergeGroupColor(idB);
    expect(LCL_MERGE_GROUP_PALETTE).toContain(colorA1);
    expect(LCL_MERGE_GROUP_PALETTE).toContain(colorB1);
    expect(lclMergeGroupColor(idA)).toBe(colorA1);
    expect(lclMergeGroupColor(idB)).toBe(colorB1);
  });

  it('extracts groupId for merged LCL rows (COST or REV) and returns null for FCL or ungrouped LCL rows', () => {
    expect(lclMergeGroupKey(groupedLclRow(10, 'BL-C', 'cost-1', 1, 2, 'COST'))).toBe('cost-1');
    expect(lclMergeGroupKey(groupedLclRow(11, 'BL-R', 'rev-1', 1, 2, 'REV'))).toBe('rev-1');
    expect(lclMergeGroupKey(makeRow())).toBeNull();
    expect(lclMergeGroupKey(fclRow(12, 'MSCU1111111'))).toBeNull();
  });
});

describe('DetailedPlanGrid — LCL merge-group adjacent sort and outer-left color bar', () => {
  it('renders merged LCL rows adjacent with identical stable group bar color and leaves FCL/ungrouped rows unstyled', () => {
    const g1Id = 'grp-truck-1';
    const g2Id = 'grp-truck-2';
    const { container } = renderGrid([
      fclRow(10, 'MSCU1000001'),
      groupedLclRow(11, 'BL-G1-2', g1Id, 2, 2),
      makeRow({ fulfillmentId: 12, shipmentId: 12, docs: { billNumber: 'BL-UNGROUPED', tradeDirection: 'IMPORT', declarationNumbers: [] } }),
      groupedLclRow(13, 'BL-G1-1', g1Id, 1, 2),
      groupedLclRow(14, 'BL-G2-1', g2Id, 1, 2),
      groupedLclRow(15, 'BL-G2-2', g2Id, 2, 2),
    ]);

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(6);

    // Order: FCL, G1 (1/2, 2/2 adjacent), ungrouped, G2 (1/2, 2/2 adjacent).
    const bills = rows.map((tr) => tr.querySelector('.detailed-plan-grid__route-bill')?.textContent);
    expect(bills).toEqual([
      'Bill: BL-10',
      'Bill: BL-G1-1',
      'Bill: BL-G1-2',
      'Bill: BL-UNGROUPED',
      'Bill: BL-G2-1',
      'Bill: BL-G2-2',
    ]);

    // Unmerged rows have no group bar class or CSS variable.
    expect(rows[0].classList.contains('detailed-plan-grid__row--lcl-grouped')).toBe(false);
    expect(rows[0].getAttribute('data-lcl-group-id')).toBeNull();
    expect((rows[0] as HTMLElement).style.getPropertyValue('--lcl-group-bar-color')).toBe('');
    expect(rows[3].classList.contains('detailed-plan-grid__row--lcl-grouped')).toBe(false);

    // Group 1 members share the exact deterministic color; Group 2 members share theirs.
    expect(rows[1].classList.contains('detailed-plan-grid__row--lcl-grouped')).toBe(true);
    expect(rows[2].classList.contains('detailed-plan-grid__row--lcl-grouped')).toBe(true);
    expect(rows[1].getAttribute('data-lcl-group-id')).toBe(g1Id);
    expect(rows[2].getAttribute('data-lcl-group-id')).toBe(g1Id);
    expect((rows[1] as HTMLElement).style.getPropertyValue('--lcl-group-bar-color')).toBe(lclMergeGroupColor(g1Id));
    expect((rows[2] as HTMLElement).style.getPropertyValue('--lcl-group-bar-color')).toBe(lclMergeGroupColor(g1Id));

    expect(rows[4].getAttribute('data-lcl-group-id')).toBe(g2Id);
    expect(rows[5].getAttribute('data-lcl-group-id')).toBe(g2Id);
    expect((rows[4] as HTMLElement).style.getPropertyValue('--lcl-group-bar-color')).toBe(lclMergeGroupColor(g2Id));
    expect((rows[5] as HTMLElement).style.getPropertyValue('--lcl-group-bar-color')).toBe(lclMergeGroupColor(g2Id));
  });

  it('adds zero extra columns and zero headers in both normal mode and selection-rail mode', () => {
    const sample = [groupedLclRow(20, 'BL-A1', 'grp-cols', 1, 2), groupedLclRow(21, 'BL-A2', 'grp-cols', 2, 2)];

    const normal = renderGrid(sample);
    expect(normal.container.querySelectorAll('colgroup col')).toHaveLength(12);
    expect(normal.container.querySelectorAll('thead th')).toHaveLength(12);
    expect(normal.container.querySelectorAll('tbody tr:first-child td')).toHaveLength(12);
    normal.unmount();

    const selectable = renderGrid(sample, {
      lclMergeMode: true,
      selectedLclRowKeys: new Set<string>(),
      onToggleLclSelection: vi.fn(),
    });
    expect(selectable.container.querySelectorAll('colgroup col')).toHaveLength(13);
    expect(selectable.container.querySelectorAll('thead th')).toHaveLength(13);
    expect(selectable.container.querySelectorAll('tbody tr:first-child td')).toHaveLength(13);
  });

  it('paints the left-edge bar as a zero-width positioned strip on the first cell — never a column, a border or a box-shadow', () => {
    // jsdom computes no pseudo-element styles, so the two facts a live browser
    // would prove are pinned on the source: the bar is a solid ::before strip
    // (the product-wide flat-surface reset zeroes every box-shadow, which
    // silently erased an inset-shadow bar), and it takes no horizontal space
    // (no border/padding on the cell, so no reading column narrows).
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const bar = css.match(/\.detailed-plan-grid__row--lcl-grouped\s*>\s*td:first-child::before\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(bar, 'the first-cell bar rule must exist').not.toBe('');
    expect(bar).toContain("content: '';");
    expect(bar).toContain('position: absolute;');
    expect(bar).toMatch(/inset:\s*0 auto 0 0;/);
    expect(bar).toMatch(/width:\s*[2-5]px;/);
    expect(bar).toContain('background: var(--lcl-group-bar-color);');
    expect(bar).not.toContain('box-shadow');
    expect(bar).not.toMatch(/border|padding/);
    expect(css).toMatch(/\.detailed-plan-grid__row--lcl-grouped\s*>\s*td:first-child\s*\{[^}]*position:\s*relative;/);

    const cardBar = css.match(/\.dpcard--lcl-grouped::before\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(cardBar, 'the card bar rule must exist').not.toBe('');
    expect(cardBar).toContain("content: '';");
    expect(cardBar).toContain('position: absolute;');
    expect(cardBar).toMatch(/inset:\s*0 auto 0 0;/);
    expect(cardBar).toContain('background: var(--lcl-group-bar-color);');
    expect(cardBar).not.toContain('box-shadow');
    expect(css).toMatch(/\.dpcard--lcl-grouped\s*\{[^}]*position:\s*relative;/);
  });

  it('mobile card list also clusters merged LCL cards adjacently and applies the stable left-edge bar', () => {
    const g1Id = 'grp-card-1';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <DispatchPlanCardList
            items={[
              groupedLclRow(31, 'BL-C2', g1Id, 2, 2),
              fclRow(32, 'MSCU3200000'),
              groupedLclRow(33, 'BL-C1', g1Id, 1, 2),
            ]}
            onEditPlan={vi.fn()}
            onChangeVehicle={vi.fn()}
            onChangeGroupTruckInline={vi.fn()}
            onExpandNote={vi.fn()}
            onAtomicSave={vi.fn()}
            onIssueOrder={vi.fn()}
            editRequest={null}
            onOpenRequestConsumed={vi.fn()}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const cards = Array.from(container.querySelectorAll('li.dpcard')) as HTMLElement[];
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.querySelector('.dpcard__bill')?.textContent)).toEqual(['BL-C1', 'BL-C2', 'BL-32']);
    expect(cards[0].classList.contains('dpcard--lcl-grouped')).toBe(true);
    expect(cards[1].classList.contains('dpcard--lcl-grouped')).toBe(true);
    expect(cards[2].classList.contains('dpcard--lcl-grouped')).toBe(false);
    expect(cards[0].style.getPropertyValue('--lcl-group-bar-color')).toBe(lclMergeGroupColor(g1Id));
    expect(cards[1].style.getPropertyValue('--lcl-group-bar-color')).toBe(lclMergeGroupColor(g1Id));
    expect(cards[2].style.getPropertyValue('--lcl-group-bar-color')).toBe('');
  });
});
