import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, RotateCcw, Send } from 'lucide-react';
import { DateRangeFields, FilterBar, InlineLabelSelect, SearchableSelect, Tabs, type DateRangeValue, type FilterBarResetScope } from '../../../design-system';
import type { TabItem } from '../../../design-system';
import { Button as UUIButton } from '../../../components/untitled-ui/base/buttons/button';
import { Select as UUISelect } from '../../../components/untitled-ui/base/select/select';
import { DisabledActionTip } from '../../../components/shared/DisabledActionTip';
import { businessDateISO } from '../../../lib/format';
import { useTripOptions } from '../../../hooks/useTripOptions';
import { createDefaultDetailedPlanFilters, type DetailedPlanFilterState } from './useDispatchDetailPlan';
import type { DispatchDetailPlanAssignmentCounts } from '../../../api/dispatchPlanningClient';
import { DispatchTimeFilterField } from './DispatchTimeFilterField';
import { useVehicleRouteOptions, VehicleDriverSelect, FleetFilterFields } from './DetailedPlanVehicleFilters';
import { LclMergeModeToggle } from '../../../components/shared/LclMergeModeToggle';

import type { FacetLoader } from '../facet-types';

interface DetailedPlanFiltersProps {
  filters: DetailedPlanFilterState;
  onChange: (patch: Partial<DetailedPlanFilterState>) => void;
  loadDeliveryPointFacets: FacetLoader;
  loadPickupPortFacets: FacetLoader;
  loadDropoffPortFacets: FacetLoader;
  /** Active zone taxonomy (code + label) from GET /dispatch-zones. */
  zones: Array<{ code: string; label: string }>;
  /** Card 20261008_3 + QA 28/11 UX-05 — the three assignment chips' counts
   *  from the grid query's `assignmentStatusCounts` (full-set over the union
   *  of both branches). */
  assignmentCounts?: DispatchDetailPlanAssignmentCounts;
  /** Spec 23/10 (261023110000 §2) — the [📦 Gộp hàng] mode and its toggle;
   *  absent on surfaces that don't group (no button, no checkbox column). */
  lclMergeMode?: boolean;
  /** CR-011.2 HOT-04 — ticked cont rows inside Gộp hàng (per-row quick
   *  assignment). Arms the merge [Gán xe] beside the ≥2-LCL group law. */
  quickAssignSelectedCount?: number;
  onToggleLclMergeMode?: () => void;
  /** SIL-1115 — while Gộp hàng mode is active, toolbar [Gán xe] acts on the
   *  current LCL selection (opens "Gán xe nhóm" in place) instead of navigating
   *  away to /dispatch and wiping the user's picks. */
  lclMergeSelectedCount?: number;
  onAssignSelectedLcl?: () => void;
  /** SIL-884 (5.1) — the [Phát lệnh hàng loạt] mode: ON reveals the row
   *  checkboxes ('Đã điều xe' yet to release) + the batch release button.
   *  Absent on surfaces that don't release (no button, no checkbox column). */
  bulkIssueMode?: boolean;
  onToggleBulkIssueMode?: () => void;
  /** Selected eligible rows count — labels [Phát lệnh đã chọn (N)]. */
  bulkIssueCount?: number;
  /** Runs the batch release; `bulkIssueBusy` keeps the button honest in flight. */
  onBulkIssueSelected?: () => void;
  bulkIssueBusy?: boolean;
  /** HOT-04 (CR-011.2) — in-place [+ Gán xe] quick-assign selection mode on /dispatch-detail. */
  quickAssignMode?: boolean;
  onToggleQuickAssignMode?: () => void;
}

const DIRECTION_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'ALL_DIRECTIONS', label: 'Tất cả' },
  { id: 'IMPORT', label: 'Nhập' },
  { id: 'EXPORT', label: 'Xuất' },
];

