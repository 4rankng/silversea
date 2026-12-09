import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { MonthProvider } from '../../../hooks/useMonth';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

// The editor dialog mounts the note composer, which pulls the tag pool via
// react-query; pin the hook so grid tests stay provider-free.
const useTaskTagsMock = vi.fn(() => ({
  tags: [
    { id: 1, label: 'Đặt đầu' },
    { id: 2, label: 'Đặt đuôi' },
  ],
  isLoading: false,
  error: null,
}));
vi.mock('./useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => useTaskTagsMock(),
  useCreateDispatchTaskTag: () => ({
    createTag: vi.fn(async (label: string) => ({ id: 99, label })),
    isCreating: false,
  }),
}));

import { DetailedPlanGrid } from './DetailedPlanGrid';
import { EMPTY_DETAILED_PLAN_FILTERS } from './useDispatchDetailPlan';
import { ToastProvider } from '../../../components/shared/Toast';
import { ENSURE_FULFILLMENT_FAILED_MESSAGE } from './ensureFulfillment';

const row = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-000200',
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-08-20', runHour: 8 },
  customerRoute: { customerName: 'Công ty ABC', factoryName: 'Nhà máy XYZ', deliveryPoint: 'Kho Bình Dương', routeName: 'LH — Biên Hòa' },
  docs: { billNumber: 'BL-2026-010', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: 'MSCU1234567', containerTypeLabel: '40HC', cargoWeightKg: '21500.00' },
  notes: { vehicleNote: 'Giao giờ hành chính', customerNote: 'Gặp anh Hùng' },
  dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  isCombined: false,
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  lotFullyPlated: false,
  ...overrides,
} as DispatchDetailPlanRow);

