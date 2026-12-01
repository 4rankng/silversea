// Task 2.3 (18/11) — Bảng Ghép bộ Debit: the ONE 6-column-group
// reconciliation grid shared by Kế toán (/accounting/ghep-bo-debit) and CUS
// (/shipments-debit). Props-driven (rows, features, callbacks) — no data
// fetching here; each page owns its query and passes filtered rows in.
//
// Column groups (EXACT headers, per the ticket):
//   1 Thông tin Lô hàng   Ngày | Lô hàng | Khách hàng | Nhà máy | Tuyến đường
//                         (+ NV phụ trách in CUS team mode) + the group's
//                         quick filters (Khách hàng / Tuyến đường) in the toolbar.
//   2 Container           Số cont | Loại cont (BSIU1234567 | 20'DC) — SIL-912
//                         (supersedes SIL-876's in-cell stacking): EVERY
//                         container renders as its OWN <tr> — a lot is never
//                         merged into one row. Money stays lot-level: it
//                         renders on the lot's FIRST container row only, so
//                         splitting rows can never double the money or the
//                         totals foot. The lot label is the Số Bill/Booking —
//                         the internal SHP-* code never reaches the screen.
//   3 Cước phải thu       Cước | Lạch Huyện | Phụ phí | Phát sinh | Tổng.
//   4 PHÍ CHI HỘ (Có hóa đơn) — 4 sub-groups from the expense-type catalog's
//                         settlement category.
//   5 PHÍ KHÔNG HÓA ĐƠN   Phí GN OP TC | Thực thu | Phí PS OP TC | Thực thu |
//                         Tên phí (SIL-876's five leaves; Wiki §8.1.3 & §9.9).
//   6 KIỂM SOÁT           Tổng TC | Trạng thái (Đã khóa/Mở chip). The row-pick
//                         checkbox lives on the FIRST sticky column (CR-010.1
//                         SIL-901) feeding Khóa lô / Chọn Debit.
//
// Money law (KB Ch.10, SIL-1081 K2.120 — supersedes the old EMPTY face the
// debit-summary precedent used): a null money cell ghosts the em-dash '—' —
// never an empty face QA reads as a broken cell and never a fabricated 0; a
// known 0 renders muted '0 ₫' (computed zero is a value). The amber law
// (SIL-801): a known non-zero Tổng TC wears var(--warning-text).
import { Fragment, cloneElement, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DebitMergeContainer, DebitMergeInvoiceFee, DebitMergeItem, DebitMergeNoInvoice } from '@tingting/shared';
import type { LedgerColumn } from '../../lib/column-visibility';
import { formatVietnamDateTimeInput } from '../../lib/shipment-operations';
import { useHiddenColumns } from '../../hooks/useHiddenColumns';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { ColumnPicker } from '../../components/ColumnPicker';
import { Pagination } from '../../design-system';
import { DisabledActionTip } from '../../components/shared/DisabledActionTip';
import { formatCurrency, formatISODate } from '../../lib/format';
import './DebitMergeGrid.css';

export const DEBIT_MERGE_PAGE_SIZES = [20, 50] as const;

/** The visible «Ghép thu cước cùng Lô 1» marker on a rev-group member's
 *  cước cell (SIL-546; the tooltip carries the full F-2 reason). */
export const MERGE_TAG_LABEL = 'Ghép thu cước cùng Lô 1';

/** SIL-889 — the pending fee tooltip + the red the money wears until Kế
 *  toán duyệt (#DC2626 via the CSS class, cascade after the zero rule). */
export const PENDING_FEE_TIP = 'Chờ kế toán duyệt chi phí';

/** SIL-897 r9 — no-truncate law for the header labels: a scrolling header
 *  cell whose box is PARTIALLY under the dock edge must never render a
 *  half-glyph label ('PHÍ HẠ-CONT / PHÍ BỐC XẾP' reading 'XẾP'). The label
 *  hides while its cell straddles the edge and returns once fully clear;
 *  fully-swallowed cells stay visible (the opaque dock covers them). The
 *  ±0.5px guard absorbs fractional-px boundaries (measured docks are raw
 *  cumulative chains). */
export function debitMergeHeadLabelOccluded(cellLeft: number, cellRight: number, zoneEdge: number): boolean {
  return cellLeft < zoneEdge - 0.5 && cellRight > zoneEdge + 0.5;
}

/** SIL-891 — the sticky zone: group 1 (Thông tin Lô hàng) through group 2's
 *  Loại cont inclusive. Hidden columns drop out of the zone; the offsets
 *  re-measure whenever the visible set changes. */
function isStickyColumn(column: LedgerColumn): boolean {
  const def = column as GridColumnDef;
  return def.group === 1 || def.group === 2;
}

/** SIL-987 (KB §10.9.10 tablet boundary) — at ≤768px the full group-1+2 dock
 *  is WIDER than the whole viewport (measured 930–1176px of dock vs a 744px
 *  pane), so `position: sticky` pins every pixel of the scroller and the 23
 *  money/fee/control columns can never scroll into view (the audit's
 *  `visibleNonStickyCols = 0` blocker), and the dock's own tail (Số cont /
 *  Loại cont / Thông số) gets clipped. The compact band keeps ONLY the
 *  identity leaves docked — the «Tất cả» pick rail, the Số Bill/Booking lot
 *  label and the Số cont code — so row identity and the selection actions
 *  stay pinned while every money column scrolls freely (KB §10.8.1: cuộn
 *  ngang xem được đầy đủ). On the phone band (≤640px, the house phone
 *  boundary) even the trio overflows — 390px dock vs a 374px pane — so only
 *  the «Tất cả» pick rail stays docked there: the full 324px remains a live
 *  scroll window for the money columns (the ticket's «0/23 cột tiền xem
 *  được» blocker at 390). Desktop keeps the full SIL-891 zone untouched. */
const COMPACT_STICKY_MEDIA_QUERY = '(max-width: 768px)';
const PHONE_STICKY_MEDIA_QUERY = '(max-width: 640px)';
const COMPACT_STICKY_KEYS: Record<string, true> = { pick: true, lot: true, cont: true };
const PHONE_STICKY_KEYS: Record<string, true> = { pick: true };

/** SIL-1379 (FIN-02) — the REQUIRED block the pane-width floor docks: the
 *  group-1 identity leaves (through NV phụ trách on the CUS twin) plus Số
 *  cont + Loại cont. Docking runs as a CONTIGUOUS PREFIX of the visible
 *  column order (sticky offsets chain), so the dock extends to the last of
 *  these keys present and stops there — 'thongSo' and deeper group-2 leaves
 *  scroll. */
const REQUIRED_STICKY_KEYS: Record<string, true> = {
  pick: true, ngay: true, lot: true, customer: true, creator: true,
  factory: true, route: true, cont: true, contType: true,
};

/** The scroll window the docked zone must leave the scrolling fee columns.
 *  The number mirrors the phone band's own live scroll window (≈ several
 *  money columns), so both width policies degrade the board alike. */
export const DEBIT_STICKY_SCROLL_RESERVE_PX = 320;

export type DebitStickyBand = 'full' | 'required' | 'compact' | 'phone';

/** Dock-width policy for the horizontal pane. The viewport media bands
 *  (compact/phone) react to the WINDOW; expanding the sidebar shrinks the
 *  PANE without moving any breakpoint, so the pane policy measures the
 *  rendered zone against the pane width: the FULL identity zone (group 1 + 2,
 *  NGÀY → LOẠI CONT) docks whenever it fits beside the scroll reserve, and
 *  otherwise the dock steps down to the REQUIRED block — SIL-1379 (FIN-02):
 *  NGÀY · KHÁCH · NHÀ MÁY · TUYẾN · LOẠI CONT stay pinned at every pane
 *  width, and the fee columns scroll in the window that remains. A pane
 *  width that cannot be read (0 — jsdom, collapsed pane) keeps the full
 *  zone and lets the viewport media law decide alone. The pick rail stays
 *  docked in every band: row identity and the selection actions are always
 *  reachable. */
export function debitMergeStickyBand(
  paneWidth: number,
  zoneWidths: { full: number },
): DebitStickyBand {
  if (!(paneWidth > 0)) return 'full';
  const budget = paneWidth - DEBIT_STICKY_SCROLL_RESERVE_PX;
  if (zoneWidths.full <= budget) return 'full';
  return 'required';
}

interface GridColumnDef extends LedgerColumn {
  /** 1-based column group the leaf belongs to. */
  group: 1 | 2 | 3 | 4 | 5 | 6;
  /** Group 4's sub-group header (null elsewhere). */
  sub?: string;
  /** Qualifier shown ONLY in the ColumnPicker list, where the leaf label
   *  rides alone (AUI-04, audit 2026-11-27): group 4's four fee families
   *  each repeat the bare 'Số HĐ'/'Tiền' labels and the label-only list had
   *  no way to tell them apart. The table disambiguates via the subs row —
   *  which carries REAL headers — so the grid leaf label stays short. */
  short?: string;
}