// QA 28/11 UX-05 — the assignment sweep speaks ONE three-state vocabulary
// everywhere (quick chips, this select, the counters, the row chip):
// Chưa gán xe (no carrier) / Đã gán nhà xe · Chờ bổ sung biển (carrier set, plate
// pending) / Đã gán xe (carrier + plate). The old Chưa/Đã điều xe pairing
// named the same ids with different words on the same bar.
const ASSIGNMENT_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'ALL_ASSIGNMENTS', label: 'Tất cả' },
  { id: 'UNASSIGNED', label: 'Chưa gán xe' },
  { id: 'AWAITING_PLATE', label: 'Đã gán nhà xe · Chờ bổ sung biển' },
  { id: 'ASSIGNED', label: 'Đã gán xe' },
];

/**
 * Quick assignment scope of the strip (card 20261002_274, A07): the
 * dispatcher's most-used sweep — Tất cả / Chưa gán xe / Đã gán nhà xe ·
 * Chờ bổ sung biển / Đã gán xe — rides the band's `quickFilters` slot as the shared
 * boxed group (law §263). It drives the SAME `assignmentStatus` state as the
 * Điều xe select inside `Bộ lọc` (the presets-and-fields precedent: one
 * state, a quick control on the bar and the full select in the dialog).
 */
const ASSIGNMENT_QUICK_TABS: Array<TabItem & { countKey?: 'UNASSIGNED' | 'AWAITING_PLATE' | 'ASSIGNED' }> = [
  { id: 'ALL', label: 'Tất cả' },
  // Counts (card 20261008_3 + QA 28/11 UX-05): full-set over the UNION of
  // both grid branches, each equal to the total clicking the chip returns.
  // Status-tab count convention (ShipmentsPage precedent) — tone rides the
  // count: warning = chưa có nhà xe, info = nhà xe xong đang chờ biển,
  // accent = gán xe xong. '0' renders as 0, never blank.
  { id: 'UNASSIGNED', label: 'Chưa gán xe', countKey: 'UNASSIGNED', countTone: 'warning' },
  { id: 'AWAITING_PLATE', label: 'Đã gán nhà xe · Chờ bổ sung biển', countKey: 'AWAITING_PLATE', countTone: 'info' },
  { id: 'ASSIGNED', label: 'Đã gán xe', countKey: 'ASSIGNED', countTone: 'accent' },
];

const DATA_STATUS_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'ALL_DATA_STATUS', label: 'Tất cả' },
  { id: 'COMPLETE', label: 'Đầy đủ' },
  { id: 'MISSING', label: 'Thiếu dữ liệu' },
];

/** Card 171026154000: Loại hàng — the operator's LCL scope. Labels follow the
 *  grid's own cargo vocabulary (Cont vs Hàng lẻ) with the API value spelled
 *  out so the wire param is readable in the shared bar's state. */
const CARGO_MODE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'ALL_CARGO_MODES', label: 'Tất cả' },
  { id: 'FCL', label: 'FCL' },
  { id: 'LCL', label: 'LCL' },
];
import { FacetMultiSelect } from './DetailedPlanFacetMultiSelect';

/**
 * Quick day scope of the strip: Hôm nay / Hôm sau / Tất cả.
 *
 * Operator ruling 2026-09-27: the fleet-vehicle status group is THE button
 * group, so the scope uses the shared `Tabs variant="boxed"` and the app keeps
 * exactly one segmented-control shape. It sets the same day the from/to fields
 * set (`filters.date`), so it rides the bar's `presets` slot — the slot the bar
 * gives the quick ranges beside the dates they set.
 */
const DATE_SCOPE_TABS: TabItem[] = [
  { id: 'today', label: 'Hôm nay' },
  { id: 'tomorrow', label: 'Hôm sau' },
  { id: 'all', label: 'Tất cả' },
];

