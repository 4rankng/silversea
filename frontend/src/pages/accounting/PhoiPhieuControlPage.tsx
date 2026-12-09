import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { randomId } from "../../lib/random-id";
import { LedgerRecordList, type LedgerRecord } from '../../components/shared/LedgerRecordList';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { SkeletonTable } from '../../components/shared';
import { ReceiptText } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Role } from '@tingting/shared';
import { listPhoiPhieuRows, listPhoiPhieuStk, updatePhoiPhieuAccountantNote, type PhoiPhieuRow, type ChiHoConfirmation } from '../../api/phoiPhieuClient';
import { qk } from '../../api/keys';
import { useAuth } from '../../hooks/useAuth';
import { PhoiPhieuReportSection } from './PhoiPhieuControlPage.reports';
import { formatCurrency, formatDate, formatMoney, formatTonnage, formatWeight, businessDateISO } from '../../lib/format';
import { billBookingReference } from '../../lib/business-reference';
import { PageHeader } from '../../components/UI';
import { Money } from '../../components/shared/Money';
import { FilterDropdown } from '../../components/FilterDropdown';
import { ColumnMiniFilter, DateRangeFields, EmptyState, FilterBar, UuiSelectField } from '../../design-system';
import { PhoiPhieuChiHoDialog } from '../../features/accounting/PhoiPhieuChiHoDialog';
import { PhoiPhieuInvoiceCell, phoiChiHoFeeLabel, phoiPayoutEligibilityFace } from '../../features/accounting/PhoiPhieuInvoiceCell';
import {
  PhoiPhieuVoucherPreviewDrawer,
  phoiPhieuVoucherPreviewLines,
} from '../../features/accounting/PhoiPhieuVoucherPreviewDrawer';
import { ExpenseCreateDrawer } from '../../features/expense-accounting/ExpenseCreateDrawer';
import { expenseAccountingClient } from '../../api/expenseAccountingClient';
import { OpsExpenseNoteLines } from '../../features/dispatch/components/OpsExpenseNoteLines';
import { OpsNoteClamp } from './OpsNoteClamp';
import { PhoiPhieuTienDuongDialog } from '../../features/accounting/PhoiPhieuTienDuongDialog';
import { INTERACTIVE, useTableRowSelection } from '../../hooks/useTableRowSelection';
import { useHiddenColumns } from '../../hooks/useHiddenColumns';
import type { LedgerColumn } from '../../lib/column-visibility';
import { PhoiPhieuTruckAssignments } from '../../features/accounting/PhoiPhieuTruckAssignments';
import { UnattachedTripsTable } from '../../features/shipments/debit/ShipmentDebitTables.unattached';
import './PhoiPhieuControlPage.css';

const TRIP_STATUS_OPTIONS = [
  { value: '', label: 'Tất cả' },
  { value: 'CREATED', label: 'Đã tạo chuyến' },
  { value: 'IN_TRANSIT', label: 'Đang chạy' },
  { value: 'COMPLETED', label: 'Đã hoàn thành' },
];

const STATUS_LABELS: Record<string, string> = {
  CREATED: 'Đã tạo chuyến', IN_TRANSIT: 'Đang chạy', COMPLETED: 'Đã hoàn thành',
  // CR12-02 (SIL-1463) — the enum's fourth value (backend/src/db/schema/_enums.ts
  // tripStatusEnum) printed raw 'CANCELED' in the status cell; every status
  // carries its Vietnamese label, never the raw enum.
  CANCELED: 'Đã hủy',
};

const money = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? 'Chưa xác định' : <Money value={value} />;

/** Normalized "contains" for the column mini-filters: case-folded and
 *  Vietnamese-diacritic-folded, so "kh binh" finds "KH Bình" and "51a" finds
 *  "51A-1". */