/** Slice C (AstraQA2 staging report 28/11) — saved column views. The board
 *  is ~3,249px wide at 1366×768, so a reviewer comparing one bill had to pan
 *  across identity/freight/fees. Three task presets hide everything outside
 *  their scope; 'Tất cả' restores the full board. Keys resolve against the
 *  LIVE column list each apply, so the CUS twin (extra `creator` leaf,
 *  different saved hidden set) works unchanged. */
type DebitColumnPreset = 'all' | 'cuoc' | 'chungtu' | 'quyettoan';

const DEBIT_COLUMN_PRESETS: { key: DebitColumnPreset; label: string }[] = [
  { key: 'all', label: 'Tất cả' },
  { key: 'cuoc', label: 'Đối chiếu cước' },
  { key: 'chungtu', label: 'Chứng từ' },
  { key: 'quyettoan', label: 'Quyết toán' },
];

const PRESET_IDENTITY_KEYS = ['pick', 'ngay', 'lot', 'customer', 'creator'];

/** Quyết toán keeps every money leaf (group-3 fees, group-4/5 fee money)
 *  plus the totals and control columns — the settlement view. */
const PRESET_QUYET_TOAN_MONEY_KEYS = [
  'cuoc', 'lachHuyen', 'phuPhi', 'phatSinh', 'tong',
  'cshtTien', 'liftTien', 'liftThucChi', 'dropTien', 'dropThucChi', 'khacSoTien',
  'gnFee', 'gnPaid', 'psFee', 'psPaid', 'tongTc', 'trangThai',
];

function presetKeysFor(defs: GridColumnDef[], preset: DebitColumnPreset): Set<string> {
  const keep = new Set(PRESET_IDENTITY_KEYS);
  for (const column of defs) {
    if (preset === 'cuoc' && column.group === 3) keep.add(column.key);
    if (
      preset === 'chungtu'
      && (column.group === 2 || column.key === 'trangThai'
        // group 4's four 'Số HĐ' contract-number leaves only — not the
        // money twins beside them
        || (column.group === 4 && column.label === 'Số HĐ'))
    ) keep.add(column.key);
    if (preset === 'quyettoan' && PRESET_QUYET_TOAN_MONEY_KEYS.includes(column.key)) keep.add(column.key);
  }
  return keep;
}

const GROUP_HEADERS: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
  1: 'Thông tin Lô hàng',
  2: 'Container',
  3: 'Cước phải thu',
  4: 'PHÍ CHI HỘ (Có hóa đơn)',
  5: 'PHÍ KHÔNG HÓA ĐƠN',
  6: 'KIỂM SOÁT',
};

/** AUI-04 retest (28/11): the middle subs row is gone — across groups 1-3 it
 *  rendered as an empty header band QA read as a defect. Group 4's fee-type
 *  qualifier now rides each leaf header as a stacked second line, so the
 *  four 'Số HĐ'/'Tiền' pairs stay distinguishable in-table. */
const SUB_QUALIFIERS: Record<string, string> = {
  'Phí CSHT': 'CSHT',
  'Phí nâng-cont / Lưu kho hàng lẻ': 'Nâng/Lưu kho',
  'Phí hạ-cont / Phí bốc xếp': 'Hạ/Bốc xếp',
  'Phí khác': 'Khác',
};

/** The base leaf set, in table order. `creator` is appended by the grid when
 *  the page asks for it (CUS team mode). CR-010.1 (SIL-901): the row-pick
 *  checkbox is the FIRST leaf, inside the sticky zone — the far-right
 *  Trạng thái keeps only the lock-state chip. */
const BASE_COLUMNS: GridColumnDef[] = [
  { key: 'pick', label: 'Chọn', group: 1, pinned: true },
  { key: 'ngay', label: 'Ngày', group: 1 },
  { key: 'lot', label: 'Lô hàng', group: 1, pinned: true },
  // SIL-1413 (id 1813) supersession 2026-11-29 — the register's hide rule
  // ("tự ẩn cột nào toàn —") joins the name leaves: Khách hàng / Nhà máy /
  // Tuyến đường auto-hide while EVERY rendered lot leaves them blank (the
  // audit's named all-empty cases were NHÀ MÁY and TUYẾN ĐƯỜNG), returning
  // by themselves the moment one lot carries a name. NV phụ trách takes the
  // same rule when the team mode renders it. Money/fee/cont/date/action
  // leaves keep their designed faces (SIL-1081 / u14 AC-4 pins) and never
  // take part.
  { key: 'customer', label: 'Khách hàng', group: 1, autoHideWhenEmpty: true },
  { key: 'factory', label: 'Nhà máy', group: 1, autoHideWhenEmpty: true },
  { key: 'route', label: 'Tuyến đường', group: 1, autoHideWhenEmpty: true },
  { key: 'cont', label: 'Số cont', group: 2 },
  { key: 'contType', label: 'Loại cont', group: 2 },
  // SIL-944 (K9.19) — cột 'Thông số': the LCL container-params facts
  // ('Lẻ · Thu: 5T · Trả: 10T' + 'Ghép cước cùng Bill X', SIL-1094 theo
  // KB §6.3 K6.32) ride their OWN leaf
  // beside the container identity, fed by the wire's `lclParams`; FCL rows
  // keep it empty (absence is not data). SIL-1411 6a (design law 2026-09-29,
  // card 20260928_193): that emptiness is the auto-hide case — the leaf is a
  // pure-value column whose every FCL cell is blank, so while no lot carries
  // `lclParams` the column is a run of empty faces and stays OUT of the board
  // (see `hasData` below for why no other leaf joins it).
  { key: 'thongSo', label: 'Thông số', group: 2, autoHideWhenEmpty: true },
  { key: 'cuoc', label: 'Cước', group: 3, autoHideWhenEmpty: true },
  { key: 'lachHuyen', label: 'Lạch Huyện', group: 3, autoHideWhenEmpty: true },
  { key: 'phuPhi', label: 'Phụ phí', group: 3, autoHideWhenEmpty: true },
  { key: 'phatSinh', label: 'Phát sinh', group: 3, autoHideWhenEmpty: true },
  { key: 'tong', label: 'Tổng', group: 3 },
  { key: 'cshtHd', label: 'Số HĐ', group: 4, sub: 'Phí CSHT', short: 'CSHT', autoHideWhenEmpty: true },
  { key: 'cshtTien', label: 'Tiền', group: 4, sub: 'Phí CSHT', short: 'CSHT', autoHideWhenEmpty: true },
  { key: 'liftHd', label: 'Số HĐ', group: 4, sub: 'Phí nâng-cont / Lưu kho hàng lẻ', short: 'Nâng/Lưu kho', autoHideWhenEmpty: true },
  { key: 'liftTien', label: 'Tiền', group: 4, sub: 'Phí nâng-cont / Lưu kho hàng lẻ', short: 'Nâng/Lưu kho', autoHideWhenEmpty: true },
  { key: 'liftThucChi', label: 'Thực chi', group: 4, sub: 'Phí nâng-cont / Lưu kho hàng lẻ', short: 'Nâng/Lưu kho', autoHideWhenEmpty: true },
  { key: 'dropHd', label: 'Số HĐ', group: 4, sub: 'Phí hạ-cont / Phí bốc xếp', short: 'Hạ/Bốc xếp', autoHideWhenEmpty: true },
  { key: 'dropTien', label: 'Tiền', group: 4, sub: 'Phí hạ-cont / Phí bốc xếp', short: 'Hạ/Bốc xếp', autoHideWhenEmpty: true },
  { key: 'dropThucChi', label: 'Thực chi', group: 4, sub: 'Phí hạ-cont / Phí bốc xếp', short: 'Hạ/Bốc xếp', autoHideWhenEmpty: true },
  { key: 'khacHd', label: 'Số HĐ', group: 4, sub: 'Phí khác', short: 'Phí khác', autoHideWhenEmpty: true },
  { key: 'khacSoTien', label: 'Số tiền', group: 4, sub: 'Phí khác', short: 'Phí khác', autoHideWhenEmpty: true },
  { key: 'khacTenPhi', label: 'Tên phí', group: 4, sub: 'Phí khác', short: 'Phí khác', autoHideWhenEmpty: true },
  // SIL-876 — PHÍ KHÔNG HÓA ĐƠN tách đủ 5 cột (Wiki §8.1.3/§9.9): hai bên
  // Phí/Thực thu cho từng họ Ops, rồi Tên phí. AUI-04 (audit 2026-11-27):
  // the two bare 'Thực thu' twins name their Ops side — the picker listed
  // two identical labels and the grid header read ambiguous beside the
  // 'Phí GN/PS OP TC' siblings.
  { key: 'gnFee', label: 'Phí GN OP TC', group: 5, autoHideWhenEmpty: true },
  { key: 'gnPaid', label: 'Thực thu (GN OP TC)', group: 5, autoHideWhenEmpty: true },
  { key: 'psFee', label: 'Phí PS OP TC', group: 5, autoHideWhenEmpty: true },
  { key: 'psPaid', label: 'Thực thu (PS OP TC)', group: 5, autoHideWhenEmpty: true },
  { key: 'noInvTenPhi', label: 'Tên phí', group: 5, autoHideWhenEmpty: true },
  { key: 'tongTc', label: 'Tổng TC', group: 6 },
  { key: 'trangThai', label: 'Trạng thái', group: 6, pinned: true },
];

