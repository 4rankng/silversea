/**
 * FB-092 + spec 23/10 (261023110000 §3) — "Gán xe nhóm" dialog: lot order
 * list, the 4-field law (NO BKS báo khách — neither the group field nor the
 * old per-lot cluster), the FB-090/161026232309 vehicle-source rule
 * (truck-tonnage classes are 100% xe ngoài and their plate list only carries
 * that nhà xe's fleet; container classes accept the SilverSea fleet OR a
 * nhà xe), the persisted-source redisplay, and the assign call's payload
 * (161026232319 manual cước trả).
 */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const assignMock = vi.fn();
const fleetMock = vi.fn();
vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assignLclCostGroup: (input: unknown) => assignMock(input),
  listDispatchFleetResources: (resource: string, filters: unknown) => fleetMock(resource, filters),
}));
const toastMock = vi.fn();
vi.mock('../../../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock, dismiss: vi.fn() }),
}));
const truckClasses = [
  { id: 7, code: '3.5T', name: 'Xe 3.5 tấn', isContainer: false, sortOrder: 2, deletedAt: null },
  { id: 12, code: 'CONT20', name: 'Container 20 feet', isContainer: true, sortOrder: 8, deletedAt: null },
];
vi.mock('../../../hooks/useCatalogQueries', () => ({
  useVehicleSizeClasses: () => ({ data: truckClasses, isLoading: false }),
  useTrucksAndDrivers: () => ({
    data: { trucks: [{ id: 1, licensePlate: '31B-777.99' }], drivers: [] },
    isLoading: false,
  }),
}));
// The house carrier list (DispatchAllocationPopover's own hook): OWN + every
// active isCarrier customer. Mutable so one case can pin the empty-catalog
// notice.
const carrierOptions = [
  { key: 'OWN', label: 'Đội xe nội bộ SilverSea', carrierType: 'OWN', externalCarrierId: null, isActive: true },
  { key: 'EXTERNAL:41', label: 'Nhà xe Hải Vân', carrierType: 'EXTERNAL', externalCarrierId: 41, isActive: true },
  { key: 'EXTERNAL:42', label: 'Nhà xe Bình Minh', carrierType: 'EXTERNAL', externalCarrierId: 42, isActive: true },
];
let carrierCatalog = { options: carrierOptions, empty: false };
vi.mock('../master-plan/useCarrierAllocationOptions', () => ({
  useCarrierAllocationOptions: () => ({
    ...carrierCatalog, loading: false, error: false, reload: vi.fn(),
  }),
}));

import { AssignTruckGroupDialog, lclGroupRowFromDetail } from './AssignTruckGroupDialog';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const row = (shipmentId: number, bill: string): DispatchDetailPlanRow => ({
  fulfillmentId: shipmentId,
  version: 1,
  shipmentId,
  shipmentVersion: 1,
  shipmentCode: null,
  fulfillmentType: 'LCL_SHIPMENT',
  cargoMode: 'LCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-10-20', runHour: 8 },
  customerRoute: { customerName: 'Công ty Lẻ', factoryName: null, deliveryPoint: null, routeName: null },
  docs: { billNumber: bill, tradeDirection: 'IMPORT', declarationNumbers: [] },
  container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '900.00' },
  lcl: { packageCount: 3, packageType: 'KIỆN', cargoVolumeCbm: '2.000', group: null },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  ports: { pickupPortId: null, pickupPortName: null, pickupPortShortName: null, dropoffPortId: null, dropoffPortName: null, dropoffPortShortName: null },
  isCombined: false,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  plannedEndAt: null,
  classification: 'SINGLE' as const,
  lotFullyPlated: false,
} as DispatchDetailPlanRow);

function renderDialog(rows: DispatchDetailPlanRow[]) {
  return render(
    <AssignTruckGroupDialog rows={rows.map(lclGroupRowFromDetail)} onClose={vi.fn()} onAssigned={vi.fn()} />,
  );
}

async function openFieldOptions(label: RegExp, text = '') {
  const combo = screen.getByRole('combobox', { name: label });
  fireEvent.focusIn(combo);
  // RAC opens a closed combobox on ArrowDown; a bare click only re-fires the
  // press contract (the first field of the dialog is open-on-focus already).
  fireEvent.keyDown(combo, { key: 'ArrowDown' });
  fireEvent.click(combo);
  if (text) fireEvent.change(combo, { target: { value: text } });
  return screen.findAllByRole('option');
}

