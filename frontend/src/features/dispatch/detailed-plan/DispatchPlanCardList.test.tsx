import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';
import { DispatchPlanCardList, formatPhoneGroups } from './DispatchPlanCardList';

/** Issue #13 (card 3-dòng, owner screenshots + Gemini consult 23/10 tối) —
 *  the <640px phone card list: 3-dòng info hierarchy (BKS · Tên/SĐT không
 *  truncate · Loại lô/tuyến) + the dynamic action slot (≤1 visible button per
 *  state). The suite drives the list directly (jsdom has no ResizeObserver;
 *  the <640 switch itself is pinned in DetailedPlanGrid.test.tsx). */

const editorProps = {
  onAtomicSave: vi.fn(),
  onCompleteExternalTrip: vi.fn(),
  onIssueOrder: vi.fn(),
  editRequest: null,
  onOpenRequestConsumed: vi.fn(),
};

const row = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-000200',
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-10-24', runHour: 8 },
  customerRoute: { customerName: 'Công ty ABC', factoryName: 'Nhà máy XYZ', deliveryPoint: 'Kho Bình Dương' },
  docs: { billNumber: 'BL-2026-010', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: 'MSCU1234567', containerTypeLabel: '40HC', cargoWeightKg: '21500.00' },
  notes: { vehicleNote: 'Giao giờ hành chính', customerNote: 'Gặp anh Hùng' },
  dispatch: {
    carrierType: 'OWN',
    carrierName: 'SilverSea',
    externalCarrierId: null,
    externalCarrierVehicleId: null,
    assignedPlate: '15E-012.34',
    assignedDriverName: 'Nguyễn Văn Hải',
    assignedDriverPhone: '0984912234',
  },
  ports: { pickupPortId: null, pickupPortName: 'Cảng Cát Lái', dropoffPortId: null, dropoffPortName: 'Kho Sóng Thần' },
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  classification: 'SINGLE',
  lotFullyPlated: true,
  plannedEndAt: null,
  ...overrides,
} as DispatchDetailPlanRow);

const renderCards = (items: DispatchDetailPlanRow[], overrides: Record<string, unknown> = {}) => {
  // SIL-796 moved the signed-price preview (useQuery) into the editor cell the
  // card mounts, so the harness needs the same provider the grid test wraps —
  // the C3L contracts below are unchanged.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DispatchPlanCardList
        items={items}
        onEditPlan={vi.fn()}
        onChangeGroupTruckInline={vi.fn()}
        onExpandNote={vi.fn()}
        onDeleteLot={vi.fn()}
        {...editorProps}
        {...overrides}
      />
    </QueryClientProvider>,
  );
};

describe('formatPhoneGroups — SĐT nhóm 3-4 số (spec A dòng 2)', () => {
  it('groups VN mobile numbers 4-3-3 and leaves short runs as-is', () => {
    expect(formatPhoneGroups('0984912234')).toBe('0984 912 234');
    expect(formatPhoneGroups(' 0964496330 ')).toBe('0964 496 330');
    expect(formatPhoneGroups('0909123457')).toBe('0909 123 457');
    expect(formatPhoneGroups('123456')).toBe('123456');
  });
});

