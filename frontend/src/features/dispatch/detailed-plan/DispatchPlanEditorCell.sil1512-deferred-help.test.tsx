/**
 * SIL-1512 (LCL-04) — "Chỉnh sửa điều phối" · 'Cước trả dự kiến': khi bỏ
 * trống + nhà xe NGOÀI chưa có giá ký, helpText phải nói KHI NÀO giá xuất
 * hiện (tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến, phân bổ
 * lead/follower theo cấu hình) thay vì câu "Chưa có giá ký nhà xe…" không
 * hẹn lịch — QA 1201/1202 (nhóm QA-DEC01-15T-GROUP-A/B) thấy ô trần vô
 * giải thích trước phát lệnh. Cùng một từ vựng với ghi chú defer của bảng
 * Kiểm soát lô hàng (CARRIER_PAYABLE_DEFERRAL_NOTE).
 */
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof DispatchPlanningClientModule>();
  return {
    ...actual,
    listDispatchFleetResources: vi.fn(async () => ({ items: [], nextCursor: null, total: 0, limit: 50, suggestedItems: [] })),
    createCarrierFleetVehicle: vi.fn(),
    createInternalTruck: vi.fn(),
    updateLclTruck: vi.fn(),
  };
});

const getTrailersMock = vi.fn(async () => []);
vi.mock('../../../api/configClient', () => ({
  configClient: { getTrailers: () => getTrailersMock() },
}));
vi.mock('../../../hooks/useCatalogQueries', () => ({
  useVehicleSizeClasses: () => ({ data: [] }),
}));

const carrierPriceMock = vi.fn<(input: unknown) => { data?: { price: number; matched: 'SUPPLIER' | 'GENERIC' | null } }>(() => ({ data: undefined }));
vi.mock('../../../hooks/usePricingQueries', () => ({
  useFreightPreview: () => ({ data: undefined }),
  useCarrierPricePreview: (input: unknown) => carrierPriceMock(input),
}));
vi.mock('./useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => ({ tags: [], isLoading: false, error: null }),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(async (label: string) => ({ id: 99, label })), isCreating: false }),
}));

import type * as DispatchPlanningClientModule from '../../../api/dispatchPlanningClient';
import { DispatchPlanEditorCell, type AtomicPlanSaveResult } from './DispatchPlanEditorCell';
import { detailRowKey } from './DispatchPlanCellValues';

const row = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-QA-15T-A',
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-12-01', runHour: 8 },
  customerRoute: { customerName: 'QA-DEC01 khách', factoryName: null, deliveryPoint: null, routeName: null },
  docs: { billNumber: 'QA-DEC01-15T-A', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: 'QAcont15TA', containerTypeLabel: '20DC', cargoWeightKg: '15000.00' },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: {
    carrierType: 'EXTERNAL',
    carrierName: 'QA UI Carrier 1128',
    externalCarrierId: 9,
    externalCarrierVehicleId: null,
    assignedPlate: '29C-1',
  },
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  classification: 'SINGLE' as DispatchDetailPlanRow['classification'],
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  lotFullyPlated: false,
  plannedEndAt: null,
  ...overrides,
} as DispatchDetailPlanRow);

const atomicSaveMock = vi.fn(async () => ({} as AtomicPlanSaveResult));

function renderEditor(item: DispatchDetailPlanRow) {
  return render(
    <DispatchPlanEditorCell
      row={item}
      onAtomicSave={atomicSaveMock as never}
      onIssueOrder={vi.fn() as never}
      onCompleteExternalTrip={vi.fn() as never}
      openRequest={{ key: detailRowKey(item), nonce: 1 }}
      onOpenRequestConsumed={vi.fn()}
    />,
  );
}

describe('SIL-1512 — helpText deferred của Cước trả dự kiến nói khi nào giá xuất hiện', () => {
  it('bỏ trống + nhà xe ngoài chưa có giá ký → hẹn mốc hoàn thành chuyến (phân bổ lead/follower theo cấu hình)', async () => {
    carrierPriceMock.mockReturnValue({ data: undefined });
    renderEditor(row());
    await waitFor(() => expect(screen.getByText(/Chỉnh sửa điều phối/)).toBeTruthy());
    expect((screen.getByLabelText('Cước trả dự kiến') as HTMLInputElement).value).toBe('');
    expect(
      screen.getByText('Bỏ trống = giá trả tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến (phân bổ lead/follower theo cấu hình); nhập tay nếu muốn chốt trước.'),
    ).toBeTruthy();
    // Câu cũ không hẹn lịch không còn là câu trả lời cho nhánh defer.
    expect(screen.queryByText(/Chưa có giá ký nhà xe — nhập tay/)).toBeNull();
  });

  it('giá bảng trả về (matched) → helpText nói nguồn giá, không hứa hẹn defer', async () => {
    carrierPriceMock.mockReturnValue({ data: { price: 3937500, matched: 'SUPPLIER' } });
    renderEditor(row({ estimates: { plannedRevenue: null, plannedCarrierCost: '0' } }));
    await waitFor(() => expect(screen.getByText(/Chỉnh sửa điều phối/)).toBeTruthy());
    expect(screen.getByText('Theo bảng giá nhà xe (giá riêng của nhà xe).')).toBeTruthy();
    expect(screen.queryByText(/tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến/)).toBeNull();
  });
});