function setField(label: RegExp, value: string) {
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
}

async function pickVehicleClass(name: string) {
  const options = await openFieldOptions(/Loại xe tính cước trả ĐV/, name);
  const option = options.find((item) => item.textContent?.includes(name));
  expect(option, `vehicle class option ${name}`).toBeTruthy();
  fireEvent.click(option!);
}

async function pickCarrier(name: string) {
  const options = await openFieldOptions(/^Nhà xe/, name);
  const option = options.find((item) => item.textContent?.includes(name));
  expect(option, `carrier option ${name}`).toBeTruthy();
  fireEvent.click(option!);
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Gán nhóm xe' }));
}

describe('FB-092 — AssignTruckGroupDialog', () => {
  beforeEach(() => {
    assignMock.mockReset();
    toastMock.mockReset();
    fleetMock.mockReset();
    carrierCatalog = { options: carrierOptions, empty: false };
    fleetMock.mockImplementation(async (_resource: string, filters: { carrierId?: number }) => ({
      items: filters.carrierId === 41
        ? [{ id: 501, carrierId: 41, licensePlate: '29H-111.11', isActive: true }]
        : [{ id: 502, carrierId: 42, licensePlate: '43H-999.99', isActive: true }],
      total: 1,
      limit: 50,
      nextCursor: null,
    }));
  });

  it('lists the selected lots in operator order and stays closed without rows', () => {
    const { rerender } = renderDialog([]);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    rerender(<AssignTruckGroupDialog rows={[row(31, 'BL-1'), row(32, 'BL-2')].map(lclGroupRowFromDetail)} onClose={vi.fn()} onAssigned={vi.fn()} />);
    const items = screen.getAllByRole('listitem');
    expect(items[0]!.textContent).toContain('Lô 1 · BL-1');
    expect(items[1]!.textContent).toContain('Lô 2 · BL-2');
  });

  // Spec 23/10 §3 — the popup is EXACTLY 4 cost fields: Loại xe tính cước
  // trả ĐV · Nhà xe · BKS thực · Cước trả ĐV Lô 1 (SIL-537 wording). BKS báo
  // khách (ảo) is a CUS output and must not render — not as a group field,
  // not per lot.
  it('spec 23/10 §3: không còn trường BKS báo khách (ảo) nào — đúng 4 trường (FB136-139)', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');
    setField(/BKS thực/, '29H-111.11');

    expect(screen.queryByRole('combobox', { name: /BKS báo khách/ })).toBeNull();
    expect(screen.queryByLabelText(/BKS báo khách từng lô/)).toBeNull();
    expect(screen.queryByRole('combobox', { name: /Lô 2 — BL-2/ })).toBeNull();
    expect(screen.getByRole('combobox', { name: /Loại xe tính cước trả ĐV/ })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /^Nhà xe/ })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /BKS thực/ })).toBeTruthy();
    expect(screen.getByLabelText(/Cước trả ĐV Lô 1/)).toBeTruthy();

    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    const payload = assignMock.mock.calls[0]![0];
    expect(payload).not.toHaveProperty('billingTruckNo');
    expect(payload).not.toHaveProperty('billingTruckNos');
  });

  it('xe tải: bắt buộc chọn Nhà xe (xe ngoài), danh sách BKS chỉ có biển của nhà xe (161026232309)', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');

    // No carrier ⇒ the form refuses (the field is required).
    setField(/BKS thực/, '29H-111.11');
    submit();
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('100% xe ngoài');
    });
    expect(assignMock).not.toHaveBeenCalled();

    // The SilverSea internal fleet is not even offered on a truck class.
    const carriers = await openFieldOptions(/^Nhà xe/, 'xe');
    const labels = carriers.map((item) => item.textContent ?? '');
    expect(labels.some((label) => label.includes('Đội xe nội bộ SilverSea'))).toBe(false);
    const haiVan = carriers.find((item) => item.textContent?.includes('Nhà xe Hải Vân'));
    expect(haiVan).toBeTruthy();
    fireEvent.click(haiVan!);

    // Picking the nhà xe carries its own fleet into the plate list.
    await waitFor(() => expect(fleetMock).toHaveBeenCalledWith('EXTERNAL_VEHICLE', { carrierId: 41, limit: 50 }));
    const plates = await openFieldOptions(/BKS thực/);
    const plateLabels = plates.map((item) => item.textContent ?? '');
    expect(plateLabels).toEqual(['29H-111.11']);
    expect(plateLabels.some((label) => label.includes('31B-777.99'))).toBe(false);

    fireEvent.click(plates[0]!);
    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    expect(assignMock.mock.calls[0]![0]).toMatchObject({
      shipmentIds: [31, 32],
      vehicleSizeClassId: 7,
      actualTruckNo: '29H-111.11',
      carrierType: 'EXTERNAL',
      carrierId: 41,
    });
  });

  it('xe tải: từ chối BKS xe nội bộ kể cả khi đã chọn nhà xe (161026232309)', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');
    setField(/BKS thực/, '31B-777.99');
    submit();
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('100% xe ngoài');
    });
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("cont: cho phép chọn Đội xe nội bộ SilverSea, danh sách BKS là xe nội bộ (161026232309)", async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Container 20 feet');

    const carriers = await openFieldOptions(/^Nhà xe/, 'xe');
    expect(carriers.map((item) => item.textContent ?? '').some((label) => label.includes('Đội xe nội bộ SilverSea'))).toBe(true);

    await pickCarrier('Đội xe nội bộ SilverSea');
    const plates = await openFieldOptions(/BKS thực/);
    expect(plates.map((item) => item.textContent)).toEqual(['31B-777.99']);
    fireEvent.click(plates[0]!);
    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    const payload = assignMock.mock.calls[0]![0];
    expect(payload).toMatchObject({
      shipmentIds: [31, 32],
      vehicleSizeClassId: 12,
      actualTruckNo: '31B-777.99',
      carrierType: 'OWN',
    });
    expect(payload).not.toHaveProperty('carrierId');
  });

  it('auto-copies nothing onto a billing field — the ĐV flow has none (spec 23/10 §3)', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');
    setField(/BKS thực/, '29H-111.11');
    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    // The old auto-copy contract is GONE with the field: the payload carries
    // only the 4 cost fields, never a billingTruckNo of any shape.
    expect(assignMock.mock.calls[0]![0]).not.toHaveProperty('billingTruckNo');
    expect(assignMock.mock.calls[0]![0]).not.toHaveProperty('billingTruckNos');
  });

  it('gửi cước trả ĐVVC nhập tay khi có, bỏ trống thì để server tự tra (161026232319)', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');
    setField(/BKS thực/, '29H-111.11');

    const freight = screen.getByLabelText(/Cước trả ĐV Lô 1/) as HTMLInputElement;
    fireEvent.change(freight, { target: { value: '1250000' } });
    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    expect(assignMock.mock.calls[0]![0]).toMatchObject({ freightCost: 1_250_000 });

    // Blank ⇒ the property is absent: the server traces the price board.
    assignMock.mockClear();
    fireEvent.change(freight, { target: { value: '' } });
    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    expect(assignMock.mock.calls[0]![0]).not.toHaveProperty('freightCost');
  });

  it('danh mục chưa có Nhà xe (Xe ngoài): hiện nhắc quản trị (161026232309)', async () => {
    carrierCatalog = { options: [carrierOptions[0]!], empty: true };
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    expect(screen.getByText(/chưa có Nhà xe \(Xe ngoài\)/)).toBeTruthy();
  });

  it('mở lại lô đã vào nhóm: hiện lại loại xe, nhà xe đã lưu và BKS thực (161026232309)', async () => {
    const grouped = row(31, 'BL-1');
    grouped.lcl = {
      packageCount: 3,
      packageType: 'KIỆN',
      cargoVolumeCbm: '2.000',
      group: {
        groupId: 'grp-1',
        order: 1,
        memberCount: 2,
        actualTruckNo: '29H-111.11',
        billingTruckNo: null,
        vehicleClassCode: '3.5T',
        vehicleClassName: 'Xe 3.5 tấn',
      },
    };
    grouped.dispatch = {
      ...grouped.dispatch,
      carrierType: 'EXTERNAL',
      carrierName: 'Nhà xe Hải Vân',
      externalCarrierId: 41,
      assignedPlate: '29H-111.11',
    };

    renderDialog([grouped, row(32, 'BL-2')]);

    await waitFor(() => {
      expect((screen.getByRole('combobox', { name: /^Nhà xe/ }) as HTMLInputElement).value)
        .toContain('Nhà xe Hải Vân');
    });
    expect((screen.getByRole('combobox', { name: /Loại xe tính cước trả ĐV/ }) as HTMLInputElement).value)
      .toContain('Xe 3.5 tấn');
    expect((screen.getByRole('combobox', { name: /BKS thực/ }) as HTMLInputElement).value)
      .toBe('29H-111.11');
    // Spec 23/10 §3: no billing field exists to reseed either.
    expect(screen.queryByRole('combobox', { name: /BKS báo khách/ })).toBeNull();
  });

  it('giữ lựa chọn Loại xe + Nhà xe qua một lần "Hủy" rồi mở lại (card _171026133000)', async () => {
    // The popup unmounts on close, so every internal pick dies with it — the
    // draft has to live one level up. This harness mirrors what
    // DispatchDetailPlanPage does with groupDraft.
    function Harness() {
      const [open, setOpen] = useState(false);
      const [draft, setDraft] = useState({ vehicleClassId: '', carrierKey: '' });
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>mở nhóm</button>
          {open && (
            <AssignTruckGroupDialog
              rows={[row(31, 'BL-1'), row(32, 'BL-2')].map(lclGroupRowFromDetail)}
              initialVehicleClassId={draft.vehicleClassId}
              initialCarrierKey={draft.carrierKey}
              onDraftChange={(next) => setDraft((cur) => (
                cur.vehicleClassId === next.vehicleClassId && cur.carrierKey === next.carrierKey
                  ? cur
                  : next
              ))}
              onClose={() => setOpen(false)}
              onAssigned={vi.fn()}
            />
          )}
        </>
      );
    }

    render(<Harness />);
    const classField = () => screen.getByRole('combobox', { name: /Loại xe tính cước trả ĐV/ }) as HTMLInputElement;
    const carrierField = () => screen.getByRole('combobox', { name: /^Nhà xe/ }) as HTMLInputElement;

    fireEvent.click(screen.getByRole('button', { name: 'mở nhóm' }));
    await pickVehicleClass('Container 20 feet');
    await pickCarrier('Nhà xe Hải Vân');
    expect(classField().value).toContain('Container 20 feet');
    expect(carrierField().value).toContain('Nhà xe Hải Vân');

    // "Hủy" without assigning: the popup goes away entirely.
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(screen.queryByRole('combobox', { name: /Loại xe tính cước trả ĐV/ })).toBeNull();

    // Reopen: both picks came back instead of resetting to the placeholders.
    fireEvent.click(screen.getByRole('button', { name: 'mở nhóm' }));
    expect(classField().value).toContain('Container 20 feet');
    expect(carrierField().value).toContain('Nhà xe Hải Vân');
  });

  // FB-066 — the "BKS thực" picker carries the "+ Thêm nhanh" quick-add
  // affordance once a vehicle source is chosen (own fleet or a nhà xe), so a
  // dispatcher registers a brand-new plate without leaving the Gán xe nhóm
  // flow (r25 guide step 3, lclspec). It stays hidden with no source picked.
  it('FB-066: "BKS thực" shows + Thêm nhanh once a nhà xe (external) is chosen', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');

    // No vehicle source yet ⇒ no quick-add affordance.
    expect(screen.queryByRole('button', { name: /Thêm nhanh/ })).toBeNull();

    await pickCarrier('Nhà xe Hải Vân');
    expect(screen.getByRole('button', { name: /Thêm nhanh/ })).toBeTruthy();
  });

  it('FB-066: own-fleet source also offers the quick-add (internal tractor path)', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Container 20 feet');
    await pickCarrier('Đội xe nội bộ SilverSea');
    expect(screen.getByRole('button', { name: /Thêm nhanh/ })).toBeTruthy();
  });
});

