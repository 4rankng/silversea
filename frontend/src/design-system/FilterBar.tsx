import { useId, useRef, type ReactNode, type RefObject, type InputHTMLAttributes } from 'react';
import { Search } from 'lucide-react';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { ColumnPicker } from '../components/ColumnPicker';
import { FilterDropdown, type FilterDropdownResetScope } from '../components/FilterDropdown';
import {
  FilterBarModeProvider,
  FilterBarViewControlsProvider,
  useFilterBarFit,
} from './filter-bar-mode';
import type { LedgerColumn } from '../lib/column-visibility';
import '../components/FilterBar.css';
import '../components/ListFilterBar.css';

/**
 * FilterBar — the ONE band that owns the filter law (card 20260930_229).
 *
 * The law (operator rulings 2026-09-27, law book §250-§255): a filter plane is
 * ONE wrapping line inside ONE toolbar card, at most TWO visual rows at every
 * width, every control as wide as the value it holds, and secondary criteria
 * fold behind one `Bộ lọc` trigger only when the width leaves no other choice.
 * Until this band existed the law was enforced forensically — an audit script
 * grepped the rendered DOM after the fact (`ui-filter-audit-20260927.mjs`) and
 * a contract test pinned the script's regexes. Here it is structural:
 *
 *   - the ROW BUDGET is the band's own measurement — `useFilterBarFit` counts
 *     the rendered rows and no consumer can opt out of the count;
 *   - the FOLD is the band's own `fold` slot — a consumer hands it criteria and
 *     the band mounts the `Bộ lọc` affordance itself (`FilterDropdown`), so a
 *     bar whose content exceeds two rows ALWAYS has something to fold into. A
 *     page cannot build the "three rows and no trigger" shape the audit used to
 *     exempt (`rowExempt`, /customers@640 was the one case).
 *
 * Consumers hand it controls; the band owns the chrome: the search shell, the
 * wrapping line, the spacer pin, the action cluster, the column picker's
 * measured placement, and the fold. DOM order IS the reading order:
 * search cell → `children` (always-inline bar items) → `fold` criteria →
 * `presets` → `quickFilters` → column picker → spacer → actions.
 *
 * `ListFilterBar` (`components/ListFilterBar.tsx`) is this component under its
 * former name — a compat alias for the surfaces this cutover has not reached
 * yet; they compose their own `FilterDropdown` as a child and keep working on
 * the same measured mode context.
 */

export interface FilterBarSearchProps {
  /** Controlled search text, passed through unmodified (whitespace included). */
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Accessible name for the search field. */
  ariaLabel: string;
  /**
   * Opt-in VISIBLE label rendered above the input (QA 28/11 P2): a bar whose
   * date fields carry labels gets one matching label line on the search too.
   * Omitted bars keep the icon + placeholder only.
   */
  label?: string;
  /** Focus target for a page-level shortcut (e.g. `/` or ⌘K). */
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Extra attributes for the input (title, autocomplete, data-* hooks). */
  inputProps?: InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>;
  /** Accessible validation popover, outside toolbar layout (role="alert"). */
  error?: string | null;
}

/** What the fold's `Đặt lại` clears — see `FilterBarFoldProps.onReset`. */
export type FilterBarResetScope = FilterDropdownResetScope;

export interface FilterBarFoldProps {
  /**
   * The criteria the band owns. They render inline on the bar while the strip
   * still fits two rows, and collapse behind the `Bộ lọc` trigger when it does
   * not — ONE copy of each criterion exists at any moment.
   */
  criteria: ReactNode;
  /** How many of the criteria are currently applied (0 hides the badge). */
  count: number;
  /**
   * Clear the folded criteria (`Đặt lại` in the dialog). The scope says what
   * the dialog showed: `'folded'` while `primary` rides the bar (leave those
   * alone), `'all'` once they are inside the dialog too.
   */
  onReset: (scope: FilterBarResetScope) => void;
  /** Accessible name of the trigger. */
  ariaLabel: string;
  /** Accessible name of the dialog. */
  dialogLabel?: string;
  /** Trigger text. */
  label?: string;
  /**
   * The criteria can never hold the two-row budget at any width — a surface
   * that mints one facet per zone, for instance — so the trigger is always the
   * shape and the criteria never render inline.
   */
  neverInline?: boolean;
  /**
   * The basic criteria of a `neverInline` surface — dates/status/direction
   * (card 20261002_282, R17). They ride the bar ahead of the trigger while the
   * strip holds two rows and join the dialog when it does not, so a wide
   * screen never hides them behind `Bộ lọc` beside an empty toolbar.
   * Included in `count`; `primaryCount` says how many of them are applied.
   */
  primary?: ReactNode;
  primaryCount?: number;
}