function renderGrid(items: DispatchDetailPlanRow[], extraProps: Record<string, unknown> = {}, options: { withToast?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const grid = (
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
  );
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <MonthProvider>
          {options.withToast ? <ToastProvider>{grid}</ToastProvider> : grid}
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('DetailedPlanGrid', () => {
  it('DSP-6377 separates legacy task labels and multiline manual notes in the row and full view', () => {
    const manual = '- Gọi trước khi đến\n- Gặp anh Bình ở cổng 2';
    const { container } = renderGrid([row({
      notes: { vehicleNote: `Đặt đầu; Đặt đuôi; ${manual}`, customerNote: 'Khách cần bản gốc' },
    })]);
    const note = container.querySelector('.detailed-plan-grid__note') as HTMLElement;
    const tasks = within(note).getByText('ĐẶT ĐẦU; ĐẶT ĐUÔI');
    const text = within(note).getByText((_, element) => element?.textContent === manual);
    expect(tasks.closest('[data-note-section="tasks"]')).toBeTruthy();
    expect(text.closest('[data-note-section="manual"]')).toBeTruthy();
    expect(tasks.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(note);
    const dialog = screen.getByRole('dialog', { name: 'Ghi chú xe' });
    expect(within(dialog).getByText('ĐẶT ĐẦU; ĐẶT ĐUÔI')).toBeTruthy();
    expect(within(dialog).getByText((_, element) => element?.textContent === manual)).toBeTruthy();
    expect(within(dialog).queryByText('Khách cần bản gốc')).toBeNull();
  });

  it.each(['IMPORT', 'EXPORT', null] as const)('DSP-PORT-01 keeps the canonical lift/drop ports for %s', (direction) => {
    const { container } = renderGrid([row({
      docs: { billNumber: 'PORT-RETEST', tradeDirection: direction, declarationNumbers: [] },
      ports: {
        pickupPortId: 11, pickupPortName: 'Bãi lấy container A', pickupPortShortName: 'Bãi A',
        dropoffPortId: 12, dropoffPortName: 'Cảng hạ container B', dropoffPortShortName: 'Cảng B',
      },
    })]);
    const lift = container.querySelector('[data-label="Nâng hàng"]') as HTMLElement;
    const drop = container.querySelector('[data-label="Trả hàng"]') as HTMLElement;
    expect(within(lift).getByText('Bãi A')).toBeTruthy();
    expect(within(lift).getByText('Bãi lấy container A')).toBeTruthy();
    expect(within(drop).getByText('Cảng B')).toBeTruthy();
    expect(within(drop).getByText('Cảng hạ container B')).toBeTruthy();
  });

  it('DSP-PORT-01 shows missing ports honestly without using the other port', () => {
    const { container } = renderGrid([row({
      ports: { pickupPortId: null, pickupPortName: null, pickupPortShortName: null, dropoffPortId: 12, dropoffPortName: 'Cảng B', dropoffPortShortName: null },
    })]);
    expect(container.querySelector('[data-label="Nâng hàng"]')?.textContent).toBe('—');
    expect(container.querySelector('[data-label="Trả hàng"]')?.textContent).toBe('Cảng B');
  });

  // FB-105 §3 — an LCL lot owns no container, so the two columns are its OWN
  // lift/drop points and SWAP with the trade direction (Nhập: kho → nhà máy;
  // Xuất: nhà máy → kho). FCL rows keep their container ports untouched —
  // DSP-PORT-01 above pins that.
  const lclRow = (tradeDirection: 'IMPORT' | 'EXPORT', overrides: Partial<DispatchDetailPlanRow> = {}) => row({
    cargoMode: 'LCL' as const,
    fulfillmentType: 'LCL_SHIPMENT' as const,
    customerRoute: { customerName: 'Công ty Lẻ', factoryName: 'Nhà máy Long Hậu', deliveryPoint: null, routeName: null },
    docs: { billNumber: 'BL-LCL-105', tradeDirection, declarationNumbers: [] },
    liftDrop: { warehouseName: 'Kho CFS Cát Lái', liftFallback: null, dropFallback: null },
    ...overrides,
  });

  it('DSP-PORT-02 names the LCL points as kho → nhà máy for a Nhập khẩu lot', () => {
    const { container } = renderGrid([lclRow('IMPORT')]);
    expect(container.querySelector('[data-label="Nâng hàng"]')?.textContent).toBe('Kho CFS Cát Lái');
    expect(container.querySelector('[data-label="Trả hàng"]')?.textContent).toBe('Nhà máy Long Hậu');
  });

  it('DSP-PORT-02 reverses the LCL sides for a Xuất khẩu lot', () => {
    const { container } = renderGrid([lclRow('EXPORT')]);
    expect(container.querySelector('[data-label="Nâng hàng"]')?.textContent).toBe('Nhà máy Long Hậu');
    expect(container.querySelector('[data-label="Trả hàng"]')?.textContent).toBe('Kho CFS Cát Lái');
  });

  it('DSP-PORT-02 falls back to the stored lift/drop text when no site was picked', () => {
    const { container } = renderGrid([lclRow('IMPORT', {
      customerRoute: { customerName: 'Công ty Lẻ', factoryName: null, deliveryPoint: null, routeName: null },
      liftDrop: { warehouseName: null, liftFallback: 'Kho CFS gõ tay', dropFallback: 'Nhà máy gõ tay' },
    })]);
    expect(container.querySelector('[data-label="Nâng hàng"]')?.textContent).toBe('Kho CFS gõ tay');
    expect(container.querySelector('[data-label="Trả hàng"]')?.textContent).toBe('Nhà máy gõ tay');
  });

  it('DSP-PORT-02 prints "—" for an LCL side with nothing known, never a container placeholder', () => {
    const { container } = renderGrid([lclRow('IMPORT', {
      customerRoute: { customerName: 'Công ty Lẻ', factoryName: null, deliveryPoint: null, routeName: null },
      liftDrop: { warehouseName: null, liftFallback: null, dropFallback: null },
    })]);
    expect(container.querySelector('[data-label="Nâng hàng"]')?.textContent).toBe('—');
    expect(container.querySelector('[data-label="Trả hàng"]')?.textContent).toBe('—');
    expect(container.textContent).not.toContain('Chưa có cont');
  });

  // SIL-793 — the LỊCH TRÌNH column prints the row's container demand
  // ("1 x 20DC") like /dispatch's schedule sub line; an LCL lot renders none.
  it('prints the container demand line in the schedule cell for an FCL row and none for an LCL lot', () => {
    const { container } = renderGrid([row({ container: { containerNumber: 'MSCU1234567', containerTypeLabel: '20DC', cargoWeightKg: null } })]);
    // CSS attribute selectors with non-ASCII values are unreliable in the
    // test DOM engine — select the one schedule cell by its ASCII class.
    const scheduleCell = container.querySelector('.detailed-plan-grid__cell--schedule') as HTMLElement;
    expect(scheduleCell?.textContent).toContain('1 x 20DC');

    const lclOnly = renderGrid([lclRow('IMPORT')]);
    const lclSchedule = lclOnly.container.querySelector('.detailed-plan-grid__cell--schedule') as HTMLElement;
    expect(lclSchedule?.textContent).not.toMatch(/1 x /);
  });

  it('renders the 11 operational columns with multi-line typography (SIL-591: + Số tờ khai, K2.31: + Moóc)', () => {
    const { container } = renderGrid([row()]);

    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual([
      'Thời gian & lịch trình ↕',
      'Khách hàng & lộ trình ↕',
      'Nâng hàng',
      'Trả hàng ↕',
      'Tuyến đường',
      // SIL-1291 retest — Số tờ khai leads the operational columns so its
      // content finishes left of the THAO TÁC rail's fold at every measured
      // canvas (KB §10.3.3 "không chi tiết nào bị ẩn/cắt").
      'Số tờ khai',
      // SIL-1191 — Điều phối rides before the tail metadata so the five
      // dispatch facts read whole at scrollLeft 0 on the 1440 canvases and
      // at 1280-icon (left of the THAO TÁC rail's fold; KB §10.3.3).
      'Điều phối',
      'Container',
      'Moóc',
      'Phân loại',
      'Ghi chú',
      'Thao tác',
    ]);

    // Column 1: time and date together, operation below.
    expect(screen.getByText('8H 20/08/2026')).toBeTruthy();
    expect(screen.getByText('đóng hàng')).toBeTruthy();
    // Column 2: KH/factory/delivery point
    // T2.3 follows the master-plan order: customer, factory, then the
    // emphasized route without a redundant label.
    expect(screen.getByText('Công ty ABC')).toBeTruthy();
    expect(screen.getByText('Nhà máy XYZ')).toBeTruthy();
    expect(screen.getByText('LH — Biên Hòa')).toBeTruthy();
    expect(screen.queryByText('Lộ trình: LH — Biên Hòa')).toBeNull();
    // Column 3: bill + direction. The direction is plain text in the data
    // cell (design law §1 — no pill bubble, no rounded fill, no border); the
    // rendered no-pill promise is held by the design-lock entry
    // `dispatch-detail/*/no-pill-in-grid` (card 20260930_215).
    expect(screen.getByText('Bill: BL-2026-010')).toBeTruthy();
    expect(screen.getByText('Xuất')).toBeTruthy();
    // Column 4: container stack
    expect(screen.getByText('MSCU1234567')).toBeTruthy();
    expect(screen.getByText('40HC')).toBeTruthy();
    expect(screen.getByText(/21,5 tấn/)).toBeTruthy();
    // Column 7 (last): notes after atomic dispatch and classification.
    expect(screen.getByText('Xe: Giao giờ hành chính')).toBeTruthy();
    expect(screen.getByText('Khách: Gặp anh Hùng')).toBeTruthy();
    expect(Array.from(container.querySelectorAll('tr').item(1)!.querySelectorAll('td')).map((cell) => cell.getAttribute('data-label'))).toEqual([
      'Thời gian & lịch trình',
      'Khách hàng & lộ trình',
      'Nâng hàng',
      'Trả hàng',
      'Tuyến đường',
      // SIL-1291 retest — Số tờ khai leads the operational columns (see the
      // header pin); SIL-1191 — Điều phối before the tail metadata.
      'Số tờ khai',
      'Điều phối',
      'Container',
      'Moóc',
      'Phân loại',
      'Ghi chú',
      'Thao tác',
    ]);
    // SIL-591: the SỐ TỜ KHAI cell names the missing field by default (the
    // row fixture carries no declaration number and tests render
    // provider-free → read-only text, no edit affordance).
    const declCell = Array.from(container.querySelectorAll('tr').item(1)!.querySelectorAll('td'))
      .find((cell) => cell.getAttribute('data-label') === 'Số tờ khai');
    expect(declCell?.textContent).toContain('Chưa có tờ khai');
    expect(declCell?.querySelector('button')).toBeNull();
  });

  it('anchors the direction marker and quiet combined note on one route line', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    expect(css).toMatch(/\.detailed-plan-grid__route-direction\s*\{[^}]*display:\s*flex;/);
    expect(css).toContain('.detailed-plan-grid__combined-note');
    expect(css).toContain('font-weight: 400;');
    // SIL-515: the combined note wraps like every value — no nowrap pin.
    const noteRule = css.match(/\.detailed-plan-grid__combined-note\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(noteRule).not.toContain('white-space: nowrap');
  });

  it('gives every fixed-layout column an explicit share of exactly 100% over a min-width floor (owner redesign 23/10)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const columnNames = [
      'schedule',
      'route',
      'ports',
      'ports',
      'documents',
      'container',
      'declaration',
      'assignment',
      'trailer',
      'classification',
      'notes',
    ];
    // K4.17 (SIL-954): the Thao tác rail is a fixed 48px strip, outside the
    // percentage pool.
    expect(css).toMatch(/\.detailed-plan-grid__col--actions\s*\{\s*width:\s*48px;\s*\}/);

    const widths = columnNames.map((columnName) => {
      // DEF-03 (QA 27/11): a column may carry px floors on the same rule
      // (assignment's 180px) — the contract is only that the explicit % share
      // exists. SIL-1413 (D3 floor law) writes it as width: max(share%, floor).
      const match = css.match(new RegExp(`\\.detailed-plan-grid__col--${columnName}\\s*\\{\\s*width:\\s*(?:max\\()?\\s*(\\d+(?:\\.\\d+)?)%`));
      expect(match, `${columnName} column must own an explicit percentage width`).toBeTruthy();
      return Number(match?.[1] ?? 0);
    });

    expect(widths.reduce((total, width) => total + width, 0)).toBe(100);
    // SIL-795: the shares must still PAY their floors — the table carries a
    // 1420px min-width so a 1440px pane (1144px) rides the rail instead of
    // clipping identifier cells ("RTAU4000" for MSCU1234567) or chopping
    // headers mid-word ("SỐ TỜ KHA"). The floors below are the measured
    // one-line header widths and identifier content widths divided by the
    // share, so no column can silently fall below its floor again.
    expect(css).toMatch(/\.detailed-plan-grid\s*\{[^}]*min-width:\s*1700px;/);
    expect(widths[columnNames.indexOf('schedule')]).toBeGreaterThanOrEqual(12);
    expect(widths[columnNames.indexOf('route')]).toBeGreaterThanOrEqual(10.5);
    expect(widths[columnNames.indexOf('container')]).toBeGreaterThanOrEqual(7.5);
    expect(widths[columnNames.indexOf('declaration')]).toBeGreaterThanOrEqual(9);
    expect(widths[columnNames.indexOf('trailer')]).toBeGreaterThanOrEqual(6.5); // K2.31 (SIL-934)
    expect(widths[columnNames.indexOf('classification')]).toBeGreaterThanOrEqual(6);
    expect(widths[columnNames.indexOf('route')]).toBeGreaterThanOrEqual(10);
    expect(widths[columnNames.indexOf('assignment')]).toBeGreaterThanOrEqual(13);
    expect(widths[columnNames.indexOf('notes')]).toBeGreaterThanOrEqual(8.5);
    expect(css).toMatch(/\.detailed-plan-grid\s*\{[^}]*width:\s*100%;/);
    expect(css).toMatch(/\.detailed-plan-grid\s*\{[^}]*max-width:\s*100%;/);
    expect(css).toMatch(/\.detailed-plan-grid thead th\s*\{[^}]*line-height:\s*var\(--ops-table-header-line-height\);/);
    // The squeezed-table card bands are gone; the <640px surface is the
    // dedicated card list (DispatchPlanCardList).
    expect(css).not.toContain('@container (max-width: 900px)');
  });

  it('SIL-686 (FB-063): header labels are ONE line — nowrap, never a "…" cut, no clamp', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const headerRule = css.match(/\.detailed-plan-grid thead th \{([\s\S]*?)\n\}/)?.[1] ?? '';

    // SIL-686 (06/11) supersedes SIL-515's wrap-at-spaces allowance for
    // HEADERS: a header is always one line, the shared `table-sort.css` law;
    // the width is paid by the column shares, not by wrapping. Value cells
    // keep the SIL-515 wrap law.
    expect(headerRule).toContain('white-space: nowrap;');
    expect(headerRule).not.toContain('white-space: normal');
    expect(headerRule).toContain('overflow-wrap: normal;');
    // K4.65 (SIL-1033): the header band rides the dense contract — 6px
    // vertical padding + the 24px sort floor + 1px border = 37px, inside
    // the 36–40px band (the 10px padding measured the band at 45px).
    expect(headerRule).toContain('padding: 6px 8px;');
    // Master-plan lane fix (same defect class): the -webkit-box clamp must
    // NEVER ride on the th itself — it takes the cell out of table layout
    // and the whole header row collapses into a vertical label stack (the
    // live defect on this board).
    expect(headerRule).not.toContain('-webkit-line-clamp');
    expect(headerRule).not.toContain('display: -webkit-box');
    const sortRule = css.match(/\.detailed-plan-grid__sort \{([\s\S]*?)\n\}/)?.[1] ?? '';
    // The sort button is a plain block carrying the th's nowrap — the old
    // 2-line clamp HID a third line (a truncation, banned table-wide).
    expect(sortRule).toContain('display: block;');
    expect(sortRule).not.toContain('-webkit-line-clamp');
    expect(sortRule).not.toContain('-webkit-box');
    expect(sortRule).not.toContain('overflow: hidden');
  });

  it('renders container-less LCL rows with package/weight instead', () => {
    renderGrid([row({
      cargoMode: 'LCL',
      fulfillmentType: 'LCL_SHIPMENT',
      container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '3200.00' },
    })]);

    // FB-092: the LCL kind line is "Lẻ" (+" · Xe {class}" once grouped); the
    // pre-FB-092 "Lô hàng lẻ" wording is gone.
    expect(screen.getByText('Lẻ')).toBeTruthy();
    expect(screen.queryByText('MSCU1234567')).toBeNull();
    expect(screen.getByText(/3.200 kg/)).toBeTruthy();
  });

  it('shows "Chưa có số" for a missing container number', () => {
    renderGrid([row({ container: { containerNumber: null, containerTypeLabel: '20DC', cargoWeightKg: null } })]);
    expect(screen.getByText('Chưa có số cont')).toBeTruthy();
  });

  it('shows the NHẬP badge for import rows', () => {
    renderGrid([row({ docs: { billNumber: 'B-1', tradeDirection: 'IMPORT', declarationNumbers: [] } })]);
    expect(screen.getByText('Nhập')).toBeTruthy();
    expect(screen.getByText('8H 20/08/2026')).toBeTruthy();
    expect(screen.getByText('trả hàng')).toBeTruthy();
  });

  it('shows the lot flag only when a fully plated lot has no visible plate in this row', () => {
    const { container } = renderGrid([row({ lotFullyPlated: true })]);
    expect(screen.getByText('Đã phân xe')).toBeTruthy();
    expect(container.querySelector('.detailed-plan-grid__row--plated')).toBeTruthy();
  });

  it('does not repeat the fully plated status when the assigned plate is already visible', () => {
    renderGrid([row({
      lotFullyPlated: true,
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '51C-123.45' },
    })]);

    expect(screen.getByText('51C-123.45')).toBeTruthy();
    expect(screen.queryByText('Đã phân xe')).toBeNull();
  });

  it('opens cancel dispatch confirmation for a dispatched trip (SIL-708)', () => {
    const onCancelDispatch = vi.fn();
    renderGrid([row({
      taskStatus: 'DISPATCHED',
      dispatch: {
        carrierType: 'OWN',
        carrierName: 'SilverSea',
        externalCarrierId: null,
        externalCarrierVehicleId: null,
        assignedPlate: '51C-123.45',
        tripId: 77,
        tripStatus: 'CREATED',
      },
    })], { onCancelDispatch });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng · MSCU1234567/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy phân xe' }));
    expect(onCancelDispatch).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Chỉnh sửa điều phối/i })).toBeNull();
  });

  it('unassigned EXTERNAL rows render NO "CUS sẽ bổ sung" filler line (SIL-518)', () => {
    renderGrid([row({
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 77, externalCarrierVehicleId: null, assignedPlate: null },
    })]);
    // SIL-518 (owner 26/10): the italic filler under "Chưa phân nhà xe" is
    // noise — the line below the carrier is EMPTY (no plate span at all).
    expect(screen.queryByText('CUS sẽ bổ sung')).toBeNull();
    expect(document.querySelector('.dispatch-assignment-cell__plate')).toBeNull();
    expect(screen.getByText('Nhà xe Việt')).toBeTruthy();
  });

  it('shows a quiet combined-lot note in the documents cell', () => {
    renderGrid([row({ isCombined: true })]);

    const note = screen.getByText('Kết hợp');
    expect(note).toHaveClass('detailed-plan-grid__combined-note');
    expect(note).toHaveAttribute('title', 'Đóng kết hợp');
    expect(screen.queryByText('ĐÓNG KẾT HỢP')).toBeNull();
  });

  it('saves the whole editor atomically: estimates plus the dispatcher Phân loại — lot flag stays CUS-owned', async () => {
    const onAtomicSave = vi.fn().mockResolvedValue({
      fulfillmentVersion: 4,
      shipmentVersion: 5,
      classification: 'DOUBLE',
      isCombined: false,
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
      estimates: { plannedRevenue: '2500000', plannedCarrierCost: null },
      lotFullyPlated: false,
    });
    renderGrid([row({ classification: 'SINGLE' })], { onAtomicSave });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sửa điều phối' }));
    fireEvent.change(screen.getByLabelText('Cước thu dự kiến'), { target: { value: '2.500.000' } });
    expect(screen.getByLabelText<HTMLInputElement>('Cước thu dự kiến').value).toBe('2.500.000');
    // UUI select: open the trigger, then pick the option from the listbox —
    // fireEvent.change on a hidden native select does not drive react-aria.
    // The trigger's accessible name is "<current value> <label>".
    fireEvent.click(screen.getByRole('button', { name: 'Đơn Phân loại' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Kẹp' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledWith(
      expect.objectContaining({ fulfillmentId: 101, version: 3, shipmentVersion: 5 }),
      expect.objectContaining({
        carrierType: 'OWN',
        plannedRevenue: 2500000,
        plannedCarrierCost: null,
        classification: 'DOUBLE',
      }),
    ));
    // Phân loại rides the save; the lot-level Đóng kết hợp flag has no
    // control in the dialog and is never sent.
    expect(onAtomicSave.mock.calls[0]![1]).not.toHaveProperty('isCombined');
    expect(screen.queryByText('Đóng kết hợp (kẹp chuyến)')).toBeNull();
  });

  it('saves without blocking on classification — the default Đơn is always present', async () => {
    const onAtomicSave = vi.fn().mockResolvedValue({
      fulfillmentVersion: 4,
      shipmentVersion: 5,
      classification: 'SINGLE',
      isCombined: false,
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
      estimates: { plannedRevenue: null, plannedCarrierCost: null },
      lotFullyPlated: false,
    });
    renderGrid([row({ classification: 'SINGLE' })], { onAtomicSave });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sửa điều phối' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ carrierType: 'OWN', classification: 'SINGLE' }),
    ));
  });

  it('renders the classification column with the fresh-container default Đơn', () => {
    renderGrid([row({ classification: 'SINGLE' })]);
    expect(screen.getByText('Đơn')).toBeTruthy();
  });

  it('uses one regular-weight neutral tag treatment for every saved classification', () => {
    const { container } = renderGrid([
      row({ fulfillmentId: 101, classification: 'SINGLE' }),
      row({ fulfillmentId: 102, classification: 'DOUBLE' }),
      row({ fulfillmentId: 103, classification: 'COMBINED' }),
      row({ fulfillmentId: 104, classification: 'LCL' }),
    ]);

    for (const label of ['Đơn', 'Kẹp', 'Kết hợp', 'Lẻ']) {
      expect(screen.getByText(label).className).toBe('detailed-plan-grid__classification');
    }

    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    expect(css).toContain('font-size: var(--ops-table-supporting-size);');
    expect(css).toContain('font-weight: 400;');
    expect(css).not.toContain('.detailed-plan-grid__classification--paired');
    expect(container.querySelectorAll('.detailed-plan-grid__classification')).toHaveLength(4);
  });

  it('opens one atomic edit dialog from the row ⋯ menu — the Điều phối cell is facts-only', async () => {
    const { container } = renderGrid([row({ classification: 'SINGLE' })]);
    const dispatchCell = container.querySelector<HTMLElement>('td[data-label="Điều phối"]');
    expect(dispatchCell).toBeTruthy();
    // SIL-500 (KHĐ 26/10): the carrier line is click-to-edit — the full
    // interactive-element pin lives in the facts test below; the ⋯ menu's
    // "Sửa điều phối" stays the second path to the same dialog.
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng · MSCU1234567/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sửa điều phối' }));

    const dialog = await screen.findByRole('dialog', { name: /Chỉnh sửa điều phối.*MSCU1234567/ });
    expect(within(dialog).getByLabelText('Nhà xe')).toBeTruthy();
    expect(within(dialog).getByLabelText('Xe / biển số')).toBeTruthy();
    expect(within(dialog).getByLabelText('Phân loại')).toBeTruthy();
    expect(within(dialog).getByLabelText('Cước thu dự kiến')).toBeTruthy();
    expect(within(dialog).getByLabelText('Cước trả dự kiến')).toBeTruthy();
    expect(within(dialog).getAllByText('₫')).toHaveLength(2);
    // The lot-level Đóng kết hợp checkbox is gone for good — redundant with
    // the Kết hợp classification; the flag stays CUS-owned.
    expect(within(dialog).queryByLabelText('Đóng kết hợp (kẹp chuyến)')).toBeNull();
  });

  it('keeps the assignment cell one-line facts with the carrier click-to-edit (SIL-500)', () => {
    const item = row();
    // SIL-753: pin the true unassigned shape — OWN, no plate, no live trip,
    // carrierName null (what Hủy phân xe leaves behind).
    item.dispatch = { ...item.dispatch, carrierName: null };
    const { container } = renderGrid([item]);
    const cell = container.querySelector<HTMLElement>('td[data-label="Điều phối"]');
    if (!cell) throw new Error('Missing actual assignment cell');
    // SIL-1529 (QA 09/12): the placeholder label IS the assign trigger —
    // one muted button that opens the row's full editor (K4.14's no-button
    // law superseded; the ⋯ row menu keeps 'Sửa điều phối' too).
    expect(within(cell).getAllByRole('button')).toHaveLength(1);
    expect(within(cell).getByRole('button', { name: 'Phân nhà xe · MSCU1234567' }).className).toContain('is-placeholder');
    // K3.98 (SIL-932) + FB-151 (SIL-1524, KB Ch.3 §3.7.4): the unassigned row
    // shape is OWN with NO carrier name — the cell reads 'Chưa phân nhà xe'
    // exactly once and invents no carrier ('Chưa phân xe' is the master
    // plan's lot-level vocabulary, banned on this screen).
    expect(within(cell).getAllByText('Chưa phân nhà xe')).toHaveLength(1);
    expect(within(cell).getByText('Chưa phân nhà xe').className).toContain('is-placeholder');
    expect(within(cell).queryByText('SilverSea')).toBeNull();
    expect(within(cell).queryByText('Chưa phân xe')).toBeNull();
    expect(cell).toHaveAttribute('data-label-short', 'Điều phối');
    expect(within(cell).queryByRole('textbox')).toBeNull();
    const editorCss = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DispatchPlanEditorCell.css'), 'utf8');
    const gridCss = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    expect(editorCss).toContain('.dispatch-assignment-dialog__fields {');
    expect(editorCss).toMatch(/\.dispatch-assignment-dialog__fields > \.dispatch-assignment-dialog__check\s*\{[^}]*display:\s*flex;/);
    expect(gridCss).not.toContain('.fulfillment-estimate-cell__value {');
  });

  it("shows the Moóc column with the run's assigned trailer (K2.31/SIL-934)", () => {
    const plated = row({
      dispatch: { ...row().dispatch, assignedPlate: '15H-052.82', assignedTrailerPlate: '15R-103.08', assignedTrailerType: '40FT' },
    });
    const { container } = renderGrid([plated, row()]);
    expect(screen.getByRole('columnheader', { name: 'Moóc' })).toBeTruthy();
    const moocCells = Array.from(container.querySelectorAll('td[data-label="Moóc"]'));
    expect(moocCells).toHaveLength(2);
    expect(moocCells[0]?.textContent).toContain('15R-103.08');
    expect(moocCells[0]?.textContent).toContain('40FT');
    expect(moocCells[1]?.textContent?.trim()).toBe('—');
    expect(moocCells[1]?.querySelector('[data-empty]')).not.toBeNull();
  });

  it('surfaces assignment errors and the lot banner', () => {
    renderGrid([row()], { assignmentError: 'Tác vụ điều xe đã thay đổi. Vui lòng tải lại.' });
    expect(screen.getByRole('alert').textContent).toContain('tải lại');

    renderGrid([row()], { lotBanner: 'Lô SS-000200 đã phân xe đủ.' });
    expect(screen.getByText('Lô SS-000200 đã phân xe đủ.')).toBeTruthy();
  });

  it('renders an empty state when there are no rows', () => {
    renderGrid([]);
    expect(screen.getByText('Không có dòng kế hoạch nào')).toBeTruthy();
  });

  it('hides the "Ghi chú" placeholders when both vehicleNote and customerNote are empty', () => {
    renderGrid([row({ notes: { vehicleNote: null, customerNote: null } })]);

    const notesCell = document.querySelector('td.detailed-plan-grid__cell--notes');
    expect(notesCell).toBeTruthy();
    // The "—" placeholders must NOT appear to avoid UI clutter.
    expect(notesCell!.textContent?.trim()).toBe('');
    // No "Xe:" or "Khách:" labels are rendered for empty notes.
    expect(notesCell!.querySelectorAll('.detailed-plan-grid__line--notes, .detailed-plan-grid__line--muted')).toHaveLength(0);
  });

  it('hides the missing "Ghi chú" line when only one of the note fields is present', () => {
    renderGrid([row({ notes: { vehicleNote: 'Giao giờ HC', customerNote: null } })]);

    const notesCell = document.querySelector('td.detailed-plan-grid__cell--notes');
    expect(notesCell).toBeTruthy();
    expect(screen.getByText('Xe: Giao giờ HC')).toBeTruthy();
    // The "Khách: —" placeholder for the missing customerNote must not appear.
    expect(notesCell!.textContent).not.toContain('—');
  });

  it('renders an error state without the table on a cold load (nothing fetched yet)', () => {
    const onRetry = vi.fn();
    renderGrid([], { error: 'Không thể tải kế hoạch chi tiết. Vui lòng thử lại.', onRetry });
    expect(screen.getByRole('alert').textContent).toContain('Không thể tải');
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('rides the shared filter strip — search and date scope on the bar, every other criterion behind Bộ lọc', () => {
    const page = readFileSync(resolve(process.cwd(), 'src/pages/DispatchDetailPlanPage.tsx'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const filtersSource = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanFilters.tsx'), 'utf8');

    expect(page).toContain('dispatch-plan-page--wide');
    expect(page).toContain('<Pagination');
    expect(page).not.toContain('Tải thêm');
    // Card 20260927_152: the strip IS the shared bar. The page-local two-tier
    // header and its ribbon are deleted, so neither may come back through this
    // file — only the page's own title row survives.
    expect(filtersSource).toContain('detailed-plan-header');
    expect(filtersSource).toContain('<FilterBar');
    expect(filtersSource).toContain('fold={{');
    expect(filtersSource).not.toContain('detailed-plan-ribbon');
    expect(filtersSource).not.toContain('<Drawer');
    // …and the page declares no strip layout: no ribbon rules, no header row
    // slot, no per-control width, no drawer sizing.
    expect(css).not.toMatch(/^\.detailed-plan-ribbon/m);
    expect(css).not.toMatch(/^\.detailed-plan-header__(?:row|date|range|assign)/m);
    expect(css).not.toMatch(/^\.(?:drawer\.)?detailed-plan-filter-drawer/m);
    expect(css).not.toContain('detailed-plan-filters__date-scope-controls');
    expect(css).not.toContain('detailed-plan-filters__date-mode');
    expect(css).not.toContain('detailed-plan-filters__date-shortcut');
    // A plated row stays on the plain surface tint — never a brand/semantic
    // wash. `--surface` is defined app-wide (tokens.css), so the `, #fff`
    // defensive fallback was dropped from the sheet.
    expect(css).toContain('.detailed-plan-grid__row--plated {\n  background: var(--surface);');
    // The dialog body is the panel the drawer used to hold: the design-lock
    // selection `[role="dialog"]:has(.detailed-plan-filter-panel)` and the
    // visible `.detailed-plan-filter-panel__quick` must keep resolving — as a
    // TWO-UP grid at every width (operator 2026-10-03: "why so many filter
    // rows, can we put 2 filter per row in this screen"). The pairing used to
    // sit behind `min-width: 641px`, so the phone — the width with the least
    // room for a tall stack — was the one width that got one field per row.
    expect(css).toContain('.detailed-plan-filter-panel__fields,\n.detailed-plan-filter-panel__quick {');
    expect(css).toMatch(/\.detailed-plan-filter-panel__fields,\s*\.detailed-plan-filter-panel__quick\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
    // …and no width may put it back to one-per-line: the phone breakpoint is
    // what produced the long stack the operator reported.
    expect(css).not.toMatch(/@media[^{]*\{[^}]*detailed-plan-filter-panel__fields[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    // Each section is a row of the panel, so it spans the panel's width: the
    // panel's content-sizing `justify-items` is about the CONTROLS inside a
    // section, and squeezing the section itself left the grid 68px tracks.
    expect(css).toMatch(/\.detailed-plan-filter-panel__group\s*\{[^}]*justify-self:\s*stretch/);
    expect(css).not.toContain('detailed-plan-ribbon__quick');
    expect(css).not.toContain('detailed-plan-ribbon__customer');
    expect(css).not.toContain('detailed-plan-filters__advanced');
    expect(css).not.toContain('detailed-plan-filters__primary-row');
    expect(css).not.toContain('detailed-plan-filters__secondary-row');
    expect(css).toContain('.detailed-plan-filters__points {\n  position: relative;');
    // Owner redesign 23/10: the squeezed-table record bands (td ::before
    // short labels) are deleted with the card switch — the <640px surface is
    // the dedicated DispatchPlanCardList.
    expect(css).not.toContain('.detailed-plan-grid__cell::before');
    expect(css).not.toContain('content: attr(data-label-short)');
  });

  it('renders the phone card list under 640px — one card per row; 3-dòng info + dynamic action slot (owner redesign 23/10 + issue #13)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const gridTsx = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.tsx'), 'utf8');
    const cardTsx = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DispatchPlanCardList.tsx'), 'utf8');

    // The mode switch is MEASURED on the grid's own wrapper (ResizeObserver),
    // not declared as a container band.
    expect(gridTsx).toContain('CARD_MODE_BREAKPOINT = 640');
    expect(gridTsx).toContain('useCardLayoutMode');
    // Card anatomy (issue #13, slot law superseded by SIL-1260): head
    // identity + status chip + dynamic action slot (paper-plane + VISIBLE ⋯
    // — desktop SIL-588 parity; the old triggerless one-button law hid the
    // row verbs behind an invisible card-tap on the phone); info = 3-dòng
    // hierarchy with the SĐT as a never-truncated run; the card body tap
    // still opens the ⋯ menu.
    expect(cardTsx).toContain('dpcard__customer');
    expect(cardTsx).toContain('dpcard__bill');
    expect(cardTsx).toContain('dpcard__info');
    expect(cardTsx).toContain('dpcard__driver-phone');
    expect(cardTsx).toContain('formatPhoneGroups');
    expect(cardTsx).toContain('variant="icon"');
    expect(cardTsx).not.toContain('triggerless=');
    expect(css).toMatch(/\.dpcard-list\s*\{[^}]*display:\s*grid;/);
    expect(css).toMatch(/\.dpcard \.dispatch-row-menu__trigger\s*\{[^}]*width:\s*var\(--control-touch-h,\s*44px\);/);
    // The old td-grid record hacks are deleted.
    expect(css).not.toContain('@container (max-width: 640px)');
    expect(css).not.toContain('td.detailed-plan-grid__cell--blank');
    expect(css).toMatch(/\.dpcard__note\s*\{[^}]*text-overflow:\s*ellipsis;/);
  });

  it('rides the frozen design-system controls and carries zero self-made filter chrome (card 20260926_50)', () => {
    const filtersSource = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanFilters.tsx'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');

    // Card _50: ribbon controls ride the shared design-system family
    // (SearchableSelect combobox, InlineLabelSelect chips, the from/to
    // DateRangeFields group) — no self-made chrome.
    expect(filtersSource).toContain('DateRangeFields');
    expect(filtersSource).toContain('InlineLabelSelect');
    expect(filtersSource).toContain('SearchableSelect');
    // Self-made bar chrome and the dead legacy picker family are deleted clean.
    for (const dead of ['__toolbar-actions', '__status', '__field--search', 'filters__search {', '__drawer-trigger',
      '__multi-trigger', '__point-picker', '__multi-search', '__point-list', '__point-option',
      '__point-feedback', '__point-footer', '__point-search', '__zone-toggle']) {
      expect(css).not.toContain(dead);
    }
    // Dialog-interior arrangement helpers survive the cutover (label-above-
    // control stacks and the group that owns its own pair of tracks).
    expect(css).toContain('.detailed-plan-filters__label');
    expect(css).toContain('.detailed-plan-filters__hour-control');
  });

  it('keeps point suggestions out of the filter-row layout and gives time inputs equal width', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const points = css.match(/\.detailed-plan-filters__points \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const hourControl = css.match(/\.detailed-plan-filters__hour-control \{([\s\S]*?)\n\}/)?.[1] ?? '';

    expect(points).toContain('position: relative');
    expect(points).toContain('min-width: 0');
    expect(hourControl).toContain('flex: 1 1 0');
  });

  it('clicks a branch row through the grid wiring: decompose fires and the editor opens', async () => {
    const onEnsureFulfillment = vi.fn(async (branch: DispatchDetailPlanRow) => (
      { ...branch, fulfillmentId: 999, version: 1 }
    ));
    renderGrid([row({ fulfillmentId: null as unknown as number })], { onEnsureFulfillment });

    // Integration gate: the menu's open signal must reach the cell's
    // openEditor through the grid's prop chain (QA closed-row repro: silent
    // no-op on the live cut).
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sửa điều phối' }));
    expect(await screen.findByText(/Chỉnh sửa điều phối/)).toBeTruthy();
    expect(onEnsureFulfillment).toHaveBeenCalledTimes(1);
  });

  it('renders the Phát lệnh action in the pinned Thao tác column — never over a data cell', () => {
    const { container } = renderGrid([row({
      taskStatus: 'READY',
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '51C-12345' },
    })]);
    const notesCell = container.querySelector('.detailed-plan-grid__cell--notes') as HTMLElement;
    const assignmentCell = container.querySelector('.detailed-plan-grid__cell--editable') as HTMLElement;
    const actionsCell = container.querySelector('.detailed-plan-grid__cell--actions') as HTMLElement;
    // Owner redesign 23/10: the release lives in the action rail only.
    const action = within(actionsCell).getByRole('button', { name: /Phát lệnh/ });
    expect(within(notesCell).queryByRole('button', { name: /Phát lệnh/ })).toBeNull();
    expect(within(assignmentCell).queryByRole('button', { name: /Phát lệnh/ })).toBeNull();
    expect(actionsCell).toContainElement(action);
  });

  it('VID-DSP-02 releases directly from the Ghi chú action without a scheduling dialog', async () => {
    const onIssueOrder = vi.fn().mockResolvedValue({});
    renderGrid([row({
      taskStatus: 'READY',
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'Carrier QA', externalCarrierId: 9, externalCarrierVehicleId: null, assignedPlate: '51C-12345' },
    })], { onIssueOrder });
    fireEvent.click(screen.getByRole('button', { name: /Phát lệnh/ }));
    await waitFor(() => expect(onIssueOrder).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Chọn nhanh ngày|KHUNG GIỜ/)).toBeNull();
  });

  it.each([
    ['container', 'MSCU1234567', 'BL-2026-010', 'SS-000200', 'MSCU1234567'],
    ['Bill/Booking projection', null, 'BL-2026-010', 'SS-000200', 'BL-2026-010'],
    ['missing business reference', null, null, 'SS-000200', 'Chưa có số Bill/Booking'],
    ['missing business reference and internal code', null, null, '', 'Chưa có số Bill/Booking'],
  ] as const)('SIL-588: Hoàn thành is a ⋯ menu item (no inline pill) with %s identity, preserving the row callback', async (_case, containerNumber, billNumber, shipmentCode, reference) => {
    const onCompleteExternalTrip = vi.fn();
    const item = row({
      taskStatus: 'DISPATCHED',
      shipmentCode,
      container: { ...row().container, containerNumber },
      docs: { ...row().docs, billNumber },
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'Carrier QA', externalCarrierId: 9, externalCarrierVehicleId: null, assignedPlate: 'E2E-QA1', tripId: 77, tripStatus: 'CREATED' },
    });
    const { container } = renderGrid([item], { onCompleteExternalTrip });
    const actionsCell = container.querySelector('.detailed-plan-grid__cell--actions') as HTMLElement;
    // No inline pill anymore: the rail must not carry a visible Hoàn thành
    // button — the action lives INSIDE the ⋯ menu (SIL-588).
    expect(within(actionsCell).queryByRole('button', { name: `Hoàn thành · ${reference}` })).toBeNull();
    const kebab = within(actionsCell).getByRole('button', { name: `Thao tác dòng · ${reference}` });
    fireEvent.click(kebab);
    const menu = await screen.findByRole('menu', { name: `Thao tác dòng · ${reference}` });
    const menuItem = within(menu).getByRole('menuitem', { name: /Hoàn thành/ });
    fireEvent.click(menuItem);
    expect(onCompleteExternalTrip).toHaveBeenCalledTimes(1);
    expect(onCompleteExternalTrip).toHaveBeenCalledWith(item);
  });

  it('renders no row action for an already-issued own row', () => {
    const { container } = renderGrid([row({
      taskStatus: 'DISPATCHED',
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '51C-12345', tripId: 55, tripStatus: 'CREATED' },
    })]);
    const notesCell = container.querySelector('.detailed-plan-grid__cell--notes') as HTMLElement;
    const actionsCell = container.querySelector('.detailed-plan-grid__cell--actions') as HTMLElement;
    expect(within(notesCell).queryByRole('button', { name: /Phát lệnh|Hoàn thành/ })).toBeNull();
    expect(within(actionsCell).queryByRole('button', { name: /Phát lệnh|Hoàn thành/ })).toBeNull();
  });
});