/**
 * The filter plane of /dispatch-detail — an option adapter over the `FilterBar`
 * band (cards 20260927_152 / 20260930_229).
 *
 * The band's `search` slot carries the quick search, the quick day scope rides
 * its `presets`, and the page's own actions — Gán xe and Xóa lọc — ride its
 * `actions`. Every criterion, INCLUDING the from/to date group (SIL-685: the
 * one-line toolbar cannot hold it beside the tabs and actions at 1440), is
 * handed to the band's `fold` slot, which owns the `Bộ lọc` trigger, the
 * applied count and the reset — the panel the drawer used to hold, now the
 * band's dialog body. This is the same shape the strip already used on coarse
 * pointers; desktop now folds the range with everything else.
 *
 * `desktopMaxRows={2}` (owner ruling 29/11, reversing FB-056's one-line law
 * and with it SIL-1292's sideways-scroll fallback): the strip NEVER scrolls
 * horizontally — it wraps like every other surface under the shared two-row
 * band law, folding its criteria (and, one rung deeper, the quick ranges)
 * until two rows hold. The page declares NO filter layout of its own: a
 * wrapping line, the search the only grower, every other control as wide as
 * the value it holds, and the fold measured by the band's own engine.
 * Behaviour is frozen — same state and URL params, same Vietnamese labels and
 * placeholders, same accessible names, same reset semantics.
 */
