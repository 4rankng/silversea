/**
 * The persisted column choice for one ledger surface (card 20260928_193).
 *
 * Storage, not the URL. The precedent is this feature's own history: card
 * `20260917_4` shipped the choice in `localStorage` under
 * `cus-containers-hidden-cols` and QA verified on staging that it survived a
 * reload — and the one other piece of DISPLAY state on a sibling shipment
 * surface (the debit screen's open lot, `ShipmentDebitPage.tsx:22`) is stored
 * and restored on mount too. Filters live in the URL because they are shareable
 * QUERY state; a column choice is a per-workstation display preference, and a
 * URL param would leak it into shared links and be wiped by "Xóa bộ lọc".
 *
 * No write happens on mount EXCEPT the FB-093 (lan 3) repair: a stored payload
 * whose keys are no longer all hideable (an older build named a column that is
 * now pinned/essential/essentialWhenHasData) is sanitized and written back once
 * — an untouched surface with a clean payload never grows a key, and "Mặc định"
 * still means "there is no stored choice".
 */

import { useCallback, useState } from 'react';
import {
  loadStoredHiddenColumns,
  resolveHiddenColumns,
  sanitizeHiddenColumns,
  serializeHiddenColumns,
  toggleHiddenColumn,
  type LedgerColumn,
} from '../lib/column-visibility';

export interface HiddenColumnsApi {
  /** What the table must render hidden: the operator's choice, or the default. */
  hidden: readonly string[];
  isHidden: (key: string) => boolean;
  /** A stored choice exists — the picker's "Mặc định" has something to restore. */
  customized: boolean;
  /**
   * The stored choice itself (null = never chose). Card 191026181942: a
   * surface whose views want DIFFERENT defaults (the debit board's essential
   * set vs the phone records' auto set) resolves the secondary view with
   * `resolveHiddenColumns({ choice })` so one stored choice still governs
   * both once the operator has made it.
   */
  choice: readonly string[] | null;
  toggle: (key: string) => void;
  reset: () => void;
  /** SIL-891 — 'Chọn tất cả': every hideable column visible as an explicit choice. */
  showAll: () => void;
  /**
   * Slice C (AstraQA2 28/11) — apply a WHOLE explicit hidden-set in one
   * pass, sanitized like a stored payload. The saved-view presets need this:
   * chaining `toggle` in one handler reads the same stale `hidden` closure
   * and only the last toggle survives.
   */
  applyChoice: (next: readonly string[]) => void;
}

function readChoice(storageKey: string, columns: readonly LedgerColumn[]): string[] | null {
  try {
    // FB-093 (lan 3): a stored payload is REPAIRED on read — keys no choice
    // may carry (pinned, essential, essentialWhenHasData) are dropped and the
    // sanitized list is written back, so the stale workstation converges on
    // first load and every later read is a clean no-op.
    const { choice, changed } = loadStoredHiddenColumns(columns, localStorage.getItem(storageKey));
    if (changed) writeChoice(storageKey, choice);
    return choice;
  } catch {
    // Private mode / locked-down context: no stored choice, the default applies.
    return null;
  }
}

function writeChoice(storageKey: string, hidden: readonly string[] | null): void {
  try {
    if (hidden === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, serializeHiddenColumns(hidden));
  } catch {
    // A surface whose preference cannot be stored still works for this session.
  }
}

export function useHiddenColumns({
  storageKey,
  columns,
  hasData,
  defaultVisible = 'auto',
  strictEmptyHide = false,
}: {
  storageKey: string;
  columns: readonly LedgerColumn[];
  /** Whether the column carries data in the RENDERED rows (drives the default). */
  hasData: (column: LedgerColumn) => boolean;
  /**
   * Card 191026181942: `'essential'` opens the surface on its essential set
   * only (see `hiddenByDefault`). Omitted, every surface keeps the auto-hide
   * default — the CUS ledgers must not change behavior.
   */
  defaultVisible?: 'auto' | 'essential';
  /**
   * SIL-1413 (id 1813) D3 ("ẩn cột all-empty", the register's named routes):
   * the empty-column hide is DATA-governed — an all-empty `autoHideWhenEmpty`
   * column hides even against a stored SHOW choice (see
   * `resolveHiddenColumns`). Omitted, the card 20260928_193 choice-wins law
   * stands (the CUS lots table's empty-notes cell hosts the 'Thêm ghi chú'
   * action and must stay reachable by choice — SIL-1150).
   */
  strictEmptyHide?: boolean;
}): HiddenColumnsApi {
  // `null` = the operator never chose, so the auto default applies. Lazy init
  // reads storage once per mount; the key is stable for a surface's lifetime.
  const [choice, setChoice] = useState<string[] | null>(() => readChoice(storageKey, columns));
  const hidden = resolveHiddenColumns({ columns, choice, hasData, defaultVisible, strictEmptyHide });

  const toggle = useCallback((key: string) => {
    // The EFFECTIVE set becomes the explicit choice, which is what keeps an
    // auto-hidden column hidden while the operator configures a different one.
    const next = toggleHiddenColumn(columns, hidden, key);
    writeChoice(storageKey, next);
    setChoice(next);
  }, [storageKey, columns, hidden]);

  const reset = useCallback(() => {
    writeChoice(storageKey, null);
    setChoice(null);
  }, [storageKey]);

  // SIL-891 — 'Chọn tất cả': the EMPTY set as an explicit choice. It clears
  // every hidden key and outlives reloads (an auto-hidden default column no
  // longer resurrects), while 'Mặc định' still restores the surface default.
  const showAll = useCallback(() => {
    writeChoice(storageKey, []);
    setChoice([]);
  }, [storageKey]);

  // Slice C — one-pass explicit choice (saved-view presets). Sanitized like
  // the FB-093 read repair so pinned/essential keys are dropped.
  const applyChoice = useCallback((next: readonly string[]) => {
    const clean = sanitizeHiddenColumns(columns, next);
    writeChoice(storageKey, clean);
    setChoice(clean);
  }, [storageKey, columns]);

  return {
    hidden,
    isHidden: (key) => hidden.includes(key),
    customized: choice !== null,
    choice,
    toggle,
    reset,
    showAll,
    applyChoice,
  };
}
