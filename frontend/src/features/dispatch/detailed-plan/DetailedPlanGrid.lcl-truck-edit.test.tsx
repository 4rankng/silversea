/**
 * SIL-1397 (DSP-06) — the FB-095 badge menu's "Đổi nhà xe/BKS" form is PER LOT
 * (QA-R11-LCL-B: a 2-member group offered ONE shared 'BKS thực (cả nhóm ghép)'
 * field — no KHÁCH TỰ VC, no per-lot options). The form now renders one
 * member block per lot — nhà xe select (catalog incl. KHÁCH TỰ VC) + that
 * lot's own BKS thực — and saves only the lots that changed: the plate
 * through the FB-093 `updateLclTruck` PER-LOT mode (`applyToGroup: false`),
 * the carrier through the per-lot `assignDispatchDetailCarrier` channel.
 * Verify (ticket): 2 lô đổi được riêng, không ép 1 biển số chung. GP-03
 * (spec 23/10 §1): no "BKS báo khách" field on the ĐV side.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { MonthProvider } from '../../../hooks/useMonth';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const updateLclTruckMock = vi.hoisted(() => vi.fn(async () => ({ updatedShipmentIds: [32] })));
const assignCarrierMock = vi.hoisted(() => vi.fn(async () => ({
  fulfillmentId: 202,
  fulfillmentVersion: 2,
  carrierType: 'EXTERNAL' as const,
  externalCarrierId: 7,
  carrierName: 'KHÁCH TỰ VC',
  externalCarrierVehicleId: null,
  assignedPlate: null,
  lotFullyPlated: false,
})));
// The QA data shape: catalog names pasted from chat/docs carry zero-width
// paste artifacts INSIDE the visible words — identical on screen, different
// bytes. The type-ahead fold must strip them (QA 30/11: 'KHÁCH', 'TỰ VC' and
// the full label all missed «KHÁCH TỰ VC» while the unfiltered list showed it).
const ZWSP = String.fromCharCode(0x200b);
// The option carries the QA-shaped (zero-width-dirty) label; assertions match
// the VISIBLE text — folding the same artifacts the search normalization does.
const KHACH_TU_VC_OPTION = {
  name: (name: string) => name.split(ZWSP).join('') === 'KHÁCH TỰ VC',
};
const listFleetResourcesMock = vi.hoisted(() => vi.fn(async () => ({
  items: [
    { id: 7, name: `KHÁC${String.fromCharCode(0x200b)}H TỰ V${String.fromCharCode(0x200b)}C`, legalName: null },
    { id: 8, name: 'Nhà xe Thanh Phong', legalName: null },
  ],
  nextCursor: null,
})));
// Every live member of the group — the on-page rows carry both lots here, so
// the fetch joins nothing; the off-page test overrides it below.
const listMembersMock = vi.hoisted(() => vi.fn(async (groupId: string) => ({
  groupId,
  members: [
    {
      shipmentId: 31,
      order: 1,
      billNumber: 'BL-LCL-1',
      bookingRef: null,
      shipmentCode: 'SS-000300',
      fulfillmentId: 201,
      fulfillmentVersion: 1,
      carrierType: null,
      externalCarrierId: null,
      carrierName: null,
      assignedPlate: null,
      actualTruckNo: '29C-123.45',
    },
    {
      shipmentId: 32,
      order: 2,
      billNumber: 'BL-LCL-2',
      bookingRef: null,
      shipmentCode: 'SS-000301',
      fulfillmentId: 202,
      fulfillmentVersion: 1,
      carrierType: 'EXTERNAL',
      externalCarrierId: 8,
      carrierName: 'Nhà xe Thanh Phong',
      assignedPlate: '51K-888.88',
      actualTruckNo: '29C-123.45',
    },
  ],
})));
const toastMock = vi.hoisted(() => vi.fn());

vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  updateLclTruck: updateLclTruckMock,
  assignDispatchDetailCarrier: assignCarrierMock,
  listDispatchFleetResources: listFleetResourcesMock,
  listLclCostGroupMembers: listMembersMock,
}));
vi.mock('../../../components/shared/Toast', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => ({ toast: toastMock }),
}));

import { DetailedPlanGrid } from './DetailedPlanGrid';
import { EMPTY_DETAILED_PLAN_FILTERS } from './useDispatchDetailPlan';

const groupFacts = {
  groupId: 'grp-1',
  memberCount: 2,
  actualTruckNo: '29C-123.45',
  billingTruckNo: null,
  vehicleClassCode: 'CONT20',
  vehicleClassName: 'Container 20 feet',
};

const memberRow = (
  over: Partial<DispatchDetailPlanRow>,
): DispatchDetailPlanRow => ({
  fulfillmentId: 201,
  version: 1,
  shipmentId: 31,
  shipmentVersion: 1,
  shipmentCode: 'SS-000300',
  fulfillmentType: 'LCL_SHIPMENT',
  cargoMode: 'LCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-10-20', runHour: 8 },
  customerRoute: { customerName: 'Công ty Lẻ', factoryName: 'Kho Q.7', deliveryPoint: 'Kho Q.7', routeName: null },
  docs: { billNumber: 'BL-LCL-1', tradeDirection: 'IMPORT', declarationNumbers: [] },
  container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '1922.00' },
  lcl: {
    packageCount: 5,
    packageType: 'PALLET',
    cargoVolumeCbm: '4.000',
    group: { ...groupFacts, order: 1 },
  },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  isCombined: false,
  classification: 'LCL',
  lotFullyPlated: false,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  ...over,
} as unknown as DispatchDetailPlanRow);

/** The QA-R11-LCL-B shape: two members of one cost group. */
const groupRows = () => [
  memberRow({ shipmentId: 31, fulfillmentId: 201, docs: { billNumber: 'BL-LCL-1', tradeDirection: 'IMPORT', declarationNumbers: [] }, lcl: { packageCount: 5, packageType: 'PALLET', cargoVolumeCbm: '4.000', group: { ...groupFacts, order: 1 } } } as Partial<DispatchDetailPlanRow>),
  memberRow({
    shipmentId: 32,
    fulfillmentId: 202,
    docs: { billNumber: 'BL-LCL-2', tradeDirection: 'IMPORT', declarationNumbers: [] },
    lcl: { packageCount: 3, packageType: 'PALLET', cargoVolumeCbm: '2.500', group: { ...groupFacts, order: 2 } },
    dispatch: { carrierType: 'EXTERNAL', carrierName: 'Nhà xe Thanh Phong', externalCarrierId: 8, externalCarrierVehicleId: null, assignedPlate: '51K-888.88' },
  } as Partial<DispatchDetailPlanRow>),
];

