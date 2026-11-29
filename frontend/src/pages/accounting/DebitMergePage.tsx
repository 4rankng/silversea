// Task 2.3 (18/11) — 'Ghép bộ Debit' (/accounting/ghep-bo-debit): the staff
// surface of the ONE 6-group reconciliation grid. All lots, unscoped; Khóa lô
// runs the existing cost-lock channel; Chọn Debit reuses the settlement-round
// flow the chot-debit board runs (same dialog, same createSettlementRound).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DebitMergeItem } from '@tingting/shared';
import { listDebitMergeBoard, debitMergeKeys, lockShipmentCost, unlockShipmentCost, createDebitNoteBatch } from '../../api/shipmentDebit';
import {
  listSettlementRounds,
  DEBIT_SETTLEMENT_ROUNDS_KEY,
  createSettlementRound,
  type AccountingDebitBoardRow,
  type DebitNoteRoundPreview,
  type DebitNoteRoundPreviewItem,
} from '../../api/accountingDebitClient';
import { tripClient } from '../../api/tripClient';
import { useAuth } from '../../hooks/useAuth';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { Role } from '@tingting/shared';
import { useToast } from '../../components/shared/Toast';
import { ApiError } from '../../lib/api';
import { useReasonPrompt } from '../../components/reason-prompt';
import { Breadcrumbs } from '../../components/shared/Breadcrumbs';
import { Alert } from '../../components/shared/Alert';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import { qk } from '../../api/keys';
import { Skeleton } from '../../components/shared/Skeleton';
import { Btn, Modal } from '../../components/UI';
import { formatCurrency } from '../../lib/format';
import { downloadCSV } from '../../lib/csv';
import { DateRangeFields } from '../../design-system';
import { filterDebitMergeRows, sortDebitMergeRowsDesc } from '../../features/accounting/debit-merge-view';
import { UnmergeRevGroupAction } from '../../features/shipments/debit/UnmergeRevGroupAction';
import { DebitSettlementRoundDialog } from './DebitSettlementRoundDialog';
import { DebitNotePreviewDialog, type DebitNoteSavePayload } from './DebitNotePreviewDialog';
import { DebitMergeGrid } from '../../features/accounting/DebitMergeGrid';
import { DebitMergeMobileList } from '../../features/accounting/DebitMergeMobileList';
import { UnattachedTripsTable } from '../../features/shipments/debit/ShipmentDebitTables.unattached';
import { actionErrorMessage } from '../../lib/api/action-error';
import { usePeriodRange } from '../../hooks/usePeriodRange';
import './DebitMergePage.css';

/** The dialog rides the chot-debit board's row contract; the merge rows
 *  carry every field it reads (ngày span, customer pair, thu tổng, and the
 *  FIN-04 settlement facts — dispatch carrier identity + the payable
 *  fallback). The trả side carries ONLY that payable fallback (Lô 1 = nhóm
 *  rate, lô phụ 0₫); the grid itself still has no giá vốn. */
function toSettlementDialogRow(row: DebitMergeItem): AccountingDebitBoardRow {
  return {
    shipmentId: row.shipmentId,
    code: row.code,
    customerName: row.customerName,
    customerId: row.customerId,
    carrierKeys: row.carrierKeys ?? [],
    ngay: row.deliveryDate,
    billOrBooking: row.billOrBookNumber,
    containers: row.containers.map((container) => container.containerNumber ?? ''),
    phanXe: row.phanXe ?? [],
    factoryName: row.factoryName,
    routeName: row.routeName,
    truckPlates: [],
    lcl: null,
    thu: {
      cuocThu: row.revenue.cuoc,
      lachHuyen: row.revenue.lachHuyen,
      phuPs: row.revenue.phuPhi,
      phatSinhCus: row.revenue.phatSinh,
      tongThu: row.revenue.tong,
    },
    tra: { cuocTraDv: row.carrierPayable ?? null, lachHuyenDv: null, phatSinhDv: null, tong1: row.carrierPayable ?? null, phiRu: null },
    chiPhiNgoai: null,
    loiNhuan: null,
    ghiChu: null,
    adjustment: { status: 'NONE', requestId: null, requestedAt: null, confirmedAt: null },
    debitHiddenAt: null,
    costLockedAt: row.control.lockStatus === 'LOCKED' ? row.control.lockedAt ?? '' : null,
  };
}