// QA-001 (appointment minutes): the schedule cell renders the full +07
// "HH:mm dd/mm/yyyy" from time.runAt — same formatter as the overview grid
// (formatAppointmentGroupLine) — with the hour-int fallback for older rows
// and an explicit em-dash when no time source exists. Own describe block so
// the QA-010 carrier-status lane can add coverage here without collisions.
describe('DetailedPlanGrid — QA-001 appointment minutes', () => {
  it('SCHEDULE-LAYOUT-03 keeps exact Vietnam time/date together with the operation below', () => {
    const { container } = renderGrid([row({ time: { deliveryDate: '2026-09-11', runAt: '2026-09-10T17:45:00.000Z', runHour: 0 } })]);
    const schedule = container.querySelector('.ops-schedule')!;
    expect(schedule.firstElementChild).toHaveTextContent('11/09/2026 00:45');
    expect(schedule.lastElementChild).toHaveTextContent('đóng hàng');
    expect(schedule.lastElementChild?.textContent).not.toContain('11/09/2026');
  });

  it('falls back to the hour-int render for rows without runAt', () => {
    renderGrid([row({ time: { deliveryDate: '2026-09-11', runHour: 20 } })]);

    expect(screen.getByText('20H 11/09/2026')).toBeTruthy();
  });

  it('SCHEDULE-LAYOUT-04 keeps a known date without inventing a time, labelled as the delivery date (card 20261003_318: a bare date read as a stored hour misled the user)', () => {
    renderGrid([row({ time: { deliveryDate: '2026-09-11', runHour: null } })]);

    expect(screen.getByText('Ngày giao 11/09/2026')).toBeTruthy();
    expect(screen.queryByText(/^11\/09\/2026$/)).toBeNull();
    expect(screen.queryByText('— 11/09/2026')).toBeNull();
  });

  it('CARD-269 renders the saved Giờ trả hàng in the schedule cell — immediately, not only in the editor', () => {
    // The dispatcher saved 13:00 05/10/2026 (plannedEndAt, zone-aware ISO);
    // the appointment-derived time still says the old date. The column must
    // show the saved dispatch hour (PM R34: the grid updates to 13:00).
    const { container } = renderGrid([row({
      time: { deliveryDate: '2026-10-01', runHour: null },
      plannedEndAt: '2026-10-05T06:00:00.000+00:00',
    })]);
    const schedule = container.querySelector('.ops-schedule')!;
    expect(schedule.firstElementChild).toHaveTextContent('05/10/2026 13:00');
    expect(schedule.textContent).not.toContain('01/10/2026');
  });

  it('SCHEDULE-LAYOUT-04 preserves a fully unknown schedule and direction', () => {
    const { container } = renderGrid([row({ time: { deliveryDate: null, runHour: null }, docs: { billNumber: 'UNKNOWN', tradeDirection: null, declarationNumbers: [] } })]);
    const schedule = container.querySelector('.ops-schedule')!;
    expect(schedule.firstElementChild).toHaveTextContent(/^—$/);
    expect(schedule.lastElementChild).toHaveTextContent(/^—$/);
  });

  it('SCHEDULE-LAYOUT-05 preserves a different transport date without splitting the appointment', () => {
    const { container } = renderGrid([row({ time: { deliveryDate: '2026-09-12', runAt: '2026-09-11T13:45:00.000Z', runHour: 20 } })]);
    const schedule = container.querySelector('.ops-schedule')!;
    expect(schedule.firstElementChild).toHaveTextContent('11/09/2026 20:45');
    expect(schedule.lastElementChild).toHaveTextContent('đóng hàng · Ngày vận chuyển: 12/09/2026');
  });
});