export function DetailedPlanFilters({
  filters,
  onChange,
  loadDeliveryPointFacets,
  loadPickupPortFacets,
  loadDropoffPortFacets,
  zones,
  assignmentCounts,
  lclMergeMode,
  quickAssignSelectedCount,
  onToggleLclMergeMode,
  lclMergeSelectedCount,
  onAssignSelectedLcl,
  bulkIssueMode,
  onToggleBulkIssueMode,
  bulkIssueCount,
  onBulkIssueSelected,
  bulkIssueBusy,
  quickAssignMode,
  onToggleQuickAssignMode,
}: DetailedPlanFiltersProps) {
  const [draftResetKey, setDraftResetKey] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const today = businessDateISO();
  const tomorrow = businessDateISO(new Date(Date.now() + 86_400_000));
  const { customers } = useTripOptions();
  const customerOptions = useMemo(
    () => customers.map((customer) => ({ value: String(customer.id), label: customer.label })),
    [customers],
  );

  const { fleetOptions, routeOptions } = useVehicleRouteOptions();
  const rangeValue: DateRangeValue = {
    from: filters.date || filters.dateFrom,
    to: filters.date || filters.dateTo,
  };
  // The group renders no active cell while a custom range is in force (the
  // range, not a preset, is then the scope's source of truth).
  const activeDateScope = filters.date === today
    ? 'today'
    : filters.date === tomorrow
      ? 'tomorrow'
      : (filters.date === '' && rangeValue.from === '' ? 'all' : '');

  // The badge is the only place a collapsed criterion announces itself, so it
  // counts every criterion behind `Bộ lọc`; the quick search and the date scope
  // are bar controls and are not part of the count (unchanged contract). The
  // from/to range folds with the criteria at every width (SIL-685) but stays
  // the DATE SCOPE — the range is the `date` preset's second representation
  // (card 20261002_285), and the date scope is neither counted nor reset here.
  const secondaryCount = [
    filters.zone !== '',
    filters.pickupIds.length > 0,
    filters.dropoffIds.length > 0,
    filters.deliveryPointIds.length > 0,
    filters.hourFrom !== '',
    filters.hourTo !== '',
    filters.customerId != null,
    filters.direction !== '',
    filters.assignmentStatus !== '',
    filters.dataStatus !== '',
    filters.cargoMode !== '',
    filters.truckPlate !== '',
    filters.driverId != null,
    filters.carrierClass !== '',
    filters.trailerType !== '',
    filters.routeId != null,
  ].filter(Boolean).length;
  const hasActiveFilters = secondaryCount > 0
    || Boolean(filters.date || filters.dateFrom || filters.dateTo || filters.q);

  const clearFilters = () => {
    setDraftResetKey((key) => key + 1);
    onChange(createDefaultDetailedPlanFilters());
  };
  // Sweep (card 20261008_1): the reset used to disable silently when the
  // filter set was already idle — aria-described explanation.
  const clearDisabledReason = hasActiveFilters ? null : 'Không có bộ lọc nào đang áp dụng.';

  const selectDate = (date: string) => {
    // Presets and the from/to fields replace each other entirely (last writer
    // wins — card 20260922_32 lineage).
    onChange({ date, dateFrom: '', dateTo: '' });
  };

  const applyRange = (next: DateRangeValue) => {
    onChange({ date: '', dateFrom: next.from, dateTo: next.to });
  };

  /** `Đặt lại` of `Bộ lọc`: clears exactly the criteria in the dialog. The
   *  search and the date scope are bar controls and stay (`Xóa lọc` clears
   *  everything, including them). The from/to range folds with the criteria
   *  at every width now (SIL-685) but remains the DATE SCOPE — the `date`
   *  preset's second representation (card 20261002_285) — so it rides
   *  through `Đặt lại` exactly like the preset. */
  const clearSecondaryFilters = (scope: FilterBarResetScope) => {
    setDraftResetKey((key) => key + 1);
    onChange({
      ...createDefaultDetailedPlanFilters(),
      q: filters.q,
      date: filters.date,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      // While Xuất / Nhập & Loại hàng ride the bar the dialog does not
      // show them, so its `Đặt lại` leaves them alone.
      ...(scope === 'folded' ? { direction: filters.direction, cargoMode: filters.cargoMode } : {}),
    });
  };

  // ⌘K / Ctrl+K focuses the quick search (card 20260926_55).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const dateScope = (
    <Tabs
      tabs={DATE_SCOPE_TABS}
      value={activeDateScope}
      onChange={(id) => selectDate(id === 'today' ? today : id === 'tomorrow' ? tomorrow : '')}
      variant="boxed"
      ariaLabel="Phạm vi ngày vận chuyển"
    />
  );

  const rangeFields = (
    <DateRangeFields
      id="detailed-plan-date-range"
      ariaLabel="Khoảng ngày vận chuyển"
      size="sm"
      from={rangeValue.from}
      to={rangeValue.to}
      onChange={applyRange}
    />
  );

  return (

    <>
      {/* Page chrome above the strip: the visible title. The filter plane below
          it is the shared bar, which owns the row layout, the control widths
          and the fold. */}
      <header className="detailed-plan-header" data-component="detailed-plan-header">
        <h1 className="detailed-plan-header__title">Kế hoạch Chi tiết Xe</h1>
      </header>

      <div className="detailed-plan-filters-bar">
      {/* Owner ruling 29/11 — the strip never scrolls sideways: no ≥1280
          nowrap lane, no fade/'Kéo ngang' chip overlay (both deleted with
          SIL-1292's one-line law). The band wraps to at most two rows and
          folds criteria deeper instead (desktopMaxRows={2} below). */}
      <FilterBar
        search={{
          value: filters.q,
          onChange: (value) => onChange({ q: value }),
          placeholder: 'Bill, Cont, Tờ khai...',
          ariaLabel: 'Tìm nhanh',
          inputRef: searchInputRef,
        }}
        quickFiltersLabel="Lọc nhanh gán xe"
        quickFilters={(
          <Tabs
            tabs={ASSIGNMENT_QUICK_TABS.map(({ countKey, ...tab }) => (countKey
              ? { ...tab, count: assignmentCounts?.[countKey] ?? 0 }
              : tab))}
            value={filters.assignmentStatus || 'ALL'}
            onChange={(id) => onChange({ assignmentStatus: id === 'ALL' ? '' : id as DetailedPlanFilterState['assignmentStatus'] })}
            variant="boxed"
            ariaLabel="Lọc nhanh gán xe"
          />
        )}
        presets={dateScope}
        actions={(
          <>
            {/* Spec 23/10 (261023110000 §2) — the on-demand merge mode: OFF by
                default (no CHỌN column), ON reveals the leading checkboxes +
                the selection's floating bar. Secondary/outline face per spec. */}
            {onToggleLclMergeMode && (
              <LclMergeModeToggle active={Boolean(lclMergeMode)} onToggle={onToggleLclMergeMode} />
            )}
            {/* SIL-884 (5.1) — [Phát lệnh hàng loạt] sits beside Gộp hàng /
                Gán xe: ON reveals the leading checkboxes (rows 'Đã điều xe'
                yet to release) + [Phát lệnh đã chọn (N)]. Toggling OFF drops
                the picks — same on-demand law as Gộp hàng. */}
            {onToggleBulkIssueMode && (
              <UUIButton
                size="sm"
                color={bulkIssueMode ? 'secondary' : 'tertiary'}
                iconLeading={Send}
                onPress={onToggleBulkIssueMode}
              >
                Phát lệnh hàng loạt
              </UUIButton>
            )}
            {onToggleBulkIssueMode && bulkIssueMode && (bulkIssueCount ?? 0) > 0 && (
              <UUIButton
                size="sm"
                color="primary"
                iconLeading={Send}
                onPress={() => { if (!bulkIssueBusy) onBulkIssueSelected?.(); }}
                isDisabled={bulkIssueBusy}
              >
                {bulkIssueBusy ? 'Đang phát lệnh…' : `Phát lệnh đã chọn (${bulkIssueCount})`}
              </UUIButton>
            )}
            {lclMergeMode && onAssignSelectedLcl ? (
              /* CR-011.2 HOT-04 (QA 28/11) — the merge-mode [Gán xe] arms two
                 ways: the ≥2-LCL group law (unchanged) OR any ticked cont row
                 (quickAssignSelectedCount — per-row quick assignment, the
                 acceptance "tích chọn 2 dòng container chưa phân xe và gán
                 nhanh ... thành công"). The zero/one-lot reason now names BOTH
                 paths instead of the flat LCL-only line. */
              (() => {
                const mergeCount = lclMergeSelectedCount ?? 0;
                const contCount = quickAssignSelectedCount ?? 0;
                const armed = contCount > 0 || mergeCount >= 2;
                const reason = armed ? null : mergeCount === 1
                  ? 'Nhóm ghép cần ít nhất 2 lô hàng lẻ — hoặc tích dòng cont để gán xe nhanh.'
                  : 'Chọn dòng cont để gán xe nhanh, hoặc chọn ít nhất 2 lô hàng lẻ để gán nhóm.';
                return (
                  <DisabledActionTip
                    id="detailed-plan-assign-selected-lcl"
                    reason={reason}
                  >
                    <UUIButton
                      size="sm"
                      color="primary"
                      iconLeading={Plus}
                      aria-disabled={!armed || undefined}
                      onPress={() => {
                        if (!armed) return;
                        onAssignSelectedLcl();
                      }}
                    >
                      Gán xe
                    </UUIButton>
                  </DisabledActionTip>
                );
              })()
            ) : quickAssignMode && onToggleQuickAssignMode ? (
              /* SIL-1233 — while the quick-assign selection mode is ON the
                 control reads [Thoát gán xe] and always works: the exit may
                 never be gated (a trapped dispatcher is a defect). The mode
                 itself is entered from the Gộp hàng selection flow (the page
                 routes cont picks into the quick-assign modal), never from
                 this button — see the SIL-1139 ruling below. */
              <UUIButton
                size="sm"
                color="secondary"
                iconLeading={Plus}
                aria-pressed
                onPress={onToggleQuickAssignMode}
              >
                Thoát gán xe
              </UUIButton>
            ) : (
              /* SIL-1139 (owner ruling 28/11, QA builds 2d15ef50/61999831) —
                 outside Gộp hàng [Gán xe] serves only the group assign, which
                 needs a selection — and lots get selected only inside Gộp
                 hàng. With no lot selected (every state this screen reaches
                 outside the mode) the button is disabled in the merge-mode
                 manner: aria-disabled under a DisabledActionTip naming why,
                 press a no-op — no quick-assign mode switch (the behavior QA
                 bounced), no jump to the master plan (the filter-wipe defect
                 SIL-1139 was opened for). Picks arm it, and arming acts IN
                 PLACE through the selection's assign handler, never a
                 navigation away from the filtered board. */
              <DisabledActionTip
                id="detailed-plan-assign-master"
                reason={(lclMergeSelectedCount ?? 0) === 0 ? 'Chỉ dùng trong chế độ Gộp hàng — chọn ít nhất 2 lô hàng lẻ để gán xe nhóm.' : null}
              >
                <UUIButton
                  size="sm"
                  color="primary"
                  iconLeading={Plus}
                  aria-disabled={(lclMergeSelectedCount ?? 0) === 0 || undefined}
                  onPress={() => {
                    if ((lclMergeSelectedCount ?? 0) === 0) return;
                    onAssignSelectedLcl?.();
                  }}
                >
                  Gán xe
                </UUIButton>
              </DisabledActionTip>
            )}
            <DisabledActionTip id="detailed-plan-clear-filters" reason={clearDisabledReason}>
              <UUIButton
                className={'detailed-plan-filters__clear' + (hasActiveFilters ? '' : ' is-idle')}
                size="sm"
                color="tertiary"
                iconLeading={RotateCcw}
                onPress={() => { if (!hasActiveFilters) return; clearFilters(); }}
                aria-disabled={!hasActiveFilters || undefined}
                aria-label="Xóa lọc"
              >
                Xóa lọc
              </UUIButton>
            </DisabledActionTip>
          </>
        )}
        fold={{
          // Card 20261002_282 + SIL-712 (Spec I.4c): direction and cargoMode
          // are basic criteria on the primary bar while there is room, and
          // inside the dialog once the width folds them.
          primary: (
            <>
              <InlineLabelSelect
                id="detailed-plan-direction"
                label="Xuất / Nhập"
                items={DIRECTION_OPTIONS}
                selectedKey={filters.direction || 'ALL_DIRECTIONS'}
                onSelectionChange={(key) => onChange({ direction: key === 'ALL_DIRECTIONS' ? '' : key as DetailedPlanFilterState['direction'] })}
                ariaLabel="Xuất / Nhập"
              />
              <InlineLabelSelect
                id="detailed-plan-cargo-mode"
                label="Loại hàng"
                items={CARGO_MODE_OPTIONS}
                selectedKey={filters.cargoMode || 'ALL_CARGO_MODES'}
                onSelectionChange={(key) => onChange({ cargoMode: key === 'ALL_CARGO_MODES' ? '' : key as DetailedPlanFilterState['cargoMode'] })}
                ariaLabel="Loại hàng"
              />
            </>
          ),
          primaryCount: (filters.direction !== '' ? 1 : 0) + (filters.cargoMode !== '' ? 1 : 0),
          criteria: (
            <div className="detailed-plan-filter-panel">
            {/* The four quick facets live HERE, not on the bar (operator,
                2026-09-27: "why don't we group them in bộ lọc"). Four stacked
                dropdowns measured 176px of chrome above the list at 390px and
                five full-width rows in the header at every narrow width; the
                dialog keeps one home per filter at every device size. */}
            <section className="detailed-plan-filter-panel__group" aria-labelledby="detailed-plan-filter-quick">
              <h3 id="detailed-plan-filter-quick" className="detailed-plan-filter-panel__title">Bộ lọc nhanh</h3>
              <div className="detailed-plan-filter-panel__quick">
                <VehicleDriverSelect filters={filters} fleetOptions={fleetOptions} onChange={onChange} />
                <SearchableSelect
                  id="detailed-plan-customer"
                  value={String(filters.customerId ?? '')}
                  onChange={(value) => onChange({ customerId: value === '' ? null : Number(value) })}
                  options={customerOptions}
                  placeholder="Khách: Tất cả"
                  searchPlaceholder="Tìm khách hàng…"
                  emptyMessage="Không tìm thấy khách hàng phù hợp."
                  clearable
                  clearLabel="Khách: Tất cả"
                  size="sm"
                />
                <InlineLabelSelect
                  id="detailed-plan-assignment"
                  label="Điều xe"
                  items={ASSIGNMENT_OPTIONS}
                  selectedKey={filters.assignmentStatus || 'ALL_ASSIGNMENTS'}
                  onSelectionChange={(key) => onChange({ assignmentStatus: key === 'ALL_ASSIGNMENTS' ? '' : key as DetailedPlanFilterState['assignmentStatus'] })}
                  ariaLabel="Trạng thái điều xe"
                />
                <InlineLabelSelect
                  id="detailed-plan-data-status"
                  label="Dữ liệu"
                  items={DATA_STATUS_OPTIONS}
                  selectedKey={filters.dataStatus || 'ALL_DATA_STATUS'}
                  onSelectionChange={(key) => onChange({ dataStatus: key === 'ALL_DATA_STATUS' ? '' : key as DetailedPlanFilterState['dataStatus'] })}
                  ariaLabel="Trạng thái dữ liệu"
                />
              </div>
            </section>
            <section className="detailed-plan-filter-panel__group" aria-labelledby="detailed-plan-filter-assignment">
              <h3 id="detailed-plan-filter-assignment" className="detailed-plan-filter-panel__title">Giờ chạy và khu vực</h3>
              <div className="detailed-plan-filter-panel__fields">
                <div className="detailed-plan-filters__field">
                  <span className="detailed-plan-filters__label">Giờ chạy</span>
                  <div className="detailed-plan-filters__hour-inputs">
                    <DispatchTimeFilterField key={`from-${draftResetKey}`} label="Giờ từ" value={filters.hourFrom} onChange={(value) => onChange({ hourFrom: value })} />
                    <span aria-hidden="true">→</span>
                    <DispatchTimeFilterField key={`to-${draftResetKey}`} label="Giờ đến" value={filters.hourTo} onChange={(value) => onChange({ hourTo: value })} />
                  </div>
                </div>
                <div className="detailed-plan-filters__field">
                  <span className="detailed-plan-filters__label">Khu vực</span>
                  <UUISelect size="sm" aria-label="Khu vực" selectedKey={filters.zone || 'ALL_ZONES'} onSelectionChange={(key) => onChange({ zone: key === 'ALL_ZONES' ? '' : String(key) })} items={[
                    { id: 'ALL_ZONES', label: 'Tất cả khu vực' },
                    ...zones.map((zone) => ({ id: zone.code, label: zone.label })),
                  ]}>
                    {(item) => <UUISelect.Item id={item.id} label={item.label} selectionIndicatorAlign="left" />}
                  </UUISelect>
                </div>
              </div>
            </section>
            <section className="detailed-plan-filter-panel__group" aria-labelledby="detailed-plan-filter-points">
              <h3 id="detailed-plan-filter-points" className="detailed-plan-filter-panel__title">Điểm giao nhận</h3>
              <div className="detailed-plan-filter-panel__fields">
                <FacetMultiSelect label="Điểm nâng" selected={filters.pickupIds} onSelectionChange={(ids) => onChange({ pickupIds: ids })} loadFacets={loadPickupPortFacets} />
                <FacetMultiSelect label="Điểm hạ" selected={filters.dropoffIds} onSelectionChange={(ids) => onChange({ dropoffIds: ids })} loadFacets={loadDropoffPortFacets} />
                <FacetMultiSelect label="Điểm trả" selected={filters.deliveryPointIds} onSelectionChange={(ids) => onChange({ deliveryPointIds: ids })} loadFacets={loadDeliveryPointFacets} />
              </div>
            </section>
            <FleetFilterFields filters={filters} routeOptions={routeOptions} onChange={onChange} />
            {/* SIL-685: the from/to group folds with the criteria at EVERY
                width — the one-line toolbar (FB-056) cannot hold it beside the
                day scope, the assignment tabs and the action cluster at 1440.
                Same node, same behaviour the coarse pointers already had. */}
            <section className="detailed-plan-filter-panel__group" aria-labelledby="detailed-plan-filter-range">
              <h3 id="detailed-plan-filter-range" className="detailed-plan-filter-panel__title">Khoảng ngày vận chuyển</h3>
              <div className="detailed-plan-filter-panel__fields">{rangeFields}</div>
            </section>
          </div>
          ),
          count: secondaryCount,
          ariaLabel: 'Bộ lọc',
          dialogLabel: 'Bộ lọc kế hoạch',
          onReset: clearSecondaryFilters,
          neverInline: true,
        }}
        desktopMaxRows={2}
      />
      </div>
    </>
  );
}