function foldQuery(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

/** The board's binary phoi state: the day the paper was taken on the desktop
 *  detail dialog is what "đã nhận phơi" means; the free-text take status is
 *  ride-along detail, never a second state machine. */
function phoiStateOf(row: PhoiPhieuRow): string {
  return row.phoiTakenDate ? 'Đã nhận phơi' : 'Chưa nhận phơi';
}

function phoiStatusLine(row: PhoiPhieuRow): string {
  const status = row.phoiTakeStatus?.trim();
  return `Phơi: ${phoiStateOf(row)}${status ? ` · ${status}` : ''}`;
}

/** CR12-03 (SIL-1464) — one board cell of the accountant's OWN note: an
 *  always-visible inline input for write-capable roles (save on blur/Enter,
 *  the PhoiPhieuInvoiceCell shape), plain text for read-only roles. Saving
 *  disables the input; success invalidates the rows family so the refetch is
 *  the truth; a failure surfaces on the board's status line and keeps the
 *  draft. The endpoint writes ONLY trip_financial_state.phoi_accountant_note —
 *  the dispatch notes are unreachable from here. */
function PhoiPhieuAccountantNoteCell({ row, canEdit, onActionError }: {
  row: PhoiPhieuRow;
  canEdit: boolean;
  onActionError: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(row.accountantNote ?? '');
  const [saving, setSaving] = useState(false);
  // The refetch after a save (or a colleague's edit landing through another
  // surface) is the truth — re-sync the draft so stale local text can never
  // be re-committed over it.
  useEffect(() => {
    setDraft(row.accountantNote ?? '');
  }, [row.tripId, row.accountantNote]);

  if (!canEdit) {
    const saved = row.accountantNote?.trim();
    return <span className="ppc-line">{saved || '—'}</span>;
  }

  async function commit() {
    if (saving) return;
    const next = draft.trim();
    if (next === (row.accountantNote ?? '').trim()) return;
    setSaving(true);
    try {
      await updatePhoiPhieuAccountantNote(row.tripId, { note: next === '' ? null : next }, randomId());
      await queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll });
    } catch (saveError) {
      onActionError(saveError instanceof Error && saveError.message
        ? saveError.message
        : 'Không lưu được ghi chú kế toán.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <input
      className="ppc-accountant-note-input"
      value={draft}
      aria-label={`Ghi chú kế toán ${billBookingReference(row.billOrBooking)}`}
      placeholder="Ghi chú kế toán"
      disabled={saving}
      title="Ghi chú riêng của kế toán — không đổi ghi chú Điều vận"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

// SIL-763 (id 884) — Cảnh báo 4 ngày (KB Chương 6, bảng Kiểm soát phơi phiếu):
// một chuyến đã vận chuyển từ 4 ngày trở lên mà kế toán chưa tích "Đã nhận
// phơi" thì cột Ghi chú tự hiện chữ đỏ "Phơi chưa được nhận". Tích nhận phơi
// (lưu ngày lấy phơi ở hộp thoại chi tiết) xóa cảnh báo ngay qua invalidate.
export const PHOI_NOT_RECEIVED_AFTER_DAYS = 4;
export const PHOI_NOT_RECEIVED_LABEL = 'Phơi chưa được nhận';

/** SIL-783 (id 906) — the overdue AGE in calendar days (transport day →
 *  today), or null when the trip must not warn: POD ticked, unparsable day,
 *  or inside the 3-day window. The warning text prints this number, so
 *  "(Quá hạn 6 ngày)" always names the real gap. */
export function phoiNotReceivedOverdueDays(
  row: Pick<PhoiPhieuRow, 'transportDate' | 'phoiTakenDate'>,
  today = businessDateISO(),
): number | null {
  if (!row.transportDate || row.phoiTakenDate) return null;
  const transportMs = Date.parse(`${row.transportDate}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(transportMs) || Number.isNaN(todayMs)) return null;
  const days = Math.floor((todayMs - transportMs) / 86_400_000);
  return days >= PHOI_NOT_RECEIVED_AFTER_DAYS ? days : null;
}

/** VN calendar-day gap between the transport day and today, ≥ 4 days, and no
 *  POD date ticked. `today` injectable so the boundary is testable; an
 *  unparsable transport day never warns. */
export function phoiNotReceivedWarning(
  row: Pick<PhoiPhieuRow, 'transportDate' | 'phoiTakenDate'>,
  today = businessDateISO(),
): boolean {
  return phoiNotReceivedOverdueDays(row, today) !== null;
}

/** SIL-783 (id 906) — spec Task 3.3.1 text: "⚠️ Phơi chưa được nhận (Quá hạn
 *  X ngày)" with X = the overdue age; null when the trip must not warn. */
export function phoiNotReceivedMessage(
  row: Pick<PhoiPhieuRow, 'transportDate' | 'phoiTakenDate'>,
  today = businessDateISO(),
): string | null {
  const days = phoiNotReceivedOverdueDays(row, today);
  return days === null ? null : `⚠️ ${PHOI_NOT_RECEIVED_LABEL} (Quá hạn ${days} ngày)`;
}

/** One fee line's OUT ("trả") disposition — matched on the mutation key
 *  (entryId + sourceKind, OPS when the payload predates the field) so the
 *  line's eligibility chip and the voucher preview can never name different
 *  lines. */
function payoutDispositionOf(
  voucherSources: PhoiPhieuRow['voucherSources'],
  chiHoRow: { entryId: number; sourceKind?: 'OPS' | 'DRIVER' | 'TRIP' },
) {
  return voucherSources?.OUT?.find((source) => source.entryId === chiHoRow.entryId
    && source.sourceKind === (chiHoRow.sourceKind ?? 'OPS')) ?? null;
}

/** Ticket 18/11 Task 3.1 — bộ lọc Ẩn/Hiện cột (card 20260928_193): the board's
 *  columns in table order; the picker offers exactly this list. The TWO identity
 *  columns (Bill/Booking + Khách hàng/Nhà máy/Tuyến) are pinned — a row outside
 *  its own context is unreadable. SIL-1413 (id 1813) supersession 2026-11-29 —
 *  the register's hide rule ("tự ẩn cột nào toàn —") supersedes the 18/11
 *  never-auto-hide note law for every PURE-'—' value column: while every
 *  rendered cell reads '—' the column hides (display default only — data and
 *  definitions never change), and it returns the moment one row carries a
 *  value. The red Phơi-chưa-được-nhận warning keeps its slot because the
 *  warning IS data (hasData below); 'Ghi chú chi phí OPS' keeps its empty slot
 *  unpinned-from-hide because the house-dash slot is contractually pinned
 *  (PhoiPhieuControlPage.test.tsx — "names the empty column slot with the house
 *  dash"). Label-face columns (Thông tin xe, Ngày hẹn, Tiền đường, Trạng thái)
 *  never read a bare '—' as their whole face and never take part. */
const PHOI_BOARD_COLUMNS: readonly LedgerColumn[] = [
  { key: 'lich-trinh', label: 'Số Bill / Booking', pinned: true },
  { key: 'customer-route', label: 'Khách hàng / Nhà máy / Tuyến', pinned: true },
  { key: 'thongso', label: 'Thông số container', autoHideWhenEmpty: true },
  { key: 'diadiem', label: 'Địa điểm nâng / hạ', autoHideWhenEmpty: true },
  { key: 'xe', label: 'Thông tin xe' },
  { key: 'hoadon', label: 'Chi phí phát sinh / Số HĐ', autoHideWhenEmpty: true },
  { key: 'money', label: 'Tiền đường' },
  { key: 'status', label: 'Trạng thái' },
  // CR12-03 (SIL-1464) — Ghi chú kế toán stands DIRECTLY after TRẠNG THÁI and
  // holds the accountant's OWN note (accountantNote) — separate data from the
  // composed Ghi chú and Ghi chú vận tải. Always visible: the empty column
  // must still show the edit affordance.
  { key: 'ghichu-ketoan', label: 'Ghi chú kế toán' },
  { key: 'ghichu', label: 'Ghi chú', autoHideWhenEmpty: true },
  { key: 'date', label: 'Ngày hẹn' },
  { key: 'ghichu-vantai', label: 'Ghi chú vận tải', autoHideWhenEmpty: true },
  { key: 'ghichu-ops', label: 'Ghi chú chi phí OPS' },
  { key: 'ghichu-lai-xe', label: 'Ghi chú lái xe', autoHideWhenEmpty: true },
];

/* SIL-875 (CR-009.1 follow-up 21/11) — the board's chốt ladder floors, in
 * table order. The CSS col rules carry the matching % shares (each share =
 * floor ÷ the 13-column base 1132, so scale re-normalization sums ~100% for
 * ANY rendered subset) and these px floors; the table's inline style derives
 * BOTH from the RENDERED column set so hiding a column via the Ẩn/Hiện
 * picker relaxes the horizontal-scroll floor (--ppc-min) instead of
 * over-constraining `table-layout: fixed`, and --ppc-share-scale re-bases
 * the % shares onto that set. Measured at the live 12px board font with the
 * 6px dense gutter: identity token 88px (12ch bill), container token 84px
 * content (11ch — SIL-879: QA scrollWidth 92–96px incl. the gutter; the old
 * 65px 'TWCU2259939' reading was short, and the 78px floor let the number
 * bleed into Địa điểm), the 'Xem chi tiết' /
 * '+ Chi phí' buttons 90–91px, plate pill 60px. SIL-879 pays the wider
 * container floor from the wrap-only donors (status 84→78, the four Ghi chú
 * 74→70 — their longest words still fit), so the sum and the canvas law
 * hold. SIL-920: the 48px date reading was short — the live board renders
 * 'DD/MM/YYYY' at ≈74.3px content, and the 62px floor broke it mid-number
 * ('22/12/2' / '026', QA 24/11). Date floor 62→90, paid by the
 * anywhere-wrap donors status 78→64 and KH/Nhà máy/Tuyến 100→94 (both cells
 * carry the global `overflow-wrap: anywhere`, so the narrower track only
 * wraps text inside its own cell — never a bleed). The FULL thirteen-column
 * set (composed Ghi chú included) sums 1132px ≤ the 1144px sidebar-open
 * canvas (measured live on the local dev build at 1440×900) — the QA board
 * measured 2160px = the full set under table-layout: auto — so the default
 * view never scrolls and Tiền đường's 'Xem chi tiết' reaches the right edge
 * whole.
 * SIL-988 (QA tablet 25/11, /tmp/kb-tablet-768-sil.md §6.1): at 768px the
 * 104px hoadon floor left the Số-HĐ input a 78px client box that clipped
 * 'HD-QA1110-01' to 'HD-QA1110-(', and the 64px status floor wrapped
 * 'Đang chạy / Phơi: …' into a six-line cramped column. KB §6.1 — 'ô nhập
 * số hóa đơn hiện trọn vẹn, không bị cắt chữ' — outranks the comfort
 * floors: hoadon 104→120 (input client ≈94px ≥ the 89px token) and status
 * 64→96 ('Trạng thái' one line, the pair wraps ≤3 short lines per §6.1's
 * 'ba dòng ngắn'). Paid by the same anywhere-wrap donors — KH 94→88 · địa
 * điểm 84→78 · xe 96→90 · thông số 100→96 (= the SIL-879 container-token
 * minimum) · Ghi chú ×4 70→66 — so the full set sums 1142px and stays
 * under the 1144px canvas: no horizontal scroll at 1440. Change a floor
 * here AND its var in PhoiPhieuControlPage.css together (pinned by
 * PhoiPhieuControlPage.styles.test.ts).
 * SIL-1162 — the four Ghi chú floors 66→160 (the ticket's readable band;
 * widest measured note token 83px): the rendered set rode the wrapper's
 * scroll floor at the 1440px sidebar-open canvas (≈1129px). P2-03 (audit
 * 2026-11-27) then widened them 160→200 (the band's ceiling).
 * SIL-1173 retest R5 (owner acceptance, 1440 DEFAULT) — both grants retire:
 * at 200px floors the full set summed 1678px, 549px past the canvas, and the
 * tail header 'GHI CHÚ VẬN TẢI' clipped to 'GHI CH…' at default scroll. The
 * ladder re-bases to the no-scroll sum 1122px (≤ the 1129px canvas): Ghi chú
 * ×4 200→64 (wrap-compliant minimum — the cells keep overflow-wrap:anywhere,
 * the 83px tokens break inside their own cells), thongso 96→104 (the 11-ch
 * container token holds with slack under its nowrap law), paid by KH 88→84 ·
 * địa điểm 78→74 · xe 90→86 · status 96→88. Change a floor here AND its var
 * in PhoiPhieuControlPage.css together (pinned by
 * PhoiPhieuControlPage.styles.test.ts).
 * SIL-1251 (K6.4) — 'HD-QA4B-TEST-01' (15 ký tự, ≈104px rendered) bị cắt còn
 * 'HD-QA4B-TEST-' ở sàn 120px (vùng chữ ô nhập 96px < token). CÙNG luật
 * KB §6.1 như SIL-988 ('ô nhập số hóa đơn hiện trọn vẹn, không bị cắt chữ')
 * thắng comfort floors: hoadon 120→144 (vùng chữ 118px ≥ token + dư), trả
 * bằng 4 donor anywhere-wrap customer-route 84→78 · địa điểm 74→68 ·
 * xe 86→80 · status 88→82 — tổng 13 cột vẫn 1122px, giữ nguyên luật
 * SIL-1173 (không scroll ở 1440).
 * SIL-1223 — cột 'Chọn' quay lại (quyết định owner: click thân dòng mở chi
 * tiết, chọn dòng lập phiếu bằng ô Chọn — mẫu phone LedgerRecordList). Sàn
 * ô Chọn 24px (checkbox 16px + focus ring trong vùng chữ padding 0), trả
 * bằng 4 donor anywhere-wrap customer-route 78→70 · địa điểm 68→64 ·
 * xe 80→74 · status 82→76 — tổng 14 cột vẫn 1122px, giữ nguyên luật
 * SIL-1173 (không scroll ở 1440).
 * SIL-1440 — biển số '15C-167.31' (75px content) gãy giữa token trong track
 * Thông tin xe 74px (content 62px < 75px) trên MỌI dòng. Mã nhận diện là
 * luật tiền/mã (SIL-884: bẻ giữa token là mất số) nên xe 74→88 (content
 * 76px ≥ 75px — biển hiện trọn 1 dòng), trả bằng donor anywhere-wrap:
 * Ghi chú ×4 64→62 (lưới anywhere vẫn giữ token 83px trong ô, chỉ cắt sớm
 * 2px), customer-route 70→67, status 76→73 — tổng 14 cột vẫn 1122px, luật
 * SIL-1173 (không scroll ở 1440) giữ nguyên.
 * CR12-03 (SIL-1464, 30/11) — cột 'Ghi chú kế toán' vào NGAY SAU TRẠNG THÁI
 * (sàn 62px — cột có ô nhập, giữ sàn rộng nhất trong họ Ghi chú; luật
 * anywhere của .ppc-board td.ppc-col--ghichu áp cho ô chữ). Bốn cột Ghi chú
 * chỉ ĐỌC trả bằng 62→48 mỗi cột (lưới overflow-wrap:anywhere giữ nguyên —
 * token 83px vẫn bẻ TRONG ô, không bao giờ tràn/clip): tổng 15 cột 1128px
 * ≤ 1129px canvas (1440 sidebar-open) — luật không scroll giữ nguyên. Shares
 * re-base onto the 1128px sum (CSS col rules updated together, pinned by
 * PhoiPhieuControlPage.styles.test.ts). */
const PCC_COL_WIDTHS: Readonly<Record<string, number>> = {
  chon: 24,
  'lich-trinh': 116,
  'customer-route': 67,
  thongso: 104,
  diadiem: 64,
  xe: 88,
  hoadon: 144,
  money: 104,
  status: 73,
  date: 90,
  'ghichu-ketoan': 62,
  ghichu: 48,
  'ghichu-vantai': 48,
  'ghichu-ops': 48,
  'ghichu-lai-xe': 48,
};

/** SIL-875: the share base — every board column's floor sum (the
 *  fifteen-column full set). Every CSS share = its floor ÷ this sum, and
 *  scale = this ÷ the rendered floor sum, so the declared widths of ANY
 *  rendered subset re-normalize to ~100% and can never phantom-scroll.
 *  Computed from the map so the two can never drift. */
const PCC_SPEC_BASE_SUM = ([
  'chon', 'lich-trinh', 'customer-route', 'thongso', 'diadiem', 'xe', 'hoadon',
  'money', 'status', 'date', 'ghichu-ketoan', 'ghichu', 'ghichu-vantai',
  'ghichu-ops', 'ghichu-lai-xe',
] as const).reduce((sum, key) => sum + PCC_COL_WIDTHS[key], 0);

interface Filters {
  dateFrom: string; dateTo: string; status: string; search: string; sortBy: 'grouped' | 'date';
  confirmation: ChiHoConfirmation | '';
}

export default function PhoiPhieuControlPage() {
  const phone = useMediaQuery('(max-width: 640px)');
  const [filters, setFilters] = useState<Filters>({ dateFrom: '', dateTo: '', status: '', search: '', sortBy: 'grouped', confirmation: '' });
  const [direction, setDirection] = useState<'IN' | 'OUT'>('OUT');
  const [treasuryAccountId, setTreasuryAccountId] = useState('');
  // SIL-1085 (K2.71) — the confirm step: the board's voucher action opens a
  // preview that names every khoản the phiếu will carry AND every khoản it
  // leaves out (with the reason), before a single đồng moves.
  const [previewOpen, setPreviewOpen] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [chiHoTripId, setChiHoTripId] = useState<number | null>(null);
  // Card 20260923_11: the board owns two detail surfaces — exactly one may be
  // open at a time, so each trigger clears the other's state.
  const [tienDuongTripId, setTienDuongTripId] = useState<number | null>(null);
  // SIL-783 (id 906) — "+ Chi phí" straight on the board: the trip whose
  // expense drawer is open. Kế toán khai chi phí phát sinh mà không cần mở
  // chi tiết chi hộ, kể cả khi chưa nhận phơi.
  const [addExpenseTripId, setAddExpenseTripId] = useState<number | null>(null);
  const queryClient = useQueryClient();
  // CR12-03 (SIL-1464) — the same three roles the server's PHOI_PHIEU_ROLES
  // gate admits on the accountant-note write route; everyone else sees the
  // note as plain text. `auth` is nullable at runtime (no provider in some
  // embeds/tests), so the role read stays optional-chained.
  const auth = useAuth();
  const authRole = auth?.user?.role;
  const canEditAccountantNote = authRole === Role.ADMIN
    || authRole === Role.MANAGER || authRole === Role.ACCOUNTANT;
  // Same lazy catalog the chi-hộ dialog's ＋Thêm dòng panel loads — the
  // drawer only mounts once the catalog has arrived.
  const catalogQuery = useQuery({
    queryKey: qk.expenseAccounting.catalog,
    queryFn: expenseAccountingClient.catalog,
    enabled: addExpenseTripId !== null,
  });

  const rowsQuery = useQuery({
    queryKey: qk.phoiPhieu.rows(filters),
    queryFn: () => listPhoiPhieuRows(filters),
  });
  const stkQuery = useQuery({ queryKey: qk.phoiPhieu.stk, queryFn: () => listPhoiPhieuStk() });
  const rows = useMemo(() => rowsQuery.data?.items ?? [], [rowsQuery.data]);
  // SIL-974 (K10.54 §10.8.6) — mục "Ngoài chốt" chỉ đọc dưới bảng, cùng cửa
  // sổ ngày/trạng thái với các dòng; ẩn khi mảng rỗng.
  const unattachedTrips = useMemo(() => rowsQuery.data?.unattachedTrips ?? [], [rowsQuery.data]);
  /** FB-097 — nhà xe chạy chuyến cho form "Thêm khoản chi": NCC khớp theo id,
   *  dự phòng theo tên; không có nhà xe ngoài thì form để chọn tay. */
  const carrierOf = (tripId: number | null) => {
    const row = rows.find((item) => item.tripId === tripId);
    return row ? { supplierId: row.carrierSupplierId ?? null, name: row.carrierName ?? null } : undefined;
  };
  // SIL-783 (id 906) — the board row the "+ Chi phí" drawer targets; null
  // once the rows window no longer lists it (filters narrowed mid-open).
  const addExpenseRow = addExpenseTripId !== null
    ? rows.find((row) => row.tripId === addExpenseTripId) ?? null
    : null;
  // The column mini-filters narrow the ALREADY-grouped server window here in
  // the page — the fetch, its window and the grouped order stay the server's;
  // this is a plain match over each column's own text, so a filter can never
  // re-sort what the server grouped.
  const [columnFilters, setColumnFilters] = useState<{ customer: string; vehicle: string }>({ customer: '', vehicle: '' });
  const [onlyPendingRoad, setOnlyPendingRoad] = useState(false);
  // 28/11 staging audit — the EmptyState card's reset action needs both a
  // live "is anything narrowing the result" flag and one reset that clears
  // the whole set (strip criteria + column mini-filters + tiền-đường toggle).
  const hasActiveFilters = filters.search !== '' || filters.dateFrom !== '' || filters.dateTo !== ''
    || filters.status !== '' || filters.confirmation !== ''
    || columnFilters.customer !== '' || columnFilters.vehicle !== '' || onlyPendingRoad;
  const clearAllFilters = () => {
    setFilters({ dateFrom: '', dateTo: '', status: '', search: '', sortBy: 'grouped', confirmation: '' });
    setColumnFilters({ customer: '', vehicle: '' });
    setOnlyPendingRoad(false);
  };
  const pendingRoadRowCount = useMemo(
    () => rows.filter((row) => (row.pendingTienDuongCount ?? 0) > 0).length,
    [rows],
  );
  const visibleRows = useMemo(() => {
    const customerNeedle = foldQuery(columnFilters.customer);
    const vehicleNeedle = foldQuery(columnFilters.vehicle);
    if (!customerNeedle && !vehicleNeedle && !onlyPendingRoad) return rows;
    return rows.filter((row) => {
      if (onlyPendingRoad && (row.pendingTienDuongCount ?? 0) <= 0) return false;
      const customerHaystack = foldQuery([row.customerName, row.factoryName, row.routeName].filter(Boolean).join(' '));
      const vehicleHaystack = foldQuery([row.plateNumber, row.carrierName, row.driverName].filter(Boolean).join(' '));
      return (!customerNeedle || customerHaystack.includes(customerNeedle))
        && (!vehicleNeedle || vehicleHaystack.includes(vehicleNeedle));
    });
  }, [rows, columnFilters, onlyPendingRoad]);
  // Ticket 18/11 Task 3.1 — Ẩn/Hiện cột tùy ý (card 20260928_193): the shared
  // mechanism, storage-keyed per workstation; an explicit choice always wins
  // over the auto-hide default. SIL-1413 (id 1813) — hasData is REAL now: a
  // participating column carries data the moment ANY rendered row holds its
  // value (the register's hide rule runs on pure '—' absence only). The
  // Phơi-chưa-được-nhận warning counts as data for Ghi chú vận tải — the red
  // warning line is the cell's content, never an empty face.
  const boardColumns = useHiddenColumns({
    storageKey: 'phoi-phieu-hidden-cols',
    columns: PHOI_BOARD_COLUMNS,
    // SIL-1413 (id 1813) D3 ("ẩn cột all-empty" — /accounting/phoi-phieu is one
    // of the register's routes): the empty-column hide beats a stored SHOW
    // choice; the choice rules again once the column carries data.
    strictEmptyHide: true,
    hasData: (column) => {
      switch (column.key) {
        case 'ghichu': return visibleRows.some((row) => Boolean((row.ghiChu ?? '').trim()));
        // SIL-1413 D3 retest 29/11 (#12678) — "ẩn cột all-empty": the fee
        // column hides itself while no rendered row carries a chi-hộ line
        // (its '—' face is the missing-data face, not data).
        case 'hoadon': return visibleRows.some((row) => (row.chiHoRows ?? []).some((chiHoRow) => Boolean(
          // SIL-1413 retest 30/11 (#13100) — the column's value is the fee's
          // identity or its Số HĐ: a blank placeholder line (fallback label
          // 'Chi phí' + an empty input) renders no value and reads as
          // absence, so it never keeps the empty column on the board.
          (chiHoRow.invoiceNumber ?? '').trim()
          || (chiHoRow.feeName ?? '').trim()
          || (chiHoRow.sourceKind === 'DRIVER' && chiHoRow.costType),
        )));
        case 'thongso': return visibleRows.some((row) => Boolean((row.containerNumber ?? '').trim())
          || Boolean((row.containerTypeLabel ?? '').trim()) || row.containerPayloadKg != null);
        case 'diadiem': return visibleRows.some((row) => Boolean((row.liftSite ?? '').trim())
          || Boolean((row.dropSite ?? '').trim()));
        case 'ghichu-vantai': return visibleRows.some((row) => Boolean(phoiNotReceivedMessage(row))
          || row.cusDispatchNotes.length > 0);
        case 'ghichu-lai-xe': return visibleRows.some((row) => Boolean((row.driverNote ?? '').trim()));
        default: return true;
      }
    },
  });
  // SIL-875 (CR-009.1 follow-up) — the chốt ladder rides the RENDERED set:
  // --ppc-min is the rendered floor sum (the wrapper's horizontal-scroll
  // floor — at the 1440px sidebar-open canvas ≈1129px the default twelve
  // (1054px) do NOT scroll, the ticket's AC) and --ppc-share-scale re-bases
  // the CSS % shares onto that set, so a column hidden through the
  // Ẩn/Hiện picker (or the composed Ghi chú appearing) keeps the rendered
  // columns summing to ~100% — above 100% the fixed layout widens the table
  // past its container and phantom-scrolls at every width.
  const renderedColKeys = [
    // SIL-1223 — the Chọn track is ALWAYS rendered and never hideable:
    // selection must stay reachable however the workstation trims the board.
    'chon',
    'lich-trinh', 'customer-route',
    ...(!boardColumns.isHidden('thongso') ? ['thongso'] : []),
    ...(!boardColumns.isHidden('diadiem') ? ['diadiem'] : []),
    'xe',
    ...(!boardColumns.isHidden('hoadon') ? ['hoadon'] : []),
    ...(!boardColumns.isHidden('money') ? ['money'] : []),
    ...(!boardColumns.isHidden('status') ? ['status'] : []),
    ...(!boardColumns.isHidden('ghichu-ketoan') ? ['ghichu-ketoan'] : []),
    ...(!boardColumns.isHidden('ghichu') ? ['ghichu'] : []),
    ...(!boardColumns.isHidden('date') ? ['date'] : []),
    ...(!boardColumns.isHidden('ghichu-vantai') ? ['ghichu-vantai'] : []),
    ...(!boardColumns.isHidden('ghichu-ops') ? ['ghichu-ops'] : []),
    ...(!boardColumns.isHidden('ghichu-lai-xe') ? ['ghichu-lai-xe'] : []),
  ] as string[];
  const tableMinWidth = renderedColKeys.reduce((sum, key) => sum + (PCC_COL_WIDTHS[key] ?? 0), 0);
  const ppcShareScale = (PCC_SPEC_BASE_SUM / tableMinWidth).toFixed(5);
  // The Ghi chú columns share one col class (one width law), except the
  // editable Ghi chú kế toán: it rides the same wrap law but carries its own
  // wider floor (62px — it holds the inline input), so its col rule re-declares
  // width/min-width at a higher specificity (two classes).
  const ppcColClass = (key: string) => key === 'ghichu-ketoan'
    ? 'ppc-col--ghichu ppc-col--ghichu-ketoan'
    : key.startsWith('ghichu') ? 'ppc-col--ghichu' : `ppc-col--${key}`;
  const canSelect = (row: PhoiPhieuRow) => row.confirmable;
  // SIL-1085 (K2.71) — the row body is the PICK control (PM directive card
  // 20260929_207): "the row is still the selection control — picked by
  // clicking its body", so the bulk 'Lập phiếu thu/chi' is driven from the
  // row itself. `selectable` decides WHICH rows may be picked, so a row that
  // cannot be issued is never silently counted in a voucher — and because it
  // can never be picked, its body press opens that row's "Chi tiết tiền đường"
  // instead (the QA 61999831 repro: a body press is never dead). The per-row
  // ô Chọn (cột 'Chọn', mẫu phone LedgerRecordList) stays as the explicit
  // pick affordance, and the identity cell (mã Bill/Booking) stays the row's
  // detail trigger.
  const selection = useTableRowSelection<number>();
  const { clear: clearSelection } = selection;
  const selectableRows = useMemo(() => visibleRows.filter(canSelect), [visibleRows]);
  // SIL-1085 (K2.71) — memoized so the preview's own memo (the khoản the
  // phiếu will carry vs the ones it leaves out) keeps a stable input while
  // the accountant picks rows.
  const selectedIds = useMemo(
    () => (rowsQuery.isFetching || rowsQuery.isError ? [] : selection.selectedAmong(selectableRows.map((row) => row.tripId))),
    [rowsQuery.isFetching, rowsQuery.isError, selection, selectableRows],
  );
  const allSelected = selection.allOfSelected(selectableRows.map((row) => row.tripId));
  const selectedCount = selectedIds.length;
  // A narrowed column view must never keep picks it no longer shows — same
  // contract the strip's own criteria run on.
  useEffect(() => { clearSelection(); }, [filters.dateFrom, filters.dateTo, filters.status, filters.search, filters.confirmation, columnFilters, clearSelection]);
  // Card 20260929_207: the "select every row" affordance moved out of the
  // deleted header checkbox and into the toolbar, where its scope is stated in
  // the label: it covers the rows ON THIS PAGE, never the whole filtered set.
  function toggleAll() {
    if (allSelected) selection.clear();
    else selection.selectAll(selectableRows.map((row) => row.tripId));
  }

  /** The preview issued the phiếu — the board names it, drops the selection
   *  and refreshes the window (the drawer closes with the action). */
  async function onVoucherIssued(voucher: { code: string; entries: number; total: number }) {
    setPreviewOpen(false);
    setMessage({ kind: 'ok', text: `Đã lập phiếu ${voucher.code}: ${voucher.entries} khoản, tổng ${formatCurrency(voucher.total)} — sổ quỹ đã được điều chỉnh.` });
    selection.clear();
    await queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll });
  }

  // The selected rows — the preview reads their chi-hộ khoản.
  const selectedRows = useMemo(
    () => selectedIds.flatMap((tripId) => {
      const row = rows.find((candidate) => candidate.tripId === tripId);
      return row ? [row] : [];
    }),
    [selectedIds, rows],
  );
  // SIL-1085 (K2.71) — the counter's meaning, spelled out beside the button:
  // how many of the selected khoản the phiếu carries, how many it leaves out,
  // and how many of those wait for their đối chiếu. Before this the board
  // said "Lập phiếu chi (5 khoản)" over eight chips and the three missing
  // khoản vanished in silence (KB OpsVanHanh §9.2 rule 1).
  const previewLines = useMemo(
    () => phoiPhieuVoucherPreviewLines(selectedRows, direction),
    [selectedRows, direction],
  );
  const carriedCount = previewLines.filter((line) => line.source.included).length;
  const excludedCount = previewLines.length - carriedCount;
  const unconfirmedCount = previewLines.filter((line) => line.source.reason === 'UNCONFIRMED').length;
  const voucherNote = selectedIds.length === 0
    ? ''
    : excludedCount === 0
      ? `${carriedCount} khoản chi hộ sẽ được lập phiếu`
      : `${carriedCount}/${previewLines.length} khoản chi hộ sẽ được lập phiếu · ${unconfirmedCount > 0
        ? `${unconfirmedCount} khoản chưa xác nhận sẽ bị bỏ qua`
        : `${excludedCount} khoản bị bỏ qua`}`;

  // Secondary criteria share the existing filter trigger and reset action.
  const secondaryCount = (filters.status ? 1 : 0) + (filters.sortBy !== 'grouped' ? 1 : 0)
    + (direction !== 'OUT' ? 1 : 0) + (treasuryAccountId ? 1 : 0) + (filters.confirmation ? 1 : 0);
  const resetSecondary = () => {
    setFilters((current) => ({ ...current, status: '', sortBy: 'grouped', confirmation: '' }));
    setDirection('OUT');
    setTreasuryAccountId('');
  };
  const voucherLabel = selectedIds.length === 0
    ? `Lập phiếu ${direction === 'IN' ? 'thu' : 'chi'}`
    : `Lập phiếu ${direction === 'IN' ? 'thu' : 'chi'} (${selectedIds.reduce((sum, tripId) => {
        const row = rows.find((candidate) => candidate.tripId === tripId);
        return sum + (row ? (direction === 'IN' ? row.eligibleIn : row.eligibleOut) : 0);
      }, 0)} khoản)`;

  return (
    <div className="page-shell">
      <PageHeader title="Kiểm soát phơi phiếu" />
      {/* Card 20260927_152: the ONE shared strip. The search, the from/to pair
          and the Lập phiếu action are the bar's own items; the four secondary
          criteria render inline while the strip still fits two rows and fold
          into `Bộ lọc (N)` only when the width leaves no other choice. The page
          declares no filter layout — that is the bar's job (filter-bar law). */}
      <FilterBar
        columns={{
          items: PHOI_BOARD_COLUMNS,
          hidden: boardColumns.hidden,
          customized: boardColumns.customized,
          onToggle: boardColumns.toggle,
          onReset: boardColumns.reset,
        }}
        search={{
          value: filters.search,
          onChange: (search) => setFilters((current) => ({ ...current, search })),
          placeholder: 'Bill/Booking, phí, hóa đơn',
          ariaLabel: 'Tìm kiếm',
        }}
        actions={(
          <div className="ppc-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={toggleAll}
              disabled={selectableRows.length === 0}
              title={allSelected ? 'Bỏ chọn các dòng kết quả' : `Chọn ${selectableRows.length} dòng trong kết quả`}
            >
              {allSelected ? (phone ? 'Bỏ chọn tất cả' : 'Bỏ chọn dòng trang này') : `${phone ? 'Chọn tất cả' : 'Chọn cả trang này'} (${selectableRows.length})`}
            </button>
            {/* SIL-1085 (K2.71) — the action and its meaning travel together:
                the counter says how many khoản the phiếu will carry, the line
                under it says how many of the selected khoản are left out (and
                how many of those wait for their đối chiếu), and the click opens
                the preview that NAMES each of them. */}
            <div className="ppc-voucher-action">
              <button
                type="button"
                className="btn btn--primary"
                disabled={selectedIds.length === 0}
                title={selectedIds.length === 0 ? 'Chọn ít nhất một dòng đã đối chiếu để lập phiếu' : `${voucherNote} — bấm để xem trước khoản nào được lập phiếu`}
                onClick={() => setPreviewOpen(true)}
              >
                {voucherLabel}
              </button>
              {voucherNote && <p className="ppc-voucher-note">{voucherNote}</p>}
            </div>
          </div>
        )}
      >
        <DateRangeFields
          id="phoi-phieu-date-range"
          ariaLabel="Khoảng ngày hẹn"
          from={filters.dateFrom}
          to={filters.dateTo}
          onChange={({ from, to }) => setFilters((current) => ({ ...current, dateFrom: from, dateTo: to }))}
        />
        <button
          type="button"
          className={onlyPendingRoad ? 'btn btn--primary btn--sm' : 'btn btn--secondary btn--sm'}
          aria-pressed={onlyPendingRoad}
          onClick={() => setOnlyPendingRoad((current) => !current)}
        >
          Có chi phí chờ duyệt{pendingRoadRowCount > 0 ? ` (${pendingRoadRowCount})` : ''}
        </button>
        <FilterDropdown count={secondaryCount} ariaLabel="Bộ lọc" dialogLabel="Bộ lọc phơi phiếu" onReset={resetSecondary}>
          <UuiSelectField label="Trạng thái" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })} options={TRIP_STATUS_OPTIONS} />
          <UuiSelectField label="Đối chiếu chi hộ" value={filters.confirmation} onChange={(event) => setFilters({ ...filters, confirmation: event.target.value as Filters['confirmation'] })}
            options={[{ value: '', label: 'Tất cả' }, { value: 'CONFIRMED', label: 'Đã đối chiếu' }, { value: 'UNCONFIRMED', label: 'Chưa đối chiếu' }]} />
          <UuiSelectField label="Sắp xếp" value={filters.sortBy} onChange={(e) => setFilters({ ...filters, sortBy: e.target.value as 'grouped' | 'date' })} options={[{ value: 'grouped', label: 'Gom theo số xe' }, { value: 'date', label: 'Theo ngày' }]} />
          <UuiSelectField label="Loại phiếu" value={direction} onChange={(e) => setDirection(e.target.value as 'IN' | 'OUT')}
            options={[{ value: 'OUT', label: 'Phiếu chi' }, { value: 'IN', label: 'Phiếu thu' }]} />
          <UuiSelectField label="Số tài khoản quỹ (STK)" value={treasuryAccountId} onChange={(e) => setTreasuryAccountId(e.target.value)}
            options={[{ value: '', label: '— Chọn STK —' }, ...(stkQuery.data?.items ?? []).map((account) => ({ value: String(account.id), label: account.code + ' - ' + account.name }))]} />
        </FilterDropdown>
      </FilterBar>

      {message && <p role="status" style={{ color: message.kind === 'ok' ? 'var(--ok, #16a34a)' : 'var(--err, #dc2626)' }}>{message.text}</p>}
      {rowsQuery.isError && <p role="alert">Không tải được bảng kiểm soát. Vui lòng thử lại.</p>}

      {/* 28/11 staging audit — the board's two wait/empty faces: a loading
          skeleton while the window fetches, and the shared EmptyState card
          when the filter set returns nothing (never a bare table shell). */}
      {rowsQuery.isPending && <SkeletonTable rows={8} cols={6} />}
      {!rowsQuery.isPending && !rowsQuery.isError && rows.length === 0 && (
        <EmptyState
          variant="compact"
          context="finance"
          title={hasActiveFilters ? 'Không có kết quả' : 'Không có dòng kiểm soát phơi phiếu nào'}
          description={hasActiveFilters ? 'Không dòng nào khớp bộ lọc hiện tại.' : undefined}
          action={hasActiveFilters
            ? <button type="button" className="btn btn--ghost btn--sm" onClick={clearAllFilters}>Xóa bộ lọc</button>
            : undefined}
        />
      )}

      {!rowsQuery.isPending && rows.length > 0 && (<>
      {/* SIL-1085 (K2.71) — the board states the interaction once: the row
          body picks the row, the identity cell (mã Bill/Booking) opens the
          detail, the ô Chọn is the explicit pick. A row that cannot be issued
          is dimmed and its ô Chọn is disabled rather than looking pickable. */}
      <p className="ppc-selection-hint" role="status">
        {selectedCount === 0
          ? `${phone ? 'Dùng ô Chọn của bản ghi' : 'Bấm vào một dòng để xem chi tiết · dùng ô Chọn để chọn dòng lập phiếu'} · ${visibleRows.length} dòng trong kết quả · ${selectableRows.length} dòng lập được phiếu`
          : `Đã chọn ${selectedCount} dòng`}
      </p>
      {rows.length > 0 && visibleRows.length === 0 && (
        <p className="ppc-selection-hint" role="status">
          Không có dòng nào khớp bộ lọc cột.{' '}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setColumnFilters({ customer: '', vehicle: '' })}>
            Bỏ lọc cột
          </button>
        </p>
      )}
      <LedgerRecordList rows={visibleRows.map((row): LedgerRecord => ({
        key: row.tripId, title: billBookingReference(row.billOrBooking),
        subtitle: row.customerName ?? 'Chưa có khách hàng',
        selected: selection.isSelected(row.tripId), selectable: canSelect(row),
        onSelect: () => selection.toggle(row.tripId),
        facts: [
          { key: 'factory', label: 'Nhà máy', value: row.factoryName ?? 'Chưa có nhà máy', primary: true },
          { key: 'route', label: 'Tuyến', value: row.routeName ?? 'Chưa có tuyến', primary: true },
          { key: 'container', label: 'Container', value: <>{row.containerNumber ?? '—'} · {row.containerTypeLabel ?? '—'}{row.containerPayloadKg != null ? <> · {formatTonnage(row.containerPayloadKg)}</> : null}</>, primary: true },
          { key: 'date', label: 'Ngày hẹn', value: formatDate(row.transportDate ?? null, { empty: 'Chưa có ngày hẹn' }), primary: true },
          { key: 'phoiDate', label: 'Ngày nhận phơi', value: row.phoiTakenDate ? formatDate(row.phoiTakenDate, { empty: '—' }) : '—' },
          { key: 'status', label: 'Trạng thái', value: row.tripStatus ? STATUS_LABELS[row.tripStatus] ?? '—' : '—', primary: true },
          { key: 'phoiState', label: 'Nhận phơi', value: phoiStateOf(row) },
          { key: 'chiHoThu', label: 'Chi hộ phải thu', value: money(row.chiHoThu), primary: true },
          { key: 'chiHoTra', label: 'Chi hộ phải trả', value: row.chiHoTripTra != null || row.chiHoTripThu != null
            ? <>{money(row.chiHoTra)}<div className="row-meta">Công ty: {money(row.chiHoTripTra)} / thu {money(row.chiHoTripThu)}</div></>
            : money(row.chiHoTra), primary: true },
          { key: 'road', label: 'Tiền đường', value: (row.pendingTienDuongCount ?? 0) > 0
            ? <>{money(row.tienDuong)}<div className="ppc-pending">Chờ duyệt: {formatMoney(row.pendingTienDuongAmount ?? 0)} ₫ ({row.pendingTienDuongCount})</div></>
            : money(row.tienDuong), primary: true },
          // SIL-783 (id 906) — the same invoice lines the desktop board edits,
          // read-only here; the edit surface is the desktop table input.
          // SIL-1085 (K2.71) — the unconfirmed khoản carries the SAME label
          // the desktop chip wears, so the phone view cannot read a khoản the
          // phiếu will skip as a confirmed one.
          { key: 'invoices', label: 'Chi phí / Số HĐ', value: (row.chiHoRows ?? []).length
            ? (row.chiHoRows ?? []).map((chiHoRow) => {
              // The phone card wears the SAME approval + payout-eligibility
              // face the desktop chip does — one line, one reading.
              const payoutFace = chiHoRow.confirmed
                ? phoiPayoutEligibilityFace(payoutDispositionOf(row.voucherSources, chiHoRow))
                : null;
              return (
                <div key={chiHoRow.entryId} className="row-meta">
                  {`${phoiChiHoFeeLabel(chiHoRow)}: ${chiHoRow.invoiceNumber ?? '—'}`}
                  {!chiHoRow.confirmed && <span className="ppc-invoice-flag">Chưa xác nhận</span>}
                  {payoutFace && <span title={payoutFace.title} style={payoutFace.style}>{payoutFace.label}</span>}
                </div>
              );
            })
            : '—' },
          // Ticket 18/11 Task 3.1 — trọng tải merged into the container fact;
          // the 'Trọng tải container' prefixed fact is gone with it.
          { key: 'weight', label: 'Trọng lượng hàng', value: row.cargoWeightKg != null ? formatWeight(row.cargoWeightKg, 'FCL') : 'Chưa có' },
          { key: 'sites', label: 'Địa điểm nâng / hạ', value: <>{row.liftSite ?? '—'} → {row.dropSite ?? '—'}</> },
          { key: 'truck', label: 'Biển số xe', value: row.plateNumber ?? '—' },
          { key: 'carrier', label: 'Nhà vận tải', value: row.carrierName ?? 'Chưa xác định nhà vận tải' },
          { key: 'driver', label: 'Lái xe', value: row.driverName ?? 'Chưa có lái xe' },
          // Ticket 18/11 Task 3.1 — the composed Ghi chú fact mirrors the new
          // desktop column (CUS trước, điều vận sau).
          { key: 'ghiChu', label: 'Ghi chú', value: row.ghiChu ?? '—' },
          // CR12-03 (SIL-1464) — the accountant's OWN note on the phone card
          // too; the desktop cell edits it, the phone card reads it.
          { key: 'accountantNote', label: 'Ghi chú kế toán', value: row.accountantNote?.trim() ? row.accountantNote : '—' },
          { key: 'cusNotes', label: 'Ghi chú vận tải', value: phoiNotReceivedMessage(row)
            ? <><span className="ppc-phoi-overdue">{phoiNotReceivedMessage(row)}</span>{row.cusDispatchNotes.length ? <div className="row-meta">{row.cusDispatchNotes.join('; ')}</div> : null}</>
            : (row.cusDispatchNotes.length ? row.cusDispatchNotes.join('; ') : '—') },
          { key: 'opsNotes', label: 'Ghi chú chi phí OPS', value: row.opsRecoveryNotes?.length ? <OpsExpenseNoteLines notes={row.opsRecoveryNotes} /> : '—' },
          { key: 'driverNotes', label: 'Ghi chú lái xe', value: row.driverNote ?? '—' },
          { key: 'chiHoAction', label: 'Chi hộ', value: <button type="button" className="btn btn--secondary" aria-label={`Chi tiết chi hộ ${billBookingReference(row.billOrBooking)}`} onClick={() => { setTienDuongTripId(null); setChiHoTripId(row.tripId); }}>Chi tiết chi hộ</button> },
          { key: 'roadAction', label: 'Tiền đường', value: <button type="button" className="btn btn--secondary" onClick={() => { setChiHoTripId(null); setTienDuongTripId(row.tripId); }}>Xem chi tiết</button> },
          // SIL-783 (id 906) — khai chi phí phát sinh ngay từ bảng, không cần
          // mở chi tiết chi hộ.
          { key: 'addExpenseAction', label: 'Thêm chi phí', value: <button type="button" className="btn btn--secondary" aria-label={`Thêm chi phí phát sinh ${billBookingReference(row.billOrBooking)}`} onClick={() => { setChiHoTripId(null); setTienDuongTripId(null); setAddExpenseTripId(row.tripId); }}>+ Chi phí</button> },
        ],
      }))} />
      <div className="ppc-board-wrap ledger-desktop" role="region" aria-label="Bảng kiểm soát phơi phiếu" tabIndex={0}>
        <table className="tt-table ops-table ppc-board" style={{ '--ppc-min': `${tableMinWidth}px`, '--ppc-share-scale': ppcShareScale } as CSSProperties}>
          <caption className="sr-only">Phơi phiếu và tiền đường theo chuyến</caption>
          {/* SIL-875 — the colgroup carries the ladder: Chromium honors
              min-width on <col> in table-layout: fixed (probe-verified,
              SIL-872), so each col pins its % share + px floor while the
              th/td classes keep their styling hooks. */}
          <colgroup>
            {renderedColKeys.map((key) => <col key={key} className={ppcColClass(key)} />)}
          </colgroup>
          <thead><tr>
            <th scope="col" className="ppc-col--chon"><span className="sr-only">Chọn</span></th>
            <th scope="col" className="ppc-col--lich-trinh">Số Bill / Booking</th>
            <th scope="col" className="ppc-col--customer-route">
              <ColumnMiniFilter
                label="Khách hàng / Nhà máy / Tuyến"
                value={columnFilters.customer}
                placeholder="Nhập khách hàng, nhà máy, tuyến"
                onApply={(value) => setColumnFilters((current) => ({ ...current, customer: value }))}
                onClear={() => setColumnFilters((current) => ({ ...current, customer: '' }))}
              />
            </th>
            {!boardColumns.isHidden('thongso') && <th scope="col" className="ppc-col--thongso">Thông số container</th>}
            {!boardColumns.isHidden('diadiem') && <th scope="col" className="ppc-col--diadiem">Địa điểm nâng / hạ</th>}
            <th scope="col" className="ppc-col--xe">
              <ColumnMiniFilter
                label="Thông tin xe"
                value={columnFilters.vehicle}
                placeholder="Nhập biển số xe / nhà xe / lái xe"
                onApply={(value) => setColumnFilters((current) => ({ ...current, vehicle: value }))}
                onClear={() => setColumnFilters((current) => ({ ...current, vehicle: '' }))}
              />
            </th>
            {/* SIL-783 (id 906) — inline Số-HĐ editing + thêm chi phí phát sinh ngay trên bảng, kể cả khi chưa nhận phơi.
                Ticket 18/11 Task 3.1d — the duplicate 'Chi hộ (thu / trả)' column is gone; its Chi-tiết-chi-hộ
                affordance moved into this cell beside '+ Chi phí'. */}
            {!boardColumns.isHidden('hoadon') && <th scope="col" className="ppc-col--hoadon" title="Số hóa đơn từng khoản chi hộ — sửa trực tiếp, và nút thêm chi phí phát sinh. Luật trả: chỉ khoản đã đối chiếu mới lập được phiếu chi, đã trả đủ thì hết phải trả; chuyến chưa gắn đầu việc vận chuyển nằm ở mục Ngoài chốt, không vào tổng chốt">Chi phí phát sinh / Số HĐ</th>}
            {!boardColumns.isHidden('money') && <th scope="col" className="ppc-col--money">Tiền đường</th>}
            {!boardColumns.isHidden('status') && <th scope="col" className="ppc-col--status">Trạng thái</th>}
            {/* CR12-03 (SIL-1464) — Ghi chú kế toán ngay sau TRẠNG THÁI: the
                accountant's OWN note. The dispatch notes stay in their own
                columns at the end of the row, untouched by this one. */}
            {!boardColumns.isHidden('ghichu-ketoan') && <th scope="col" className={ppcColClass('ghichu-ketoan')} title="Ghi chú riêng của kế toán — không đổi ghi chú Điều vận">Ghi chú kế toán</th>}
            {/* Ticket 18/11 Task 3.1e — cột GHI CHÚ đứng ngay sau TRẠNG THÁI: the composed
                note (CUS customerNotes trước, điều vận operationalNotes sau). The three
                separate note columns keep their own cells at the end of the row. */}
            {!boardColumns.isHidden('ghichu') && <th scope="col" className="ppc-col--ghichu" title="Ghi chú composed của lô — CUS và điều vận">Ghi chú</th>}
            {!boardColumns.isHidden('date') && <th scope="col" className="ppc-col--date">Ngày hẹn</th>}
            {!boardColumns.isHidden('ghichu-vantai') && <th scope="col" className="ppc-col--ghichu" title="Ghi chú vận tải của CUS và điều vận">Ghi chú vận tải</th>}
            {/* Card 20260928_162 — the second ruled surface for the not-charged
                reason. Same content as the dispatch plan grids, through the same
                shared component; reason text only, never an amount. */}
            {!boardColumns.isHidden('ghichu-ops') && <th scope="col" className="ppc-col--ghichu-ops" title="Lý do khoản không thu khách và ghi chú thu khách của lô — chỉ nội dung lý do, không kèm số tiền">Ghi chú chi phí OPS</th>}
            {!boardColumns.isHidden('ghichu-lai-xe') && <th scope="col" className="ppc-col--ghichu">Ghi chú lái xe</th>}
          </tr></thead>
          <tbody>
            {visibleRows.map((row) => {
              const pickable = canSelect(row);
              const isSelected = selection.isSelected(row.tripId);
              return (
              <tr
                key={row.tripId}
                data-selected={isSelected || undefined}
                aria-selected={pickable ? isSelected : undefined}
                className={pickable ? 'ppc-row--pickable' : 'ppc-row--locked'}
                tabIndex={0}
                onClick={(event) => {
                  // SIL-1223 owner ruling 29/11 — the row body ALWAYS opens
                  // 'Chi tiết tiền đường', on every row (a press that lands on
                  // a control still belongs to that control — ô Chọn, identity
                  // trigger, the row's action buttons — and modifier clicks
                  // stay with the browser). The ô Chọn is the ONLY pick
                  // gesture (mẫu phone LedgerRecordList, SIL-1085 keeps its
                  // bulk-lập-phiếu selection through the checkbox).
                  if ((event.target as Element).closest(INTERACTIVE)) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  setChiHoTripId(null);
                  setTienDuongTripId(row.tripId);
                }}
                onKeyDown={(event) => {
                  if (event.key !== ' ' && event.key !== 'Enter') return;
                  if ((event.target as Element).closest(INTERACTIVE)) return;
                  event.preventDefault();
                  setChiHoTripId(null);
                  setTienDuongTripId(row.tripId);
                }}
              >
                <td className="ppc-col--chon">
                  {/* SIL-1223 — the ô Chọn is the pick (mẫu phone
                      LedgerRecordList); a row that cannot be issued keeps a
                      disabled ô Chọn so it can never join a voucher. */}
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={!pickable}
                    aria-label={`Chọn ${billBookingReference(row.billOrBooking)}`}
                    onChange={() => selection.toggle(row.tripId)}
                  />
                </td>
                <td className="ppc-col--lich-trinh">
                  {/* SIL-875 — the identifier token keeps the nowrap identity
                      law inside the 116px floor (the widest live bill fits);
                      the null fallback is NOT an identifier — as a plain text
                      node it wraps at spaces instead of painting over the
                      neighbor column. */}
                  {row.billOrBooking
                    ? (
                      /* SIL-1223 — the row body carries the detail gesture
                          now (owner ruling: click thân dòng mở chi tiết); the
                          bill/booking stays a NAMED detail affordance
                          (accessible name + keyboard, the CustomersPage name
                          cell shape). Same dialog as the Tiền đường column's
                          [Xem chi tiết]. */
                      <button
                        type="button"
                        className="ppc-identity-open"
                        aria-label={`Xem chi tiết tiền đường ${billBookingReference(row.billOrBooking)}`}
                        onClick={() => { setChiHoTripId(null); setTienDuongTripId(row.tripId); }}
                      >
                        <span className="ppc-identity">{billBookingReference(row.billOrBooking)}</span>
                      </button>
                    )
                    : 'Chưa có số Bill/Booking'}
                </td>
                {/* Ticket 18/11 Task 3.1c — col 2 prints the three VALUES only
                    (Long Minh / Askey / KCN Quế Võ, Bắc Ninh); the long
                    'Khách hàng:' / 'Nhà máy:' / 'Tuyến:' prefixes are gone. */}
                <td className="ppc-col--customer-route">{row.customerName ?? 'Chưa có khách hàng'}<br /><small>{row.factoryName ?? 'Chưa có nhà máy'}</small><br /><small>{row.routeName ?? 'Chưa có tuyến'}</small></td>
                {!boardColumns.isHidden('thongso') && (
                <td className="ppc-col--thongso">
                  {/* Ticket 18/11 Task 3.1c — col 3 is THREE lines: Số cont /
                      loại cont / trọng tải (CSNU1122338 / 20'DC / 20 tấn);
                      the 'Trọng tải container:' prefix line and the cargo-weight
                      line leave the cell (cargo weight stays a mobile fact).
                      KB §7.2.1 (CUS-08): trọng lượng hiển thị theo TẤN trên
                      mọi màn — formatWeight là hàm dùng chung. */}
                  <span className="ppc-identity">{row.containerNumber ?? '—'}</span>
                  <br /><small>{row.containerTypeLabel ?? '—'}</small>
                  <br /><small>{formatTonnage(row.containerPayloadKg)}</small>
                </td>
                )}
                {!boardColumns.isHidden('diadiem') && <td className="ppc-col--diadiem">{row.liftSite ?? '—'} → {row.dropSite ?? '—'}</td>}
                <td className="ppc-col--xe"><span className="ppc-identity">{row.plateNumber ?? '—'}</span><br /><small>Nhà vận tải: {row.carrierName ?? 'Chưa xác định nhà vận tải'}</small><br /><small>Lái xe: {row.driverName ?? 'Chưa có lái xe'}</small></td>
                {/* Ticket 18/11 Task 3.1d — the duplicate 'Chi hộ (thu / trả)' cell is gone;
                    its Chi-tiết-chi-hộ affordance lives in the Số-HĐ cell beside '+ Chi phí'. */}
                {!boardColumns.isHidden('hoadon') && (
                <td className="ppc-col--hoadon">
                  {(row.chiHoRows ?? []).length === 0 && <span className="ppc-line">—</span>}
                  {(row.chiHoRows ?? []).map((chiHoRow) => (
                    <PhoiPhieuInvoiceCell
                      key={chiHoRow.entryId}
                      tripId={row.tripId}
                      chiHoRow={chiHoRow}
                      ariaLabel={`Số hóa đơn ${phoiChiHoFeeLabel(chiHoRow)} ${billBookingReference(row.billOrBooking)}`}
                      payout={payoutDispositionOf(row.voucherSources, chiHoRow)}
                    />
                  ))}
                  <span className="ppc-cell-actions">
                    <button type="button" className="btn btn--secondary btn--icon" aria-label={`Chi tiết chi hộ ${billBookingReference(row.billOrBooking)}`} title="Chi tiết chi hộ" onClick={() => { setTienDuongTripId(null); setChiHoTripId(row.tripId); }}><ReceiptText size={14} aria-hidden="true" /></button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      aria-label={`Thêm chi phí phát sinh ${billBookingReference(row.billOrBooking)}`}
                      onClick={() => { setChiHoTripId(null); setTienDuongTripId(null); setAddExpenseTripId(row.tripId); }}
                    >
                      + Chi phí
                    </button>
                  </span>
                </td>
                )}
                {!boardColumns.isHidden('money') && (
                <td className="ppc-col--money">
                  <span className="ppc-line"><span className="ppc-value">{money(row.tienDuong)}</span></span>
                  {(row.pendingTienDuongCount ?? 0) > 0 && (
                    <span className="ppc-line ppc-pending">
                      Chờ duyệt: {formatMoney(row.pendingTienDuongAmount ?? 0)} ₫ ({row.pendingTienDuongCount})
                    </span>
                  )}
                  <button type="button" className="btn btn--secondary" onClick={() => { setChiHoTripId(null); setTienDuongTripId(row.tripId); }}>Xem chi tiết</button>
                </td>
                )}
                {!boardColumns.isHidden('status') && (
                <td className="ppc-col--status">
                  <span className="ppc-line">{row.tripStatus ? STATUS_LABELS[row.tripStatus] ?? '—' : '—'}</span>
                  <small className="ppc-line">{phoiStatusLine(row)}</small>
                </td>
                )}
                {/* CR12-03 (SIL-1464) — Ghi chú kế toán: the accountant's OWN
                    note, editable inline for write-capable roles. */}
                {!boardColumns.isHidden('ghichu-ketoan') && (
                <td className={ppcColClass('ghichu-ketoan')}>
                  <PhoiPhieuAccountantNoteCell row={row} canEdit={canEditAccountantNote} onActionError={(text) => setMessage({ kind: 'err', text })} />
                </td>
                )}
                {/* Ticket 18/11 Task 3.1e — GHI CHÚ ngay sau TRẠNG THÁI: the composed
                    note of the lot (CUS trước, điều vận sau) — '—' when the lot has none. */}
                {!boardColumns.isHidden('ghichu') && <td className="ppc-col--ghichu">{row.ghiChu ?? '—'}</td>}
                {!boardColumns.isHidden('date') && (
                <td className="ppc-col--date">
                  <span className="ppc-line">{formatDate(row.transportDate ?? null, { empty: 'Chưa có ngày hẹn' })}</span>
                  {row.phoiTakenDate && (
                    <small className="ppc-line">Nhận phơi: {formatDate(row.phoiTakenDate, { empty: '—' })}</small>
                  )}
                </td>
                )}
                {!boardColumns.isHidden('ghichu-vantai') && (
                <td className="ppc-col--ghichu">
                  {phoiNotReceivedMessage(row) && (
                    <span className="ppc-phoi-overdue">{phoiNotReceivedMessage(row)}</span>
                  )}
                  {row.cusDispatchNotes.length ? row.cusDispatchNotes.join('; ') : '—'}
                </td>
                )}
                {!boardColumns.isHidden('ghichu-ops') && (
                <td className="ppc-col--ghichu-ops">
                  {/* 28/11 staging audit — the note column clamps to 2 lines
                      behind the sanctioned measured 'Xem thêm' reveal (spec:
                      'giới hạn 2 dòng + Xem thêm'); the native title is a
                      bonus, never the carrier of the value. */}
                  {row.opsRecoveryNotes?.length ? <OpsNoteClamp notes={row.opsRecoveryNotes} /> : '—'}
                </td>
                )}
                {!boardColumns.isHidden('ghichu-lai-xe') && <td className="ppc-col--ghichu">{row.driverNote ?? '—'}</td>}
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="ppc-board-hint ledger-desktop">Vuốt ngang để xem đầy đủ các cột.</p>
      </>)}
      {unattachedTrips.length > 0 && (
        <section className="ppc-unattached" aria-label="Ngoài chốt">
          <h2 className="ppc-unattached__title">Ngoài chốt</h2>
          <UnattachedTripsTable trips={unattachedTrips} />
        </section>
      )}
      {tienDuongTripId != null && (
        <PhoiPhieuTienDuongDialog
          tripId={tienDuongTripId}
          shipmentId={rows.find((row) => row.tripId === tienDuongTripId)!.shipmentId}
          billOrBooking={rows.find((row) => row.tripId === tienDuongTripId)?.billOrBooking}
          carrier={carrierOf(tienDuongTripId)}
          onClose={() => setTienDuongTripId(null)}
          onSaved={() => void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll })}
        />
      )}
      <PhoiPhieuReportSection boardDateFrom={filters.dateFrom} boardDateTo={filters.dateTo} />
      <PhoiPhieuTruckAssignments />
      {/* SIL-1085 (K2.71) — the confirm step between the selection and the
          phiếu: it lists the khoản the phiếu will carry and every khoản it
          leaves out WITH the reason (chưa xác nhận first), so nothing is
          dropped in silence (KB OpsVanHanh §9.2 rule 1). The STK picker rides
          the same state as the strip's own field. */}
      {previewOpen && (
        <PhoiPhieuVoucherPreviewDrawer
          direction={direction}
          rows={selectedRows}
          treasuryAccountId={treasuryAccountId}
          stkAccounts={stkQuery.data?.items ?? []}
          onTreasuryAccountChange={setTreasuryAccountId}
          onClose={() => setPreviewOpen(false)}
          onIssued={(voucher) => void onVoucherIssued(voucher)}
        />
      )}
      {chiHoTripId != null && (
        <PhoiPhieuChiHoDialog
          tripId={chiHoTripId}
          shipmentId={rows.find((row) => row.tripId === chiHoTripId)!.shipmentId}
          billOrBooking={rows.find((row) => row.tripId === chiHoTripId)?.billOrBooking}
          carrier={carrierOf(chiHoTripId)}
          confirmation={filters.confirmation || undefined}
          onClose={() => setChiHoTripId(null)}
          onSaved={() => void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll })}
        />
      )}
      {/* SIL-783 (id 906) — the same ExpenseCreateDrawer the chi-hộ dialog's
          ＋Thêm dòng panel mounts, opened straight from the board row. The
          drawer only renders once the catalog query has its data, and a saved
          expense invalidates the whole rows family so the new khoản lands in
          the board's chi-hộ totals and its Số-HĐ editor list. */}
      {addExpenseTripId != null && catalogQuery.isPending && <p role="status">Đang tải loại phí và nhân viên…</p>}
      {addExpenseTripId != null && catalogQuery.isError && (
        <p role="alert">
          {catalogQuery.error.message}{' '}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => void catalogQuery.refetch()}>Thử lại</button>{' '}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAddExpenseTripId(null)}>Hủy</button>
        </p>
      )}
      {addExpenseTripId != null && catalogQuery.data && addExpenseRow && (
        <ExpenseCreateDrawer
          work={{ tripId: addExpenseRow.tripId, shipmentId: addExpenseRow.shipmentId, shipmentCode: billBookingReference(addExpenseRow.billOrBooking), containerNumber: null }}
          catalog={catalogQuery.data}
          /* SIL-1246 reopen (KB §1.1.4) — lô COMPLETED: cùng banner cảnh báo
             đối soát với đường chi tiết lô và popup Ops (chuỗi dùng chung
             lib/shipment-completed-expense-warning). Lưu KHÔNG bị chặn. */
          completed={addExpenseRow.shipmentStatus === 'COMPLETED'}
          /* Card 191026160000: manual entry carries ONLY the two DRIVER tabs —
             the drawer rejects any other initialGroup, so none is passed here. */
          entryScope="OPS"
          carrier={carrierOf(addExpenseRow.tripId)}
          onClose={() => setAddExpenseTripId(null)}
          onSaved={() => { void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll }); }}
        />
      )}
    </div>
  );
}
