/**
 * SIL-1357 (/dispatch-detail @390px, KB Ch.9 §9.4/§9.10) — the phone lot card
 * keeps the KB law the desktop rail already serves:
 *   1. the ⋯ menu carries BOTH "Hoàn thành" and "Phát lệnh" — always present
 *      on an actionable card ("menu đủ" theo trạng thái), armed exactly when
 *      the matching desktop control arms and LOCKED with its state reason
 *      otherwise (đã phát lệnh → Phát lệnh khóa; xe nhà/chưa phát lệnh →
 *      Hoàn thành khóa). Never a hidden verb; completed cards keep no menu.
 *   2. bố cục "nút gửi phía trên, nút ⋯ phía dưới" — the send button stacks
 *      ABOVE the ⋯ trigger on every actionable card (locked send when the
 *      row can't issue, so the stack never collapses).
 *   3. Số tờ khai shows on its own wrapping line (long values wrap, never cut).
 * The suite drives the card list directly — the <640 switch is jsdom-blind,
 * so the card component IS the @390 surface (same as the SIL-1157/1108 pins).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';
import { DispatchPlanCardList } from './DispatchPlanCardList';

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
  customerRoute: { customerName: 'Long Minh', factoryName: 'ASKEY-XƯỞNG 1', deliveryPoint: 'ASKEY-XƯỞNG 1' },
  docs: { billNumber: 'P2-R89-B', tradeDirection: 'IMPORT', declarationNumbers: [] },
  container: { containerNumber: 'MSKU9999000', containerTypeLabel: '40HC', cargoWeightKg: '21500.00', declarationNumber: null },
  notes: { vehicleNote: null, customerNote: null },
  dispatch: {
    carrierType: 'OWN',
    carrierName: 'SilverSea',
    externalCarrierId: null,
    externalCarrierVehicleId: null,
    assignedPlate: '15E-019.86',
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DispatchPlanCardList
        items={items}
        onEditPlan={vi.fn()}
        onChangeGroupTruckInline={vi.fn()}
        onExpandNote={vi.fn()}
        onDeleteLot={vi.fn()}
        onAtomicSave={vi.fn()}
        onCompleteExternalTrip={vi.fn()}
        onIssueOrder={vi.fn()}
        editRequest={null}
        onOpenRequestConsumed={vi.fn()}
        {...overrides}
      />
    </QueryClientProvider>,
  );
};

function openMenu(): HTMLElement {
  fireEvent.click(document.querySelector('.dpcard .dispatch-row-menu__trigger') as HTMLElement);
  return screen.getByRole('menu', { name: /Thao tác dòng/ });
}

function menuItem(menu: HTMLElement, label: 'Phát lệnh' | 'Hoàn thành'): HTMLElement {
  const item = [...menu.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === label);
  expect(item, `menu thiếu mục ${label}`).toBeDefined();
  return item as HTMLElement;
}

describe('SIL-1357 — ⋯ menu đủ "Hoàn thành" + "Phát lệnh" theo trạng thái', () => {
  it('đã phát lệnh (xe nhà — repro P2-R89-B): cả hai verb CÓ MẶT, đều KHÓA kèm lý do', () => {
    renderCards([row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 77, tripStatus: 'CREATED' } })]);
    const menu = openMenu();
    const issue = menuItem(menu, 'Phát lệnh');
    const complete = menuItem(menu, 'Hoàn thành');
    expect(issue.getAttribute('aria-disabled')).toBe('true');
    expect(issue.getAttribute('title')).toBe('Đã phát lệnh — Hủy phân xe để phát lệnh mới.');
    expect(complete.getAttribute('aria-disabled')).toBe('true');
    expect(complete.getAttribute('title')).toBe('Chỉ hoàn thành được với chuyến xe ngoài — xe nhà chốt chuyến trên app tài xế.');
  });

  it('đã phát lệnh (xe ngoài): "Hoàn thành" BẬT chạy handler; "Phát lệnh" KHÓA', async () => {
    const onCompleteExternalTrip = vi.fn();
    renderCards([row({
      taskStatus: 'DISPATCHED',
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 5, externalCarrierVehicleId: null,
        assignedPlate: '29C-111.22', tripId: 88, tripStatus: 'IN_TRANSIT',
      },
    })], { onCompleteExternalTrip });
    const menu = openMenu();
    const complete = menuItem(menu, 'Hoàn thành');
    expect(complete.getAttribute('aria-disabled')).toBeNull();
    const issue = menuItem(menu, 'Phát lệnh');
    expect(issue.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(complete);
    await waitFor(() => expect(onCompleteExternalTrip).toHaveBeenCalledTimes(1));
  });

  it('chưa phát lệnh: "Phát lệnh" BẬT — tap trong menu chạy đúng luồng issue (delegated tới nút gửi); "Hoàn thành" KHÓA', async () => {
    const onIssueOrder = vi.fn().mockResolvedValue({});
    renderCards([row({
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 5, externalCarrierVehicleId: null,
        assignedPlate: '29C-111.22', assignedDriverName: null, assignedDriverPhone: null,
      },
    })], { onIssueOrder });
    const menu = openMenu();
    const issue = menuItem(menu, 'Phát lệnh');
    expect(issue.getAttribute('aria-disabled')).toBeNull();
    const complete = menuItem(menu, 'Hoàn thành');
    expect(complete.getAttribute('aria-disabled')).toBe('true');
    expect(complete.getAttribute('title')).toBe('Chưa phát lệnh — chưa có chuyến để hoàn thành.');
    fireEvent.click(issue);
    await waitFor(() => expect(onIssueOrder).toHaveBeenCalledTimes(1));
  });

  it('xe nhà đã gán chưa biển (Chờ chọn xe): send KHÓA "Chưa chọn xe" — không bao giờ đọc nhãn chưa phân nhà xe (SIL-1157)', () => {
    renderCards([row({
      dispatch: {
        carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null,
        assignedPlate: null, assignedDriverName: null, assignedDriverPhone: null,
      },
    })]);
    const slot = document.querySelector('.dpcard__action') as HTMLElement;
    const send = [...slot.querySelectorAll('button')][0];
    expect(send.getAttribute('aria-disabled')).toBe('true');
    expect(send.getAttribute('title')).toBe('Chưa chọn xe — lưu xe trong Sửa điều phối trước khi phát lệnh.');
    expect(document.querySelector('.dpcard')?.textContent ?? '').not.toContain('Chưa phân nhà xe');
  });

  it('chưa phân nhà xe: cả hai KHÓA (lý do phân xe / chưa phát lệnh)', () => {
    renderCards([row({
      dispatch: {
        carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null,
        assignedPlate: null, assignedDriverName: null, assignedDriverPhone: null,
      },
    })]);
    const menu = openMenu();
    const issue = menuItem(menu, 'Phát lệnh');
    const complete = menuItem(menu, 'Hoàn thành');
    expect(issue.getAttribute('aria-disabled')).toBe('true');
    expect(issue.getAttribute('title')).toBe('Chưa phân nhà xe — lưu điều phối trước khi phát lệnh.');
    expect(complete.getAttribute('aria-disabled')).toBe('true');
    expect(complete.getAttribute('title')).toBe('Chưa phát lệnh — chưa có chuyến để hoàn thành.');
  });

  it('host không trao quyền hoàn thành (SIL-694): không có "Hoàn thành" nào trong menu', () => {
    renderCards([row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 77, tripStatus: 'CREATED' } })], {
      onCompleteExternalTrip: undefined,
    });
    const menu = openMenu();
    expect(menuItem(menu, 'Phát lệnh')).toBeTruthy();
    expect([...menu.querySelectorAll('[role="menuitem"]')].some((b) => b.textContent === 'Hoàn thành')).toBe(false);
  });

  it('SIL-2142 — đã hoàn thành: menu ⋯ còn lại đúng Sửa điều phối (không verb vòng đời)', () => {
    renderCards([row({ taskStatus: 'COMPLETED' })]);
    fireEvent.click(document.querySelector('.dpcard .dispatch-row-menu__trigger') as HTMLElement);
    const menu = screen.getByRole('menu', { name: /Thao tác dòng/ });
    const items = [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    expect(items).toEqual(['Sửa điều phối']);
  });
});

describe('SIL-1357 — bố cục "nút gửi phía trên, nút ⋯ phía dưới"', () => {
  it('slot xếp DỌC: send trước, ⋯ sau — kể cả khi đã phát lệnh (repro: không còn mất nút gửi)', () => {
    renderCards([row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 77, tripStatus: 'CREATED' } })]);
    const slot = document.querySelector('.dpcard__action') as HTMLElement;
    const slotButtons = [...slot.querySelectorAll('button')];
    expect(slotButtons).toHaveLength(2);
    expect(slotButtons[0].getAttribute('aria-label')).toContain('Phát lệnh');
    expect(slotButtons[0].getAttribute('aria-disabled')).toBe('true');
    expect(slotButtons[1].className).toContain('dispatch-row-menu__trigger');
  });

  it('CSS: .dpcard__action là stack dọc (flex-direction: column) — không còn xếp ngang', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    expect(css).toMatch(/\.dpcard__action\s*\{[^}]*flex-direction:\s*column;/);
  });
});

describe('SIL-1357 — Số tờ khai hiện trên thẻ, wrap không cắt @390', () => {
  it('FCL: hiện "Số tờ khai: R89B12345678" dòng riêng trên thẻ', () => {
    renderCards([row({ container: { containerNumber: 'MSKU9999000', containerTypeLabel: '40HC', cargoWeightKg: '21500.00', declarationNumber: 'R89B12345678' } })]);
    const decl = document.querySelector('.dpcard__decl') as HTMLElement;
    expect(decl).not.toBeNull();
    expect(decl.textContent).toBe('Số tờ khai: R89B12345678');
  });

  it('LCL: gộp danh sách tờ khai cấp lô', () => {
    renderCards([row({
      cargoMode: 'LCL',
      fulfillmentType: 'LCL_SHIPMENT',
      classification: 'LCL',
      docs: { billNumber: 'P2-R89-C', tradeDirection: 'IMPORT', declarationNumbers: ['R89C12345678', 'TK-B'] },
      container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '2300.00', declarationNumber: null },
      lcl: {
        packageCount: 12,
        packageType: 'Kiện',
        cargoVolumeCbm: '2.3',
        group: null,
      },
    })]);
    expect(document.querySelector('.dpcard__decl')?.textContent).toBe('Số tờ khai: R89C12345678, TK-B');
  });

  it('thiếu tờ khai: hiện "Chưa có tờ khai" — không bao giờ gạch ngang', () => {
    renderCards([row()]);
    expect(document.querySelector('.dpcard__decl')?.textContent).toBe('Chưa có tờ khai');
  });

  it('CSS: dòng tờ khai wrap (white-space normal + overflow-wrap break-word) — không nowrap/ellipsis cắt chữ', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    expect(css).toMatch(/\.dpcard__decl\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*break-word;/);
    expect(css).not.toMatch(/\.dpcard__decl[^{]*\{[^}]*white-space:\s*nowrap/);
    expect(css).not.toMatch(/\.dpcard__decl[^{]*\{[^}]*text-overflow:\s*ellipsis/);
  });
});
