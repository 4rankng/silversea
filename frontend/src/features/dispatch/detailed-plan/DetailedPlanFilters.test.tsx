import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { DetailedPlanFilters } from './DetailedPlanFilters';
import { EMPTY_DETAILED_PLAN_FILTERS } from './useDispatchDetailPlan';
import { businessDateISO, formatISODate } from '../../../lib/format';
import { MonthProvider, useMonth } from '../../../hooks/useMonth';

const TEST_ZONES = [{ code: 'LACH_HUYEN', label: 'Lạch Huyện' }, { code: 'HAI_PHONG', label: 'Cảng Hải Phòng' }];

function MonthProbe() {
  const { month, year } = useMonth();
  return <span data-testid="month-probe">{`${month}/${year}`}</span>;
}

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-probe">{location.pathname}</span>;
}

/** Router + query + month context: useNavigate, useTripOptions and useMonth
 *  all need their providers (Gán xe sets the master-plan month scope). */
function wrapFilters(ui: React.ReactElement, initialEntry = '/dispatch-detail') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <QueryClientProvider client={client}>
        <MonthProvider>
          <Routes>
            <Route path="/dispatch-detail" element={<>{ui}<MonthProbe /><LocationProbe /></>} />
            <Route path="/dispatch" element={<><span>dispatch-landed</span><MonthProbe /><LocationProbe /></>} />
          </Routes>
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function renderFilters(ui: React.ReactElement) {
  return render(wrapFilters(ui));
}

/** Common props so each test lists only what it varies. DispatchDetailPlanPage
 *  always passes the quick-assign toggle (HOT-04 deleted the navigation
 *  fallback), so the harness carries it too. */
function baseProps(onChange = vi.fn()) {
  return {
    filters: { ...EMPTY_DETAILED_PLAN_FILTERS },
    onChange,
    onToggleQuickAssignMode: vi.fn(),
    loadDeliveryPointFacets: vi.fn().mockResolvedValue([]),
    loadPickupPortFacets: vi.fn().mockResolvedValue([]),
    loadDropoffPortFacets: vi.fn().mockResolvedValue([]),
    zones: TEST_ZONES,
  };
}

function openFilterDialog() {
  fireEvent.click(screen.getByRole('button', { name: /^Bộ lọc/ }));
  return screen.getByRole('dialog', { name: 'Bộ lọc kế hoạch' });
}

function getPopover(label: string) {
  return screen.getByRole('listbox', { name: new RegExp(`Danh sách ${label}`, 'i') });
}

function getPicker(label: string) {
  const listbox = getPopover(label);
  return listbox.parentElement as HTMLElement;
}

async function pickCheckbox(label: string, facetName: string) {
  const popover = getPopover(label);
  const option = within(popover).getByRole('option', { name: facetName });
  fireEvent.click(option);
  return option;
}