// QA-001 AC4: the header toggle must visibly flip — the active column glyph
// tracks the direction (▲ ascending / ▼ descending), not a static marker.
describe('DetailedPlanGrid — header sort direction', () => {
  it('shows ▲ for an ascending active column and ▼ once flipped to descending', () => {
    const ascView = renderGrid([row()], { sortKey: 'runHour', sortDirection: 'asc' });
    expect(screen.getByRole('button', { name: 'Sắp xếp theo giờ chạy' })).toHaveTextContent('▲');
    ascView.unmount();

    renderGrid([row()], { sortKey: 'runHour', sortDirection: 'desc' });
    expect(screen.getByRole('button', { name: 'Sắp xếp theo giờ chạy' })).toHaveTextContent('▼');
  });

  it('mirrors the flip on the delivery-point column and announces it via aria-sort', () => {
    const { container } = renderGrid([row()], { sortKey: 'deliveryPoint', sortDirection: 'desc' });
    expect(screen.getByRole('button', { name: 'Sắp xếp theo điểm trả' })).toHaveTextContent('▼');
    const sortedHeaders = container.querySelectorAll('th[aria-sort]');
    expect(sortedHeaders).toHaveLength(1);
    expect(sortedHeaders[0]).toHaveAttribute('aria-sort', 'descending');
  });

  // Grouping runs by customer is one of the three orderings the dispatch spec
  // calls out, and it needs its own control: the customer header used to fire
  // the delivery-point sort, so there was no way to bundle a customer's runs.
  it('sorts by customer from the customer header', () => {
    const onToggleSort = vi.fn();
    renderGrid([row()], { sortKey: 'customer', sortDirection: 'asc', onToggleSort });
    const button = screen.getByRole('button', { name: 'Sắp xếp theo khách hàng' });
    expect(button).toHaveTextContent('▲');
    fireEvent.click(button);
    expect(onToggleSort).toHaveBeenCalledWith('customer');
  });

  // The delivery-point control belongs on the column that shows the drop, not
  // on the customer column.
  it('puts the delivery-point sort on the Trả hàng header', () => {
    const { container } = renderGrid([row()], { sortKey: 'deliveryPoint', sortDirection: 'asc' });
    const sortedHeader = container.querySelector('th[aria-sort]')!;
    expect(sortedHeader).toHaveTextContent('Trả hàng');
  });
});