// ─── REQ-19 depth audit (2026-10-21) — tải trọng fit advisory ────────────────
//
// The consolidated group's Σkg vs the picked class, as the shared assessor
// computes it (the same law the BE stamps on the assign result + audit).
// Advisory only: the OVER line is loud but never blocks the submit.
describe('REQ-19 — AssignTruckGroupDialog cargo-fit advisory', () => {
  const rowWith = (shipmentId: number, bill: string, cargoWeightKg: string | null, cargoVolumeCbm: string | null) => {
    const base = row(shipmentId, bill);
    return {
      ...base,
      container: { ...base.container, cargoWeightKg },
      lcl: { ...base.lcl!, cargoVolumeCbm },
    } as DispatchDetailPlanRow;
  };

  it('xe tải: Σkg ≤ tải trọng → "vừa tải" với tổng kg/CBM của nhóm', async () => {
    renderDialog([rowWith(31, 'BL-1', '1500', '3.2'), rowWith(32, 'BL-2', '1500', '4.8')]);
    await pickVehicleClass('Xe 3.5 tấn');
    const fit = screen.getByRole('status');
    expect(fit.textContent).toContain('Tổng 2 lô');
    expect(fit.textContent).toContain('3 tấn');
    expect(fit.textContent).toContain('8 CBM');
    expect(fit.textContent).toContain('vừa tải (3,5 tấn)');
    expect(fit.className).not.toContain('assign-truck-group__fit--over');
  });

  it('xe tải: Σkg > tải trọng → dòng VƯỢT TẢI TRỌNG (danger), vẫn không chặn gán', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([rowWith(31, 'BL-1', '2000', '3.2'), rowWith(32, 'BL-2', '2000', '4.8')]);
    await pickVehicleClass('Xe 3.5 tấn');
    const fit = screen.getByRole('status');
    expect(fit.textContent).toContain('VƯỢT TẢI TRỌNG Xe 3.5 tấn (3,5 tấn)');
    expect(fit.className).toContain('assign-truck-group__fit--over');

    // Advisory, not a gate: a full valid form still submits.
    await pickCarrier('Nhà xe Hải Vân');
    setField(/BKS thực/, '29H-111.11');
    submit();
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
  });

  it('loại cont 20/40: fit theo kg không phải đơn vị — nhắc đối chiếu CBM, không bịa dung tích', async () => {
    renderDialog([rowWith(31, 'BL-1', '1500', '3.2'), rowWith(32, 'BL-2', '2000', '6.0')]);
    await pickVehicleClass('Container 20 feet');
    const fit = screen.getByRole('status');
    expect(fit.textContent).toContain('loại cont CONT20 tính giá theo vỏ cont');
    expect(fit.textContent).toContain('9,2 CBM');
    expect(fit.textContent).not.toContain('VƯỢT');
  });

  it('chưa có kg của lô nào → nhắc nhập trọng lượng, không phán FITS/OVER', async () => {
    renderDialog([rowWith(31, 'BL-1', null, '3.2'), rowWith(32, 'BL-2', null, '4.8')]);
    await pickVehicleClass('Xe 3.5 tấn');
    const fit = screen.getByRole('status');
    expect(fit.textContent).toContain('Chưa có kg của lô nào');
    expect(fit.textContent).toContain('3.5T');
  });
});