export function DebitMergePage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [customerId, setCustomerId] = useState('');
  const [routeFilter, setRouteFilter] = useState('');
  // SIL-876 (hotfix CR-009.1) — tìm kiếm (Bill/Cont/KH) + lọc Tu ngày–Đen
  // ngày; mặc định sort DESC do helper lo (mới nhất lên đầu).
  const [search, setSearch] = useState('');
  const periodRange = usePeriodRange();
  const [dateFrom, setDateFrom] = useState(periodRange.from);
  const [dateTo, setDateTo] = useState(periodRange.to);
  // UX-01 (audit 2026-11-27) — ≤1023px the secondary filters (Khách hàng /
  // ngày / Tuyến đường) fold behind the 'Bộ lọc' disclosure. The open state
  // lives here, never in the DOM swap, so toggling the panel cannot reset a
  // half-typed query.
  const [secondaryFiltersOpen, setSecondaryFiltersOpen] = useState(false);
  // UX-02 — the card face mounts ONLY in the phone band (≤767px, the same
  // query the page CSS hands the viewport over at): the desktop tree never
  // carries a second interactive twin of every row control, and the grid
  // keeps its ≥768px behavior untouched. The list css keeps the matching
  // display band as the resize-transition belt.
  const showMobileCards = useMediaQuery('(max-width: 767px)');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [settlementOpen, setSettlementOpen] = useState(false);
  // SIL-866 (hotfix CR-009.1) — the [Xuất Debit Note] step lives HERE (the
  // Ghép bộ Debit chain Khóa lô → Chọn Debit → Xuất): the same preview-first
  // contract the chot-debit board ran — the preview reads the đợt's frozen
  // basis, and ONLY [Lưu] pushes numbers to Công nợ (KB K10.37 §10.6.9 +
  // K10.46 §10.7.4): [Lưu và tải file XLSX] exports the preview as XLSX
  // without creating a Debit Note.
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [exportingNote, setExportingNote] = useState(false);
  // Pattern catch surface error.message (mẫu màn close): a save/export
  // refusal reads verbatim INSIDE the preview dialog — never silent (SIL-971).
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [lockConfirmOpen, setLockConfirmOpen] = useState(false);

  // ShipmentDebitWorkspace's canLock law (ADMIN | ACCOUNTANT | CUS) — the
  // same gating the workspace's KHÓA LÔ HÀNG button preserves.
  const canLock = user?.role === Role.ADMIN || user?.role === Role.ACCOUNTANT || user?.role === Role.CUS;
  // createSettlementRound is gated server-side to the office trio + CUS
  // (ticket 2.3 — CUS runs Chọn Debit on its own fee-complete lots).
  const canChooseDebit = user?.role === Role.ADMIN || user?.role === Role.MANAGER || user?.role === Role.ACCOUNTANT;
  // POST /shipments/debit-notes is gated to CUS | ACCOUNTANT | ADMIN.
  const canExportDebitNote = user?.role === Role.ADMIN || user?.role === Role.ACCOUNTANT || user?.role === Role.CUS;
  // SIL-923 — the unlock trio (the /unlock route clearance, SIL-721): when
  // every picked lot is LOCKED the toolbar slot becomes [Mở khóa].
  const canUnlock = user?.role === Role.ADMIN || user?.role === Role.MANAGER || user?.role === Role.ACCOUNTANT;
  const { prompt, dialog: reasonDialog } = useReasonPrompt();
  // SIL-1395 (DEB-01) — the settlement form tracks the picked lots LIVE (the
  // old ref froze a snapshot at open, so a lot-state change mid-form never
  // reached it and the stale submit was only refused server-side as 409).
  const [settlementPickIds, setSettlementPickIds] = useState<number[]>([]);
  // SIL-1395 (DEB-01) — a 409 on Khóa lô/Mở khóa leaves the message + the
  // [Làm mới] remedy on screen (a toast alone fades before the operator acts).
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  // QA 28/11 finding 03 — the round the last Chọn Debit created, so the
  // export preview's picker can preselect it (continue directly to export).
  const justClosedRound = useRef<number | null>(null);

  const board = useQuery({
    queryKey: debitMergeKeys.board(false),
    queryFn: () => listDebitMergeBoard({}),
    // QA 28/11 F18 (CR-010 3.1) — an approval made in ANOTHER tab (Chi phí
    // Ops) stayed invisible here forever: red amounts + the "Chờ kế toán
    // duyệt chi phí" tooltip until a manual reload (the app default disables
    // refetchOnWindowFocus). The 15s poll surfaces the approval inside the
    // QA window while the view is open; staleTime 10s + the local focus
    // override refresh immediately when the operator returns to this tab
    // after the background-paused interval. Polling refetches in place, so
    // the page's own filter state and scroll position survive.
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
  const bootstrap = useQuery({ queryKey: qk.shipmentDebit.bootstrap, queryFn: () => tripClient.getBootstrap() });
  // SIL-866 — the đợt chốt (Lần · Tháng · Năm) list behind the preview's
  // picker; same source the chot-debit board's preview read.
  const roundsQuery = useQuery({
    queryKey: DEBIT_SETTLEMENT_ROUNDS_KEY,
    queryFn: listSettlementRounds,
  });

  // UX-01 — the disclosure badge's live count: one point per APPLIED
  // secondary filter (Khách hàng, Tuyến đường, and the date range as one once
  // either end is set). SIL-1295: the seeded work-period window is the board's
  // DEFAULT, not a filter the user applied — the point appears only after the
  // user touches the date fields (and drops again when they clear them).
  // The always-visible search box is not counted.
  const [dateFilterTouched, setDateFilterTouched] = useState(false);
  const activeFilterCount = (customerId !== '' ? 1 : 0)
    + (routeFilter.trim() !== '' ? 1 : 0)
    + ((dateFilterTouched && (dateFrom !== '' || dateTo !== '')) ? 1 : 0);

  const rows = useMemo(() => {
    const all = sortDebitMergeRowsDesc(board.data?.items ?? []);
    const needle = routeFilter.trim().toLowerCase();
    return filterDebitMergeRows(all, { search, dateFrom, dateTo }).filter((row) => {
      if (customerId !== '' && String(row.customerId ?? '') !== customerId) return false;
      if (needle !== '' && !(row.routeName ?? '').toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [board.data, customerId, routeFilter, search, dateFrom, dateTo]);

  // SIL-1395 (DEB-01) — live dialog rows: the picked lots re-derived from the
  // current board on every refetch, so the form's availability guard sees the
  // real lot state instead of the open-time snapshot.
  const settlementDialogRows = useMemo(
    () => settlementPickIds
      .map((id) => rows.find((row) => row.shipmentId === id))
      .filter((row): row is DebitMergeItem => row != null)
      .map(toSettlementDialogRow),
    [settlementPickIds, rows],
  );

  // SIL-974 (K10.54 §10.8.6) — the ngoài-chốt section rides the DISPLAYED
  // rows (post-filter), so the exclusion total always describes the table
  // above it; hidden entirely when no displayed lot carries such a trip.
  const unattachedTrips = useMemo(() => rows.flatMap((row) => row.unattachedTrips ?? []), [rows]);
  const excludedTotal = useMemo(() => {
    const known = unattachedTrips
      .map((trip) => trip.feeTotal)
      .filter((value): value is number => value != null && Number.isFinite(value));
    return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0);
  }, [unattachedTrips]);

  const refreshBoard = () => {
    void queryClient.invalidateQueries({ queryKey: debitMergeKeys.all });
  };

  // UX-02 — ONE selection toggle shared by the desktop grid and the mobile
  // card list: both faces mutate the same Set, so batch selection and the
  // toolbar's "Đã chọn N lô" count stay exact across a layout switch.
  const toggleLotSelection = (id: number, next: boolean) => {
    setSelectedIds((current) => {
      const set = new Set(current);
      if (next) set.add(id);
      else set.delete(id);
      return set;
    });
  };

  // Khóa lô per selected lot — the existing cost-lock channel, one
  // UUID per lock (replay-safe, same as the workspace's button).
  const lockMutation = useMutation({
    mutationFn: async (shipmentIds: number[]) => {
      for (const shipmentId of shipmentIds) {
        await lockShipmentCost(shipmentId, crypto.randomUUID());
      }
      return shipmentIds;
    },
    onSuccess: (locked) => {
      // SIL-923 — the selection STAYS: the toolbar slot swaps [Khóa lô] →
      // [Mở khóa] on the just-locked picks immediately.
      refreshBoard();
      toast({ kind: 'success', message: `Đã khóa chi phí ${locked.length} lô.` });
    },
    onError: (error: Error) => {
      toast({ kind: 'error', message: error instanceof ApiError ? error.message : 'Không khóa được lô. Vui lòng thử lại.' });
      // SIL-1395 (DEB-01) — a 409 means the real lot state moved: re-sync the
      // action availability immediately and keep message + [Làm mới] on screen.
      if (error instanceof ApiError && error.status === 409) {
        setConflictNotice(error.message);
        refreshBoard();
      }
    },
  });

  // SIL-923 — the toolbar's post-lock [Mở khóa] for the unlock trio: one
  // reason for the whole batch, the existing /unlock channel per lot.
  const unlockMutation = useMutation({
    mutationFn: async ({ shipmentIds, reason }: { shipmentIds: number[]; reason: string }) => {
      for (const shipmentId of shipmentIds) {
        await unlockShipmentCost(shipmentId, { reason }, crypto.randomUUID());
      }
      return shipmentIds;
    },
    onSuccess: (unlocked) => {
      setSelectedIds(new Set());
      refreshBoard();
      toast({ kind: 'success', message: `Đã mở khóa chi phí ${unlocked.length} lô.` });
    },
    onError: (error: Error) => {
      toast({ kind: 'error', message: error instanceof ApiError ? error.message : 'Không mở khóa được lô. Vui lòng thử lại.' });
      // SIL-1395 (DEB-01) — same conflict law as Khóa lô above.
      if (error instanceof ApiError && error.status === 409) {
        setConflictNotice(error.message);
        refreshBoard();
      }
    },
  });

  const settlementMutation = useMutation({
    mutationFn: createSettlementRound,
    onSuccess: async (created) => {
      setSettlementOpen(false);
      // SIL-1325 (K6.64) — the selection STAYS: the next step of the chain
      // (Khóa lô → Chọn Debit → Xuất) runs on exactly these ticked lots, so
      // clearing them forced a re-tick after every chốt (the toolbar's
      // "Đã chọn N lô" vanished and [Xuất Debit Note] locked).
      refreshBoard();
      // SIL-1325 (K6.64) — the just-closed đợt reaches the export picker IN
      // THIS SESSION: the rounds list is refetched NOW (no reload, no stale
      // snapshot) and preselected in the preview via initialRoundId below.
      await queryClient.refetchQueries({ queryKey: DEBIT_SETTLEMENT_ROUNDS_KEY }, { cancelRefetch: true });
      justClosedRound.current = created.id;
      toast({ kind: 'success', message: 'Đã chốt đợt Chọn Debit.' });
    },
    onError: (error: Error) => {
      // SIL-1227 — raw `error.message` surfaced "NetworkError…" offline; the
      // sweep contract (lib/api/action-error) owns the mapping and the
      // offline save sentence.
      const message = actionErrorMessage('chốt đợt Chọn Debit', error, 'Không thể chốt đợt. Vui lòng thử lại.');
      if (message) toast({ kind: 'error', message });
      // SIL-1395 (DEB-01) — the popup keeps the message + [Làm mới]; the board
      // re-syncs so the form re-derives availability from the real state.
      if (error instanceof ApiError && error.status === 409) refreshBoard();
    },
  });

  // SIL-866 — the selected lots drive the export: the selection scopes the
  // preview's đợt picker, and a still-unlocked selection asks for consent
  // first (the SAME law the chot-debit board's export ran — FB-094).
  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.has(row.shipmentId)),
    [rows, selectedIds],
  );

  // SIL-1142 — the surface's Tách nhóm / Hủy ghép entry (QA: tick a merged
  // lot on Ghép bộ Debit → no path to untie the group anywhere). The SAME
  // shared component + endpoint the chot-debit strip runs
  // (UnmergeRevGroupAction → POST /shipments/lcl/unmerge-group), keyed on the
  // single-distinct-group law that page pinned: the selection must carry
  // exactly ONE merged group — REV first, else the cost group. The unmerge
  // dissolves the WHOLE group (the dialog copy says so), so one ticked
  // merged lot is enough to arm the action while mixed/multiple groups is a
  // refusal, never a guess. The cost lock (Khóa lô) freezes the group
  // exactly like the chot-debit board's costLockedAt gate.
  const selectedMergedRows = useMemo(
    () => selectedRows.filter((row) => row.revGroupId != null || row.costGroupId != null),
    [selectedRows],
  );
  const unmergeTarget = useMemo(() => {
    const revIds = new Set<string>();
    const costIds = new Set<string>();
    for (const row of selectedMergedRows) {
      if (row.revGroupId != null) revIds.add(row.revGroupId);
      if (row.costGroupId != null) costIds.add(row.costGroupId);
    }
    if (revIds.size === 1 && costIds.size <= 1) return { dimension: 'REV' as const, groupId: [...revIds][0] };
    if (revIds.size === 0 && costIds.size === 1) return { dimension: 'COST' as const, groupId: [...costIds][0] };
    return null;
  }, [selectedMergedRows]);
  const unmergeDisabledReason = selectedMergedRows.length === 0
    ? 'Chọn một lô đã ghép (Ghép cước thu khách hoặc Ghép trả ĐV) để tách nhóm.'
    : selectedMergedRows.some((row) => row.control.lockStatus === 'LOCKED')
      ? 'Nhóm ghép đã chốt kế toán — không thể tách nhóm.'
      : unmergeTarget == null
        ? 'Các lô đang chọn thuộc nhóm ghép khác nhau — bỏ bớt lựa chọn để tách từng nhóm.'
        : null;
  // The disabled button still names its most likely dimension: a selection
  // touching any cost group reads the ghép-TRẢ-ĐV copy (the QA repro's own
  // shape), pure-REV selections read the ghép-cước one.
  const unmergeFallbackDimension = selectedMergedRows.some((row) => row.costGroupId != null)
    ? 'COST' as const
    : 'REV' as const;

  const unlockedSelectedRows = useMemo(
    () => selectedRows.filter((row) => row.control.lockStatus !== 'LOCKED'),
    [selectedRows],
  );
  const selectedCustomerIds = useMemo(
    () => [...new Set(selectedRows.map((row) => row.customerId).filter((id): id is number => id != null))],
    [selectedRows],
  );

  // SIL-1325 (K6.64) — the Chọn Debit popup's Lần default reads the rounds
  // already closed for THIS customer (single-customer law of the dialog; a
  // mixed selection cannot be scoped, so the unfiltered list stands).
  const settlementUsedRounds = useMemo(() => {
    const items = roundsQuery.data?.items ?? [];
    if (selectedCustomerIds.length !== 1) return items;
    return items.filter((round) => round.customerId === selectedCustomerIds[0]);
  }, [roundsQuery.data, selectedCustomerIds]);
  function requestExportDebitNote() {
    if (selectedRows.length === 0 || exportingNote) return;
    setPreviewError(null);
    // SIL-1325 (K6.64) — every preview open re-reads the đợt list: a chốt
    // made on the chot-debit board (or inside the 15s-stale window) reaches
    // the picker without a reload; the dialog preselects when it lands.
    void queryClient.invalidateQueries({ queryKey: DEBIT_SETTLEMENT_ROUNDS_KEY });
    if (unlockedSelectedRows.length > 0) setLockConfirmOpen(true);
    else setExportPreviewOpen(true);
  }
  /** FB-094 law, moved with the button (SIL-866): the consent act locks the
   *  still-unlocked selected lots (the SAME lockShipmentCost channel the
   *  [Khóa lô] button runs), then the preview opens. */
  const lockSelectedForExport = async () => {
    for (const row of unlockedSelectedRows) {
      await lockShipmentCost(row.shipmentId, crypto.randomUUID());
    }
  };
  /** The SAVE act (SIL-855 contract): [Lưu] issues the consolidated note for
   *  the CHOSEN ĐỢT — its full lot set — and reconciles the issued totals
   *  against the preview's. This is the ONLY act that pushes to Công nợ
   *  (KB K10.37 §10.6.9 + K10.46 §10.7.4). */
  async function saveDebitNote(payload: DebitNoteSavePayload): Promise<void> {
    if (payload.lotIds.length === 0) throw new Error('Không có lô nào được chọn.');
    const { id: documentId, totalNet, totalTax, totalGross } = await createDebitNoteBatch(payload.lotIds, payload.roundId);
    if (totalNet != null && (totalNet !== payload.totals.net || totalTax !== payload.totals.tax || totalGross !== payload.totals.gross)) {
      throw new Error(
        `Tổng Debit Note phát hành (#${documentId}) lệch bảng xem trước đợt ${payload.roundLabel}`
        + ` — phát hành ${formatCurrency(totalNet)}/${formatCurrency(totalTax)}/${formatCurrency(totalGross)}`
        + ` so với xem trước ${formatCurrency(payload.totals.net)}/${formatCurrency(payload.totals.tax)}/${formatCurrency(payload.totals.gross)}.`
        + ' Số liệu đã đẩy sang Công nợ. Không tự động tải file.',
      );
    }
    void queryClient.invalidateQueries({ queryKey: debitMergeKeys.all });
  }
  async function saveDebitNoteOnly(payload: DebitNoteSavePayload) {
    if (exportingNote) return;
    setExportingNote(true);
    setPreviewError(null);
    try {
      await saveDebitNote(payload);
      setExportPreviewOpen(false);
      toast({ kind: 'success', message: `Đã lưu Debit Note (${payload.lotIds.length} lô, đợt ${payload.roundLabel}) — số liệu đã đẩy sang Công nợ.` });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'Không lưu được Debit Note. Vui lòng thử lại.';
      setPreviewError(message);
      toast({ kind: 'error', message });
    } finally {
      setExportingNote(false);
    }
  }
  /** KB K10.37 §10.6.9 + K10.46 §10.7.4 — [Lưu và tải file XLSX] exports the
   *  PREVIEW as XLSX and creates NO Debit Note: no
   *  POST /shipments/debit-notes, nothing reaches Công nợ. SIL-1092
   *  (K3.86 + K6.32) — direction-aware file: a THU đợt prints the GIẤY BÁO NỢ
   *  (BKS báo khách); a TRA đợt prints the BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ
   *  (BKS thực + loại xe tính cước trả, never the billing plate). */
  async function downloadDebitNotePreview(preview: DebitNoteRoundPreview) {
    if (exportingNote) return;
    setExportingNote(true);
    setPreviewError(null);
    // SIL-1092 (K3.86/K6.32) — chiều rides the label (Phải thu/Phải trả) so
    // the toast cannot confuse a THU and a TRA đợt of the same kỳ; the
    // subtitle below inherits it instead of repeating the ternary.
    const roundLabel = `Lần ${preview.round.roundNo} · ${preview.round.periodKey} · ${preview.round.direction === 'THU' ? 'Phải thu' : 'Phải trả'}`;
    const isTra = preview.round.direction === 'TRA';
    const plateHeaders: string[] = isTra
      ? ['BKS thực', 'Loại xe tính cước trả']
      : ['BKS báo khách', 'GHI CHÚ'];
    const headers = ['Lô', 'Khách hàng', ...plateHeaders, 'Tiền trước thuế'];
    const rowCells = (item: DebitNoteRoundPreviewItem): Array<string | number> => [
      item.billOrBooking ?? `#${item.shipmentId}`,
      item.customerName ?? preview.round.customerName ?? '—',
      ...(isTra
        ? [item.actualTruckNo?.trim() || '—', item.vehicleType?.trim() || '—']
        // SIL-1094 — GHI CHÚ: "Ghép xe cùng Bill [Số Bill Lô 1]" trên dòng lô
        // ghép; lô không ghép để trống (absence is not data).
        : [item.billingTruckNo?.trim() || '—', item.mergeNote?.trim() || '']),
      item.net,
    ];
    // The 4 closing rows keep the preview table's shape: label + one empty
    // cell per middle column + the money in the last column.
    const totalsRow = (label: string, value: number): Array<string | number> => [
      label, ...Array<string>(headers.length - 2).fill(''), value,
    ];
    try {
      await downloadCSV(
        `${isTra ? 'ban-ke-cong-no-nha-xe-phai-tra' : 'giay-bao-no'}-${selectedRows[0]?.billOrBookNumber || 'chua-xac-dinh'}.xlsx`,
        headers,
        [
          ...preview.items.map(rowCells),
          // 4 dòng tổng — cùng bảng xem trước trong hộp thoại.
          totalsRow('Tổng tiền trước thuế', preview.totals.net),
          totalsRow('Giảm giá', 0),
          totalsRow('VAT', preview.totals.tax),
          totalsRow('Tổng tiền sau thuế', preview.totals.gross),
        ],
        {
          title: isTra ? 'BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ' : 'GIẤY BÁO NỢ',
          subtitle: `Đợt ${roundLabel} · ${preview.round.customerName ?? '—'} · VAT ${preview.round.vatRate}%`,
          // SIL-1094 — both directions share the 5-column shape now (GHI CHÚ
          // on the THU Debit Note, Loại xe tính cước trả on the TRA sheet).
          columnTypes: ['text', 'text', 'text', 'text', 'currency'],
          hideTotals: true,
        },
      );
      toast({ kind: 'success', message: `Đã tải file XLSX (${preview.items.length} lô, đợt ${roundLabel}) — bản xem trước, chưa ghi công nợ.` });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'Không xuất được file XLSX. Vui lòng thử lại.';
      setPreviewError(message);
      toast({ kind: 'error', message });
    } finally {
      setExportingNote(false);
    }
  }

  const customerOptions = (bootstrap.data?.customers ?? []).map((customer) => ({
    value: String(customer.id),
    label: customer.fullName ? `${customer.name} - ${customer.fullName}` : customer.name,
  }));

  // SIL-1369 (UX-07) — the reserve band follows the bulk bar's MEASURED
  // height (border-box, via ResizeObserver): QA retest hit a 197px/4-row face
  // at 390px while the CSS math assumed 82px/2 rows, and the covered 'Phí chi
  // tiết' button stayed unreachable (the page could not scroll clear). The
  // page publishes --debit-merge-bulkbar-h; the CSS reserve = offset 16px +
  // measured height + 8px clearance + safe-area — exactly enough scroll room
  // for every card control to clear the bar at full scroll, whatever the face
  // wraps to. jsdom (and engines without ResizeObserver) measure once per
  // commit, same fallback as DebitMergeGrid's pane observer.
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (root == null) return;
    const bar = root.querySelector<HTMLElement>('.debit-merge__bulkbar');
    if (bar == null) {
      root.style.removeProperty('--debit-merge-bulkbar-h');
      return;
    }
    const measure = () => {
      root.style.setProperty('--debit-merge-bulkbar-h', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--debit-merge-bulkbar-h');
    };
  }, [selectedIds.size]);

  return (
    <div
      ref={rootRef}
      className={`debit-merge-page data-workspace${selectedIds.size > 0 ? ' debit-merge-page--bulkbar-clearance' : ''}`}
      data-selection={selectedIds.size > 0 ? 'on' : 'off'}
    >
      <Breadcrumbs items={[{ label: 'Kế toán', to: '/accounting' }, { label: 'Ghép bộ Debit' }]} />
      {board.isError && <Alert variant="error">Không thể tải bảng Ghép bộ Debit. Vui lòng thử lại.</Alert>}
      <section className="debit-merge-page__workspace" aria-label="Bảng Ghép bộ Debit" aria-busy={board.isFetching}>
        <header className="debit-merge-page__header">
          <h1 className="debit-merge-page__title">Ghép bộ Debit</h1>
        </header>
        {/* SIL-1395 (DEB-01) — the 409 conflict surface: the server's clear
            message stays on screen with its [Làm mới] remedy (a toast fades
            before the operator can act on it). */}
        {conflictNotice != null && (
          <div role="alert" className="debit-merge-page__conflict">
            <span>{conflictNotice}</span>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => { setConflictNotice(null); refreshBoard(); }}
            >
              Làm mới
            </button>
          </div>
        )}
        {board.isPending ? (
          <Skeleton height={320} />
        ) : (
          <>
            <DebitMergeGrid
            rows={rows}
            storageKey="debit-merge-hidden-cols"
            selection={selectedIds}
            onSelectionChange={toggleLotSelection}
            canLock={canLock}
            canChooseDebit={canChooseDebit}
            canExportDebitNote={canExportDebitNote}
            exportDebitPending={exportingNote}
            lockPending={lockMutation.isPending}
            onLockSelected={(ids) => lockMutation.mutate(ids)}
            canUnlock={canUnlock}
            unlockPending={unlockMutation.isPending}
            onUnlockSelected={canUnlock
              ? (ids) => {
                void prompt(`Nhập lý do mở khóa chi phí ${ids.length} lô đã chọn.`, { confirmLabel: 'Mở khóa lô', reasonLabel: 'Lý do mở khóa (bắt buộc)' })
                  .then((reason) => { if (reason != null) unlockMutation.mutate({ shipmentIds: ids, reason }); });
              }
              : undefined}
            toolbarUnmerge={(
              <UnmergeRevGroupAction
                id="debit-merge-tach-nhom"
                groupId={unmergeTarget?.groupId ?? ''}
                dimension={unmergeTarget?.dimension ?? unmergeFallbackDimension}
                lotRef={selectedMergedRows
                  .map((row) => row.billOrBookNumber ?? row.code ?? `#${row.shipmentId}`)
                  .filter(Boolean)
                  .join(', ')}
                disabledReason={unmergeDisabledReason}
                onUnmerged={() => {
                  setSelectedIds(new Set());
                  refreshBoard();
                }}
              />
            )}
            onChooseDebit={(picked) => {
              setSettlementPickIds(picked.map((row) => row.shipmentId));
              setSettlementOpen(true);
            }}
            onExportDebitNote={canExportDebitNote ? () => requestExportDebitNote() : undefined}
            quickFilters={(
              /* UX-01 (audit 2026-11-27) — ONE filter toolbar. ≥1024px every
                 control sits on one row (search, Khách hàng, Từ/Đến ngày,
                 Tuyến đường) at a shared single-line height. ≤1023px the
                 search row shortens and the secondary set folds behind the
                 'Bộ lọc' disclosure with its live active count. The panel is
                 ONE DOM for both layouts (display:contents on desktop), so
                 filter values and field ids never duplicate and a toggled
                 panel keeps every query. */
              <div className="debit-merge-filterbar" data-testid="debit-merge-filterbar">
                <label className="debit-merge-filter debit-merge-filter--search">
                  <span>Tìm kiếm</span>
                  {/* SIL-876 — Bill / Cont / Khách hàng trên cùng một ô. */}
                  <input
                    type="search"
                    value={search}
                    placeholder="Số Bill, container, khách hàng"
                    aria-label="Tìm lô theo số Bill, container hoặc khách hàng"
                    onChange={(event) => { setSelectedIds(new Set()); setSearch(event.target.value); }}
                  />
                </label>
                <button
                  type="button"
                  className="debit-merge-filterbar__toggle"
                  aria-expanded={secondaryFiltersOpen}
                  aria-controls="debit-merge-filter-panel"
                  data-testid="debit-merge-filterbar-toggle"
                  onClick={() => setSecondaryFiltersOpen((open) => !open)}
                >
                  Bộ lọc
                  {activeFilterCount > 0 && <span className="debit-merge-filterbar__count">{activeFilterCount}</span>}
                </button>
                <div
                  id="debit-merge-filter-panel"
                  className={`debit-merge-filterbar__panel${secondaryFiltersOpen ? ' debit-merge-filterbar__panel--open' : ''}`}
                  data-testid="debit-merge-filter-panel"
                >
                  <UuiSelectField
                    label="Khách hàng"
                    value={customerId}
                    onChange={(event) => { setSelectedIds(new Set()); setCustomerId(event.target.value); }}
                    options={[{ value: '', label: 'Tất cả' }, ...customerOptions]}
                  />
                  {/* SIL-876 — lọc Tu ngày–Đen ngày trên cột Ngày. */}
                  <DateRangeFields
                    id="debit-merge-date-range"
                    ariaLabel="Khoảng ngày giao"
                    from={dateFrom}
                    to={dateTo}
                    onChange={({ from, to }) => { setSelectedIds(new Set()); setDateFilterTouched(true); setDateFrom(from); setDateTo(to); }}
                  />
                  <label className="debit-merge-filter">
                    <span>Tuyến đường</span>
                    <input
                      type="search"
                      value={routeFilter}
                      placeholder="Lọc tuyến"
                      onChange={(event) => setRouteFilter(event.target.value)}
                    />
                  </label>
                </div>
              </div>
            )}
          />
          {/* UX-02 — the ≤767px face of the board: the same filtered rows
              and the SAME selection set the grid runs, so picking a card
              feeds Khóa lô / Chọn Debit / Xuất exactly like picking a row;
              mounted only in the phone band. */}
          {showMobileCards && (
            <DebitMergeMobileList
              rows={rows}
              selection={selectedIds}
              onSelectionChange={toggleLotSelection}
            />
          )}
          </>
        )}
        {/* SIL-974 (K10.54 §10.8.6) — mục "Ngoài chốt" chỉ đọc dưới Bảng 2.3:
            hiển thị các chuyến chưa gắn đầu việc vận chuyển để đối soát,
            KHÔNG vào bất kỳ tổng chốt nào; ẩn khi không có dòng nào. */}
        {unattachedTrips.length > 0 && (
          <section className="debit-merge-unattached" aria-label="Ngoài chốt">
            <h2 className="debit-merge-unattached__title">Ngoài chốt</h2>
            <p className="debit-merge-unattached__excluded">
              Tổng tiền bị loại khỏi chốt: {excludedTotal == null ? 'Chưa xác định' : formatCurrency(excludedTotal)}
            </p>
            <UnattachedTripsTable trips={unattachedTrips} />
          </section>
        )}
      </section>
      <DebitSettlementRoundDialog
        isOpen={settlementOpen}
        rows={settlementDialogRows}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={settlementMutation.error instanceof Error ? settlementMutation.error.message : null}
        onSubmit={settlementMutation.mutateAsync}
        onRefresh={() => { settlementMutation.reset(); refreshBoard(); }}
        onClose={() => setSettlementOpen(false)}
        isPending={settlementMutation.isPending}
        usedRounds={settlementUsedRounds}
      />

      {/* SIL-866 — FB-094 consent, moved with the button: explicit consent
          before the export locks the still-unlocked lots in the selection
          (the SAME [Khóa lô] channel the toolbar button runs). Cancel locks
          nothing; a lock refusal surfaces and the preview never opens. */}
      <Modal
        isOpen={lockConfirmOpen}
        title="Khóa chi phí để xuất Debit Note"
        onClose={() => setLockConfirmOpen(false)}
      >
        <p style={{ margin: '0 0 8px' }}>
          {unlockedSelectedRows.length} lô trong lựa chọn chưa khóa chi phí.
          Debit Note chỉ xuất được từ số liệu đã chốt: hệ thống sẽ khóa chi phí
          {' '}{unlockedSelectedRows.length} lô này — đóng băng đúng số liệu bảng đang hiển thị — rồi xuất Debit Note cho toàn bộ {selectedRows.length} lô đã chọn.
        </p>
        <p className="debit-note" style={{ margin: '0 0 12px' }}>
          {unlockedSelectedRows.map((row) => row.billOrBookNumber ?? row.code ?? `#${row.shipmentId}`).join(', ')}
        </p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Btn variant="secondary" size="sm" onClick={() => setLockConfirmOpen(false)}>Hủy</Btn>
          <Btn
            variant="primary"
            size="sm"
            disabled={exportingNote}
            onClick={async () => {
              setLockConfirmOpen(false);
              try {
                await lockSelectedForExport();
              } catch (error) {
                toast({
                  kind: 'error',
                  message: error instanceof Error && error.message ? error.message : 'Không khóa được lô. Vui lòng thử lại.',
                });
                return;
              }
              refreshBoard();
              setExportPreviewOpen(true);
            }}
          >
            Khóa & xem trước
          </Btn>
        </div>
      </Modal>

      {/* SIL-866 — the preview between [Xuất Debit Note] and the issue, ON the
          Ghép bộ Debit surface where the chain lives: gom theo đợt Lần/Tháng/
          Năm (server preview trên cùng nền khóa đông lạnh), 100% BKS báo
          khách, 4 dòng tổng đối chiếu được; ONLY [Lưu] pushes the đợt to
          Công nợ phải thu/trả (KB K10.37 §10.6.9 + K10.46 §10.7.4). */}
      <DebitNotePreviewDialog
        open={exportPreviewOpen}
        customerIds={selectedCustomerIds}
        rounds={roundsQuery.data?.items ?? []}
        initialRoundId={justClosedRound.current}
        busy={exportingNote}
        error={previewError}
        canReconcile={canUnlock}
        onSaveOnly={(payload) => void saveDebitNoteOnly(payload)}
        onDownloadXlsx={(preview) => void downloadDebitNotePreview(preview)}
        onClose={() => setExportPreviewOpen(false)}
      />
      {reasonDialog}
    </div>
  );
}

export default DebitMergePage;