describe('DispatchPlanCardList — 3-dòng info (C3L-01)', () => {
  it('renders the info block as exactly 3 dòng: BKS(+Xe class) / Tên · SĐT / Loại lô · tuyến', () => {
    const lclRow = row({
      cargoMode: 'LCL',
      fulfillmentType: 'LCL_SHIPMENT',
      classification: 'LCL',
      container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '2300.00' },
      lcl: {
        packageCount: 12,
        packageType: 'Kiện',
        cargoVolumeCbm: '2.3',
        group: { groupId: 'g1', order: 1, memberCount: 3, vehicleClassCode: '3.5T', vehicleClassName: 'Xe 3.5 tấn', actualTruckNo: '15E-012.34', billingTruckNo: null },
      },
      liftDrop: { warehouseName: 'Kho Sóng Thần', liftFallback: null, dropFallback: null },
    });
    renderCards([lclRow]);
    const card = document.querySelector('li.dpcard') as HTMLElement;
    const info = card.querySelector('.dpcard__info') as HTMLElement;
    expect(info).not.toBeNull();
    // Dòng 1: BKS semibold + inline vehicle class.
    expect(info.querySelector('.dpcard__plate')?.textContent).toBe('15E-012.34');
    expect(info.querySelector('.dpcard__plate-class')?.textContent).toBe('Xe 3.5T');
    // Dòng 2: Tên · SĐT — the phone renders FULL, grouped, its own node.
    expect(info.querySelector('.dpcard__driver-name')?.textContent).toContain('Nguyễn Văn Hải ·');
    expect(info.querySelector('.dpcard__driver-phone')?.textContent).toBe('0984 912 234');
    // Dòng 3: Loại lô · tuyến (LCL resolves the pair from liftDrop).
    expect(info.querySelector('.dpcard__info-meta')?.textContent).toContain('Lẻ · ');
    // Exactly 3 info dòng nodes (top/driver/meta).
    expect(info.children).toHaveLength(3);
  });

  it('FCL dòng 3 carries the classification + Nâng → Trả route; cargo identity stays its own body line', () => {
    renderCards([row({ classification: 'DOUBLE' })]);
    const card = document.querySelector('li.dpcard') as HTMLElement;
    expect(card.querySelector('.dpcard__info-meta')?.textContent).toBe('Kẹp · Cảng Cát Lái → Kho Sóng Thần');
    expect(card.querySelector('.dpcard__line--strong')?.textContent).toContain('MSCU1234567');
    // The old joined plate·tên·SĐT one-line run is gone.
    expect(card.textContent).not.toContain('15E-012.34 · Nguyễn Văn Hải');
  });

  it('unassigned rows read the desktop-cell placeholders (Chưa phân nhà xe / Chưa có tài xế)', () => {
    renderCards([row({ dispatch: { ...row().dispatch, carrierType: null, carrierName: null, assignedPlate: null, assignedDriverName: null, assignedDriverPhone: null } })]);
    const info = document.querySelector('.dpcard__info') as HTMLElement;
    expect(info.querySelector('.dpcard__plate')?.textContent).toBe('Chưa phân nhà xe');
    expect(info.querySelector('.dpcard__driver-name')?.textContent).toBe('Chưa có tài xế');
    expect(info.querySelector('.dpcard__driver-phone')).toBeNull();
  });

  it('dòng 3 falls back to the schedule line when both route sides are missing (review follow-up)', () => {
    renderCards([row({
      ports: { pickupPortId: null, pickupPortName: null, pickupPortShortName: null, dropoffPortId: null, dropoffPortName: null, dropoffPortShortName: null },
      customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: null },
    })]);
    const meta = document.querySelector('.dpcard__info-meta')?.textContent;
    // deliveryDate 2026-10-24 + runHour 8 → the schedule line stands in.
    expect(meta).toBe('Đơn · 8H 24/10/2026');
  });

  it('AWAITING_PLATE (external deferred): slot = paper-plane + ⋯ (issuable theo card 20261004_359; SIL-1260 ⋯ luôn hiện)', () => {
    renderCards([row({
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 5, externalCarrierVehicleId: null,
        assignedPlate: null, assignedDriverName: null, assignedDriverPhone: null,
      },
    })]);
    const slot = document.querySelector('.dpcard__action') as HTMLElement;
    const slotButtons = [...slot.querySelectorAll('button')];
    // SIL-1260 — the ⋯ trigger stays visible beside the paper-plane: the
    // Issue #13 one-visible-button/triggerless law left the row verbs
    // behind an invisible card-tap on the phone (desktop shows both, SIL-588).
    expect(slotButtons).toHaveLength(2);
    expect(slotButtons[0].getAttribute('aria-label')).toContain('Phát lệnh');
    expect(slotButtons[1].className).toContain('dispatch-row-menu__trigger');
    // SIL-518 sweep: the card's BKS line drops the "CUS sẽ bổ sung" filler
    // too — no plate span renders for an external deferred row.
    expect(document.querySelector('.dpcard__plate')).toBeNull();
  });
});