// ─── FB-138 (card 231026162327, QA R39 + design direction 24/10) ────────────

describe('FB-138 — grouped Loại xe menu + nhà xe reset khi đổi sang xe tải', () => {
  beforeEach(() => {
    assignMock.mockReset();
    toastMock.mockReset();
    fleetMock.mockReset();
    carrierCatalog = { options: carrierOptions, empty: false };
    fleetMock.mockImplementation(async () => ({ items: [], total: 0, limit: 50, nextCursor: null }));
  });

  it('dropdown Loại xe là grouped menu: 2 section header "XE TẢI (TẤN)" / "CONTAINER", đủ options', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    const options = await openFieldOptions(/Loại xe tính cước trả ĐV/);
    const texts = options.map((item) => item.textContent ?? '');
    // The truck rungs are as visible as the cont classes (the QA repro: only
    // 4 Cont options on a prod-mirror catalog).
    expect(texts.some((t) => t.includes('Xe 3.5 tấn'))).toBe(true);
    expect(texts.some((t) => t.includes('Container 20 feet'))).toBe(true);
    // Section headers render inside the SAME listbox (role=group heading, not
    // options — a grouped menu, not a segmented control).
    const listbox = screen.getByRole('listbox');
    const flat = listbox.textContent ?? '';
    expect(flat).toContain('XE TẢI (TẤN)');
    expect(flat).toContain('CONTAINER');
    // DOM order: the truck header precedes its options, the container header
    // follows them (sortOrder 1–7 tải, 8+ cont).
    expect(flat.indexOf('XE TẢI (TẤN)')).toBeLessThan(flat.indexOf('Xe 3.5 tấn'));
    expect(flat.indexOf('Xe 3.5 tấn')).toBeLessThan(flat.indexOf('CONTAINER'));
  });

  it('đang giữ Đội xe nội bộ (lớp Cont) rồi đổi sang Xe tải → reset nhà xe + warning, không giữ ID mồ côi', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Container 20 feet');
    await pickCarrier('Đội xe nội bộ SilverSea');
    const carrierCombo = screen.getByRole('combobox', { name: /^Nhà xe/ }) as HTMLInputElement;
    expect(carrierCombo.value).toContain('Đội xe nội bộ SilverSea');

    // Flip the class to a truck rung: the OWN pick is dropped loudly.
    await pickVehicleClass('Xe 3.5 tấn');
    await waitFor(() => {
      expect(screen.getByText(/đã bỏ lựa chọn Đội xe nội bộ/)).toBeTruthy();
    });
    // The combobox no longer carries the dead OWN id (value cleared).
    await waitFor(() => {
      expect((screen.getByRole('combobox', { name: /^Nhà xe/ }) as HTMLInputElement).value).toBe('');
    });
    // A fresh outside pick resolves the warning.
    fleetMock.mockImplementation(async (_resource: string, filters: { carrierId?: number }) => ({
      items: filters.carrierId === 41 ? [{ id: 501, carrierId: 41, licensePlate: '29H-111.11', isActive: true }] : [],
      total: 1, limit: 50, nextCursor: null,
    }));
    await pickCarrier('Nhà xe Hải Vân');
    await waitFor(() => {
      expect(screen.queryByText(/đã bỏ lựa chọn Đội xe nội bộ/)).toBeNull();
    });
  });
});