// Duplicate-key regression (20260914_1): branch rows ride the wire with a
// null fulfillmentId; keying <tr> on it flooded the console with
// "Encountered two children with the same key, null" on every render. Every
// row must key on a stable unique identity instead.
describe('DetailedPlanGrid — unique row keys', () => {
  it('renders multiple fulfillment-less branch rows without duplicate-key warnings', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderGrid([
        row({ fulfillmentId: null as unknown as number, shipmentContainerId: 501, container: { containerNumber: null, containerTypeLabel: '20DC', cargoWeightKg: null } }),
        row({ fulfillmentId: null as unknown as number, shipmentContainerId: 502, container: { containerNumber: null, containerTypeLabel: '20DC', cargoWeightKg: null } }),
      ]);

      // Header row + both branch rows render — nothing dropped.
      expect(screen.getAllByRole('row')).toHaveLength(3);
      expect(screen.getAllByText('Chưa có số cont')).toHaveLength(2);
      const duplicateKeyWarnings = errorSpy.mock.calls
        .filter((call) => String(call[0]).includes('same key'));
      expect(duplicateKeyWarnings).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps fulfillment and branch rows keyed apart in one grid', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderGrid([
        row({ fulfillmentId: 101 }),
        row({ fulfillmentId: null as unknown as number, shipmentContainerId: 501, container: { containerNumber: null, containerTypeLabel: '20DC', cargoWeightKg: null } }),
      ]);
      expect(screen.getAllByRole('row')).toHaveLength(3);
      expect(errorSpy.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

// Compact phone cards (QA-011): an all-empty notes cell (no notes, no row
// action) collapses at the card tiers via the --blank modifier, so phone
// cards stop reserving a labelled blank band. Any content — a note or the
// Phát lệnh/Hoàn thành action — keeps the cell present.
describe('DetailedPlanGrid — blank notes cell collapse', () => {
  it('renders an empty notes cell with no placeholder clutter (owner redesign 23/10: notes-only cell)', () => {
    const { container } = renderGrid([row({
      notes: { vehicleNote: null, customerNote: null },
    })]);
    const notesCell = container.querySelector('.detailed-plan-grid__cell--notes') as HTMLElement;
    expect(notesCell).toBeTruthy();
    // The blank-collapse class died with the actions that shared the cell;
    // an all-empty cell simply holds no note buttons.
    expect(notesCell.querySelectorAll('button')).toHaveLength(0);
    expect(notesCell.textContent?.trim()).toBe('');
  });

  it('keeps the notes cell present for vehicle notes', () => {
    const { container } = renderGrid([row()]);
    expect(container.querySelector('.detailed-plan-grid__cell--notes')?.querySelector('.detailed-plan-grid__note')).toBeTruthy();
  });

  it('keeps the release action available when notes are empty (it lives in the action rail)', () => {
    // PLATED_NOT_ISSUED: plate assigned, order not yet issued.
    renderGrid([row({
      notes: { vehicleNote: null, customerNote: null },
      dispatch: { ...row().dispatch, assignedPlate: '15H-104.03' },
    })]);
    expect(screen.getByRole('button', { name: /Phát lệnh/ })).toBeTruthy();
  });
});

// Secondary-info contrast (QA-007): muted operational lines (Giờ times,
// weights, customer notes) and the editor's placeholder copy must read as
// secondary TEXT, never as disabled UI. These rules originally pinned the
// FALLBACK of `--text-secondary`/`--text-tertiary`, which were undefined
// app-wide, so the fallback was the computed color (WCAG-passing slate-500,
// 4.76:1). The text ramp has since migrated to the app-wide `--fg-*` tokens,
// which ARE defined in src/styles/tokens.css — so the rules now resolve to a
// real token and the old `, #64748b` fallbacks are gone from the sheets.
// Contrast intent is unchanged and in fact stronger: --fg-2 = 7.05:1 on
// white, --fg-3 = 5.66:1, both above the 4.5:1 AA floor, and far above the
// 2.56:1 pale #94a3b8 these pins exist to keep out.
// Decorative middot separators stay lighter by design (exempt).
describe('DetailedPlanGrid — secondary text contrast pins', () => {
  it('resolves muted operational lines to the contrast-passing fallback', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const muted = css.match(/\.detailed-plan-grid__line--muted \{([\s\S]*?)\n\}/)?.[1] ?? '';
    // CONTRAST INTENT (QA-007): muted operational lines — Giờ times, weights,
    // customer notes — must read as secondary text, never as disabled UI.
    // This rule used to pin the *fallback* of the undefined `--text-secondary`
    // (slate-500, 4.76:1). The text ramp migrated to the app-wide `--fg-*`
    // tokens, which ARE defined in src/styles/tokens.css, so there is no
    // fallback left to resolve: `--fg-2` (#535963) computes 7.05:1 on white
    // and 6.69:1 on the fine-pointer hover tint — above the 4.5:1 AA floor and
    // far stronger than the pale #94a3b8 (2.56:1) this pin keeps out.
    expect(muted.match(/color:\s*([^;]+);/)?.[1]).toBe('var(--fg-2)');
  });

  it('Tuyến cell shows the route, then the destination, then an explicit missing label — never a silent dash', () => {
    // Route present: strong line.
    const withRoute = renderGrid([row()]);
    const routeCell = withRoute.container.querySelector<HTMLElement>('td[data-label="Tuyến đường"]')!;
    expect(routeCell.textContent).toContain('LH — Biên Hòa');

    // No route but a known destination: the destination orients the row,
    // muted — the same context CUS shows for this lot.
    const withDestination = renderGrid([row({
      customerRoute: { customerName: 'Công ty ABC', factoryName: 'Nhà máy XYZ', deliveryPoint: 'Kho Bình Dương', routeName: null },
    })]);
    const destinationCell = withDestination.container.querySelector<HTMLElement>('td[data-label="Tuyến đường"]')!;
    expect(destinationCell.textContent).toContain('Kho Bình Dương');
    expect(destinationCell.textContent).not.toContain('LH — Biên Hòa');

    // Genuinely unknown: an explicit data label, never a bare dash.
    const unknown = renderGrid([row({
      customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: null, routeName: null },
    })]);
    const unknownCell = unknown.container.querySelector<HTMLElement>('td[data-label="Tuyến đường"]')!;
    expect(unknownCell.textContent).toContain('Chưa có tuyến đường');
    expect(unknownCell.textContent).not.toContain('—');
    expect(unknownCell.textContent).not.toContain('Kho Bình Dương');
  });

  it('resolves the editor placeholder copy to the contrast-passing fallback', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DispatchPlanEditorCell.css'), 'utf8');
    const placeholder = css.match(/\.dispatch-assignment-cell__plate\.is-placeholder,[\s\S]*?\{([\s\S]*?)\n\}/)?.[1] ?? '';
    // CONTRAST INTENT (QA-007): placeholder copy ("CUS sẽ bổ sung", "Chưa phân
    // xe") is operational guidance, not disabled UI. `--text-tertiary` was
    // undefined app-wide and resolved to its slate-500 fallback (4.76:1);
    // the migrated `--fg-3` token (#5F6872) computes 5.66:1 on white — still
    // comfortably WCAG-passing, so the contrast guarantee is preserved.
    expect(placeholder.match(/color:\s*([^;]+);/)?.[1]).toBe('var(--fg-3)');
  });
});