export interface DebitMergeGridProps {
  rows: DebitMergeItem[];
  /** useHiddenColumns storage key — each surface keeps its own choice. */
  storageKey: string;
  /** CUS team mode: appends the NV phụ trách column to group 1. */
  showCreator?: boolean;
  selection: ReadonlySet<number>;
  onSelectionChange: (id: number, next: boolean) => void;
  /** ShipmentDebitWorkspace's canLock law (ADMIN | ACCOUNTANT | CUS). */
  canLock: boolean;
  /** Server gate = office trio + CUS (SETTLEMENT_ROUND_ROLES, SIL-970).
   *  /shipments-debit passes true for CUS; the staff merge page's route
   *  guard is office-only, so it omits CUS by design. */
  canChooseDebit: boolean;
  /** SIL-866 (hotfix CR-009.1) — [Xuất Debit Note] rides THIS toolbar: the
   *  same gate as the issue endpoint (CUS | ACCOUNTANT | ADMIN). Absent →
   *  the surface carries no export step at all. */
  canExportDebitNote?: boolean;
  exportDebitPending?: boolean;
  lockPending?: boolean;
  onLockSelected: (shipmentIds: number[]) => void;
  onChooseDebit: (rows: DebitMergeItem[]) => void;
  /** SIL-866 — opens the preview Debit Note dialog over the current selection. */
  onExportDebitNote?: (rows: DebitMergeItem[]) => void;
  /** Row-identity click (the CUS page's Chốt giá bán drawer). */
  onOpenLot?: (row: DebitMergeItem) => void;
  /** The group-1 quick filters (Khách hàng / Tuyến đường), page-owned. */
  quickFilters?: React.ReactNode;
  /** SIL-923 — the post-lock slot of the toolbar. When EVERY picked lot is
   *  LOCKED, [Khóa lô] is replaced: the unlock trio (Quản trị · Giám đốc ·
   *  Kế toán — the /unlock route clearance) gets [Mở khóa lô]; everyone else
   *  gets the read-only [Đã khóa] face (spec alignment 24/11, item 11: NO
   *  ticketing flow — no đề nghị queue, direct unlock with reason + audit
   *  log only). Absent callbacks keep the retired disabled [Khóa lô] exactly
   *  as before. */
  canUnlock?: boolean;
  unlockPending?: boolean;
  onUnlockSelected?: (shipmentIds: number[]) => void;
  /** SIL-1142 — the surface's Tách nhóm entry (an UnmergeRevGroupAction the
   *  page builds from its own selection/group law), rendered beside the other
   *  selection actions. Absent → the surface carries no unmerge step (the
   *  CUS decision-toán grid keeps its per-lot cell entry instead). */
  toolbarUnmerge?: React.ReactNode;
}

/** Money-state cell (SIL-1081 K2.120, KB Ch.10 money law): null/absent →
 *  ghost '—' (chưa xác định — never an empty face, never a fabricated 0);
 *  0 → muted '0 ₫'; known → the house money face (SIL-1390, cùng loại
 *  SIL-1285): grouped digits + ' ₫' via formatCurrency. `warn` = the SIL-801 amber tone on
 *  a known NON-zero value (a settled 0 stays muted). `pending` = the SIL-883
 *  red: the money is saved but Kế toán chưa duyệt — the state beats both the
 *  zero mute and the amber (declared last in the CSS cascade). SIL-1072
 *  (K6.55) — a pending total is a PROVISIONAL total: the cell also carries
 *  the visible "tạm tính" tag so the number can never read as final
 *  (KB §6.3: chữ đỏ HOẶC ghi chú tạm tính — the cell wears both). */
function MoneyCell({ value, warn, mergeTag, pending }: {
  value: string | null | undefined;
  warn?: boolean;
  mergeTag?: { label: string; title: string } | null;
  pending?: boolean;
}) {
  const num = value == null || value === '' ? null : Number(value);
  if (num == null || !Number.isFinite(num)) {
    return <span className="debit-merge-money">—</span>;
  }
  return (
    <span className="debit-merge-money">
      <span
        className={`debit-merge-money__value${num === 0 ? ' debit-merge-money__zero' : ''}${num !== 0 && warn ? ' debit-merge-money__warn' : ''}${pending ? ' debit-merge-money__pending' : ''}`}
        title={pending ? PENDING_FEE_TIP : undefined}
      >
        {formatCurrency(num, { empty: '—' })}
      </span>
      {pending && (
        <span className="debit-merge-money__tentative" title={PENDING_FEE_TIP}>tạm tính</span>
      )}
      {mergeTag != null && (
        <span className="debit-merge-money__mergetag" title={mergeTag.title}>{mergeTag.label}</span>
      )}
    </span>
  );
}

/** SIL-1024 (K6.24) — giờ lưu (HH:MM, giờ Việt Nam) của một dòng phí chờ
 *  duyệt, rendered next to the fee name so kế toán đối soát được khoản phí
 *  được lưu lúc mấy giờ. Empty string on approved lines / without stamp. */
function pendingSavedAtSuffix(fee: { pending?: boolean; savedAt?: string | null }): string {
  if (fee.pending !== true || fee.savedAt == null || fee.savedAt === '') return '';
  const hhmm = formatVietnamDateTimeInput(fee.savedAt).slice(11, 16);
  return hhmm ? ` · ${hhmm}` : '';
}

/** One stacked fee line per invoiced chi-hộ row (money stays lot-level;
 *  several HĐ render as stacked lines inside the cell). A pending fee line
 *  (SIL-883 3.1) wears the red + the shared tooltip until duyệt — and the
 *  Tên-phí line carries the fee's giờ lưu (SIL-1024, K6.24). SIL-1465 — the
 *  hd mode names a phiếu-thu fee with the amber chip while its invoice is
 *  still pending (Số HĐ empty = Chờ đổi HĐ); after the convert the number
 *  reads normally and the chip disappears. The wire's isReceipt rides a
 *  local intersection until the shared fee schema carries the field. */
function FeeStack({ fees, mode }: {
  fees: Array<DebitMergeInvoiceFee & { isReceipt?: boolean | null }>;
  mode: 'hd' | 'amount' | 'actual' | 'name';
}) {
  if (fees.length === 0) return <span className="debit-merge-cell" />;
  return (
    <span className="debit-merge-cell debit-merge-cell--stack">
      {fees.map((fee, index) => (
        <span
          className={`debit-merge-cell__line${fee.pending ? ' debit-merge-cell__line--pending' : ''}`}
          key={`${fee.invoiceNumber ?? 'no-hd'}-${index}`}
          title={fee.pending ? PENDING_FEE_TIP : undefined}
        >
          {mode === 'hd' && (
            <>
              {fee.invoiceNumber ?? '—'}
              {fee.isReceipt && !fee.invoiceNumber && (
                <span
                  title="Chờ đổi hóa đơn"
                  style={{
                    display: 'inline-block',
                    marginLeft: 6,
                    padding: '1px 6px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 600,
                    lineHeight: '16px',
                    whiteSpace: 'nowrap',
                    background: '#fef3c7',
                    color: '#92400e',
                    border: '1px solid #fcd34d',
                  }}
                >
                  Phiếu thu
                </span>
              )}
            </>
          )}
          {mode === 'amount' && formatCurrency(Number(fee.amount), { empty: '—' })}
          {mode === 'actual' && (fee.actualAmount == null ? '' : formatCurrency(Number(fee.actualAmount), { empty: '—' }))}
          {mode === 'name' && <>{fee.feeName ?? '—'}{pendingSavedAtSuffix(fee)}</>}
        </span>
      ))}
    </span>
  );
}

const EMPTY_SET: ReadonlySet<number> = new Set();

/** SIL-912 — the lot-level money leaves. They render ONCE per lot, on the
 *  lot's FIRST container row; a continuation row keeps the cell EMPTY (a
 *  not-applicable face — the lot's money renders once above; KB Ch.10 '—'
 *  is the missing-DATA face, not this one), so the visible money column and
 *  the totals foot agree and splitting rows can never double the money. */
const LOT_MONEY_KEYS: Record<string, true> = {
  cuoc: true, lachHuyen: true, phuPhi: true, phatSinh: true, tong: true,
  cshtHd: true, cshtTien: true, liftHd: true, liftTien: true, liftThucChi: true,
  dropHd: true, dropTien: true, dropThucChi: true, khacHd: true, khacSoTien: true, khacTenPhi: true,
  gnFee: true, gnPaid: true, psFee: true, psPaid: true, noInvTenPhi: true, tongTc: true,
};

/** SIL-896 round 11 — one stacked money line per no-invoice fee of the
 *  family (Phí GN OP TC / Phí PS OP TC cells). QA build 2530c955 rejected
 *  the single aggregated cell (450.000₫ + 50.000₫ reading as one unnamed
 *  500.000₫): the cell now renders each fee's amount on its own line,
 *  positionally paired with the Tên phí stack, pending lines wearing the
 *  red. No fees of the family → the empty money cell (unknown, never a
 *  fabricated 0). */