describe('DetailedPlanFilters — the shared strip (card 20260927_152)', () => {
  it('rides the shared bar: search, the from/to fields and the day scope on the line, criteria behind Bộ lọc', () => {
    const onChange = vi.fn();
    const { container } = renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);

    expect(container.querySelector('[data-component="detailed-plan-header"]')).toBeTruthy();
    // Card 20260926_55: the h1 matches the app chrome — 'Kế hoạch Chi tiết Xe'
    // (supersedes the _50-era 'Chi tiết lô hàng' pin; topbar context hidden).
    expect(screen.getByRole('heading', { name: 'Kế hoạch Chi tiết Xe' })).toBeTruthy();

    // Card 20260927_152: the filter plane IS the shared bar — one wrapping line
    // inside one card. The page-local two-tier header and its ribbon are gone.
    const bar = container.querySelector('.filter-bar.filter-bar--card.list-filter-bar') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(container.querySelector('[data-component="detailed-plan-ribbon"]')).toBeNull();
    expect(screen.getByPlaceholderText('Bill, Cont, Tờ khai...')).toBeTruthy();
    // No shortcut badge: the 2026-09-27 CHIEF ruling removed every rendered
    // ⌘K/kbd affordance (the ⌘K/Ctrl+K handler below stays live and invisible).
    expect(screen.queryByText('⌘K')).toBeNull();
    // The date scope is the shared button group (operator ruling 2026-09-27) and
    // rides the bar's `presets` slot — the slot the bar gives the quick ranges
    // beside the dates they set.
    const presetGroup = screen.getByRole('tablist', { name: 'Phạm vi ngày vận chuyển' });
    expect(presetGroup.className).toContain('ds-tabs--boxed');
    expect(within(presetGroup).getByRole('tab', { name: 'Tất cả' }).getAttribute('aria-selected')).toBe('true');
    expect(bar.querySelector('.filter-bar__presets')?.contains(presetGroup)).toBe(true);
    // CHIEF 2026-09-27: two independent date fields, no range picker.
    // SIL-685 (FB-056 one-line toolbar): the from/to group folds with the
    // criteria — it lives in the `Bộ lọc` dialog at every width, never as a
    // bar item of its own and never behind a page-local trigger.
    expect(screen.queryByRole('group', { name: 'Khoảng ngày vận chuyển' })).toBeNull();
    openFilterDialog();
    expect(screen.getByRole('group', { name: 'Khoảng ngày vận chuyển' })).toBeTruthy();
    expect(screen.getByLabelText('Từ ngày')).toBeTruthy();
    expect(screen.getByLabelText('Đến ngày')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Khoảng ngày vận chuyển' })).toBeNull();
    // Back to the closed state the rest of the test asserts against.
    fireEvent.click(screen.getByRole('button', { name: 'Bộ lọc' }));
    // The page's own actions ride the bar's action cluster: Gán xe and Xóa lọc.
    const actions = bar.querySelector('.filter-bar__actions') as HTMLElement;
    expect(within(actions).getByRole('button', { name: 'Gán xe' })).toBeTruthy();
    expect(within(actions).getByRole('button', { name: 'Xóa lọc' })).toBeTruthy();
    // Every criterion the lists do NOT share lives behind ONE trigger ON the bar
    // (card 20260927_152) — the four quick facets included (operator,
    // 2026-09-27: "why don't we group them in bộ lọc"), so no band stacks four
    // dropdown rows.
    expect(within(actions).queryByRole('button', { name: /^Bộ lọc/ })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Bộ lọc' })).toBeTruthy();
    expect(container.querySelector('.detailed-plan-ribbon__quick')).toBeNull();
    expect(screen.queryByText('Ngày vận chuyển')).toBeNull();
    expect(screen.queryByText('Thời gian')).toBeNull();

    // Label-in-control: the integrated trigger text IS the accessible name —
    // now inside the shared dialog, in one group.
    const dialog = openFilterDialog();
    const quick = within(dialog).getByRole('heading', { name: 'Bộ lọc nhanh' }).parentElement as HTMLElement;
    expect(quick.className).toContain('detailed-plan-filter-panel__group');
    expect(within(quick).getByRole('button', { name: 'Khách: Tất cả' })).toBeTruthy();
    expect(within(quick).getByRole('button', { name: 'Điều xe: Tất cả' })).toBeTruthy();
    // Card 20261002_282 (R17): Xuất / Nhập rides the bar while it has room —
    // a direct bar item ahead of the trigger, never repeated in the dialog.
    expect(within(dialog).queryByRole('button', { name: /^Xuất \/ Nhập/ })).toBeNull();
    const direction = within(bar).getByRole('button', { name: 'Xuất / Nhập: Tất cả' });
    expect(direction.closest('.inline-label-select')?.parentElement).toBe(bar);
    expect(within(quick).getByRole('button', { name: 'Dữ liệu: Tất cả' })).toBeTruthy();
  });

  it('[Gán xe] outside Gộp hàng is disabled at zero picks under its reason — no mode switch, no navigation (SIL-1139 ruling 28/11)', () => {
    const onToggleQuickAssignMode = vi.fn();
    const { container } = renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, date: '2026-09-15' }}
        onToggleQuickAssignMode={onToggleQuickAssignMode}
      />,
    );
    const button = screen.getByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(container.querySelector('#detailed-plan-assign-master-disabled-reason')?.textContent).toBe('Chỉ dùng trong chế độ Gộp hàng — chọn ít nhất 2 lô hàng lẻ để gán xe nhóm.');
    fireEvent.click(button);
    // Pressing is a no-op: it never arms the quick-assign selection mode (the
    // behavior QA bounced on builds 2d15ef50/61999831) and never leaves
    // /dispatch-detail (the filter-wipe defect stays dead).
    expect(onToggleQuickAssignMode).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Thoát gán xe' })).toBeNull();
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
    expect(screen.queryByText('dispatch-landed')).toBeNull();
  });

  it('Gán xe inside the quick-assign mode stays enabled as Thoát gán xe', () => {
    const onToggleQuickAssignMode = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, date: '2026-09-15' }}
        quickAssignMode
        onToggleQuickAssignMode={onToggleQuickAssignMode}
      />,
    );
    const button = screen.getByRole('button', { name: 'Thoát gán xe' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(button);
    expect(onToggleQuickAssignMode).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
  });

  it('with Gộp hàng active, Gán xe opens the group assign in place on the selection — never navigates (SIL-1115)', async () => {
    const onAssignSelectedLcl = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={3}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Gán xe' }));
    // The selection rides in place: the page opens the same "Gán xe nhóm"
    // dialog the floating bar owns, and the picks are never wiped by a
    // navigation to the master plan.
    expect(onAssignSelectedLcl).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
  });

  it('with fewer than 2 lots picked, Gán xe stays gated on the reason instead of navigating away (SIL-1115)', async () => {
    const onAssignSelectedLcl = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={1}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const button = screen.getByRole('button', { name: 'Gán xe' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(onAssignSelectedLcl).not.toHaveBeenCalled();
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
  });

  it('⌘K focuses the quick search', () => {
    renderFilters(<DetailedPlanFilters {...baseProps()} />);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText('Tìm nhanh'));
  });

  it('clicking a preset updates the date fields instantly WITHOUT opening a picker', () => {
    const onChange = vi.fn();
    const view = renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Hôm nay' }));
    expect(onChange).toHaveBeenCalledWith({ date: businessDateISO(), dateFrom: '', dateTo: '' });

    const today = businessDateISO();
    view.rerender(
      wrapFilters(
        <DetailedPlanFilters
          {...baseProps()}
          filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, date: today }}
        />,
      ),
    );
    // Both fields carry the scope date (segmented: DD / MM / YYYY); no popover,
    // no merged range trigger. SIL-685: the fields live in the `Bộ lọc`
    // dialog now, so the dialog is opened to read them — a preset click still
    // never opens a date PICKER of its own.
    const [expectedDay, expectedMonth, expectedYear] = formatISODate(today).split('/');
    openFilterDialog();
    const fromDay = screen.getByLabelText('Từ ngày') as HTMLInputElement;
    expect(fromDay.value).toBe(expectedDay);
    expect((screen.getByLabelText('Tháng — Từ ngày') as HTMLInputElement).value).toBe(expectedMonth);
    expect((screen.getByLabelText('Năm — Từ ngày') as HTMLInputElement).value).toBe(expectedYear);
    const toDay = screen.getByLabelText('Đến ngày') as HTMLInputElement;
    expect(toDay.value).toBe(expectedDay);
    expect((screen.getByLabelText('Tháng — Đến ngày') as HTMLInputElement).value).toBe(expectedMonth);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('writes an explicit range through the two independent date fields (controlled flow)', () => {
    const onChange = vi.fn();
    const view = renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);
    // SIL-685: the fields live in the `Bộ lọc` dialog at every width.
    openFilterDialog();

    // Each field commits a complete DD/MM/YYYY draft as ISO, on its own.
    fireEvent.change(screen.getByLabelText('Từ ngày'), { target: { value: '15/09/2026' } });
    expect(onChange).toHaveBeenLastCalledWith({ date: '', dateFrom: '2026-09-15', dateTo: '' });
    view.rerender(
      wrapFilters(
        <DetailedPlanFilters
          {...baseProps(onChange)}
          filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, dateFrom: '2026-09-15' }}
        />,
      ),
    );
    fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '22/09/2026' } });
    expect(onChange).toHaveBeenLastCalledWith({ date: '', dateFrom: '2026-09-15', dateTo: '2026-09-22' });
    // No date PICKER is involved anywhere in the flow — the typed values go
    // through the two fields inside the criteria dialog.
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('bounds each field by the other so an out-of-order range can never be written', () => {
    const onChange = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps(onChange)}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, dateFrom: '2026-09-15', dateTo: '2026-09-22' }}
      />,
    );
    // SIL-685: the fields live in the `Bộ lọc` dialog at every width.
    openFilterDialog();
    // Each field carries the other's boundary, so neither the calendar nor a
    // typed date can invert the range.
    expect((screen.getByLabelText('Từ ngày') as HTMLInputElement).max).toBe('2026-09-22');
    expect((screen.getByLabelText('Đến ngày') as HTMLInputElement).min).toBe('2026-09-15');

    fireEvent.change(screen.getByLabelText('Từ ngày'), { target: { value: '25/09/2026' } });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '01/09/2026' } });
    expect(onChange).not.toHaveBeenCalled();

    // A date inside the boundary is written through.
    fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '20/09/2026' } });
    expect(onChange).toHaveBeenLastCalledWith({ date: '', dateFrom: '2026-09-15', dateTo: '2026-09-20' });
  });

  it('maps the drawer facet selects to their filter patches and keeps labels in the triggers', () => {
    const onChange = vi.fn();
    renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);
    // Xuất / Nhập is a bar item (card 20261002_282); the rest live in the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Xuất / Nhập: Tất cả' }));
    fireEvent.click(screen.getByRole('option', { name: 'Nhập' }));
    expect(onChange).toHaveBeenCalledWith({ direction: 'IMPORT' });

    openFilterDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Điều xe: Tất cả' }));
    // QA 28/11 UX-05 — the select speaks the SAME three-state terms as the
    // quick chips (the old 'Chưa điều xe' wording is superseded: one
    // vocabulary for the counters, the filters and the row chips).
    fireEvent.click(screen.getByRole('option', { name: 'Chưa gán xe' }));
    expect(onChange).toHaveBeenCalledWith({ assignmentStatus: 'UNASSIGNED' });

    fireEvent.click(screen.getByRole('button', { name: 'Dữ liệu: Tất cả' }));
    fireEvent.click(screen.getByRole('option', { name: 'Thiếu dữ liệu' }));
    expect(onChange).toHaveBeenCalledWith({ dataStatus: 'MISSING' });
  });

  it('keeps Xóa lọc disabled at default and resets every filter when enabled', () => {
    const onChange = vi.fn();
    const { rerender } = renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);
    const clearButton = screen.getByRole('button', { name: 'Xóa lọc' });
    expect(clearButton).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(clearButton);
    expect(onChange).not.toHaveBeenCalled();

    rerender(
      wrapFilters(
        <DetailedPlanFilters
          {...baseProps(onChange)}
          filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, dataStatus: 'MISSING' }}
        />,
      ),
    );
    const enabled = screen.getByRole('button', { name: 'Xóa lọc' });
    expect(enabled).toBeEnabled();
    fireEvent.click(enabled);
    expect(onChange).toHaveBeenCalledWith(EMPTY_DETAILED_PLAN_FILTERS);
  });
});