function renderGrid(onLclTruckUpdated: () => void, options: { items?: DispatchDetailPlanRow[] } = {}) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <MonthProvider>
          <DetailedPlanGrid
            filters={EMPTY_DETAILED_PLAN_FILTERS}
            onFilterChange={vi.fn()}
            loadDeliveryPointFacets={vi.fn()}
            loadPickupPortFacets={vi.fn()}
            loadDropoffPortFacets={vi.fn()}
            items={options.items ?? groupRows()}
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
            onUnmergeLclLot={vi.fn()}
            onLclTruckUpdated={onLclTruckUpdated}
          />
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

async function openPerLotForm() {
  // The badge opens the group menu; 'Đổi nhà xe/BKS' lands in the per-lot form.
  fireEvent.click(screen.getAllByRole('button', { name: 'Ghép (1/2)' })[0]!);
  fireEvent.click(screen.getByRole('button', { name: 'Đổi nhà xe/BKS' }));
  await screen.findByRole('button', { name: 'Lưu xe/BKS' });
}

// The suggestion panel mounts only with overlay geometry resolved (the same
// stubs LclGroupTruckEditDialog.test owns) — jsdom has no layout.
function stubSuggestionGeometry() {
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 200, y: 470, width: 260, height: 36 }),
  );
}

/** Focus-open the searchable nhà xe picker (the real-user flow), catalog
 *  settled — the same recipe as LclGroupTruckEditDialog.test. */
async function openCarrierPicker(name: string) {
  await act(async () => {
    const { promise: settle, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 0);
    await settle;
  });
  const input = screen.getByRole('combobox', { name });
  await act(async () => {
    input.focus();
    fireEvent.focusIn(input);
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 0);
    await promise;
  });
  expect(input).toHaveAttribute('aria-expanded', 'true');
  return input;
}