export interface FilterBarProps {
  /** Text search slot — the bar owns the icon, chrome and placeholder. */
  search?: FilterBarSearchProps;
  /**
   * Bar items the strip always carries inline (the shared from/to group, a
   * status segment). Items here never fold — anything that may leave the bar
   * belongs in `fold.criteria` instead.
   */
  children?: ReactNode;
  /** The fold the band owns: criteria in, `Bộ lọc` trigger + dialog out. */
  fold?: FilterBarFoldProps;
  /**
   * Column visibility for the list this bar filters (card 20260928_193). The bar
   * hosts the picker but does not own the choice: the page resolves it (an
   * explicit user choice, else the default that hides a column only while it is
   * empty) and passes it in. Placement is the bar's own measured decision — a bar
   * item while the strip is `inline`, inside `Bộ lọc` once the width folds the
   * criteria away — so a frozen surface can never be pushed onto a third row.
   */
  columns?: FilterBarColumns;
  /** Quick ranges (the shared segmented group), beside the dates they set. */
  presets?: ReactNode;
  /** Quick filters (toggles/chips) — after the presets. */
  quickFilters?: ReactNode;
  /** Accessible name of the quick-filter group (renders `role="group"`). */
  quickFiltersLabel?: string;
  /** Applied-count line, right-aligned ahead of the actions. */
  status?: ReactNode;
  /** Right-side actions (reset, export) — pinned to the right end. */
  actions?: ReactNode;
  /**
   * Desktop (≥1280px) row-budget override. FB-056 (06/11) ruled /dispatch to
   * ONE line at 1440 and 1920 — the band folds its criteria (and, one rung
   * deeper, the quick ranges) until a single row holds. The default stays the
   * 2026-10-02 decision (3 inline rows from 1280, 2 below). Owner ruling
   * 29/11 reversed the ruling for /dispatch-detail back to the two-row wrap
   * law (desktopMaxRows={2} there; its scrolling lane died with it) — only
   * surfaces with an explicit owner ruling pass a lower budget.
   */
  desktopMaxRows?: number;
}

export interface FilterBarColumns {
  /** The surface's columns in table order (pinned ones are not offered). */
  items: readonly LedgerColumn[];
  /** The effective hidden keys the table is rendering now. */
  hidden: readonly string[];
  /** A stored user choice exists — "Mặc định" has a default to restore. */
  customized: boolean;
  onToggle: (key: string) => void;
  onReset: () => void;
}

