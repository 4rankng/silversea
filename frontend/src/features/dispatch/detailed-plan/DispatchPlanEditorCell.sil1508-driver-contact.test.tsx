// SIL-1508 (DIS-09) — an external-vehicle row that already carries 'Đã phát
// lệnh' had no surface recording the external driver's name + phone: the only
// contact inputs live in the 'Phát lệnh cho tài xế' fieldset, which unmounts on
// issuance. The fix renders the SAME shared pair (useIssueOrder's issueDraft)
// in the Nhà xe / Xe-biển số cluster post-issuance and rides the plan save.
// Pins: the post-issuance inputs render beside Nhà xe / Xe-biển số, the save
// payload carries a touched pair (and omits an untouched one), reopen seeds
// the stored values, and the row keeps its 'Đã phát lệnh' status.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type * as DispatchPlanningClientModule from '../../../api/dispatchPlanningClient';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof DispatchPlanningClientModule>();
  return {
    ...actual,
    listDispatchFleetResources: vi.fn(),
    createCarrierFleetVehicle: vi.fn(),
    createInternalTruck: vi.fn(),
    updateLclTruck: vi.fn(),
  };
});

const getTrailersMock = vi.fn();
vi.mock('../../../api/configClient', () => ({
  configClient: { getTrailers: (...args: Array<unknown>) => getTrailersMock(...args) },
}));

vi.mock('../../../hooks/useCatalogQueries', () => ({
  useVehicleSizeClasses: () => ({ data: [] }),
}));
vi.mock('../../../hooks/usePricingQueries', () => ({
  useFreightPreview: () => ({ data: undefined }),
  useCarrierPricePreview: () => ({ data: undefined }),
}));
vi.mock('./useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => ({ tags: [], isLoading: false, error: null }),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(async (label: string) => ({ id: 99, label })), isCreating: false }),
}));

import { listDispatchFleetResources } from '../../../api/dispatchPlanningClient';
import type { DispatchShipmentRequest, DispatchShipmentResponse } from '../../../api/shipmentClient';
import { DispatchPlanEditorCell, type AtomicPlanSaveResult } from './DispatchPlanEditorCell';
import { detailRowKey } from './DispatchPlanCellValues';

const listResourcesMock = vi.mocked(listDispatchFleetResources);
getTrailersMock.mockResolvedValue([]);

function mockFleetResources() {
  listResourcesMock.mockImplementation((async (resource: string, filters: { q?: string; limit?: number } = {}) => {
    if (resource === 'EXTERNAL_CARRIER') {
      return { items: [{ id: 5, name: 'Nhà xe Việt', isActive: true }], nextCursor: null, total: 1, limit: filters.limit ?? 50 };
    }
    return { items: [], nextCursor: null, total: 0, limit: filters.limit ?? 50, suggestedItems: [] };
  }) as never);
}

const row = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-000200',
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  taskStatus: 'DISPATCHED',
  time: { deliveryDate: '2026-08-20', runHour: 8 },
  customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: 'Kho Bình Dương', routeName: null },
  docs: { billNumber: 'BL-2026-010', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: 'MSCU1234567', containerTypeLabel: '20DC', cargoWeightKg: '21500.00' },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: {
    carrierType: 'EXTERNAL',
    carrierName: 'Nhà xe Việt',
    externalCarrierId: 5,
    externalCarrierVehicleId: null,
    assignedPlate: '29C-111.22',
    assignedDriverName: null,
    assignedDriverPhone: null,
    tripId: 55,
    tripVersion: 1,
    tripCode: 'TRP-55',
    tripStatus: 'CREATED',
    driverAccepted: false,
  },
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  classification: 'SINGLE' as DispatchDetailPlanRow['classification'],
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  lotFullyPlated: false,
  plannedEndAt: null,
  ...overrides,
} as DispatchDetailPlanRow);

type IssueOrderBody = Omit<DispatchShipmentRequest, 'fulfillmentId' | 'expectedVersion'>;