describe('SIL-1397 (DSP-06) — Đổi nhà xe/BKS per lot', () => {
  it('renders one BKS thực per member — never the shared (cả nhóm ghép) field', async () => {
    renderGrid(vi.fn());
    await openPerLotForm();

    expect(screen.queryByLabelText('BKS thực (cả nhóm ghép)')).toBeNull();
    const plates = screen.getAllByLabelText('BKS thực') as HTMLInputElement[];
    expect(plates).toHaveLength(2);
    // Seeded from each lot's OWN identity: lot 1 falls back to the group
    // plate, lot 2 keeps its own.
    expect(plates[0]!.value).toBe('29C-123.45');
    expect(plates[1]!.value).toBe('51K-888.88');
    expect(screen.getByText('Lô 1 · BL-LCL-1')).toBeTruthy();
    expect(screen.getByText('Lô 2 · BL-LCL-2')).toBeTruthy();
    // GP-03 — the CUS-side plate never renders on the ĐV form.
    expect(screen.queryByLabelText(/BKS báo khách/)).toBeNull();
    // One searchable nhà xe picker per member, uniquely named.
    expect(screen.getByRole('combobox', { name: 'Nhà xe — Lô 1 · BL-LCL-1' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Nhà xe — Lô 2 · BL-LCL-2' })).toBeTruthy();
  });

  it('2 lô đổi được riêng: changing lot 2 alone writes ONLY lot 2 (applyToGroup: false)', async () => {
    updateLclTruckMock.mockClear();
    toastMock.mockClear();
    const onLclTruckUpdated = vi.fn();
    renderGrid(onLclTruckUpdated);
    await openPerLotForm();

    const plates = screen.getAllByLabelText('BKS thực') as HTMLInputElement[];
    fireEvent.change(plates[1]!, { target: { value: '51K-999.99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));

    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(updateLclTruckMock).toHaveBeenCalledWith({ shipmentId: 32, actualTruckNo: '51K-999.99', applyToGroup: false });
    // Lot 1 untouched — the shared-plate rewrite is gone.
    expect(assignCarrierMock).not.toHaveBeenCalled();
    await waitFor(() => expect(onLclTruckUpdated).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('offers KHÁCH TỰ VC and saves a per-lot nhà xe change through the carrier channel', async () => {
    assignCarrierMock.mockClear();
    updateLclTruckMock.mockClear();
    renderGrid(vi.fn());
    await openPerLotForm();

    // The shared carrier catalog includes KHÁCH TỰ VC (customers.isCarrier);
    // TYPE-AHEAD filters the dropdown (QA retest #12019 — 'gõ KHÁCH TỰ VC
    // phải hiện lựa chọn'; the plain select showed nothing while typing).
    stubSuggestionGeometry();
    const carrier2 = await openCarrierPicker('Nhà xe — Lô 2 · BL-LCL-2');
    // Every reasonable query of the QA input shape finds the option — the
    // uppercase/diacritics prefix, the full typed label, and a mid-string
    // substring ('TỰ VC') — even though the catalog name carries the QA's
    // zero-width paste artifacts.
    for (const query of ['KHÁCH', 'KHÁCH TỰ VC', 'TỰ VC']) {
      fireEvent.change(carrier2, { target: { value: query } });
      expect(await screen.findByRole('option', KHACH_TU_VC_OPTION)).toBeTruthy();
    }
    fireEvent.change(carrier2, { target: { value: 'KHÁCH' } });
    fireEvent.click(await screen.findByRole('option', KHACH_TU_VC_OPTION));

    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));
    await waitFor(() => expect(assignCarrierMock).toHaveBeenCalledTimes(1));
    expect(assignCarrierMock).toHaveBeenCalledWith(202, {
      expectedVersion: 1,
      carrierType: 'EXTERNAL',
      externalCarrierId: 7,
    });
    // Only the carrier moved — the plate was not rewritten.
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });

  it('refuses a carrier clear — the "chưa chọn" entry is a seed state, never a saveable clear', async () => {
    assignCarrierMock.mockClear();
    updateLclTruckMock.mockClear();
    renderGrid(vi.fn());
    await openPerLotForm();

    // Lot 2 seeds 'Nhà xe Thanh Phong'; switching back to the empty entry
    // must refuse instead of posting a NaN carrier id.
    stubSuggestionGeometry();
    const carrier2 = await openCarrierPicker('Nhà xe — Lô 2 · BL-LCL-2');
    fireEvent.change(carrier2, { target: { value: 'chưa chọn' } });
    fireEvent.click(await screen.findByRole('option', { name: /chưa chọn nhà xe/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Chọn nhà xe cho Lô 2 · BL-LCL-2');
    expect(assignCarrierMock).not.toHaveBeenCalled();
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });

  it('persists BOTH members when both change — one carrier write per lot (QA retest: verify persist cả 2)', async () => {
    assignCarrierMock.mockClear();
    updateLclTruckMock.mockClear();
    renderGrid(vi.fn());
    await openPerLotForm();

    stubSuggestionGeometry();
    const carrier1 = await openCarrierPicker('Nhà xe — Lô 1 · BL-LCL-1');
    fireEvent.change(carrier1, { target: { value: 'Thanh Phong' } });
    fireEvent.click(await screen.findByRole('option', { name: /Nhà xe Thanh Phong/ }));
    const carrier2 = await openCarrierPicker('Nhà xe — Lô 2 · BL-LCL-2');
    fireEvent.change(carrier2, { target: { value: 'KHÁCH' } });
    fireEvent.click(await screen.findByRole('option', KHACH_TU_VC_OPTION));

    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));
    await waitFor(() => expect(assignCarrierMock).toHaveBeenCalledTimes(2));
    expect(assignCarrierMock).toHaveBeenCalledWith(201, expect.objectContaining({ carrierType: 'EXTERNAL', externalCarrierId: 8 }));
    expect(assignCarrierMock).toHaveBeenCalledWith(202, expect.objectContaining({ carrierType: 'EXTERNAL', externalCarrierId: 7 }));
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });

  it('a save with nothing changed refuses locally with the actionable message', async () => {
    updateLclTruckMock.mockClear();
    assignCarrierMock.mockClear();
    renderGrid(vi.fn());
    await openPerLotForm();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Chưa có gì thay đổi');
    expect(updateLclTruckMock).not.toHaveBeenCalled();
    expect(assignCarrierMock).not.toHaveBeenCalled();
  });

  it('the form lists ALL group members — an off-page member joins from the members API and saves independently', async () => {
    updateLclTruckMock.mockClear();
    assignCarrierMock.mockClear();
    const onLclTruckUpdated = vi.fn();
    // The board page carries ONLY Lô 1 — Lô 2 lives on another page (the QA
    // 30/11 repro: the form used to stop at the page boundary and demanded a
    // second form on the other page for «2 lô đổi được riêng»).
    renderGrid(onLclTruckUpdated, { items: [groupRows()[0]!] });
    await openPerLotForm();

    // Both members render their own per-lot sections once the members fetch
    // lands — the boundary note never fires over members already loading.
    expect(await screen.findByText('Lô 2 · BL-LCL-2')).toBeTruthy();
    expect(screen.getByText('Lô 1 · BL-LCL-1')).toBeTruthy();
    expect(screen.queryByText(/không chỉnh trong form này/)).toBeNull();
    const plates = screen.getAllByLabelText('BKS thực') as HTMLInputElement[];
    expect(plates).toHaveLength(2);
    expect(screen.getByRole('combobox', { name: 'Nhà xe — Lô 2 · BL-LCL-2' })).toBeTruthy();

    // 2 lô đổi được riêng: the OFF-PAGE member changes alone.
    fireEvent.change(plates[1]!, { target: { value: '51K-999.99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));

    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(updateLclTruckMock).toHaveBeenCalledWith({ shipmentId: 32, actualTruckNo: '51K-999.99', applyToGroup: false });
    expect(assignCarrierMock).not.toHaveBeenCalled();
    await waitFor(() => expect(onLclTruckUpdated).toHaveBeenCalledTimes(1));
  });
});