describe('DetailedPlanFilters — Bộ lọc dialog (hours/zone/points)', () => {
  it('keeps structured filters inside Bộ lọc and off the bar', () => {
    const onChange = vi.fn();
    renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);

    const dialog = openFilterDialog();
    expect(within(dialog).getByRole('textbox', { name: 'Giờ từ' })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: 'Giờ đến' })).toBeTruthy();
    expect(within(dialog).getByText('Điểm nâng')).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Giờ chạy và khu vực' })).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Điểm giao nhận' })).toBeTruthy();
    // Criteria owned elsewhere must NOT duplicate inside the dialog.
    expect(within(dialog).queryByText('Xuất / Nhập')).toBeNull();
    expect(within(dialog).queryByText('Phân xe')).toBeNull();

    const hourFrom = within(dialog).getByLabelText('Giờ từ');
    expect(hourFrom).toHaveAttribute('type', 'text');
    expect(hourFrom).toHaveAttribute('placeholder', 'HH:mm');
    fireEvent.change(hourFrom, { target: { value: '07:30' } });
    fireEvent.blur(hourFrom);
    expect(onChange).toHaveBeenCalledWith({ hourFrom: '07:30' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Đặt lại' }));
    expect(onChange).toHaveBeenCalledWith({
      ...EMPTY_DETAILED_PLAN_FILTERS,
      date: '',
    });
  });

  it('forwards zone selection and the trigger badge count', async () => {
    const onChange = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps(onChange)}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, zone: 'LACH_HUYEN', hourFrom: '07:30' }}
      />,
    );
    const dialog = openFilterDialog();
    expect(within(dialog).getByRole('button', { name: 'Lạch Huyện Khu vực' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bộ lọc, 2 đang áp dụng' })).toBeTruthy();
  });

  it('keeps the latest facet suggestions when an earlier search resolves later (DSP-FU-005)', async () => {
    let resolveEarlier!: (items: Array<{ id: number; name: string }>) => void;
    const loadDeliveryPointFacets = vi.fn((query?: string) => query === 'Mỹ'
      ? new Promise<Array<{ id: number; name: string }>>((resolve) => { resolveEarlier = resolve; })
      : Promise.resolve(query === 'Mỹ Đình' ? [{ id: 9, name: 'ICD Mỹ Đình' }] : []));
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        loadDeliveryPointFacets={loadDeliveryPointFacets}
      />,
    );
    openFilterDialog();
    const trigger = screen.getByRole('button', { name: /Đã chọn 0 điểm trả|Chọn điểm trả…/ });
    fireEvent.click(trigger);
    const search = within(getPicker('điểm trả')).getByLabelText(/Tìm điểm trả/);
    fireEvent.change(search, { target: { value: 'Mỹ' } });
    // Contention-budgeted waits (card 20261010_1): the facet pipeline
    // resolved in up to 2.7s under full-suite machine load 46-80, past the
    // 1s waitFor default. Assertions unchanged.
    await waitFor(() => expect(loadDeliveryPointFacets).toHaveBeenCalledWith('Mỹ'), { timeout: 4000 });
    fireEvent.change(search, { target: { value: 'Mỹ Đình' } });
    await waitFor(() => expect(within(getPopover('điểm trả')).getByRole('option', { name: 'ICD Mỹ Đình' })).toBeInTheDocument(), { timeout: 4000 });
    resolveEarlier([{ id: 8, name: 'Mỹ Tho' }]);
    expect(within(getPopover('điểm trả')).getByRole('option', { name: 'ICD Mỹ Đình' })).toBeInTheDocument();
  });

  it('keeps an open facet popover open while toggling selections and closes on outside click', async () => {
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        loadDeliveryPointFacets={vi.fn().mockResolvedValue([{ id: 42, name: 'KCN Vân Trung' }])}
      />,
    );
    openFilterDialog();
    const trigger = screen.getByRole('button', { name: /Chọn điểm trả…/ });
    fireEvent.click(trigger);
    await waitFor(() => expect(within(getPopover('điểm trả')).getByRole('option', { name: 'KCN Vân Trung' })).toBeTruthy(), { timeout: 4000 });
    await pickCheckbox('điểm trả', 'KCN Vân Trung');
    expect(getPopover('điểm trả')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('listbox', { name: /Danh sách điểm trả/i })).toBeNull());
  });

  it('closes the facet popover with Escape — one shared dismissal, no stranded focus', async () => {
    // The shared overlay stack gives the first Escape to the facet picker.
    // The next Escape dismisses the retained parent filter dialog.
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        loadDeliveryPointFacets={vi.fn().mockResolvedValue([{ id: 42, name: 'KCN Vân Trung' }])}
      />,
    );
    openFilterDialog();
    const trigger = screen.getByRole('button', { name: /Chọn điểm trả…/ });
    fireEvent.click(trigger);
    await waitFor(() => expect(within(getPopover('điểm trả')).getByRole('option', { name: 'KCN Vân Trung' })).toBeTruthy());
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox', { name: /Danh sách điểm trả/i })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Bộ lọc kế hoạch' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    fireEvent.keyDown(trigger, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Bộ lọc kế hoạch' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Bộ lọc' })).toBeTruthy();
  });

  it('lets a user clear all selections from inside the popover footer', async () => {
    const onChange = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps(onChange)}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, deliveryPointIds: [42] }}
        loadDeliveryPointFacets={vi.fn().mockResolvedValue([{ id: 42, name: 'KCN Vân Trung' }])}
      />,
    );
    openFilterDialog();
    expect(screen.getByRole('button', { name: /Đã chọn 1 điểm trả/ })).toBeTruthy();
    const trigger = screen.getByRole('button', { name: /Đã chọn 1 điểm trả/ });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn tất cả' }));
    expect(onChange).toHaveBeenCalledWith({ deliveryPointIds: [] });
  });
});