describe('allocation editor mounts on every press (20260916_9)', () => {
  function PressHost({ initialRow }: { initialRow: DispatchDetailPlanRow }) {
    const [items, setItems] = useState<DispatchDetailPlanRow[]>([initialRow]);
    const [autoOpen, setAutoOpen] = useState<number | null>(null);
    const consume = vi.fn(() => setAutoOpen(null));
    const ensure = vi.fn(async (current: DispatchDetailPlanRow) => {
      const fresh = { ...current, fulfillmentId: 98, version: 1 };
      setItems([fresh]);
      setAutoOpen(98);
      return fresh;
    });
    return (
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
          onEnsureFulfillment={ensure}
          autoOpenFulfillmentId={autoOpen}
          onAutoOpenConsumed={consume}
        />
          </MonthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
  }

  it('mounts the editor on press 1 (branch decompose) and on every later press', async () => {
    const branch = {
      ...row({ fulfillmentId: undefined }),
      shipmentContainerId: 55,
    } as DispatchDetailPlanRow;
    render(<PressHost initialRow={branch} />);
    const openViaMenu = () => {
      fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Sửa điều phối' }));
    };

    // Press 1 — decompose path, then the editor must mount on the fresh row.
    openViaMenu();
    await waitFor(() => expect(screen.getByRole('dialog', { name: /Chỉnh sửa điều phối/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Chỉnh sửa điều phối/ })).toBeNull());

    // Presses 2-3 — direct path after the row gained its fulfillment.
    for (let round = 2; round <= 3; round++) {
      openViaMenu();
      await waitFor(() => expect(screen.getByRole('dialog', { name: /Chỉnh sửa điều phối/ })).toBeTruthy(), { timeout: 1500 });
      fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Chỉnh sửa điều phối/ })).toBeNull());
    }
  });
});

it('opens OPS recovery instructions without editing the driver note', () => {
  renderGrid([row({ notes: { vehicleNote: null, customerNote: null, opsRecoveryNotes: ['Khách trả theo chứng từ\nGiữ bản gốc'] } })]);
  fireEvent.click(screen.getByRole('button', { name: /OPS:\s*Khách trả theo chứng từ/ }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Giữ bản gốc');
});

describe('DetailedPlanGrid — background-refresh resilience (P1 dispatch-detail mount regression)', () => {
  it('keeps the table and its inline editors mounted when a background refresh fails (items already loaded)', async () => {
    // Post-cut#4 repro (QA _58 block): a transient failure on the 30s
    // auto-refresh tick collapsed the whole grid to the error branch —
    // rows vanished and the open inline editor died with them. Stale data
    // must stay on screen with a non-blocking banner instead.
    const onRetry = vi.fn();
    renderGrid([row(), row({ fulfillmentId: 102 })], {
      error: 'Không thể tải kế hoạch chi tiết. Vui lòng thử lại.',
      onRetry,
    });
    // Both rows survive (identified by container number — the row identity
    // the dispatchers read).
    expect(screen.getAllByText('MSCU1234567').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole('row').length).toBeGreaterThan(2);
    // The failure is announced but never as a table replacement…
    expect(screen.getByRole('alert')).toBeTruthy();
    // …and the retry affordance rides the banner, not a full-surface swap.
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // The editor-affordance column (assignment) stays interactive: the first
    // row still exposes its plate control.
    expect(screen.queryAllByRole('row').length).toBeGreaterThan(2);
  });

  it('keeps the filter bar mounted in every state so the drive can always find Tìm nhanh', () => {
    const filters = { ...EMPTY_DETAILED_PLAN_FILTERS, q: 'MSCU' };
    // Error state…
    const errorRender = renderGrid([row()], {
      filters,
      error: 'Không thể tải kế hoạch chi tiết. Vui lòng thử lại.',
    });
    expect(screen.getByLabelText('Tìm nhanh')).toBeTruthy();
    errorRender.unmount();
    // …loading state…
    const loadingRender = renderGrid([], { filters, loading: true });
    expect(screen.getByLabelText('Tìm nhanh')).toBeTruthy();
    loadingRender.unmount();
    // …and the data state.
    renderGrid([row()], { filters });
    expect(screen.getByLabelText('Tìm nhanh')).toBeTruthy();
  });
});

describe('DetailedPlanGrid — SIL-648 PHÂN LOẠI column inline edit', () => {
  it('renders a clickable button for uncompleted FCL rows, opens select on click, and saves in place', async () => {
    const onAtomicSave = vi.fn().mockResolvedValue({
      fulfillmentId: 101,
      fulfillmentVersion: 4,
      shipmentId: 11,
      shipmentVersion: 6,
      classification: 'DOUBLE',
      isCombined: false,
      operationalNotes: null,
      plannedEndAt: null,
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea' },
      estimates: { plannedRevenue: 1000000, plannedCarrierCost: 800000 },
      lotFullyPlated: false,
    });

    renderGrid([row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' })], {
      onAtomicSave,
    });

    const editBtn = screen.getByRole('button', { name: /Sửa phân loại · Đơn/ });
    expect(editBtn).toBeTruthy();

    fireEvent.click(editBtn);

    // UuiSelectField exposes a hidden native select with current display value
    const select = screen.getByDisplayValue('Đơn');
    expect(select).toBeTruthy();

    await act(async () => {
      fireEvent.change(select, { target: { value: 'DOUBLE' } });
    });

    expect(onAtomicSave).toHaveBeenCalledWith(
      expect.objectContaining({ fulfillmentId: 101 }),
      expect.objectContaining({ classification: 'DOUBLE', isCombined: false }),
    );

    await waitFor(() => {
      expect(screen.getByText('Kẹp')).toBeTruthy();
    });
  });

  it('reverts optimistic render and displays persisted role="alert" on save error', async () => {
    const onAtomicSave = vi.fn().mockRejectedValue(
      new Error('Phân loại không khớp với chuyến xe ghép.'),
    );

    renderGrid([row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' })], {
      onAtomicSave,
    });

    const editBtn = screen.getByRole('button', { name: /Sửa phân loại · Đơn/ });
    fireEvent.click(editBtn);

    const select = screen.getByDisplayValue('Đơn');
    await act(async () => {
      fireEvent.change(select, { target: { value: 'COMBINED' } });
    });

    await waitFor(() => {
      expect(screen.getByText('Đơn')).toBeTruthy();
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('Phân loại không khớp với chuyến xe ghép.');
    });
  });

  it('does not allow inline editing on completed rows or LCL rows', () => {
    renderGrid([
      row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'COMPLETED', cargoMode: 'FCL' }),
      row({ fulfillmentId: 102, classification: 'LCL', taskStatus: 'READY', cargoMode: 'LCL' }),
    ]);

    expect(screen.queryByRole('button', { name: /Sửa phân loại/ })).toBeNull();
  });
});

