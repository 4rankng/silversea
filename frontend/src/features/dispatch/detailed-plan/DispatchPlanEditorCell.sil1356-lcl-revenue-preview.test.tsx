// SIL-1356 (id 1695, K9.11, KB Ch.9 §9.6) — hộp "Chỉnh sửa điều phối" trên
// /dispatch-detail từng hiện "Cước thu dự kiến" = 0 cho lô hàng lẻ (LCL) dù
// lô đã có giá ký: preview cước thu gài khóa loại xe theo fold container
// (CONT20/CONT40) nên hàng lẻ (không có container) không bao giờ hỏi bảng
// giá — cả Lô lẻ độc lập lẫn Lô 1 của nhóm gộp đều ngồi nhìn stored 0.
// Sau fix: LCL hỏi bằng sourcingVehicleClassCode của chính lô (cùng khóa
// merge popup/setLclLotRevClass dùng), Lô 1 + lô độc lập nhận seed tổng giá
// đã ký (cước + phụ phí dầu), chưa có bảng giá → MANUAL dọn 0 + help nêu
// lý do; lô phụ nhóm ghép (REV, order > 1) KHÔNG hỏi — Lô 1 giữ 100% cước
// thu nhóm, seed giá lane lên dòng lô phụ là bịa tiền; FCL giữ nguyên fold.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DispatchPlanningApi from '../../../api/dispatchPlanningClient';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof DispatchPlanningApi>();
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
  useVehicleSizeClasses: () => ({
    data: [
      { id: 1, code: '8T', name: 'Xe 8 tấn', isContainer: false },
      { id: 2, code: 'CONT20', name: 'Container 20 feet', isContainer: true },
      { id: 3, code: 'CONT20.HEAVY', name: 'Cont 20 nặng - Trọng tải > 20 tấn', isContainer: true },
    ],
  }),
}));

import { listDispatchFleetResources } from '../../../api/dispatchPlanningClient';
import { DispatchPlanEditorCell, type AtomicPlanSaveResult } from './DispatchPlanEditorCell';
import { detailRowKey } from './DispatchPlanCellValues';

vi.mock('./useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => ({ tags: [], isLoading: false, error: null }),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(async (label: string) => ({ id: 99, label })), isCreating: false }),
}));

const getTrailersResolved = getTrailersMock as unknown as { mockResolvedValue: (value: unknown) => void };
getTrailersResolved.mockResolvedValue([]);

const listResourcesMock = vi.mocked(listDispatchFleetResources);
listResourcesMock.mockImplementation((async (resource: string) => {
  if (resource === 'EXTERNAL_CARRIER') {
    return { items: [{ id: 9, name: 'Nhà xe Hải Vân', isActive: true }], nextCursor: null, total: 1, limit: 50 };
  }
  if (resource === 'EXTERNAL_VEHICLE') {
    return { items: [], nextCursor: null, total: 0, limit: 50 };
  }
  return { items: [], nextCursor: null, total: 0, limit: 50, suggestedItems: [] };
}) as never);

const freightPreviewMock = vi.fn<(input: unknown) => { data?: { source: 'AUTO' | 'MANUAL'; freight: number; surcharge: number; total: number; formula: string } }>(() => ({ data: undefined }));
const carrierPriceMock = vi.fn<(input: unknown) => { data?: { price: number; matched: 'SUPPLIER' | 'GENERIC' | null } }>(() => ({ data: undefined }));
vi.mock('../../../hooks/usePricingQueries', () => ({
  useFreightPreview: (input: unknown) => freightPreviewMock(input),
  useCarrierPricePreview: (input: unknown) => carrierPriceMock(input),
}));

const lclRow = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 901,
  version: 3,
  shipmentId: 1646,
  shipmentVersion: 5,
  shipmentCode: 'P2-R89-C',
  fulfillmentType: 'LCL_SHIPMENT',
  cargoMode: 'LCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-11-28', runHour: 8 },
  customerRoute: { customerName: 'Long Minh', factoryName: null, deliveryPoint: 'KCN Quế Võ', routeName: null },
  docs: { billNumber: 'BL-LCL-C', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: null },
  lcl: {
    packageCount: 8,
    packageType: 'Pallet',
    cargoVolumeCbm: '12.5',
    sourcingVehicleClassCode: '8T',
    group: null,
  },
  pricing: { customerId: 20, routeId: 6, containerTypeCode: null },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  classification: 'SINGLE' as DispatchDetailPlanRow['classification'],
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  lotFullyPlated: false,
  plannedEndAt: null,
  ...overrides,
} as DispatchDetailPlanRow);

function renderCell(item: DispatchDetailPlanRow) {
  const defaultAtomicSave = vi.fn().mockResolvedValue({
    fulfillmentVersion: 4,
    shipmentVersion: 6,
    classification: 'SINGLE',
    isCombined: false,
    operationalNotes: null,
    dispatch: { carrierType: null, carrierName: null },
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false,
  });
  const key = detailRowKey(item);
  render(
    <DispatchPlanEditorCell
      row={item}
      onAtomicSave={defaultAtomicSave as never}
      onCompleteExternalTrip={vi.fn() as never}
      onIssueOrder={vi.fn() as never}
      onEnsureFulfillment={undefined}
      onChangeGroupTruck={undefined}
      openRequest={{ key, nonce: 1 }}
      onOpenRequestConsumed={vi.fn()}
    />,
  );
}