export function FilterBar({ search, children, fold, columns, presets, quickFilters, quickFiltersLabel, status, actions, desktopMaxRows }: FilterBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const searchErrorId = useId();
  const searchId = useId();
  // Owner decision 2026-10-02 (law anchor 7cc800b0): filters stay visible when
  // width permits — from 1280 up the budget allows a third inline row, so the
  // criteria leave `Bộ lọc` where the space genuinely exists. The measured
  // ladder below 1280, the retry/clamp behavior, and `neverInline` are all
  // untouched; design lock: the w1440 pins become `rows-budget` (max 3).
  // Measured note (card 20261002_282; corrected 03/10 after the detached-
  // worktree adjudication): at the clean landing the criteria DO surface
  // inline within the 3-row budget at 1280/1440 (verified on a detached
  // worktree with its own vite). A fold observed through the shared dev
  // stack was an artifact of concurrent in-flight design-system edits in
  // that tree, not a property of this change.
  const wideBudget = useMediaQuery('(min-width: 1280px)');
  // Keep every criterion inline while the strip still fits its row budget; fold
  // them into `Bộ lọc` only when the width leaves no other choice. A surface
  // with an owner one-line ruling (FB-056) lowers the desktop budget to 1.
  const mode = useFilterBarFit(barRef, wideBudget ? (desktopMaxRows ?? 3) : 2);
  // The picker is ONE node in TWO possible homes: rendered here while the strip
  // is inline, and published to `FilterDropdown` (which renders it in the dialog
  // panel) once the width folds the criteria there. Exactly one instance exists
  // at any moment, so its ids and its query surface stay unambiguous.
  const columnPicker = columns ? (
    <ColumnPicker
      columns={columns.items}
      hidden={columns.hidden}
      customized={columns.customized}
      onToggle={columns.onToggle}
      onReset={columns.onReset}
    />
  ) : null;
  return (
    <FilterBarModeProvider value={mode}>
      <FilterBarViewControlsProvider value={mode === 'inline' ? null : columnPicker}>
      <div className="filter-bar filter-bar--card list-filter-bar" ref={barRef}>
        {search && (
          // Validation stays associated with this input but floats outside layout.
          <div className="filter-bar__search-cell">
            {search.label && <label className="filter-bar__search-label" htmlFor={searchId}>{search.label}</label>}
            <div className="filter-bar__search" data-uui-control="input">
              <Search size={14} aria-hidden="true" />
              <input
                ref={search.inputRef}
                id={search.label ? searchId : undefined}
                type="text"
                aria-label={search.ariaLabel}
                placeholder={search.placeholder}
                value={search.value}
                onChange={(event) => search.onChange(event.target.value)}
                {...search.inputProps}
                aria-invalid={search.error ? true : search.inputProps?.['aria-invalid']}
                aria-describedby={[search.inputProps?.['aria-describedby'], search.error ? searchErrorId : undefined].filter(Boolean).join(' ') || undefined}
              />
            </div>
            {search.error ? <p id={searchErrorId} className="filter-bar__search-error" role="alert">{search.error}</p> : null}
          </div>
        )}
        {children}
        {/* THE fold (card 20260930_229): the band mounts the affordance itself,
            so a bar that exceeds its two-row budget by construction always has
            a `Bộ lọc` trigger to fold into. `FilterDropdown` renders the
            criteria as direct bar children while the measured mode is `inline`
            (or the trigger + dialog once it is not) — the consumer never
            re-derives that wiring. `neverInline` is the documented escape for a
            criterion set that cannot fit two rows at ANY width. */}
        {fold && (
          <FilterDropdown
            count={fold.count}
            label={fold.label}
            ariaLabel={fold.ariaLabel}
            dialogLabel={fold.dialogLabel}
            onReset={fold.onReset}
            inlineWhenRoom={!fold.neverInline}
            primary={fold.primary}
            primaryCount={fold.primaryCount}
            // The band hides its own presets slot at `dialog-presets` — the
            // SAME node then rides the fold's dialog body, so the quick
            // ranges are reachable at the deepest rung too (one copy either
            // way: the slot renders at inline/dialog, the dialog body at
            // dialog-presets).
            presets={presets}
          >
            {fold.criteria}
          </FilterDropdown>
        )}
        {/* The ranges ride the bar until even the folded criteria cannot hold
            two rows; then they join the criteria inside `Bộ lọc` (one copy
            either way — the page passes the same node to the dialog). */}
        {presets && mode !== 'dialog-presets' && <div className="filter-bar__presets">{presets}</div>}
        {quickFilters && (
          <div
            className="list-filter-bar__quick"
            role={quickFiltersLabel ? 'group' : undefined}
            aria-label={quickFiltersLabel}
          >
            {quickFilters}
          </div>
        )}
        {/* The column picker (card 20260928_193) is the last content item while
            the strip has room for it; once the width folds the criteria into
            `Bộ lọc` the SAME node renders in that dialog instead (published
            above), so it never becomes the item that costs a third row. */}
        {mode === 'inline' && columnPicker}
        {/* The applied-count and the reset are ONE cluster at the right end of
            the line they land on; the spacer's `margin-left:auto` pins it. */}
        {(status || actions) && <div className="filter-bar__spacer" />}
        {(status || actions) && (
          <div className="filter-bar__actions">
            {status}
            {actions}
          </div>
        )}
      </div>
      </FilterBarViewControlsProvider>
    </FilterBarModeProvider>
  );
}