describe('DispatchPlanCardList — dynamic action slot (C3L-02)', () => {
  it('CHƯA phát lệnh: paper-plane + ⋯ cùng hiện (SIL-1260); tap block info vẫn mở menu tác vụ phụ', () => {
    renderCards([row()]);
    const card = document.querySelector('li.dpcard') as HTMLElement;
    const slot = card.querySelector('.dpcard__action') as HTMLElement;
    // SIL-1260 — the ⋯ trigger is visible beside the paper-plane (Issue #13's
    // triggerless law hid the row verbs behind an invisible card-tap; QA
    // counted 0 '…' buttons on the whole phone board).
    const slotButtons = [...slot.querySelectorAll('button')];
    expect(slotButtons).toHaveLength(2);
    expect(slotButtons[0].getAttribute('aria-label')).toContain('Phát lệnh');
    expect(slotButtons[1].className).toContain('dispatch-row-menu__trigger');
    // …and the card-tap surface still opens the same ⋯ menu.
    fireEvent.click(card.querySelector('.dpcard__info') as HTMLElement);
    const menu = screen.getByRole('menu', { name: 'Thao tác dòng · MSCU1234567' });
    expect(menu.textContent).toContain('Sửa điều phối');
    expect(menu.textContent).toContain('Xóa lô');
  });

  it('ĐÃ phát lệnh: send KHÓA phía trên ⋯ (SIL-1357 KB §9.4); menu theo trip sống (SIL-708)', () => {
    const onCancelDispatch = vi.fn();
    const issuedRow = row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 77, tripStatus: 'CREATED' } });
    renderCards([issuedRow], { onCancelDispatch });
    const slot = document.querySelector('.dpcard__action') as HTMLElement;
    const slotButtons = [...slot.querySelectorAll('button')];
    // SIL-1357 — "nút gửi phía trên, nút ⋯ phía dưới" holds on EVERY
    // actionable card: an issued row locks the send button with the state
    // reason instead of dropping it and breaking the stack.
    expect(slotButtons).toHaveLength(2);
    expect(slotButtons[0].getAttribute('aria-label')).toContain('Phát lệnh');
    expect(slotButtons[0].getAttribute('aria-disabled')).toBe('true');
    expect(slotButtons[1].className).toContain('dispatch-row-menu__trigger');
    fireEvent.click(slotButtons[1]);
    const menu = screen.getByRole('menu', { name: 'Thao tác dòng · MSCU1234567' });
    expect(menu.textContent).toContain('Hủy phân xe');
    fireEvent.click([...menu.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Hủy phân xe') as HTMLElement);
    expect(onCancelDispatch).toHaveBeenCalledWith(issuedRow);
  });

  it('xe ngoài đang chạy: Hoàn thành sống trong menu ⋯ (foot button đã bỏ)', () => {
    const onCompleteExternalTrip = vi.fn();
    renderCards([row({
      taskStatus: 'DISPATCHED',
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 5, externalCarrierVehicleId: null,
        assignedPlate: '29C-111.22', tripId: 88, tripStatus: 'IN_TRANSIT',
        assignedDriverName: 'Trần B', assignedDriverPhone: '0909123456',
      },
    })], { onCompleteExternalTrip });
    expect(document.querySelector('.dpcard__foot')).toBeNull();
    fireEvent.click(document.querySelector('.dpcard .dispatch-row-menu__trigger') as HTMLElement);
    const menu = screen.getByRole('menu', { name: 'Thao tác dòng · MSCU1234567' });
    const completeItem = [...menu.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Hoàn thành');
    expect(completeItem).toBeDefined();
    fireEvent.click(completeItem as HTMLElement);
    expect(onCompleteExternalTrip).toHaveBeenCalledTimes(1);
  });

  it('SIL-2142 (HOÀN THÀNH): menu ⋯ giữ lại đúng Sửa điều phối, không nút phát lệnh + modifier dim', () => {
    renderCards([row({ taskStatus: 'COMPLETED' })]);
    const card = document.querySelector('li.dpcard') as HTMLElement;
    expect(card.classList.contains('dpcard--completed')).toBe(true);
    // The action slot keeps only the ⋯ menu — the send button is gone.
    expect(card.querySelector('.dpcard__action')).not.toBeNull();
    expect(card.querySelector('[aria-label*="Phát lệnh"]')).toBeNull();
    // The info block is the tap surface that opens the row menu.
    expect(card.querySelector('.dpcard__info')?.tagName).toBe('BUTTON');
    fireEvent.click(document.querySelector('.dpcard .dispatch-row-menu__trigger') as HTMLElement);
    const menu = screen.getByRole('menu', { name: 'Thao tác dòng · MSCU1234567' });
    const items = [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    expect(items).toEqual(['Sửa điều phối']);
  });

  it('controls trong card giữ behavior riêng: note mở dialog, không dính menu', () => {
    const onExpandNote = vi.fn();
    renderCards([row()], { onExpandNote });
    fireEvent.click(document.querySelector('.dpcard__note') as HTMLElement);
    expect(onExpandNote).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ghi chú xe' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('SIL-2142 — completed card: the info block opens the menu carrying Sửa điều phối', () => {
    renderCards([row({ taskStatus: 'COMPLETED' })]);
    // The completed card's info block is a button — the same tap surface a
    // live card uses — and its menu carries exactly the correction verb.
    expect(document.querySelector('.dpcard__info')?.tagName).toBe('BUTTON');
    fireEvent.click(document.querySelector('.dpcard__info') as HTMLElement);
    const menu = screen.getByRole('menu', { name: 'Thao tác dòng · MSCU1234567' });
    const items = [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    expect(items).toEqual(['Sửa điều phối']);
  });
});