// Card 20261002_285 AC1, re-affirmed by SIL-685: the date scope has TWO
// representations — the `date` preset and the `dateFrom`/`dateTo` range —
// and both are the DATE SCOPE. The range now folds into the dialog at every
// width (the one-line toolbar), but it is still scope, not criterion:
// `Đặt lại` clears the folded criteria and leaves the whole scope in place.
describe('detailed-plan Bộ lọc reset keeps the whole date scope (card 20261002_285)', () => {
  it('leaves a custom from/to range in place and clears the folded criteria', () => {
    const onChange = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps(onChange)}
        filters={{
          ...EMPTY_DETAILED_PLAN_FILTERS,
          q: 'BL-001',
          dateFrom: '2026-08-01',
          dateTo: '2026-08-05',
          deliveryPointIds: [42],
        }}
        loadDeliveryPointFacets={vi.fn().mockResolvedValue([{ id: 42, name: 'KCN Vân Trung' }])}
      />,
    );
    openFilterDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Đặt lại' }));

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      q: 'BL-001',
      dateFrom: '2026-08-01',
      dateTo: '2026-08-05',
      deliveryPointIds: [],
    }));
  });

  it('still preserves the preset scope, unchanged from before', () => {
    const onChange = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps(onChange)}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, q: 'BL-001', date: '2026-08-01', deliveryPointIds: [42] }}
        loadDeliveryPointFacets={vi.fn().mockResolvedValue([{ id: 42, name: 'KCN Vân Trung' }])}
      />,
    );
    openFilterDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Đặt lại' }));

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      q: 'BL-001',
      date: '2026-08-01',
      deliveryPointIds: [],
    }));
  });
});