function NoInvoiceFeeStack({ fees, side }: {
  fees: DebitMergeNoInvoice['fees'];
  side: 'gn' | 'ps';
}) {
  const lines = fees.filter((fee) => fee.side === side);
  if (lines.length === 0) return <span className="debit-merge-money" />;
  return (
    <span className="debit-merge-cell debit-merge-cell--stack">
      {lines.map((fee, index) => (
        <span
          className={`debit-merge-cell__line${fee.pending ? ' debit-merge-cell__line--pending' : ''}`}
          key={`${fee.name ?? 'khong-ten'}-${index}`}
          title={fee.pending ? PENDING_FEE_TIP : undefined}
        >
          {formatCurrency(Number(fee.amount), { empty: '—' })}
        </span>
      ))}
    </span>
  );
}

export function DebitMergeGrid({
  rows,
  storageKey,
  showCreator = false,
  selection = EMPTY_SET,
  onSelectionChange,
  canLock,
  canChooseDebit,
  canExportDebitNote,
  exportDebitPending = false,
  lockPending = false,
  onLockSelected,
  onChooseDebit,
  onExportDebitNote,
  onOpenLot,
  quickFilters,
  canUnlock = false,
  unlockPending = false,
  onUnlockSelected,
  toolbarUnmerge,
}: DebitMergeGridProps) {
  const columns = useMemo<GridColumnDef[]>(() => (
    showCreator
      ? [...BASE_COLUMNS.slice(0, 5), { key: 'creator', label: 'NV phụ trách', group: 1, autoHideWhenEmpty: true }, ...BASE_COLUMNS.slice(5)]
      : BASE_COLUMNS
  ), [showCreator]);
  // SIL-1413 (id 1813) D3 retest 30/11 (#13100) — pagination resolves BEFORE
  // the visibility hook: the empty-column law answers for the RENDERED rows
  // (column-visibility doc: "every rendered cell is empty"), and the board
  // pages client-side — a fee family carrying data only on page 3 must not
  // resurrect whole runs of empty faces on page 1.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEBIT_MERGE_PAGE_SIZES[0]);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => rows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [rows, safePage, pageSize],
  );
  // '' is absence, not data — the MoneyCell renders it as the '—' face
  // (SIL-1081), so a money leaf carries data only for a real value (the
  // zero string renders '0 ₫' and counts).
  const moneyCarries = (value: string | null | undefined) => value != null && value !== '';
  const columnsApi = useHiddenColumns({
    storageKey,
    columns,
    // SIL-1413 (id 1813) D3 ("ẩn cột all-empty", the register's named routes —
    // /accounting/ghep-bo-debit is one): the empty-column hide is DATA-governed
    // and beats a stored SHOW choice (a picker/preset click on the QA
    // workstation used to resurrect whole runs of empty faces).
    strictEmptyHide: true,
    // SIL-1411 6a (design law 2026-09-29 "a column with no value is not a
    // column — absence is not data", card 20260928_193): an empty column
    // stays OUT of the board and returns by itself the moment one lot carries
    // its value.
    // SIL-1413 (id 1813) supersession 2026-11-29 — hasData is REAL: it now
    // answers per leaf from the rendered rows instead of "true but Thông
    // số". Participants: the pure-absence leaves (Thông số + the name family
    // flagged above). D3 retest 29/11 (#12678) — the money/fee leaves join
    // the register's hide rule ("ẩn cột all-empty"): a leaf whose every lot
    // is null (or whose fee family carries no line) hides with the empty
    // column law and returns with the first real value. The SIL-1081 '—'
    // missing-data face and the SIL-896 empty-cell face stay the RENDERED
    // faces of a VISIBLE money column (u14 AC-4 pins both as rendered
    // states); totals (Tổng/Tổng TC), identity codes (Ngày/Số cont/Loại
    // cont) and action (Chọn/Trạng thái) leaves never take part.
    hasData: (column) => {
      switch (column.key) {
        case 'thongSo': return pageRows.some((lot) => lot.lclParams != null);
        case 'customer': return pageRows.some((lot) => Boolean((lot.customerName ?? '').trim()));
        case 'factory': return pageRows.some((lot) => Boolean((lot.factoryName ?? '').trim()));
        case 'route': return pageRows.some((lot) => Boolean((lot.routeName ?? '').trim()));
        case 'creator': return pageRows.some((lot) => Boolean((lot.creatorName ?? '').trim()));
        case 'cuoc': return pageRows.some((lot) => moneyCarries(lot.revenue.cuoc));
        case 'lachHuyen': return pageRows.some((lot) => moneyCarries(lot.revenue.lachHuyen));
        case 'phuPhi': return pageRows.some((lot) => moneyCarries(lot.revenue.phuPhi));
        case 'phatSinh': return pageRows.some((lot) => moneyCarries(lot.revenue.phatSinh));
        case 'cshtHd':
        case 'cshtTien': return pageRows.some((lot) => lot.chiHo.csht.length > 0);
        case 'liftHd':
        case 'liftTien':
        case 'liftThucChi': return pageRows.some((lot) => lot.chiHo.lift.length > 0);
        case 'dropHd':
        case 'dropTien':
        case 'dropThucChi': return pageRows.some((lot) => lot.chiHo.drop.length > 0);
        case 'khacHd':
        case 'khacSoTien':
        case 'khacTenPhi': return pageRows.some((lot) => lot.chiHo.other.length > 0);
        case 'gnFee': return pageRows.some((lot) => lot.noInvoice.fees.some((fee) => fee.side === 'gn'));
        case 'psFee': return pageRows.some((lot) => lot.noInvoice.fees.some((fee) => fee.side === 'ps'));
        case 'gnPaid': return pageRows.some((lot) => moneyCarries(lot.noInvoice.gnPaid));
        case 'psPaid': return pageRows.some((lot) => moneyCarries(lot.noInvoice.psPaid));
        case 'noInvTenPhi': return pageRows.some((lot) => lot.noInvoice.fees.length > 0);
        default: return true;
      }
    },
  });
  const visibleColumns = useMemo(
    () => columns.filter((column) => !columnsApi.isHidden(column.key)),
    [columns, columnsApi],
  );
  // Slice C saved views — session state only (no persistence layer this
  // slice); sits beside columnsApi.customized, never written to storage.
  const [columnPreset, setColumnPreset] = useState<DebitColumnPreset>('all');
  const applyColumnPreset = useCallback((preset: DebitColumnPreset) => {
    setColumnPreset(preset);
    if (preset === 'all') {
      columnsApi.showAll();
      return;
    }
    const keep = presetKeysFor(columns, preset);
    columnsApi.applyChoice(columns.filter((column) => !keep.has(column.key)).map((column) => column.key));
  }, [columns, columnsApi]);

  // SIL-912 — one DISPLAY row per container: a lot with N containers renders
  // N <tr>s (never merged into one stacked row); a container-less lot keeps
  // ONE row. Pagination, selection and the totals foot stay LOT-based —
  // pageRows remain lots, so none of their money math re-runs per container.
  const displayRows = useMemo(
    () => pageRows.flatMap((lot): { lot: DebitMergeItem; container: DebitMergeContainer | null; index: number }[] => (
      lot.containers.length === 0
        ? [{ lot, container: null, index: 0 }]
        : lot.containers.map((container, index) => ({ lot, container, index }))
    )),
    [pageRows],
  );

  // SIL-901 — the pick header carries the page select-all checkbox (short
  // label «Tất cả»): it picks/clears exactly the CURRENT page's rows, and its
  // checked/indeterminate state derives from the live selection so picking or
  // clearing one row re-syncs it. A partially-picked page shows the native
  // indeterminate dash (set on the DOM node — React has no prop for it).
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const pageSelectedCount = pageRows.reduce(
    (count, row) => count + (selection.has(row.shipmentId) ? 1 : 0),
    0,
  );
  const allPageSelected = pageRows.length > 0 && pageSelectedCount === pageRows.length;
  const somePageSelected = pageSelectedCount > 0 && pageSelectedCount < pageRows.length;
  useLayoutEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = somePageSelected;
  }, [somePageSelected, allPageSelected]);
  const toggleSelectAllPage = (next: boolean) => {
    for (const row of pageRows) onSelectionChange(row.shipmentId, next);
  };

  // SIL-891/SIL-897 (CR-010.1) — the sticky-left zone (group 1 through Loại
  // cont). Offsets are CUMULATIVE WIDTH SUMS of the sticky leaf cells, never
  // viewport deltas: a cell's width does not depend on the pane's
  // scrollLeft, so the docks are exact at rest AND while scrolled (the old
  // cell.left − table.left delta was poisoned by any measurement taken
  // mid-scroll — LOẠI CONT then slid over CƯỚC at rest, and a search typed
  // while scrolled left a white void where the 5 left columns were). Neighbours
  // share one accumulated boundary, so rounding can never open a slit between
  // sticky cells. The measure re-runs on EVERY commit — the table is
  // content-sized, so search text, filters, hide/show, the team toggle
  // (NV phụ trách) and page churn all reflow widths — and the
  // ResizeObserver covers post-commit growth (webfonts, image-less cells).
  const tableRef = useRef<HTMLTableElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const compactSticky = useMediaQuery(COMPACT_STICKY_MEDIA_QUERY);
  const phoneSticky = useMediaQuery(PHONE_STICKY_MEDIA_QUERY);
  // The measured pane-width band (debitMergeStickyBand): the dock yields to
  // a squeezed pane exactly as the media bands yield to a narrow window.
  // Whichever constraint is narrower wins — the viewport bands are a floor
  // the pane policy can only tighten.
  const [widthBand, setWidthBand] = useState<DebitStickyBand>('full');
  const fullStickyColumns = useMemo(() => visibleColumns.filter(isStickyColumn), [visibleColumns]);
  const stickyColumns = useMemo(() => {
    if (phoneSticky) return fullStickyColumns.filter((column) => PHONE_STICKY_KEYS[column.key]);
    if (compactSticky) return fullStickyColumns.filter((column) => COMPACT_STICKY_KEYS[column.key]);
    if (widthBand === 'phone') return fullStickyColumns.filter((column) => PHONE_STICKY_KEYS[column.key]);
    if (widthBand === 'compact') return fullStickyColumns.filter((column) => COMPACT_STICKY_KEYS[column.key]);
    if (widthBand === 'required') {
      // Contiguous prefix through the last REQUIRED key present (SIL-1379):
      // sticky offsets chain left→right, so a hole in the docked run would
      // misalign every later offset.
      let last = -1;
      fullStickyColumns.forEach((column, index) => {
        if (REQUIRED_STICKY_KEYS[column.key]) last = index;
      });
      return fullStickyColumns.slice(0, last + 1);
    }
    return fullStickyColumns;
  }, [fullStickyColumns, compactSticky, phoneSticky, widthBand]);
  const stickyKeySet = useMemo(() => new Set(stickyColumns.map((column) => column.key)), [stickyColumns]);
  // The measure() closure reads the LIVE sticky set through a ref — the
  // effect itself stays dep-free so no commit can render stale docks.
  const stickyColumnsRef = useRef(stickyColumns);
  stickyColumnsRef.current = stickyColumns;
  const fullStickyColumnsRef = useRef(fullStickyColumns);
  fullStickyColumnsRef.current = fullStickyColumns;
  const [stickyLefts, setStickyLefts] = useState<Record<string, number>>({});
  const stickyLastKey = stickyColumns.length > 0 ? stickyColumns[stickyColumns.length - 1]!.key : null;
  const stickyLeadingKey = useMemo(() => {
    const byGroup: Partial<Record<1 | 2, string>> = {};
    for (const column of stickyColumns) {
      const group = (column as GridColumnDef).group;
      if (group !== 1 && group !== 2) continue;
      if (byGroup[group] == null) byGroup[group] = column.key;
    }
    return byGroup;
  }, [stickyColumns]);
  // SIL-1379 (FIN-02, supersedes the CR-010.1 r10 reset) — a filter-driven
  // rows change PRESERVES the pane's horizontal scroll position. QA (29/11)
  // measured both debit views snapping scrollLeft 1000→0 on a search change,
  // dropping the operator's place among the right-side expense columns. The
  // r10 reset existed because a mid-table scrollLeft under the opaque sticky
  // dock read as "collapsed to 0 width"; the dock-width policy below now
  // guarantees the leading NGÀY·KHÁCH·NHÀ MÁY·TUYẾN·LOẠI CONT block stays
  // pinned at every pane width (and the measured offsets re-run on this same
  // commit), so the board re-enters wherever the operator left it with the
  // context columns still docked. The browser itself clamps scrollLeft when
  // a narrowed result set shortens the table. Identity-keyed by React: the
  // SAME rows array (pagination tap, toolbar re-render) never re-runs this.
  // SIL-1254 — the scrollport is the PANE (the board owns its horizontal
  // rail; the document never scrolls wide).
  // SIL-897 r9 — the no-truncate sweep: hide a scrolling header label while
  // its OWN glyph box straddles the dock edge (never a half-glyph label).
  // The cell box lies: a 955px group th keeps its centered label fully clear
  // of the dock while the box itself crosses the edge — hiding on the cell
  // box blanked a fully-visible 'PHÍ CHI HỘ (CÓ HÓA ĐƠN)'. Direct DOM
  // writes — a per-scroll-frame setState here would re-render the whole
  // grid. Dock cells are exempt (they ARE the zone); a fully swallowed label
  // stays put (the opaque dock covers it). Reads refs only, so the dep-free
  // layout effect and the scroll handler share one instance.
  // SIL-1180 — the SAME no-half-glyph law at the pane's RIGHT fold: at
  // scrollLeft=0 the CƯỚC PHẢI THU band straddled the fold and its centered
  // title read chopped mid-word ('CƯỚC PHẢI…') before any scroll. The fold
  // is the pane's VISIBLE right edge — rect.left + clientWidth, so a
  // classic vertical scrollbar narrows it correctly.
  const sweepHeadLabels = () => {
    const table = tableRef.current;
    const pane = paneRef.current;
    if (table == null || pane == null) return;
    const zoneEdge = table.querySelector<HTMLElement>('thead th[data-sticky-last]')
      ?.getBoundingClientRect().right
      ?? pane.getBoundingClientRect().left;
    // SIL-1254 — the fold is the pane scrollport's right edge (rect.left +
    // clientWidth, so a classic vertical scrollbar narrows it correctly):
    // the scroller box never moves with its own scrolled content, so the
    // edge stays exact at every scrollLeft.
    const foldEdge = pane.getBoundingClientRect().left + pane.clientWidth;
    for (const th of table.querySelectorAll('thead th:not([data-sticky])')) {
      const label = th.querySelector<HTMLElement>('.debit-merge__head-label');
      if (label == null) continue;
      const labelRect = label.getBoundingClientRect();
      const straddles = debitMergeHeadLabelOccluded(labelRect.left, labelRect.right, zoneEdge)
        || debitMergeHeadLabelOccluded(labelRect.left, labelRect.right, foldEdge);
      if (straddles) label.setAttribute('data-occluded', '');
      else label.removeAttribute('data-occluded');
    }
  };
  // SIL-1280 — the fold's flush law (the .debit-merge__fold overlay): the
  // right-edge cue says "more columns beyond", so it must vanish the moment
  // the board is scrolled flush and never show when the table fits. Direct
  // DOM write like the sweep — no re-render per scroll frame.
  const syncPaneFlush = () => {
    const pane = paneRef.current;
    if (pane == null) return;
    const atEnd = pane.scrollLeft + pane.clientWidth >= pane.scrollWidth - 1;
    pane.setAttribute('data-flush', atEnd ? 'true' : 'false');
  };
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    // SIL-1254 — the pane IS the horizontal scrollport (the board's rail);
    // its JSX onScroll feeds the occlusion sweep, so no manual listener is
    // bound here anymore.
    const measure = () => {
      const next: Record<string, number> = {};
      let acc = 0;
      for (const column of stickyColumnsRef.current) {
        // Fractional px on purpose: each dock is the RAW accumulated width
        // chain, so two neighbours share the exact same boundary value —
        // rounding per boundary drifts up to 0.5px per column and opens
        // sub-pixel slits the scrolled money bleeds through (SIL-897).
        next[column.key] = acc;
        const cell = table.querySelector<HTMLElement>(`thead th[data-col="${column.key}"]`);
        if (cell == null) continue;
        acc += cell.getBoundingClientRect().width;
      }
      // SIL-1180 R6 — the group-title sticky clamp rides the dock's PAINTED
      // right edge (data-sticky-last), not the leaf-width chain: measured on
      // staging the groups-row dock band paints ~24px wider than its leaf
      // column sum, so a leaf-chain clamp let the title straddle the painted
      // edge by ~16px and the sweep still hid it. Both ths are sticky at
      // left: stickyLefts, so their rects are scrollport-relative constants
      // (the dock never moves with content) — measure once per layout, not
      // per scroll frame. Set BEFORE the sweep so it reads post-clamp rects.
      const firstDock = table.querySelector<HTMLElement>('thead th[data-sticky]');
      const lastDock = table.querySelector<HTMLElement>('thead th[data-sticky-last]');
      if (firstDock != null && lastDock != null) {
        const dockW = lastDock.getBoundingClientRect().right - firstDock.getBoundingClientRect().left;
        table.style.setProperty('--debit-merge-dock-w', `${Math.max(0, dockW)}px`);
      }
      setStickyLefts((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((key) => prev[key] === next[key])) return prev;
        return next;
      });
      // SIL-897 r9 — the vertical pins are MEASURED row heights, never
      // hardcoded px: the rows render 28/29/28px while the old CSS pinned at
      // 0/31/60, so every vertically-pinned pane (any 20-row session) ran a
      // 3px slit between the group band and the sub band with scrolled body
      // rows bleeding through, and the sub labels read as sunk into the
      // column band. Tops ride the same measured-chain law as the lefts.
      // AUI-04 retest (28/11): the thead is TWO rows (groups → leaf) since
      // the subs row was removed, so the leaf pins one groups-row height
      // below the group band.
      const headRows = table.querySelectorAll('thead tr');
      const groupsH = headRows[0]?.getBoundingClientRect().height ?? 0;
      if (groupsH > 0) table.style.setProperty('--debit-merge-leaf-top', `${groupsH}px`);
      // Dock-width policy (debitMergeStickyBand): measure each band's zone
      // from its own leaf cells — a cell's width is layout, not docking, so
      // every candidate leaf is measurable in the thead whether docked or
      // not — and yield the dock to a pane too narrow for the full zone
      // (sidebar expanded), the way the media bands yield to a narrow
      // window. Guarded setters: a same-band measure never re-renders.
      const paneWidth = paneRef.current?.clientWidth ?? 0;
      const zoneWidth = (keys?: Record<string, true>): number => {
        let sum = 0;
        for (const column of fullStickyColumnsRef.current) {
          if (keys != null && !keys[column.key]) continue;
          const cell = table.querySelector<HTMLElement>(`thead th[data-col="${column.key}"]`);
          sum += cell?.getBoundingClientRect().width ?? 0;
        }
        return sum;
      };
      const band = debitMergeStickyBand(paneWidth, {
        full: zoneWidth(),
      });
      setWidthBand((prev) => (prev === band ? prev : band));
      sweepHeadLabels();
      syncPaneFlush();
    };
    measure();
    // jsdom (and engines without ResizeObserver) re-measure on commits only;
    // browsers get the live re-dock. The PANE rides the observer beside the
    // table: the table is content-sized, so toggling the sidebar resizes the
    // pane without moving the table — without the pane the dock would keep
    // a band measured against the wider pane.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    observer?.observe(table);
    const pane = paneRef.current;
    if (pane != null) observer?.observe(pane);
    return () => {
      observer?.disconnect();
    };
  });
  // Occlusion changes with scrollLeft — re-sweep per scroll frame (rAF
  // coalesced), not per commit.
  const scrollRafRef = useRef(0);
  const onPaneScroll = () => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      sweepHeadLabels();
      syncPaneFlush();
    });
  };
  /** Sticky dock props for a leaf cell (th/td) keyed by its column. */
  const stickyProps = (key: string): Record<string, unknown> => ({
    'data-sticky': '',
    style: { left: stickyLefts[key] ?? 0 },
    ...(key === stickyLastKey ? { 'data-sticky-last': '' } : {}),
  });

  // Totals foot (owner redesign 23/10 law — a settlement board MUST show its
  // totals): the sums EQUAL the rendered page's money cells (knowns-sum; a
  // column with no known value reads '—', never a fabricated 0). The Tổng TC
  // sum carries the SIL-801 amber tone when known and non-zero.
  const pageTotals = useMemo(() => {
    const sumKnown = (pick: (row: DebitMergeItem) => string | null): string | null => {
      let sum = 0;
      let any = false;
      for (const row of pageRows) {
        const raw = pick(row);
        if (raw != null && raw !== '') {
          const num = Number(raw);
          if (Number.isFinite(num)) {
            any = true;
            sum += num;
          }
        }
      }
      return any ? String(sum) : null;
    };
    return {
      cuoc: sumKnown((row) => row.revenue.cuoc),
      lachHuyen: sumKnown((row) => row.revenue.lachHuyen),
      phuPhi: sumKnown((row) => row.revenue.phuPhi),
      phatSinh: sumKnown((row) => row.revenue.phatSinh),
      tong: sumKnown((row) => row.revenue.tong),
      tongTc: sumKnown((row) => row.control.tongTc),
    };
  }, [pageRows]);

  const selectedRows = rows.filter((row) => selection.has(row.shipmentId));
  const unlockedSelected = selectedRows.filter((row) => row.control.lockStatus !== 'LOCKED');
  const incompleteLabels = unlockedSelected
    .map((row) => row.billOrBookNumber || `#${row.shipmentId}`)
    .slice(0, 3);
  // SIL-883 (3.2) — HARD-BLOCK: a selected lot still carrying ≥1 saved fee
  // awaiting Kế toán duyệt blocks all three money actions (FE mirrors the
  // BE guards' 409); the count drops to 0 the moment duyệt/từ chối lands.
  const pendingSelected = selectedRows.find((row) => (row.control.pendingFeeCount ?? 0) > 0);
  const pendingFeeReason = (actionLabel: string): string | null => (pendingSelected == null ? null
    : `Không thể ${actionLabel}: Lô ${pendingSelected.billOrBookNumber || `#${pendingSelected.shipmentId}`} còn ${pendingSelected.control.pendingFeeCount} khoản chi phí chưa được Kế toán duyệt.`);
  const lockDisabledReason = lockPending
    ? 'Đang khóa lô…'
    : !canLock
      ? 'Cần quyền khóa lô hàng.'
      : selectedRows.length === 0
        ? 'Chọn ít nhất một lô chưa khóa.'
        : unlockedSelected.length === 0
          ? 'Các lô đã chọn đều đã khóa.'
          : pendingFeeReason('khóa lô');
  // SIL-923 — the post-lock slot: once EVERY picked lot is LOCKED the lock
  // button is replaced by the forward path — [Mở khóa lô] for the unlock trio
  // (the /unlock route clearance), a read-only [Đã khóa] face for everyone
  // else (24/11 ruling, item 11: no đề nghị ticketing — the trio unlocks
  // directly with a required reason + audit log).
  const allSelectedLocked = selectedRows.length > 0 && unlockedSelected.length === 0;
  const showUnlockSlot = allSelectedLocked && canUnlock && onUnlockSelected != null;
  const unlockDisabledReason = showUnlockSlot && unlockPending ? 'Đang mở khóa lô…' : null;
  const chooseDebitDisabledReason = !canChooseDebit
    ? 'Tài khoản không có quyền chọn Debit.'
    : selectedRows.length === 0
      ? 'Chọn ít nhất một lô.'
      : pendingSelected != null
        ? pendingFeeReason('chọn Debit')
        : unlockedSelected.length > 0
          ? `Chọn Debit cần lô đã hoàn tất chi phí (đã khóa): ${incompleteLabels.join(', ')}`
          : null;
  // SIL-866 — the export step of the accountant chain (Khóa lô → Chọn Debit
  // → Xuất Debit Note): gated like the issue endpoint; the selection scopes
  // the preview's đợt picker the way the chot-debit board's did.
  const exportDisabledReason = canExportDebitNote !== true
    ? 'Tài khoản không có quyền xuất Debit Note.'
    : exportDebitPending
      ? 'Đang xuất…'
      : selectedRows.length === 0
        ? 'Chọn ít nhất một lô.'
        : pendingFeeReason('xuất Debit Note');

  // 28/11 audit — the selection actions render TWICE: in the toolbar and in
  // the floating bulk bar that appears while rows are picked. The id scope
  // keeps every DisabledActionTip description id unique per mount.
  const renderSelectionActions = (idScope: '' | 'bulk') => {
    const tipId = (name: string) => `debit-merge-${idScope}${idScope === '' ? '' : '-'}${name}`;
    return (
      <>
          {showUnlockSlot && onUnlockSelected != null ? (
            <DisabledActionTip id={tipId('unlock')} reason={unlockDisabledReason}>
              <button
                type="button"
                className="debit-merge__action"
                aria-disabled={unlockDisabledReason != null || undefined}
                onClick={() => { if (unlockDisabledReason == null) onUnlockSelected(selectedRows.map((row) => row.shipmentId)); }}
              >
                Mở khóa lô
              </button>
            </DisabledActionTip>
          ) : allSelectedLocked ? (
            <span
              // 24/11 ruling (item 11): roles without unlock clearance see the
              // read-only locked face — no đề nghị flow, direct unlock by the
              // trio only.
              className="debit-merge__action debit-merge__action--locked-state"
              aria-disabled="true"
              title="Liên hệ Kế toán hoặc Quản trị viên để mở khóa nếu cần điều chỉnh"
            >
              Đã khóa
            </span>
          ) : (
            <DisabledActionTip id={tipId('lock')} reason={lockDisabledReason}>
              <button
                type="button"
                className="debit-merge__action"
                aria-disabled={lockDisabledReason != null || undefined}
                onClick={() => { if (lockDisabledReason == null) onLockSelected(unlockedSelected.map((row) => row.shipmentId)); }}
              >
                Khóa lô
              </button>
            </DisabledActionTip>
          )}
          <DisabledActionTip id={tipId('choose')} reason={chooseDebitDisabledReason}>
            <button
              type="button"
              className="debit-merge__action debit-merge__action--primary"
              aria-disabled={chooseDebitDisabledReason != null || undefined}
              onClick={() => { if (chooseDebitDisabledReason == null) onChooseDebit(selectedRows); }}
            >
              Chọn Debit
            </button>
          </DisabledActionTip>
          {/* SIL-1416 (BUG-06) — the action RENDERS for every role with its
              disabled-reason tooltip (3-action toolbar law; Folio §6.3 names
              Lock for both roles and stays silent on Export's role — ruling
              29/11 assigns it per the issue endpoint, CUS like Accounting).
              A role without the clearance reads the role reason; the click
              stays guarded by the reason. */}
          <DisabledActionTip id={tipId('export')} reason={exportDisabledReason}>
            <button
              type="button"
              className="debit-merge__action"
              aria-disabled={exportDisabledReason != null || undefined}
              onClick={() => { if (exportDisabledReason == null) onExportDebitNote?.(selectedRows); }}
            >
              {exportDebitPending ? 'Đang xuất…' : 'Xuất Debit Note'}
            </button>
          </DisabledActionTip>
      </>
    );
  };

  return (
    <div className="debit-merge" data-component="debit-merge-grid">
      <div className="debit-merge__toolbar">
        <div className="debit-merge__filters" data-testid="debit-merge-quick-filters">{quickFilters}</div>
        <div className="debit-merge__toolbar-actions">
          {/* Spec alignment 24/11 (item 13): the selection count stays visible
              while picking so Kế toán kiểm soát chính xác phạm vi thao tác. */}
          {selectedRows.length > 0 && (
            <span className="debit-merge__picked-count" role="status">
              Đã chọn {selectedRows.length} lô
            </span>
          )}
          {/* SIL-1142 — the page-owned Tách nhóm entry (UnmergeRevGroupAction)
              rides beside the other selection actions; null on surfaces that
              keep their own entry. */}
          {toolbarUnmerge}
          {renderSelectionActions('')}
          {/* Slice C (AstraQA2 28/11) — saved column views beside the
              picker: one tap narrows the 3,249px board to a task view;
              'Tất cả' restores the full set. */}
          <div className="debit-merge__presets" role="group" aria-label="Chế độ xem cột">
            {DEBIT_COLUMN_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                className={`debit-merge__preset${columnPreset === preset.key ? ' debit-merge__preset--active' : ''}`}
                aria-pressed={columnPreset === preset.key}
                onClick={() => applyColumnPreset(preset.key)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {/* CR-010.1 (SIL-900, Spec §10.7.4) — ONE dropdown trigger on the
              filter row; never the raw checkbox panel inline in the toolbar. */}
          <ColumnPicker
            variant="dropdown"
            /* AUI-04 (audit 2026-11-27): the picker's label-only list shows
               the short qualifier with the leaf label — the table keeps the
               short leaf headers (the stacked qualifier disambiguates
               in-table since the subs row was removed). */
            columns={columns.map((column) => (column.short ? { ...column, label: `${column.short} · ${column.label}` } : column))}
            hidden={columnsApi.hidden}
            customized={columnsApi.customized}
            onToggle={columnsApi.toggle}
            onReset={columnsApi.reset}
            onShowAll={columnsApi.showAll}
          />
        </div>
      </div>
      {/* 28/11 staging audit — the floating bulk bar: while ≥1 lot is picked
          the page's selection actions stay reachable at the viewport bottom,
          so a reviewer who ticked rows deep in the 3,249px board never has to
          scroll back to the toolbar to act. The count and the SAME lock /
          unlock / Chọn Debit / Xuất cluster ride it; Tách nhóm and the column
          presets stay toolbar-only (single-mount components). */}
      {selectedRows.length > 0 && (
        <div className="debit-merge__bulkbar" role="toolbar" aria-label="Thao tác hàng loạt cho các lô đã chọn" data-testid="debit-merge-bulkbar">
          <span className="debit-merge__picked-count">Đã chọn {selectedRows.length} lô</span>
          {renderSelectionActions('bulk')}
        </div>
      )}
      <div className="debit-merge__pane-wrap">
        <div className="debit-merge__pane" ref={paneRef} onScroll={onPaneScroll}>
          <table className="debit-merge__table" ref={tableRef}>
          <thead>
            <tr className="debit-merge__groups-row">
              {([1, 2, 3, 4, 5, 6] as const).map((group) => {
                const leaves = visibleColumns.filter((column) => column.group === group);
                if (leaves.length === 0) return null;
                // Groups 1+2 sit inside the sticky zone (SIL-891), but a band
                // th may only PIN across leaves that are THEMSELVES docked:
                // a colSpan cell pinned across a partially-docked group
                // paints past the dock's edge (data-sticky-last) and covers
                // the scrolled money headers beside it — the CONTAINER band
                // rode over CƯỚC PHẢI THU at the required band (QA 01/12),
                // where the dock stops at Loại cont while Thông số scrolls.
                // A pinned cell also lays out over consecutive leaf columns,
                // so it can only span a CONTIGUOUS PREFIX of the group's
                // leaves: scattered docks (compact/phone keep Số cont while
                // middle group-1 leaves scroll) and single-leaf prefixes
                // stay unpinned — the whole band scrolls and its title
                // rides the SIL-1180 R6 dock-edge clamp instead.
                const leadingKey = group === 1 || group === 2 ? stickyLeadingKey[group] : undefined;
                let pinned: { span: number; left: number } | null = null;
                if (leadingKey != null) {
                  let prefix = 0;
                  while (prefix < leaves.length && stickyKeySet.has(leaves[prefix]!.key)) prefix += 1;
                  const scattered = leaves.slice(prefix).some((column) => stickyKeySet.has(column.key));
                  if (!scattered && prefix >= 2) {
                    pinned = { span: prefix, left: stickyLefts[leadingKey] ?? 0 };
                  }
                }
                if (pinned == null) {
                  return (
                    <th key={group} colSpan={leaves.length} scope="colgroup" className="debit-merge__group">
                      <span className="debit-merge__head-label">{GROUP_HEADERS[group]}</span>
                    </th>
                  );
                }
                return (
                  <Fragment key={group}>
                    <th
                      colSpan={pinned.span}
                      scope="colgroup"
                      className="debit-merge__group"
                      data-sticky=""
                      style={{ left: pinned.left }}
                    >
                      <span className="debit-merge__head-label">{GROUP_HEADERS[group]}</span>
                    </th>
                    {/* The group's scrolling tail: same band face (the 2px
                        bottom border stays continuous), no label — the leaf
                        headers beneath carry the identity. */}
                    {pinned.span < leaves.length && (
                      <th colSpan={leaves.length - pinned.span} scope="colgroup" className="debit-merge__group" />
                    )}
                  </Fragment>
                );
              })}
            </tr>
            <tr>
              {visibleColumns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  data-col={column.key}
                  className={`debit-merge-col--${column.key}`}
                  {...(stickyKeySet.has(column.key) ? stickyProps(column.key) : {})}
                >
                  {column.key === 'pick' ? (
                    <label
                      className="debit-merge__pick-all"
                      // The tooltip states the exact page scope so no one
                      // expects later pages to be picked implicitly. The
                      // header carries no visible word — the checkbox alone
                      // carries the meaning; the accessible name stays short.
                      title="Chọn tất cả các lô trên trang hiện tại"
                    >
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        aria-label="Tất cả"
                        checked={allPageSelected}
                        disabled={pageRows.length === 0}
                        onChange={(event) => toggleSelectAllPage(event.target.checked)}
                      />
                    </label>
                  ) : (
                    <span className="debit-merge__head-label">
                      {column.label}
                      {column.group === 4 && column.sub != null && (
                        <span className="debit-merge__head-qual">{SUB_QUALIFIERS[column.sub] ?? column.sub}</span>
                      )}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayRows.map(({ lot, container, index }) => {
              const isSelected = selection.has(lot.shipmentId);
              // SIL-876 — mã nội bộ SHP-* không bao giờ ra màn hình: nhãn lô
              // là Số Bill/Booking, thiếu thì '#id' (trên grid này bill/booking
              // là định danh khách hàng thấy).
              const lotLabel = lot.billOrBookNumber || `#${lot.shipmentId}`;
              const mergeTag = lot.revGroupId != null && (lot.revGroupOrder ?? 1) > 1 && lot.revenue.cuocReason
                ? { label: MERGE_TAG_LABEL, title: lot.revenue.cuocReason }
                : null;
              const renderCell = (key: string) => {
                // SIL-912 — lot-level money renders once, on the lot's FIRST
                // container row; a continuation row keeps the cell EMPTY (a
                // not-applicable face — KB Ch.10 '—' is the missing-DATA
                // face, not this one), so the visible column and the totals
                // foot stay equal and the split can never double the money.
                if (index > 0 && LOT_MONEY_KEYS[key]) return <td key={key} data-col={key} />;
                switch (key) {
                  // KB §10.8.4 (24/11): the house date law is DD/MM/YYYY —
                  // the raw ISO date never reaches the cell.
                  case 'ngay': return <td key={key} data-col={key}>{lot.deliveryDate ? formatISODate(lot.deliveryDate) : ''}</td>;
                  case 'lot':
                    return (
                      <td key={key} data-col={key} className="debit-merge-cell--lot">
                        {onOpenLot != null ? (
                          <button type="button" className="debit-merge__lot-link" onClick={() => onOpenLot(lot)} aria-label={`Mở lô ${lotLabel}`}>{lotLabel}</button>
                        ) : lotLabel}
                        {/* CR-011.2 Q6 — the lot's live KẸP pair chip. The chip
                            states the pairing fact only: trip_pairs row ids are
                            internal keys, never user-facing text. */}
                        {lot.pairId != null && (
                          <span className="debit-merge-pair-chip" title="Các lô của bill này ghép chung một lệnh xe (Kẹp)">Ghép cước cùng Bill</span>
                        )}
                      </td>
                    );
                  // SIL-1413 (id 1813) supersession 2026-11-29 — the four
                  // free-text name cells cut at 200px (CSS below) and carry
                  // the FULL value in their title tooltip (SIL-467 factories
                  // pattern).
                  case 'customer': return <td key={key} data-col={key} title={lot.customerName ?? undefined}>{lot.customerName ?? ''}</td>;
                  case 'factory': return <td key={key} data-col={key} title={lot.factoryName ?? undefined}>{lot.factoryName ?? ''}</td>;
                  case 'route': return <td key={key} data-col={key} title={lot.routeName ?? undefined}>{lot.routeName ?? ''}</td>;
                  case 'creator': return <td key={key} data-col={key} title={lot.creatorName ?? undefined}>{lot.creatorName ?? ''}</td>;
                  case 'cont':
                    // SIL-912 — mỗi container một dòng RIÊNG: ô này chỉ bao
                    // giờ mang đúng MỘT số cont (không còn stack, không nén).
                    return <td key={key} data-col={key}>{container == null ? '—' : container.containerNumber ?? '—'}</td>;
                  case 'contType':
                    return <td key={key} data-col={key}>{container?.containerType ?? ''}</td>;
                  case 'thongSo': {
                    // SIL-944 (K9.19) — the dedicated container-params cell:
                    // the LCL label + the 'Ghép cước cùng Bill X' note
                    // (SIL-1094, KB §6.3 K6.32), rendered
                    // once per LOT on its first container row (a continuation
                    // row keeps the cell empty). FCL/ungrouped → empty cell.
                    const params = index === 0 ? lot.lclParams : undefined;
                    if (params == null) return <td key={key} data-col={key} />;
                    return (
                      <td key={key} data-col={key} className="debit-merge-cell--thongso">
                        <span className="debit-merge-cell debit-merge-cell--stack">
                          <span className="debit-merge-cell__line">{params.label}</span>
                          {params.ghepCungRef != null && (
                            <span className="debit-merge-cell__line">{`Ghép cước cùng Bill ${params.ghepCungRef}`}</span>
                          )}
                        </span>
                      </td>
                    );
                  }
                  case 'cuoc': return <td key={key} data-col={key}><MoneyCell value={lot.revenue.cuoc} mergeTag={mergeTag} /></td>;
                  case 'lachHuyen': return <td key={key} data-col={key}><MoneyCell value={lot.revenue.lachHuyen} /></td>;
                  case 'phuPhi': return <td key={key} data-col={key}><MoneyCell value={lot.revenue.phuPhi} /></td>;
                  case 'phatSinh': return <td key={key} data-col={key}><MoneyCell value={lot.revenue.phatSinh} /></td>;
                  case 'tong': return <td key={key} data-col={key}><MoneyCell value={lot.revenue.tong} /></td>;
                  case 'cshtHd': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.csht} mode="hd" /></td>;
                  case 'cshtTien': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.csht} mode="amount" /></td>;
                  case 'liftHd': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.lift} mode="hd" /></td>;
                  case 'liftTien': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.lift} mode="amount" /></td>;
                  case 'liftThucChi': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.lift} mode="actual" /></td>;
                  case 'dropHd': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.drop} mode="hd" /></td>;
                  case 'dropTien': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.drop} mode="amount" /></td>;
                  case 'dropThucChi': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.drop} mode="actual" /></td>;
                  case 'khacHd': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.other} mode="hd" /></td>;
                  case 'khacSoTien': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.other} mode="amount" /></td>;
                  case 'khacTenPhi': return <td key={key} data-col={key}><FeeStack fees={lot.chiHo.other} mode="name" /></td>;
                  case 'gnFee': return <td key={key} data-col={key}><NoInvoiceFeeStack fees={lot.noInvoice.fees} side="gn" /></td>;
                  case 'gnPaid': return <td key={key} data-col={key}><MoneyCell value={lot.noInvoice.gnPaid} pending={lot.noInvoice.gnPaidPending} /></td>;
                  case 'psFee': return <td key={key} data-col={key}><NoInvoiceFeeStack fees={lot.noInvoice.fees} side="ps" /></td>;
                  case 'psPaid': return <td key={key} data-col={key}><MoneyCell value={lot.noInvoice.psPaid} pending={lot.noInvoice.psPaidPending} /></td>;
                  case 'noInvTenPhi':
                    return (
                      <td key={key} data-col={key}>
                        {lot.noInvoice.fees.length === 0
                          ? <span className="debit-merge-cell" />
                          : (
                            <span className="debit-merge-cell debit-merge-cell--stack">
                              {lot.noInvoice.fees.map((fee, feeIndex) => (
                                <span
                                  className={`debit-merge-cell__line${fee.pending ? ' debit-merge-cell__line--pending' : ''}`}
                                  key={`${fee.name ?? 'khong-ten'}-${feeIndex}`}
                                  title={fee.pending ? PENDING_FEE_TIP : undefined}
                                >
                                  {fee.name ?? '—'}{pendingSavedAtSuffix(fee)}
                                </span>
                              ))}
                            </span>
                          )}
                      </td>
                    );
                  // SIL-1072 (K6.55) — a lot with fees awaiting Kế toán duyệt
                  // shows a PROVISIONAL total: the pendingFeeCount gate (the
                  // same count the lock guard 409s on) drives the red tone
                  // and the visible "tạm tính" tag on the cell.
                  case 'tongTc': return <td key={key} data-col={key}><MoneyCell value={lot.control.tongTc} warn pending={(lot.control.pendingFeeCount ?? 0) > 0} /></td>;
                  case 'pick':
                    // CR-010.1 (SIL-901) — the pick rides the FIRST (sticky)
                    // column; Trạng thái keeps the lock chip only. The three
                    // money actions keep their hard-block law (SIL-883)
                    // regardless of how many lots are picked. SIL-912: the
                    // checkbox repeats on every container row of the lot but
                    // stays bound to the LOT — one tap flips all of them.
                    return (
                      <td key={key} data-col={key} className="debit-merge-cell--pick">
                        <label className="debit-merge__pick">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={(event) => onSelectionChange(lot.shipmentId, event.target.checked)}
                            aria-label={`Chọn lô ${lotLabel}`}
                          />
                        </label>
                      </td>
                    );
                  case 'trangThai':
                    return (
                      <td key={key} data-col={key} className="debit-merge-cell--status">
                        <span className={`debit-merge__lock-state${lot.control.lockStatus === 'LOCKED' ? ' debit-merge__lock-state--locked' : ''}`}>
                          {lot.control.lockStatus === 'LOCKED' ? 'Đã khóa' : 'Mở'}
                        </span>
                      </td>
                    );
                  default: return <td key={key} data-col={key} />;
                }
              };
              return (
                <tr key={`${lot.shipmentId}:${container?.id ?? 'lot'}`} className="debit-merge__row" data-shipment-id={lot.shipmentId}>
                  {visibleColumns.map((column) => {
                    const cell = renderCell(column.key);
                    if (!stickyKeySet.has(column.key)) return cell;
                    return cloneElement(cell, stickyProps(column.key));
                  })}
                </tr>
              );
            })}
            {pageRows.length === 0 && (
              <tr><td colSpan={visibleColumns.length} className="debit-merge__empty">Không có lô nào khớp bộ lọc hiện tại.</td></tr>
            )}
          </tbody>
          <tfoot>
            <tr className="debit-merge__totals-row" aria-label="Tổng cộng trang">
              {visibleColumns.map((column) => {
                const total = pageTotals[column.key as keyof typeof pageTotals];
                const isMoney = total !== undefined;
                return (
                  <td
                    key={column.key}
                    data-col={column.key}
                    className={`debit-merge__totals-cell debit-merge__totals-cell--${column.key}${column.key === 'tongTc' && total != null && Number(total) !== 0 ? ' debit-merge__totals-cell--warn' : ''}`}
                    {...(stickyKeySet.has(column.key) ? stickyProps(column.key) : {})}
                  >
                    {isMoney ? (total == null ? '—' : formatCurrency(Number(total), { empty: '—' })) : column.key === 'lot' ? 'Tổng cộng' : ''}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        </table>
        </div>
        {/* SIL-1280 — the right fold cue (see .debit-merge__fold): hidden by
            data-flush the scroll handler flips at the scroll end. */}
        <div className="debit-merge__fold" aria-hidden="true" />
      </div>
      <Pagination
        page={safePage}
        totalPages={totalPages}
        totalItems={rows.length}
        pageSize={pageSize}
        onChange={setPage}
        pageSizeOptions={DEBIT_MERGE_PAGE_SIZES}
        onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
      />
    </div>
  );
}
