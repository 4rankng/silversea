import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickAssignCarrierModal } from './QuickAssignCarrierModal';
import { listDispatchFleetResources, type DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

// HOT-04 (CR-011.2) — the modal's own contract pins: the carrier catalog is
// SilverSea (Xe nhà) + the EXTERNAL_CARRIER list, a plate is OPTIONAL on both
// sides (an external save with a blank plate rides plateNumber null; an OWN
// save with no truck rides truckId null — 'Chờ chọn xe'), and a typed plate
// uppercases before it rides the wire.

vi.mock('../../../api/dispatchPlanningClient', () => ({
  listDispatchFleetResources: vi.fn(),
}));

// SIL-1528 — the task-note chips come from the shared tag-pool hook; the
// composer is pinned through the same hook-level mock the page suite uses
// (no React Query provider in this suite). The list is per-test mutable.
const taskTags = vi.hoisted(() => ({ list: [] as Array<{ id: number; label: string }> }));
vi.mock('./useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => ({ tags: taskTags.list, isLoading: false, error: null }),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(), invalidateTags: vi.fn(), isCreating: false }),
}));

const fleetResources = vi.mocked(listDispatchFleetResources);

/** A minimal CursorPaginatedResponse body — the client's catalog contract. */
function catalogPage<T>(items: T[]) {
  return { items, total: items.length, limit: items.length || 1, nextCursor: null };
}

const twoRows = [{}, {}] as DispatchDetailPlanRow[];

function renderModal() {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(<QuickAssignCarrierModal open rows={twoRows} saving={false} onClose={vi.fn()} onConfirm={onConfirm} />);
  return { onConfirm };
}