describe('DetailedPlanFilters — quick assignment chips (card 20261002_274, A07)', () => {
  it('carries the Tất cả / Chưa gán xe / Đã gán nhà xe · Chờ bổ sung biển / Đã gán xe quick chips on the bar', () => {
    const onChange = vi.fn();
    renderFilters(<DetailedPlanFilters {...baseProps(onChange)} />);

    const group = screen.getByRole('group', { name: 'Lọc nhanh gán xe' });
    expect(within(group).getByRole('tab', { name: 'Tất cả' }).getAttribute('aria-selected')).toBe('true');
    // Name prefix: each chip appends its count span (card 20261008_3).
    fireEvent.click(within(group).getByRole('tab', { name: /^Chưa gán xe/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ assignmentStatus: 'UNASSIGNED' }));
    // QA 28/11 UX-05 — the middle chip is its own state (carrier set, plate
    // pending), not a rendering of the two old halves.
    fireEvent.click(within(group).getByRole('tab', { name: /^Đã gán nhà xe · Chờ bổ sung biển/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ assignmentStatus: 'AWAITING_PLATE' }));
    fireEvent.click(within(group).getByRole('tab', { name: /^Đã gán xe/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ assignmentStatus: 'ASSIGNED' }));
  });

  it('mirrors an applied assignment filter as the active chip', () => {
    renderFilters(
      <DetailedPlanFilters {...baseProps()} filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, assignmentStatus: 'ASSIGNED' }} />,
    );

    const group = screen.getByRole('group', { name: 'Lọc nhanh gán xe' });
    expect(within(group).getByRole('tab', { name: /^Đã gán xe/ }).getAttribute('aria-selected')).toBe('true');
    expect(within(group).getByRole('tab', { name: 'Tất cả' }).getAttribute('aria-selected')).toBe('false');
  });
});