// ─── SIL-709 — copy layer: luật cước nói MỘT lần, nhãn ngắn, hết đoạn văn ────
//
// Regression for the "popup Gán xe nhóm là một mớ text" bug: the rule
// "Lô 1 giữ 100% cước trả ĐV, các lô còn lại 0₫" used to appear in the
// subtitle, the lots tooltip AND the cước field's helpText paragraph.

describe('SIL-709 — Gán xe nhóm copy: luật cước 1 lần, nhãn ngắn, hết đoạn văn', () => {
  it('luật "Lô 1 giữ 100%…" hiện đúng một lần — caption dưới ô Cước trả ĐV Lô 1', () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    // Exactly one node states the law — the note. Never the subtitle, a
    // tooltip or the cước field's helper.
    expect(screen.getAllByText(/giữ 100% cước trả ĐV · các lô còn lại 0₫/)).toHaveLength(1);
    const note = screen.getByText('Lô 1 (theo thứ tự chọn) giữ 100% cước trả ĐV · các lô còn lại 0₫');
    const freight = screen.getByLabelText(/Cước trả ĐV Lô 1/) as HTMLInputElement;
    // Placement (webchat deepseek verdict 1, 30/10): the caption sits right
    // under the field it explains — never under the lot list, never a
    // footnote.
    expect(freight.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The lecturing paragraph under "Cước trả ĐV Lô 1" is gone (design law
    // §8 no-lecturing-copy); the placeholder stays the house convention.
    expect(screen.queryByText(/thắng giá tra được/)).toBeNull();
    expect(screen.queryByText(/tự tra bảng giá cước trả nhà xe/)).toBeNull();
    expect(freight.placeholder).toBe('Bỏ trống = tự tra bảng giá');
    // Subtitle is just the count.
    expect(screen.getByRole('dialog').textContent).toContain('2 lô lẻ');
  });

  it('nhãn "BKS thực" ngắn (hết gloss), dòng lô đánh số đúng một lần', () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    expect(screen.getByRole('combobox', { name: 'BKS thực' })).toBeTruthy();
    expect(screen.queryByText(/xe chạy chuyến/)).toBeNull();
    // The lot line owns its "Lô N ·" numbering as one text node — no ol
    // marker doubling it up.
    const items = screen.getAllByRole('listitem');
    expect(items[0]!.textContent).toBe('Lô 1 · BL-1 — Công ty Lẻ');
    expect(items[1]!.textContent).toBe('Lô 2 · BL-2 — Công ty Lẻ');
  });

  it('hint nguồn xe gọn: xe tải 1 dòng "chỉ lấy BKS từ nhà xe", cont không lặp placeholder', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    expect(screen.getByText(/100% xe ngoài — chỉ lấy BKS từ nhà xe\./)).toBeTruthy();
    // The cont rung says its allowance once — in the carrier field's
    // placeholder — never as a second hint line.
    await pickVehicleClass('Container 20 feet');
    expect(screen.queryByText(/Xe nội bộ hoặc xe ngoài/)).toBeNull();
    expect((screen.getByRole('combobox', { name: /^Nhà xe/ }) as HTMLInputElement).placeholder)
      .toBe('Chọn Đội xe nội bộ SilverSea hoặc Nhà xe');
  });
});