function renderCell(item: DispatchDetailPlanRow, onAtomicSave = vi.fn().mockResolvedValue({
  fulfillmentVersion: 4,
  shipmentVersion: 6,
  classification: 'SINGLE',
  isCombined: false,
  operationalNotes: null,
  dispatch: item.dispatch,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  lotFullyPlated: false,
} as AtomicPlanSaveResult)) {
  const key = detailRowKey(item);
  render(
    <DispatchPlanEditorCell
      row={item}
      onAtomicSave={onAtomicSave as never}
      onCompleteExternalTrip={vi.fn() as never}
      onIssueOrder={vi.fn().mockResolvedValue({} as DispatchShipmentResponse) as never}
      openRequest={{ key, nonce: 1 }}
      onOpenRequestConsumed={vi.fn()}
    />,
  );
  return { onAtomicSave };
}

async function openDialog() {
  await waitFor(() => expect(screen.getByRole('heading', { name: /Chỉnh sửa điều phối/ })).toBeTruthy());
}

describe('SIL-1508 (DIS-09) — post-issuance external driver contact in the dispatch editor', () => {
  it('shows the pair in the Nhà xe / Xe-biển số cluster after issuance (the issue fieldset has unmounted)', async () => {
    mockFleetResources();
    renderCell(row());
    await openDialog();
    // Root-cause regression: the pre-issue fieldset is gone on an issued row…
    expect(screen.queryByText('Phát lệnh cho tài xế')).toBeNull();
    // …and the contact pair renders IN the dialog body beside the vehicle
    // cluster (labels of the post-issue block, not the fieldset's long form).
    const name = screen.getByLabelText('Tên tài xế (nhà xe ngoài)');
    const phone = screen.getByLabelText('SĐT tài xế (nhà xe ngoài)');
    expect(screen.queryByLabelText('Tên tài xế (nhà xe ngoài) — không bắt buộc')).toBeNull();
    expect(name.closest('.dispatch-assignment-dialog__vehicle')).not.toBeNull();
    expect(phone.closest('.dispatch-assignment-dialog__vehicle')).not.toBeNull();
  });

  it('a touched pair rides the plan save payload; the row keeps its Đã phát lệnh status and its notes stay separate', async () => {
    mockFleetResources();
    const { onAtomicSave } = renderCell(row());
    await openDialog();
    expect(screen.getByText('Đã phát lệnh')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tên tài xế (nhà xe ngoài)'), { target: { value: 'Nguyễn Văn Tài' } });
    fireEvent.change(screen.getByLabelText('SĐT tài xế (nhà xe ngoài)'), { target: { value: '0912345678' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi/ }));
    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledTimes(1));
    const [, body] = onAtomicSave.mock.calls[0] as [DispatchDetailPlanRow, Record<string, unknown>];
    expect(body).toMatchObject({ externalDriverName: 'Nguyễn Văn Tài', externalDriverPhone: '0912345678' });
    // Requirement: contact never folds into the task-note field.
    expect(body.operationalNotes ?? '').toBe('');
    // Requirement: the row keeps its 'Đã phát lệnh' status — the save body
    // carries no status/transition key at all.
    for (const key of Object.keys(body)) {
      expect(['taskStatus', 'status', 'dispatchStatus']).not.toContain(key);
    }
    expect(screen.getByText('Đã phát lệnh')).toBeTruthy();
  });

  it('an untouched pair never reaches the wire (omit = unchanged)', async () => {
    mockFleetResources();
    const { onAtomicSave } = renderCell(row({
      dispatch: { ...row().dispatch, assignedDriverName: 'Trần Thị Liên', assignedDriverPhone: '0987654321' } as DispatchDetailPlanRow['dispatch'],
    }));
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: /Lưu thay đổi/ }));
    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledTimes(1));
    const [, body] = onAtomicSave.mock.calls[0] as [DispatchDetailPlanRow, Record<string, unknown>];
    expect('externalDriverName' in body).toBe(false);
    expect('externalDriverPhone' in body).toBe(false);
  });

  it('reopen seeds the stored pair next to the plate (save + reopen round trip)', async () => {
    mockFleetResources();
    renderCell(row({
      dispatch: {
        ...row().dispatch,
        assignedDriverName: 'Trần Thị Liên',
        assignedDriverPhone: '0987654321',
      } as DispatchDetailPlanRow['dispatch'],
    }));
    await openDialog();
    expect(screen.getByLabelText('Tên tài xế (nhà xe ngoài)')).toHaveValue('Trần Thị Liên');
    expect(screen.getByLabelText('SĐT tài xế (nhà xe ngoài)')).toHaveValue('0987654321');
  });
});