describe('DetailedPlanFilters — assignment chip counts (card 20261008_3)', () => {
  it('maps the union count source onto the three chips — each count is what clicking shows', () => {
    // QA 28/11 UX-05 — three states partition the row set; each chip's count
    // is the total clicking it returns.
    renderFilters(<DetailedPlanFilters {...baseProps()} assignmentCounts={{ UNASSIGNED: 3, AWAITING_PLATE: 2, ASSIGNED: 5 }} />);

    const group = screen.getByRole('group', { name: 'Lọc nhanh gán xe' });
    const unassigned = within(group).getByRole('tab', { name: /^Chưa gán xe/ });
    const awaiting = within(group).getByRole('tab', { name: /^Đã gán nhà xe · Chờ bổ sung biển/ });
    const assigned = within(group).getByRole('tab', { name: /^Đã gán xe/ });
    const all = within(group).getByRole('tab', { name: 'Tất cả' });

    // Chip → count mapping: the numbers come from the grid query's own
    // `assignmentStatusCounts` — full-set over the UNION of both branches
    // (fulfillment + điều phối), so each equals the total clicking that chip
    // returns from the API (pinned server-side in
    // dispatch-detail-assignment-sql.test.ts).
    expect(unassigned.querySelector('.ds-tabs__count')?.textContent).toBe('3');
    expect(awaiting.querySelector('.ds-tabs__count')?.textContent).toBe('2');
    expect(assigned.querySelector('.ds-tabs__count')?.textContent).toBe('5');
    // 'Tất cả' is not one of the three chips — no count of its own.
    expect(all.querySelector('.ds-tabs__count')).toBeNull();
    // Status-tab count convention (ShipmentsPage precedent): tone rides the
    // count — warning = chưa có nhà xe, info = nhà xe xong chờ biển,
    // accent = gán xe xong.
    expect(unassigned.querySelector('.ds-tabs__count--warning')).toBeTruthy();
    expect(awaiting.querySelector('.ds-tabs__count--info')).toBeTruthy();
    expect(assigned.querySelector('.ds-tabs__count--accent')).toBeTruthy();
  });

  it('renders 0 as "0" on an empty row set — never blank', () => {
    renderFilters(<DetailedPlanFilters {...baseProps()} assignmentCounts={{ UNASSIGNED: 0, AWAITING_PLATE: 0, ASSIGNED: 0 }} />);

    const group = screen.getByRole('group', { name: 'Lọc nhanh gán xe' });
    for (const name of [/^Chưa gán xe/, /^Đã gán nhà xe · Chờ bổ sung biển/, /^Đã gán xe/]) {
      const count = within(group).getByRole('tab', { name }).querySelector('.ds-tabs__count');
      expect(count).not.toBeNull();
      expect(count?.textContent).toBe('0');
    }
  });

  it('defaults to 0 counts when no count source has arrived yet — still never blank', () => {
    renderFilters(<DetailedPlanFilters {...baseProps()} />);

    const group = screen.getByRole('group', { name: 'Lọc nhanh gán xe' });
    expect(within(group).getByRole('tab', { name: /^Chưa gán xe/ }).querySelector('.ds-tabs__count')?.textContent).toBe('0');
    expect(within(group).getByRole('tab', { name: /^Đã gán nhà xe · Chờ bổ sung biển/ }).querySelector('.ds-tabs__count')?.textContent).toBe('0');
    expect(within(group).getByRole('tab', { name: /^Đã gán xe/ }).querySelector('.ds-tabs__count')?.textContent).toBe('0');
  });
});