// ─── SIL-1224 — Gán xe nhóm với xe NGOÀI chưa có biển ──────────────────────
//
// KB Ch.4 §4.1.7 (K4.30): BKS thực chỉ BẮT BUỘC với XE NỘI BỘ. Nhà xe ngoài
// được gán khi biển còn chưa có — nhóm chạy ở trạng thái "chờ bổ sung biển"
// (đúng luật của luồng lô đơn). Nhưng việc cho phép đó KHÔNG được lặng lẽ:
// người dùng phải xác nhận, và nhóm xe nội bộ vẫn bị chặn.

describe('SIL-1224 — Gán xe nhóm: xe ngoài chưa có biển thì cảnh báo + xác nhận, không chặn', () => {
  // This block lives outside the FB-092 describe, so it owns its own reset —
  // the wire calls are asserted here and must not carry over from earlier
  // cases.
  beforeEach(() => {
    assignMock.mockReset();
    toastMock.mockReset();
    fleetMock.mockReset();
    carrierCatalog = { options: carrierOptions, empty: false };
    fleetMock.mockImplementation(async (_resource: string, filters: { carrierId?: number }) => ({
      items: filters.carrierId === 41
        ? [{ id: 501, carrierId: 41, licensePlate: '29H-111.11', isActive: true }]
        : [{ id: 502, carrierId: 42, licensePlate: '43H-999.99', isActive: true }],
      total: 1,
      limit: 50,
      nextCursor: null,
    }));
  });

  it('xe ngoài để trống BKS thực → hiện cảnh báo, xác nhận rồi gán được với biển rỗng', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');

    // The deferred plate is stated BEFORE the save — not a silent default.
    await waitFor(() => {
      expect(screen.getByText(/Xe ngoài chưa có biển số/)).toBeTruthy();
    });

    submit();
    // The allowance never passes silently: the operator confirms it.
    const confirmBox = await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    // QA 28/11 UX-05 — the dialog quotes the unified three-state term the
    // counters/filters/chip print (supersedes 'Chờ bổ sung biển').
    expect(confirmBox.textContent).toContain('Đã gán nhà xe · Chờ bổ sung biển');
    expect(assignMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Vẫn gán nhóm xe' }));
    await waitFor(() => expect(assignMock).toHaveBeenCalledTimes(1));
    expect(assignMock.mock.calls[0]![0]).toEqual(expect.objectContaining({
      actualTruckNo: '',
      carrierType: 'EXTERNAL',
      carrierId: 41,
    }));
  });

  it('từ chối ở hộp xác nhận → không gán, không wire', async () => {
    assignMock.mockResolvedValue({ groupId: 'g', memberCount: 2, members: [] });
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');

    submit();
    await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xác nhận thao tác' })).toBeNull());
    expect(assignMock).not.toHaveBeenCalled();
  });

  it('xe nội bộ để trống BKS thực → vẫn chặn, không có hộp xác nhận', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Container 20 feet');
    await pickCarrier('Đội xe nội bộ SilverSea');

    submit();
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Nhập BKS thực');
    });
    expect(assignMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Xác nhận thao tác' })).toBeNull();
  });

  it('có biển thật thì không cảnh báo trì hoãn', async () => {
    renderDialog([row(31, 'BL-1'), row(32, 'BL-2')]);
    await pickVehicleClass('Xe 3.5 tấn');
    await pickCarrier('Nhà xe Hải Vân');
    setField(/BKS thực/, '29H-111.11');
    expect(screen.queryByText(/Xe ngoài chưa có biển số/)).toBeNull();
  });
});
