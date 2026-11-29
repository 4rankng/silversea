/**
 * Card 191026100010 (DV-B1-03) — "Đổi BKS nhóm": dialog đổi BKS thực của một
 * COST group sau khi đã "Gán xe nhóm", gọi đúng API đã có updateLclTruck
 * (FB-093). GP-03 (testplan/2026-10-23-gomhang-polish.md, spec 23/10 §1 "không
 * nhập BKS báo khách tại màn hình Điều vận"): hết ô BKS báo khách — BKS ảo là
 * output CUS-side, ĐV chỉ sửa BKS thực và payload không bao giờ mang
 * billingTruckNo. Submit rỗng BKS thực bị chặn tại client.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const updateLclTruckMock = vi.fn();
const fleetMock = vi.fn();
vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/dispatchPlanningClient')>();
  return {
    ...actual,
    updateLclTruck: (input: unknown) => updateLclTruckMock(input),
    listDispatchFleetResources: (resource: string, filters: unknown) => fleetMock(resource, filters),
  };
});
const toastMock = vi.fn();
vi.mock('../../../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock, dismiss: vi.fn() }),
}));

import { LclGroupTruckEditDialog } from './LclGroupTruckEditDialog';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const row = (group: { actualTruckNo: string | null; billingTruckNo: string | null }): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-000300',
  fulfillmentType: 'LCL_SHIPMENT',
  cargoMode: 'LCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-10-20', runHour: 8 },
  customerRoute: { customerName: 'Công ty Lẻ', factoryName: null, deliveryPoint: 'Kho Q.7', routeName: null },
  docs: { billNumber: 'BL-2026-011', tradeDirection: 'IMPORT', declarationNumbers: [] },
  container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '1922.00' },
  lcl: {
    packageCount: 5,
    packageType: 'PALLET',
    cargoVolumeCbm: '4.000',
    group: {
      groupId: 'grp-9',
      order: 2,
      memberCount: 3,
      vehicleClassCode: '5T',
      vehicleClassName: 'Xe 5 tấn',
      ...group,
    },
  },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: { carrierType: 'EXTERNAL', carrierName: 'Nhà xe Hải Vân', externalCarrierId: 41, externalCarrierVehicleId: null, assignedPlate: '29C-111.11' },
  ports: { pickupPortId: null, pickupPortName: null, pickupPortShortName: null, dropoffPortId: null, dropoffPortName: null, dropoffPortShortName: null },
  isCombined: false,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  lotFullyPlated: false,
  plannedEndAt: null,
  classification: 'LCL' as DispatchDetailPlanRow['classification'],
} as DispatchDetailPlanRow);

function renderDialog(r: DispatchDetailPlanRow, onCarrierSave?: (pick: unknown) => Promise<void>) {
  return render(<LclGroupTruckEditDialog row={r} onClose={vi.fn()} onSaved={vi.fn()} onCarrierSave={onCarrierSave} />);
}

function setField(label: RegExp, value: string) {
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Lưu BKS nhóm' }));
}

describe('Card 191026100010 — LclGroupTruckEditDialog (DV-B1-03)', () => {
  beforeEach(() => {
    updateLclTruckMock.mockReset();
    updateLclTruckMock.mockResolvedValue({ updatedShipmentIds: [11, 12, 13] });
    fleetMock.mockReset();
    fleetMock.mockResolvedValue({ items: [{ id: 77, licensePlate: '29C-111.11' }], nextCursor: null, total: 1, limit: 50 });
    toastMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('GP-03: seeds BKS thực, không còn ô BKS báo khách, payload chỉ mang actualTruckNo', async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <LclGroupTruckEditDialog
        row={row({ actualTruckNo: '29C-111.11', billingTruckNo: '29C-999.99' })}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );
    expect((screen.getByRole('combobox', { name: /BKS thực/ }) as HTMLInputElement).value).toBe('29C-111.11');
    // Spec 23/10 §1 — BKS báo khách là output CUS-side: no field here at all.
    expect(screen.queryByRole('combobox', { name: /BKS báo khách/ })).toBeNull();
    expect(screen.queryByLabelText(/BKS báo khách/)).toBeNull();

    setField(/BKS thực/, '30C-222.22');
    submit();
    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    // billingTruckNo NEVER rides the ĐV write — even when the group stored one.
    expect(updateLclTruckMock.mock.calls[0]![0]).toEqual({
      shipmentId: 11,
      actualTruckNo: '30C-222.22',
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'success',
      message: expect.stringContaining('Đã đổi BKS nhóm 3 lô'),
    }));
  });

  it('refuses an empty BKS thực at the client — no wire, no close', async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <LclGroupTruckEditDialog
        row={row({ actualTruckNo: '29C-111.11', billingTruckNo: null })}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );
    setField(/BKS thực/, '');
    submit();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Nhập BKS thực'));
    expect(updateLclTruckMock).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  // SIL-494 (QA R3 26/10) — "Bổ sung sau" là nhãn tạm hoãn của LÔ ĐƠN, không
  // phải biển số: gõ tay chuỗi này (kể cả biến thể khoảng trắng/chữ) qua đường
  // "gõ mới" của dialog nhóm từng lưu thành công lên CẢ NHÓM đang ghép.
  it('SIL-494: gõ tay "Bổ sung sau" (biến thể khoảng trắng/chữ hoa) bị chặn kèm lý do — không wire', async () => {
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    setField(/BKS thực/, ' Bổ   SUNG  sau ');
    submit();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('không phải biển số'));
    expect(screen.getByRole('alert').textContent).toContain('lô đơn');
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });

  it('SIL-494: chuỗi tay không khớp BKS Việt Nam bị chặn — chỉ nhận BKS thật', async () => {
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    setField(/BKS thực/, 'xe chua co bien');
    submit();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('định dạng biển số Việt Nam'));
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });

  it('SIL-494: BKS thật gõ mới vẫn lưu — canonical hoá 30k 123.45 → 30K-123.45', async () => {
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    setField(/BKS thực/, '30k 123.45');
    submit();
    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(updateLclTruckMock.mock.calls[0]![0]).toEqual({
      shipmentId: 11,
      actualTruckNo: '30K-123.45',
    });
  });

  it('SIL-494: BKS đã có trong danh mục đội xe giữ nguyên qua submit (escape khỏi regex)', async () => {
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    setField(/BKS thực/, '29C-111.11');
    submit();
    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(updateLclTruckMock.mock.calls[0]![0]).toEqual({
      shipmentId: 11,
      actualTruckNo: '29C-111.11',
    });
  });

  it('surfaces the backend failure (e.g. 409 chốt kế toán) and keeps the dialog open', async () => {
    updateLclTruckMock.mockRejectedValue(new Error('Nhóm ghép đã chốt kế toán — không thể đổi BKS.'));
    const onSaved = vi.fn();
    render(
      <LclGroupTruckEditDialog
        row={row({ actualTruckNo: '29C-111.11', billingTruckNo: null })}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );
    setField(/BKS thực/, '30C-222.22');
    submit();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Nhóm ghép đã chốt kế toán'));
    expect(onSaved).not.toHaveBeenCalled();
  });

  // FB-066 — the "BKS thực" picker carries the "+ Thêm nhanh" quick-add
  // affordance (the lot already has a nhà xe), so a dispatcher registers a
  // brand-new plate without leaving the Đổi BKS nhóm flow (chungtu-dieuvan
  // B.1, lclspec) — the same affordance the Gán xe nhóm dialog owns.
  it('FB-066: "BKS thực" shows the + Thêm nhanh quick-add for the lot nha xe', () => {
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    expect(screen.getByRole('button', { name: /Thêm nhanh/ })).toBeTruthy();
  });

  // SIL-1127 (QA 27/11) — the "Không tìm thấy kết quả" panel used to paint
  // over [Lưu BKS nhóm] and swallow the real mouse clicks aimed at it (two
  // Playwright attempts never reached the button; Escape was the only way
  // out). The suggestion layer is click-transparent now (combobox.css) —
  // with the panel OPEN, the save click still saves.
  it('SIL-1127: [Lưu BKS nhóm] saves while the suggestion panel is open', async () => {
    stubSuggestionGeometry();
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    await openSuggestions();
    // The QA repro's exact face: the suggestion panel is up over the footer
    // (react-aria hides outside content from the a11y tree while it is open —
    // the state where the real mouse clicks used to land on the panel).
    expect(await screen.findByText('Không tìm thấy kết quả')).toBeTruthy();
    const save = screen.getByText('Lưu BKS nhóm').closest('button') ?? screen.getByText('Lưu BKS nhóm');
    fireEvent.click(save);
    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(updateLclTruckMock.mock.calls[0]![0]).toEqual({
      shipmentId: 11,
      actualTruckNo: '99Q-99999',
    });
  });

  // SIL-1127 — "đóng khi click ngoài": a press outside the field closes the
  // suggestion panel, and a deliberate close stays closed (the suggestions
  // keeper must not reopen it mid-gesture).
  it('SIL-1127: a press outside the field closes the suggestion panel', async () => {
    stubSuggestionGeometry();
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    await openSuggestions();
    expect(await screen.findByText('Không tìm thấy kết quả')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByText('Không tìm thấy kết quả')).toBeNull());
  });

  // SIL-1127 (QA 28/11 "sửa một nửa") — the panel must never PAINT over
  // [Lưu BKS nhóm]: while the click-through law keeps presses reaching the
  // button, the empty-state panel still covered ~21px of its top while the
  // operator typed. The dialog's footer sits UNDER the field, so the
  // suggestion panel opens UPWARD (data-placement="top") — the geometry
  // contract the visual fix rides.
  it('SIL-1127: the suggestion panel opens above the field, clear of [Lưu BKS nhóm]', async () => {
    stubSuggestionGeometry();
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    await openSuggestions();
    expect(await screen.findByText('Không tìm thấy kết quả')).toBeTruthy();
    const popover = document.querySelector('.uui-select-popover');
    expect(popover).toBeTruthy();
    expect(popover!.getAttribute('data-placement')).toBe('top');
    // The save button stays outside the panel's box: with the panel flipped
    // up, the footer is no longer beneath the suggestion layer.
    const save = screen.getByText('Lưu BKS nhóm').closest('button');
    expect(save).toBeTruthy();
    expect(popover!.contains(save!)).toBe(false);
  });

  // The suggestion panel mounts only with overlay geometry resolved (the
  // same stubs combobox.test.tsx owns) — jsdom has no layout.
  function stubSuggestionGeometry() {
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('innerHeight', 900);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 200, y: 470, width: 260, height: 36 }),
    );
  }

  async function openSuggestions() {
    // The dialog loads the fleet catalog async — let it settle before the
    // focus-open (the real-user flow). A late options landing while the menu
    // is open reads as a selection change and react-aria closes it.
    await act(async () => {
      const { promise: settle, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await settle;
    });
    const input = screen.getByRole('combobox', { name: /BKS thực/ });
    await act(async () => {
      input.focus();
      fireEvent.focusIn(input);
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
    expect(input).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(input, { target: { value: '99Q-99999' } });
    return input;
  }
});

// SIL-1397 (DSP-06, QA 29/11) — the group 'Đổi nhà xe/BKS' dialog owns a
// SEARCHABLE carrier field alongside the plate: the same catalog the FCL
// 'Đổi nhà xe' form uses (SilverSea + external carriers — KHÁCH TỰ VC and
// newly created suppliers included). A changed pick persists through
// onCarrierSave (per-member plan-carrier writes, page-owned); an untouched
// select keeps the plate-only shape exactly.
describe('SIL-1397 — LclGroupTruckEditDialog carrier field', () => {
  beforeEach(() => {
    updateLclTruckMock.mockReset();
    updateLclTruckMock.mockResolvedValue({ updatedShipmentIds: [11, 12, 13] });
    fleetMock.mockReset();
    fleetMock.mockImplementation((resource: string) => (resource === 'EXTERNAL_CARRIER'
      ? Promise.resolve({ items: [{ id: 9, name: 'KHÁCH TỰ VC' }, { id: 41, name: 'Nhà xe Hải Vân' }], nextCursor: null, total: 2, limit: 100 })
      : Promise.resolve({ items: [{ id: 77, licensePlate: '29C-111.11' }], nextCursor: null, total: 1, limit: 50 })));
    toastMock.mockReset();
  });

  async function pickCarrier(current: string, next: string) {
    fireEvent.click(await screen.findByRole('button', { name: current }));
    fireEvent.click(await screen.findByRole('option', { name: next }));
  }

  it('offers the searchable carrier field seeded with the row\u2019s persisted carrier', async () => {
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }));
    // Seed 'EXT:41' paints the catalog label once the carrier list lands.
    expect(await screen.findByRole('button', { name: 'Nhà xe Hải Vân' })).toBeTruthy();
    expect(fleetMock).toHaveBeenCalledWith('EXTERNAL_CARRIER', expect.objectContaining({ limit: 100 }));
  });

  it('persists a KHÁCH TỰ VC pick through onCarrierSave and keeps the plate write', async () => {
    const onCarrierSave = vi.fn().mockResolvedValue(undefined);
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }), onCarrierSave as never);
    await pickCarrier('Nhà xe Hải Vân', 'KHÁCH TỰ VC');
    submit();
    await waitFor(() => expect(onCarrierSave).toHaveBeenCalledWith({ carrierType: 'EXTERNAL', externalCarrierId: 9 }));
    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'success',
      message: expect.stringContaining('Đã đổi nhà xe + BKS'),
    }));
  });

  it('an untouched carrier select keeps the plate-only shape — no carrier write', async () => {
    const onCarrierSave = vi.fn().mockResolvedValue(undefined);
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }), onCarrierSave as never);
    await screen.findByRole('button', { name: 'Nhà xe Hải Vân' });
    setField(/BKS thực/, '30C-222.22');
    submit();
    await waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(onCarrierSave).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'success',
      message: expect.stringContaining('Đã đổi BKS nhóm'),
    }));
  });

  it('a carrier-only save (plate untouched, still empty on the external group) writes no blank plate', async () => {
    const onCarrierSave = vi.fn().mockResolvedValue(undefined);
    renderDialog(row({ actualTruckNo: null, billingTruckNo: null }), onCarrierSave as never);
    await pickCarrier('Nhà xe Hải Vân', 'KHÁCH TỰ VC');
    submit();
    await waitFor(() => expect(onCarrierSave).toHaveBeenCalledWith({ carrierType: 'EXTERNAL', externalCarrierId: 9 }));
    await waitFor(() => expect(toastMock).toHaveBeenCalled());
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });

  it('surfaces an onCarrierSave refusal and keeps the dialog open', async () => {
    const onCarrierSave = vi.fn().mockRejectedValue(new Error('BL-2026-011: Lô hàng đã thay đổi'));
    renderDialog(row({ actualTruckNo: '29C-111.11', billingTruckNo: null }), onCarrierSave as never);
    await pickCarrier('Nhà xe Hải Vân', 'KHÁCH TỰ VC');
    submit();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Lô hàng đã thay đổi'));
    expect(updateLclTruckMock).not.toHaveBeenCalled();
  });
});