describe('DetailedPlanFilters — Xuất / Nhập on the bar (card 20261002_282)', () => {
  it('leaves the bar direction out of the badge and out of the dialog reset', () => {
    const onChange = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps(onChange)}
        filters={{ ...EMPTY_DETAILED_PLAN_FILTERS, direction: 'IMPORT', zone: 'HP' }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Xuất / Nhập: Nhập' })).toBeTruthy();
    // direction is visible on the bar; only the zone is behind the trigger.
    fireEvent.click(screen.getByRole('button', { name: 'Bộ lọc, 1 đang áp dụng' }));
    const dialog = screen.getByRole('dialog', { name: 'Bộ lọc kế hoạch' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đặt lại' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...EMPTY_DETAILED_PLAN_FILTERS,
      date: '',
      direction: 'IMPORT',
    });
  });
});

describe('SIL-1139 — the toolbar [Gán xe] selection law', () => {
  /** baseProps carries the quick-assign toggle (HOT-04); strip it to prove
   *  the deleted navigation fallback stays deleted. */
  function propsWithoutQuickAssign(onChange = vi.fn()) {
    const { onToggleQuickAssignMode, ...rest } = baseProps(onChange);
    void onToggleQuickAssignMode;
    return rest;
  }

  it('without the quick-assign toggle and zero picks, [Gán xe] is disabled under its reason and never navigates', () => {
    const { container } = renderFilters(<DetailedPlanFilters {...propsWithoutQuickAssign()} />);
    const button = within(container).getByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(container.querySelector('#detailed-plan-assign-master-disabled-reason')?.textContent).toBe('Chỉ dùng trong chế độ Gộp hàng — chọn ít nhất 2 lô hàng lẻ để gán xe nhóm.');
    fireEvent.click(button);
    // No navigation fallback: the filtered board never loses its state.
    expect(screen.queryByText('dispatch-landed')).toBeNull();
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
  });

  it('without the toggle but with a lot picked, [Gán xe] arms and acts in place (the group assign)', () => {
    const onAssignSelectedLcl = vi.fn();
    const { container } = renderFilters(
      <DetailedPlanFilters
        {...propsWithoutQuickAssign()}
        lclMergeSelectedCount={1}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const button = within(container).getByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(container.querySelector('#detailed-plan-assign-master-disabled-reason')).toBeNull();
    fireEvent.click(button);
    expect(onAssignSelectedLcl).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
  });

  it('with the quick-assign toggle and a lot picked, [Gán xe] acts in place through the assign handler — still no mode switch', () => {
    const onToggleQuickAssignMode = vi.fn();
    const onAssignSelectedLcl = vi.fn();
    renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeSelectedCount={1}
        onToggleQuickAssignMode={onToggleQuickAssignMode}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const button = screen.getByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(button);
    expect(onAssignSelectedLcl).toHaveBeenCalledTimes(1);
    expect(onToggleQuickAssignMode).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Thoát gán xe' })).toBeNull();
    expect(screen.getByTestId('location-probe').textContent).toBe('/dispatch-detail');
  });

  it('Gộp hàng mode with zero or one LCL picked: [Gán xe] is aria-disabled under its reason; two picks arm it', () => {
    const onAssignSelectedLcl = vi.fn();
    const { container } = renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={0}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const button = within(container).getByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // CR-011.2 HOT-04 (QA 28/11): the zero-pick reason names BOTH paths —
    // quick-assign a cont row, or pick ≥2 LCL for the group — never the old
    // flat LCL-only line.
    expect(document.getElementById('detailed-plan-assign-selected-lcl-disabled-reason')?.textContent).toBe('Chọn dòng cont để gán xe nhanh, hoặc chọn ít nhất 2 lô hàng lẻ để gán nhóm.');
    fireEvent.click(button);
    expect(onAssignSelectedLcl).not.toHaveBeenCalled();

    // Enough picks: the tip wrapper adds nothing, the handler arms.
    const armed = renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={2}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const armedButton = within(armed.container).getByRole('button', { name: 'Gán xe' });
    expect(armedButton.getAttribute('aria-disabled')).toBeNull();
    expect(armedButton.getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(armedButton);
    expect(onAssignSelectedLcl).toHaveBeenCalledTimes(1);
  });

  // CR-011.2 HOT-04 (QA 28/11 retest) — the second arming law: ANY ticked
  // cont row (per-row quick assignment) arms [Gán xe] in Gộp hàng, even a
  // single one. The old law ignored cont rows entirely (they could not even
  // tick); the acceptance "tích chọn 2 dòng container chưa phân xe và gán
  // nhanh ... thành công" makes cont selections first-class.
  it('Gộp hàng mode with one cont row ticked (quickAssignSelectedCount): [Gán xe] arms for quick assignment', () => {
    const onAssignSelectedLcl = vi.fn();
    const { container } = renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={1}
        quickAssignSelectedCount={2}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const button = within(container).getByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(container.querySelector('#detailed-plan-assign-selected-lcl-disabled-reason')).toBeNull();
    fireEvent.click(button);
    expect(onAssignSelectedLcl).toHaveBeenCalledTimes(1);

    // A single cont pick arms too (the group ≥2 law does not gate it).
    const single = renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={1}
        quickAssignSelectedCount={1}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const singleButton = within(single.container).getByRole('button', { name: 'Gán xe' });
    expect(singleButton.getAttribute('aria-disabled')).toBeNull();
    // A lone ungrouped LCL with NO cont row stays gated by the group law.
    const loneLcl = renderFilters(
      <DetailedPlanFilters
        {...baseProps()}
        lclMergeMode
        onToggleLclMergeMode={vi.fn()}
        lclMergeSelectedCount={1}
        quickAssignSelectedCount={0}
        onAssignSelectedLcl={onAssignSelectedLcl}
      />,
    );
    const loneButton = within(loneLcl.container).getByRole('button', { name: 'Gán xe' });
    expect(loneButton.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById('detailed-plan-assign-selected-lcl-disabled-reason')?.textContent).toBe('Nhóm ghép cần ít nhất 2 lô hàng lẻ — hoặc tích dòng cont để gán xe nhanh.');
  });
});