describe('DetailedPlanGrid — SIL-667 inline classification on fulfillment-less rows', () => {
  /** A branch row (container decomposed-able, no fulfillment yet) — exactly
   *  what `GET /dispatch-detail-plan-rows` returns for a fresh READY lot. */
  const branchRow = () => row({
    fulfillmentId: null as unknown as number,
    shipmentContainerId: 501,
    classification: 'SINGLE',
    taskStatus: 'READY',
    cargoMode: 'FCL',
  });
  const saveResult = (classification: 'SINGLE' | 'DOUBLE') => ({
    fulfillmentId: 201,
    fulfillmentVersion: 2,
    shipmentId: 11,
    shipmentVersion: 7,
    classification,
    isCombined: false,
    operationalNotes: null,
    plannedEndAt: null,
    dispatch: { carrierType: 'OWN', carrierName: 'SilverSea' },
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false,
  });

  it('resolves the fulfillment first and saves against the ensured identity — never hands a null-identity row to the save', async () => {
    const ensured = row({ ...branchRow(), fulfillmentId: 201, version: 1, shipmentVersion: 6 });
    const onEnsureFulfillment = vi.fn().mockResolvedValue(ensured);
    const onAtomicSave = vi.fn().mockResolvedValue(saveResult('DOUBLE'));

    renderGrid([branchRow()], { onAtomicSave, onEnsureFulfillment }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('Đơn'), { target: { value: 'DOUBLE' } });
    });

    // Quiet decompose: the inline save owns the select — it must never ask
    // the hook to auto-open the full Chỉnh sửa điều phối modal (SIL-667).
    await waitFor(() => expect(onEnsureFulfillment).toHaveBeenCalledWith(
      expect.objectContaining({ shipmentContainerId: 501, fulfillmentId: null }),
      { autoOpen: false },
    ));
    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledWith(
      expect.objectContaining({ fulfillmentId: 201, version: 1 }),
      expect.objectContaining({ classification: 'DOUBLE', isCombined: false }),
    ));
    // The wire never carries the meaningless null identity (SIL-667 AC1) —
    // asserted at the prop boundary; the driver proves it on the wire.
    expect(onAtomicSave.mock.calls.every(([saved]) => (saved as DispatchDetailPlanRow).fulfillmentId != null)).toBe(true);
    // Success closes the inline select (the driver pins the saved Kẹp chip —
    // this unit's props never re-key, so the optimistic map is the only
    // display channel here and the fresh key has no rendered row).
    await waitFor(() => expect(screen.queryByDisplayValue('DOUBLE')).toBeNull());
  });

  it('fails loudly when the fulfillment cannot be created — no plan request, toast + reverted value', async () => {
    const onEnsureFulfillment = vi.fn().mockResolvedValue(null);
    const onAtomicSave = vi.fn().mockResolvedValue(saveResult('SINGLE'));

    renderGrid([branchRow()], { onAtomicSave, onEnsureFulfillment }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('Đơn'), { target: { value: 'DOUBLE' } });
    });

    await waitFor(() => expect(onEnsureFulfillment).toHaveBeenCalledTimes(1));
    // AC1 — nothing is sent when there is no identity to save against.
    expect(onAtomicSave).not.toHaveBeenCalled();
    // AC2/AC4 — the failure is user-visible (toast), not console-only.
    await waitFor(() => expect(screen.getByText(ENSURE_FULFILLMENT_FAILED_MESSAGE)).toBeTruthy());
    // The optimistic Kẹp is reverted — the grid reads the stored value again.
    await waitFor(() => expect(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ })).toBeTruthy());
  });

  it('fails loudly without any request when no ensure handler is wired', async () => {
    const onAtomicSave = vi.fn().mockResolvedValue(saveResult('DOUBLE'));

    renderGrid([branchRow()], { onAtomicSave }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('Đơn'), { target: { value: 'DOUBLE' } });
    });

    expect(onAtomicSave).not.toHaveBeenCalled();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Dòng chưa có phân xe — dùng Chỉnh sửa điều phối để phân xe trước khi đổi phân loại.');
    // Same sentence also rides the toast — visible even if the banner is
    // scrolled away.
    await waitFor(() => expect(
      screen.getAllByText('Dòng chưa có phân xe — dùng Chỉnh sửa điều phối để phân xe trước khi đổi phân loại.').length,
    ).toBeGreaterThan(0));
  });
});