const revenueInput = () => screen.getByLabelText('Cước thu dự kiến') as HTMLInputElement;

beforeEach(() => {
  freightPreviewMock.mockClear().mockReturnValue({ data: undefined });
  carrierPriceMock.mockClear().mockReturnValue({ data: undefined });
});

describe('SIL-1356 — hộp Chỉnh sửa điều phối hỏi giá đã ký cho lô hàng lẻ', () => {
  it('LCL có giá ký: hỏi đúng lớp sourcing (8T) và seed TỔNG giá đã ký (cước + phụ phí dầu)', async () => {
    freightPreviewMock.mockReturnValue({
      data: { source: 'AUTO', freight: 2912000, surcharge: 320000, total: 3232000, formula: '2.912.000 × (1 + 0%) + phụ phí dầu' },
    });
    renderCell(lclRow());
    await waitFor(() => expect(revenueInput().value).toContain('3.232.000'));
    // The ask keys the LOT's own sourcing class — the lane key the signed
    // sheet and the merge popup resolve with, not a container fold.
    expect(freightPreviewMock).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: 20, routeId: 6, vehicleSizeClassCode: '8T', transportDate: '2026-11-28' }),
    );
    expect(screen.getByText('Tự động theo bảng giá đã ký (cước gốc + phụ phí dầu).')).toBeTruthy();
    // The cước-trả ask stays container-keyed: an LCL row has no container →
    // never asked, the cost field keeps its 'Chưa có giá ký nhà xe' gap.
    expect(carrierPriceMock).toHaveBeenCalledWith(null);
    expect(screen.getByText('Chưa có giá ký nhà xe — nhập tay hoặc để trống, không ghi 0.')).toBeTruthy();
  });

  it('LCL chưa có bảng giá: MANUAL dọn stored 0 thành trống + help nêu lý do — không bao giờ in 0', async () => {
    freightPreviewMock.mockReturnValue({
      data: { source: 'MANUAL', freight: 0, surcharge: 0, total: 0, formula: 'Chưa có bảng giá tuyến này cho xe 8T' },
    });
    renderCell(lclRow({ estimates: { plannedRevenue: '0', plannedCarrierCost: '0' } }));
    await waitFor(() => expect(revenueInput().value).not.toContain('0'));
    expect(revenueInput().value).toBe('');
    expect(screen.getByText('Chưa có giá ký — Chưa có bảng giá tuyến này cho xe 8T')).toBeTruthy();
  });

  it('Lô phụ nhóm ghép (REV, order > 1) không hỏi preview — stored 0 in trống, không bịa tiền nhóm', () => {
    renderCell(lclRow({
      lcl: {
        packageCount: 8,
        packageType: 'Pallet',
        cargoVolumeCbm: '12.5',
        sourcingVehicleClassCode: '8T',
        group: { dimension: 'REV', groupId: 'g-rev', order: 2, memberCount: 2, actualTruckNo: null, billingTruckNo: null, vehicleClassCode: '8T', vehicleClassName: 'Xe 8 tấn' },
      },
      estimates: { plannedRevenue: '0', plannedCarrierCost: null },
    }));
    expect(freightPreviewMock).toHaveBeenCalledWith(null);
    expect(revenueInput().value).toBe('');
  });

  it('LCL chưa định lớp xe: không hỏi — stored 0 in trống (luật SIL-931 sang chiều thu), không 0', () => {
    renderCell(lclRow({
      lcl: { packageCount: 8, packageType: 'Pallet', cargoVolumeCbm: '12.5', sourcingVehicleClassCode: null, group: null },
      estimates: { plannedRevenue: '0', plannedCarrierCost: null },
    }));
    expect(freightPreviewMock).toHaveBeenCalledWith(null);
    expect(revenueInput().value).toBe('');
  });

  it('FCL không đổi: fold container 20DC → CONT20 như luật cũ', async () => {
    renderCell(lclRow({
      cargoMode: 'FCL',
      fulfillmentType: 'FCL_CONTAINER',
      container: { containerNumber: 'MSCU1234567', containerTypeLabel: '20DC', cargoWeightKg: '21500.00' },
      lcl: undefined,
      pricing: { customerId: 20, routeId: 6, containerTypeCode: '20DC' },
    } as Partial<DispatchDetailPlanRow>));
    await waitFor(() => expect(freightPreviewMock).toHaveBeenCalledWith(
      expect.objectContaining({ vehicleSizeClassCode: 'CONT20', transportDate: '2026-11-28' }),
    ));
    // The cost ask keeps its own LIGHT/HEAVY fold off the same container code
    // (21,5t → CONT20.HEAVY, id 3) — untouched by the LCL revenue fix.
    await waitFor(() => expect(carrierPriceMock).toHaveBeenCalledWith(
      expect.objectContaining({ vehicleSizeClassId: 3 }),
    ));
  });

  it('Gõ tay vẫn lưu số operator nhập — seed/hiển thị không ăn mất thao tác', () => {
    renderCell(lclRow());
    const input = revenueInput();
    fireEvent.change(input, { target: { value: '2.500.000' } });
    expect(input.value).toBe('2.500.000');
  });
});