async function pickCarrier(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
  fireEvent.click(await screen.findByRole('option', { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
  taskTags.list = [];
  // The catalog union is strict; the modal only reads items' id/name/plate —
  // a loose stub cast to the client's signature is the honest mock here.
  fleetResources.mockImplementation(((resource: string) => {
    if (resource === 'EXTERNAL_CARRIER') return Promise.resolve(catalogPage([{ id: 77, name: 'KHÁCH TỰ VC' }]));
    if (resource === 'TRUCK') return Promise.resolve(catalogPage([{ id: 51, licensePlate: '51H-123.45' }]));
    if (resource === 'DRIVER') return Promise.resolve(catalogPage([{ id: 8, name: 'Lương Văn Long' }]));
    return Promise.resolve(catalogPage([]));
  }) as unknown as typeof listDispatchFleetResources);
});

describe('QuickAssignCarrierModal — HOT-04 modal contract', () => {
  it('DSP-02 — the confirmation names each picked container row', () => {
    const rows = [
      { fulfillmentId: 500, shipmentContainerId: 41, shipmentId: 11, docs: { billNumber: 'BL-QA-PAIR' }, container: { containerNumber: 'QATU1296010' } },
      { fulfillmentId: 500, shipmentContainerId: 42, shipmentId: 11, docs: { billNumber: 'BL-QA-PAIR' }, container: { containerNumber: 'QATU1296025' } },
    ] as DispatchDetailPlanRow[];
    render(<QuickAssignCarrierModal open rows={rows} saving={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByText('Gán nhà xe nhanh (2 dòng)')).toBeTruthy();
    const scope = screen.getByTestId('quick-assign-scope');
    expect(scope.textContent).toContain('QATU1296010');
    expect(scope.textContent).toContain('QATU1296025');
  });
  it('renders the SilverSea + external carrier catalog', async () => {
    renderModal();
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    expect(await screen.findByRole('option', { name: 'SilverSea (Xe nhà)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'KHÁCH TỰ VC' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await screen.findByRole('button', { name: 'Lưu gán xe' });
  });

  it('saves an external carrier with a BLANK plate as plateNumber null', async () => {
    const { onConfirm } = renderModal();
    await pickCarrier('KHÁCH TỰ VC');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toEqual({
      carrierType: 'EXTERNAL',
      externalCarrierId: 77,
      truckId: null,
      plateNumber: null,
      driverId: null,
      externalDriverName: null,
      externalDriverPhone: null,
      // SIL-1528 — the optional pair rides untouched-null when left empty.
      classification: null,
      operationalNotes: null,
    });
  });

  it('saves SilverSea with no truck as the carrier-only allocation (Chờ chọn xe)', async () => {
    const { onConfirm } = renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toEqual({
      carrierType: 'OWN',
      externalCarrierId: null,
      truckId: null,
      plateNumber: null,
      driverId: null,
      externalDriverName: null,
      externalDriverPhone: null,
      // SIL-1528 — the optional pair rides untouched-null when left empty.
      classification: null,
      operationalNotes: null,
    });
  });

  it('uppercases a typed external plate before it rides the wire', async () => {
    const { onConfirm } = renderModal();
    await pickCarrier('KHÁCH TỰ VC');
    const plate = screen.getByPlaceholderText('Để trống nếu chỉ gán nhà xe trước');
    fireEvent.change(plate, { target: { value: '51a-123.45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ carrierType: 'EXTERNAL', externalCarrierId: 77, plateNumber: '51A-123.45' });
  });

  // SIL-1158 (HOT-04 §2b, KB K4.72) — 'Tài xế (tùy chọn)' in BOTH branches:
  // xe nhà chọn từ roster của nhà xe đang gán (BKS + tài xế đi cùng nhau), xe
  // ngoài nhập tên + SĐT — tất cả persist cùng payload gán xe.
  it('OWN: the Tài xế select lists the roster and a truck+driver pick rides driverId', async () => {
    const { onConfirm } = renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn tài xế của đội xe công ty' }));
    expect(await screen.findByRole('option', { name: 'Lương Văn Long' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: 'Lương Văn Long' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Để trống nếu chỉ gán SilverSea trước (Chờ chọn xe)' }));
    fireEvent.click(await screen.findByRole('option', { name: '51H-123.45' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ carrierType: 'OWN', truckId: 51, driverId: 8 });
  });

  it('OWN: a driver pick without a BKS is refused (BKS + tài xế đi cùng nhau)', async () => {
    const { onConfirm } = renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn tài xế của đội xe công ty' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lương Văn Long' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Chọn biển số xe để gán tài xế.');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('EXTERNAL: typed Tên/SĐT tài xế ride the payload trimmed', async () => {
    const { onConfirm } = renderModal();
    await pickCarrier('KHÁCH TỰ VC');
    fireEvent.change(screen.getByPlaceholderText('Nhập tên tài xế'), { target: { value: 'QA Tài Xế R4' } });
    fireEvent.change(screen.getByPlaceholderText('Ví dụ: 0912345678'), { target: { value: ' 0901111222 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      carrierType: 'EXTERNAL',
      externalDriverName: 'QA Tài Xế R4',
      externalDriverPhone: '0901111222',
      driverId: null,
    });
  });

  // SIL-1159 — the fleet roster API caps limit at 1-100: limit=200 answered
  // 400 and the select spun on 'Đang tải đội xe…' forever. The modal pages
  // the roster at the cap (no API contract change) and settles the
  // placeholder on success AND on failure.
  it('loads the truck roster within the 1-100 cap, paging past the first page', async () => {
    fleetResources.mockImplementation(((resource: string, filters?: { limit?: number; cursor?: string | null }) => {
      if (resource === 'EXTERNAL_CARRIER') return Promise.resolve(catalogPage([{ id: 77, name: 'KHÁCH TỰ VC' }]));
      if (resource === 'TRUCK') {
        if (filters?.cursor) {
          return Promise.resolve({ items: [{ id: 52, licensePlate: '51H-678.90' }], total: 2, limit: 100, nextCursor: null });
        }
        return Promise.resolve({ items: [{ id: 51, licensePlate: '51H-123.45' }], total: 2, limit: 100, nextCursor: 'c2' });
      }
      return Promise.resolve(catalogPage([]));
    }) as unknown as typeof listDispatchFleetResources);
    renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    const truckCalls = fleetResources.mock.calls.filter(([resource]) => resource === 'TRUCK');
    expect(truckCalls.length).toBeGreaterThan(0);
    for (const [, filters] of truckCalls) {
      expect((filters as { limit?: number } | undefined)?.limit ?? 100).toBeLessThanOrEqual(100);
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Để trống nếu chỉ gán SilverSea trước (Chờ chọn xe)' }));
    expect(await screen.findByRole('option', { name: '51H-123.45' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '51H-678.90' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  });

  it('a failed roster fetch settles the placeholder — no stuck Đang tải đội xe…', async () => {
    fleetResources.mockImplementation(((resource: string) => {
      if (resource === 'TRUCK') return Promise.reject(new Error('limit phải trong khoảng 1-100.'));
      return Promise.resolve(catalogPage([]));
    }) as unknown as typeof listDispatchFleetResources);
    renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    // The amber note explains the failure; the select must not spin forever.
    expect(await screen.findByText(/Không tải được đội xe công ty/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đang tải đội xe…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Không có xe để chọn' })).toBeTruthy();
  });
});

// SIL-1528 (issue 2138) — the quick-assign dialog grows the Sửa điều phối
// pair (Phân loại + Ghi chú tác vụ) so điều xe is ONE step. Both TÙY CHỌN:
// an empty pair rides the payload as nulls (untouched — the old 4-field flow
// byte-for-byte), a pick rides the same values the plan PATCH stores, and the
// options + 40ft Kẹp gate come from the same DispatchPlanCellValues sources
// the governed dialog uses — no new option, no new gate.
describe('QuickAssignCarrierModal — SIL-1528 Phân loại + Ghi chú tác vụ', () => {
  it('renders both optional fields below the vehicle fields in BOTH carrier branches', async () => {
    taskTags.list = [{ id: 1, label: 'HẾT HẠN' }];
    renderModal();
    expect(await screen.findByText('Ghi chú tác vụ')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Phân loại/ })).toBeTruthy();
    await pickCarrier('KHÁCH TỰ VC');
    // The EXTERNAL branch (plate + driver contact) keeps both fields too.
    expect(screen.getByText('Ghi chú tác vụ')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Phân loại/ })).toBeTruthy();
    // The chip pool renders — chips only, nothing pre-picked.
    expect(screen.getByRole('button', { name: 'HẾT HẠN' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('leaving both new fields empty keeps the payload untouched-null (old 4-field flow intact)', async () => {
    taskTags.list = [{ id: 1, label: 'HẾT HẠN' }];
    const { onConfirm } = renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0]![0]).toMatchObject({
      carrierType: 'OWN',
      externalCarrierId: null,
      truckId: null,
      classification: null,
      operationalNotes: null,
    });
  });

  it('a Phân loại pick and a task chip ride the payload', async () => {
    taskTags.list = [{ id: 1, label: 'HẾT HẠN' }];
    const { onConfirm } = renderModal();
    await pickCarrier('SilverSea (Xe nhà)');
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Đơn' }));
    fireEvent.click(screen.getByRole('button', { name: 'HẾT HẠN' }));
    expect(screen.getByRole('button', { name: 'HẾT HẠN' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0]![0]).toMatchObject({ classification: 'SINGLE', operationalNotes: 'HẾT HẠN' });
  });

  it('a proven 40ft row disables Kẹp with its reason — the Sửa điều phối gate', async () => {
    const rows = [{ cargoMode: 'FCL', pricing: { containerTypeCode: '40HC' } }] as DispatchDetailPlanRow[];
    render(<QuickAssignCarrierModal open rows={rows} saving={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    const kepOption = screen.getByRole('option', { name: 'Kẹp' });
    expect(kepOption).toHaveAttribute('aria-disabled', 'true');
    expect(kepOption.textContent).toContain('Không thể ghép Kẹp cho container 40 feet');
  });

  it('a mixed cont + LCL pick locks Phân loại with the explanation instead of per-row refusals', async () => {
    const rows = [{ cargoMode: 'FCL' }, { cargoMode: 'LCL' }] as DispatchDetailPlanRow[];
    render(<QuickAssignCarrierModal open rows={rows} saving={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /Phân loại/ });
    fireEvent.click(trigger);
    expect(screen.queryByRole('option', { name: 'Đơn' })).toBeNull();
    expect(screen.getByText(/gồm cả cont và hàng lẻ/)).toBeTruthy();
  });

  it('an LCL-only pick offers the cargo-mode pair — never the cont models', async () => {
    const rows = [{ cargoMode: 'LCL' }] as DispatchDetailPlanRow[];
    render(<QuickAssignCarrierModal open rows={rows} saving={false} onClose={vi.fn()} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    expect(screen.getByRole('option', { name: 'Lẻ' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Lấy Lẻ' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Đơn' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Kẹp' })).toBeNull();
  });
});