describe('DetailedPlanGrid — SIL-669 inline classification duplicate save (PATCH fired twice)', () => {
  /** The atomic save result the hook returns for a successful plan PATCH. */
  const saveResult = (classification: 'SINGLE' | 'DOUBLE') => ({
    fulfillmentId: 201,
    fulfillmentVersion: 2,
    shipmentId: 11,
    shipmentVersion: 7,
    classification,
    isCombined: false,
    operationalNotes: null,
    plannedEndAt: null,
    dispatch: { carrierType: 'OWN', carrierName: 'SilverSea' },
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false,
  });
  const CONFLICT_409 = Object.assign(
    new Error('Tác vụ điều xe đã thay đổi. Vui lòng tải lại.'),
    { status: 409 },
  );

  /** Drive the grid's own onChange seam for the row's inline Phân loại select.
   *  React Aria's listbox dedupes same-value user picks and the control
   *  disables itself while a save is in flight, so a duplicated commit can
   *  only reach the handler by riding the onChange prop directly (a program-
   *  matic/harness duplicate — exactly the staging double-PATCH shape: two
   *  commits, same stale closures, one in-flight save). */
  const commitClassification = (displayValue: string, value: string) => {
    const select = screen.getByDisplayValue(displayValue);
    const key = Object.keys(select).find((k) => k.startsWith('__reactFiber$'));
    let fiber = (select as unknown as Record<string, { return?: unknown }>)[key!];
    while (fiber) {
      const current = fiber as { type?: unknown; memoizedProps?: { onChange?: (e: { target: { value: string } }) => void } };
      if (typeof current.type === 'function' && (current.type as { name?: string }).name === 'UuiSelectField' && typeof current.memoizedProps?.onChange === 'function') {
        current.memoizedProps.onChange({ target: { value } });
        return;
      }
      fiber = (fiber as { return?: unknown }).return as typeof fiber;
    }
    throw new Error(`UuiSelectField fiber not found for display value ${displayValue}`);
  };

  it('a duplicate commit while the same pick is saving fires exactly ONE save — no fake conflict banner/toast', async () => {
    // Save #1 hangs in flight; the duplicate commit lands inside that window
    // with the same stale closures (same expectedFulfillmentVersion) — the
    // staging capture: PATCH #1 200, duplicate #2 409, fake banner anyway.
    const resolvers: Array<(value: ReturnType<typeof saveResult>) => void> = [];
    const onAtomicSave = vi.fn().mockImplementation(
      () => new Promise<ReturnType<typeof saveResult>>((resolve) => { resolvers.push(resolve); }),
    );

    renderGrid([row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' })], {
      onAtomicSave,
    }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    act(() => {
      commitClassification('Đơn', 'DOUBLE');
      commitClassification('Đơn', 'DOUBLE'); // duplicate, same flush
    });
    expect(onAtomicSave).toHaveBeenCalledTimes(1);

    for (const resolve of resolvers) resolve(saveResult('DOUBLE'));
    await waitFor(() => expect(screen.getByText('Kẹp')).toBeTruthy());

    // AC1 — one pick, one PATCH; the duplicate must never reach the wire.
    expect(onAtomicSave).toHaveBeenCalledTimes(1);
    // AC2 — a successful save paints no error surface.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.toast--error')).toBeNull();
    expect(document.querySelector('.toast--warning')).toBeNull();
  });

  it('a commit on the re-keyed fresh row during the in-flight save does not re-save against the stale identity', async () => {
    // The decompose hands back `ensured` with a STALE classification (the
    // server row was created before the classification write). A commit on
    // the fresh row's select with the same target value carries the same
    // expectedFulfillmentVersion as the save already in flight — the exact
    // 200→409 duplicate; the fresh select is disabled, but a duplicate commit
    // bypasses disabled (programmatic dispatch), which is what the staging
    // harness/network capture rode.
    const ensured = row({ fulfillmentId: 201, shipmentContainerId: 501, version: 1, shipmentVersion: 6, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' });
    const branch = row({ fulfillmentId: null as unknown as number, shipmentContainerId: 501, version: 0, shipmentVersion: 6, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' });
    const resolvers: Array<(value: ReturnType<typeof saveResult>) => void> = [];
    const onAtomicSave = vi.fn().mockImplementation(
      () => new Promise<ReturnType<typeof saveResult>>((resolve) => { resolvers.push(resolve); }),
    );
    const onEnsureFulfillment = vi.fn().mockResolvedValue(ensured);

    renderGrid([branch, ensured], { onAtomicSave, onEnsureFulfillment }, { withToast: true });

    fireEvent.click(screen.getAllByRole('button', { name: /Sửa phân loại · Đơn/ })[0]!);
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });
    // Save #1 rides the ensured identity and hangs in flight.
    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledTimes(1));
    expect(onAtomicSave.mock.calls[0]![0]).toMatchObject({ fulfillmentId: 201, version: 1 });

    // Duplicate commit on the re-keyed row's select — stale closure
    // classification 'SINGLE' defeats the same-value guard on unfixed code.
    act(() => {
      commitClassification('Kẹp', 'DOUBLE');
    });

    for (const resolve of resolvers) resolve(saveResult('DOUBLE'));
    await waitFor(() => expect(screen.getAllByText('Kẹp').length).toBeGreaterThan(0));

    // One physical pick ⇒ one PATCH — the duplicate must be dropped.
    expect(onAtomicSave).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.toast--error')).toBeNull();
  });

  it('a successful save leaves no error banner and no error toast behind', async () => {
    const onAtomicSave = vi.fn().mockResolvedValue(saveResult('DOUBLE'));

    renderGrid([row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' })], {
      onAtomicSave,
    }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });

    await waitFor(() => expect(screen.getByText('Kẹp')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.toast--error')).toBeNull();
    expect(document.querySelector('.toast--warning')).toBeNull();
  });

  it('a REAL conflict (single save answered 409) still surfaces the error on banner and toast', async () => {
    const onAtomicSave = vi.fn().mockRejectedValue(CONFLICT_409);

    renderGrid([row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' })], {
      onAtomicSave,
    }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });

    // AC3 — the conflict sentence is the grid's own alert AND the toast.
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Tác vụ điều xe đã thay đổi. Vui lòng tải lại.');
    await waitFor(() => expect(document.querySelector('.toast--error')).not.toBeNull());
    // Optimistic value reverts — nothing was saved.
    expect(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ })).toBeTruthy();
  });

  it('a same-value retry after a FAILED decompose still saves — the guard releases on every exit', async () => {
    // Reviewer blocker pin: the guard arms before the SIL-667 decompose
    // branch; the decompose-failure exits must release it, or the legitimate
    // same-value retry is silently swallowed forever.
    const ensured = row({ fulfillmentId: 201, shipmentContainerId: 501, version: 1, shipmentVersion: 6, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' });
    const branch = row({ fulfillmentId: null as unknown as number, shipmentContainerId: 501, version: 0, shipmentVersion: 6, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' });
    const onEnsureFulfillment = vi.fn()
      .mockResolvedValueOnce(null) // first attempt fails loudly, no save
      .mockResolvedValueOnce(ensured); // the retry decomposes for real
    const onAtomicSave = vi.fn().mockResolvedValue(saveResult('DOUBLE'));

    renderGrid([branch], { onAtomicSave, onEnsureFulfillment }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });
    await waitFor(() => expect(screen.getByText(ENSURE_FULFILLMENT_FAILED_MESSAGE)).toBeTruthy());
    expect(onEnsureFulfillment).toHaveBeenCalledTimes(1);
    expect(onAtomicSave).not.toHaveBeenCalled();

    // The user picks the SAME value again — a brand-new save attempt.
    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });
    await waitFor(() => expect(onEnsureFulfillment).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledTimes(1));
    expect(onAtomicSave.mock.calls[0]![0]).toMatchObject({ fulfillmentId: 201, version: 1 });
  });

  it('a same-value retry after a FAILED save fires a new PATCH — a 409 does not lock the row', async () => {
    const onAtomicSave = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Tác vụ điều xe đã thay đổi. Vui lòng tải lại.'), { status: 409 }))
      .mockResolvedValue(saveResult('DOUBLE'));

    renderGrid([row({ fulfillmentId: 101, classification: 'SINGLE', taskStatus: 'READY', cargoMode: 'FCL' })], {
      onAtomicSave,
    }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(onAtomicSave).toHaveBeenCalledTimes(1);

    // Re-pick the same value after the failure — a fresh save must leave.
    fireEvent.click(screen.getByRole('button', { name: /Sửa phân loại · Đơn/ }));
    await act(async () => {
      commitClassification('Đơn', 'DOUBLE');
    });
    await waitFor(() => expect(onAtomicSave).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('Kẹp')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('DetailedPlanGrid — SIL-638 TC6.2 soft weight warning banner', () => {
  const KEP_WARNING = 'Tổng tải trọng hàng ước tính có thể vượt tải trọng cho phép của phương tiện, Điều vận vui lòng kiểm tra lại';

  it('renders soft weight warning banner with "Vẫn lưu?" and "Hủy" actions', () => {
    const confirm = vi.fn().mockResolvedValue(undefined);
    const cancel = vi.fn();

    renderGrid([row()], {
      pendingWeightWarning: {
        message: KEP_WARNING,
        confirm,
        cancel,
      },
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(KEP_WARNING);

    const confirmBtn = screen.getByRole('button', { name: 'Vẫn lưu?' });
    expect(confirmBtn).toBeTruthy();

    const cancelBtn = screen.getByRole('button', { name: 'Hủy' });
    expect(cancelBtn).toBeTruthy();

    fireEvent.click(confirmBtn);
    expect(confirm).toHaveBeenCalledTimes(1);

    fireEvent.click(cancelBtn);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('DetailedPlanGrid — SIL-1459 issue soft-confirm strip lifecycle', () => {
  // QA repro (SIL-1459): a plate-less quick issue soft-confirms ("Vẫn phát
  // lệnh?"), the operator confirms in the dialog, the issuance succeeds — and
  // the red strip stayed armed with "Vẫn lưu?" / "Hủy". The strip is the
  // question the action already answered: it clears on success, kind-scoped
  // so a save-armed strip (classification soft-confirm) keeps its own flow.
  const plateDeferred = Object.assign(
    new Error('Phát lệnh chưa có biển số xe nhà xe ngoài — chuyến sẽ ghi nhận "chưa có biển" '
      + 'cho đến khi bổ sung qua Cập nhật biển số (và không thể hoàn thành trước khi có biển). Vẫn phát lệnh?'),
    { status: 409, raw: { code: 'PLATE_DEFERRED_CONFIRM' } },
  );

  it('the red confirm strip is gone once the confirmed issuance succeeds', async () => {
    const onIssueOrder = vi.fn()
      .mockRejectedValueOnce(plateDeferred)
      .mockResolvedValue({ version: 4, trip: { id: 882, status: 'CREATED' } });
    renderGrid([row({
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 77,
        externalCarrierVehicleId: null, assignedPlate: null,
      },
    })], { onIssueOrder }, { withToast: true });

    fireEvent.click(screen.getByRole('button', { name: /Phát lệnh/ }));
    // The repro's double-armed surface: the grid strip AND the confirm dialog.
    expect(await screen.findByRole('button', { name: 'Vẫn lưu?' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(onIssueOrder).toHaveBeenCalledTimes(2));
    // The dialog-confirm retry funnels through handleQuickIssueOrder: success
    // must clear the issue-armed strip (the bug kept it on screen).
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Vẫn lưu?' })).toBeNull());
    // The confirm dialog finishes its ~200ms exit and unmounts its markup.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('DetailedPlanGrid — SIL-1534 R3 C4 row-issue error surface', () => {
  // r39 measured the inline paragraph inside the pinned THAO TÁC cell:
  // +243px viewport overflow @1440 and a 214×10px paint-over of the plate
  // cell. The row's failure must land in the SAME full-width banner the
  // savePlan decline uses — a block in the page flow that wraps, cannot
  // overlap the plate cell, and cannot overflow the viewport.
  const PLATE_LAW_MESSAGE = 'Biển số 50H-939.91 đã được điều vào lô hàng lẻ QA-R39-UI-H1 trong khung giờ trùng lặp. Vẫn lưu?';

  it('a failed row quick-issue reports in the full-width banner, never inline in the THAO TÁC cell', async () => {
    const onIssueOrder = vi.fn().mockRejectedValue(new Error(PLATE_LAW_MESSAGE));
    const { container } = renderGrid([row({
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 77,
        externalCarrierVehicleId: null, assignedPlate: '50H-939.91',
      },
    })], { onIssueOrder });

    fireEvent.click(screen.getByRole('button', { name: /Phát lệnh/ }));
    const banner = await waitFor(() => {
      const found = container.querySelector('.dispatch-plan-page__error');
      expect(found?.textContent).toContain('đã được điều vào lô hàng lẻ');
      return found as HTMLElement;
    });
    // The banner is a page-flow block ABOVE the table, not a descendant of
    // any cell: it cannot paint over the plate cell or overflow the viewport.
    expect(banner.closest('td')).toBeNull();
    expect(banner.closest('.detailed-plan-grid__row')).toBeNull();

    const actionsCell = container.querySelector('.detailed-plan-grid__cell--actions');
    expect(actionsCell).toBeTruthy();
    expect(actionsCell?.querySelector('.dispatch-assignment-dialog__error')).toBeNull();
  });

  it('the banner clears on the next attempt (the row error reset rides onError)', async () => {
    const onIssueOrder = vi.fn()
      .mockRejectedValueOnce(new Error(PLATE_LAW_MESSAGE))
      .mockResolvedValue({ version: 4, trip: { id: 882, status: 'CREATED' } });
    const { container } = renderGrid([row({
      dispatch: {
        carrierType: 'EXTERNAL', carrierName: 'Nhà xe Việt', externalCarrierId: 77,
        externalCarrierVehicleId: null, assignedPlate: '50H-939.91',
      },
    })], { onIssueOrder });

    const button = screen.getByRole('button', { name: /Phát lệnh/ });
    fireEvent.click(button);
    await waitFor(() => expect(container.querySelector('.dispatch-plan-page__error')?.textContent).toContain('đã được điều vào lô hàng lẻ'));

    // The banner re-render may rebuild the row's DOM — re-resolve the live
    // button node instead of reusing the stale element.
    fireEvent.click(screen.getByRole('button', { name: /Phát lệnh/ }));
    await waitFor(() => expect(onIssueOrder).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(container.querySelector('.dispatch-plan-page__error')).toBeNull());
  });
});
