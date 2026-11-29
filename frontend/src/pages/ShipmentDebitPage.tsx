// Task 2.3 (18/11) — /shipments-debit REBUILT: the CUS settlement surface now
// renders the ONE 6-column-group Ghép bộ Debit grid (shared with the staff
// page) instead of the retired flat board. Task 1.2's team toggle lives here:
// [Hiện thông tin lô hàng team] — EXACT label, default OFF (own-only scope),
// ON widens the data call to `team=1` and shows the NV phụ trách column.
//
// Laws preserved on this surface:
//   - read-only Alert for roles without manage clearance (the old law);
//   - Khóa lô rides ShipmentDebitWorkspace's canLock law (ADMIN|ACCOUNTANT|CUS)
//     through the existing cost-lock channel;
//   - Chọn Debit enabled only when every picked lot's costs are complete
//     (the ACTIVE cost-lock law — the debit-note export eligibility signal),
//     and only the office trio can actually run it (server-gated);
//   - SIL-776 REV2: the wire carries no giá vốn — the merge contract carries
//     only the thu-khách side;
//   - a lot click opens the Chốt giá bán side drawer (the L2 workspace,
//     manage-only), the same drawer the flat board hosted.
import { useMemo, useState } from 'react';
import { Role } from '@tingting/shared';
import { useAuth } from '../hooks/useAuth';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useQueuedSearchParams } from '../hooks/useQueuedSearchParams';
import { tripClient } from '../api/tripClient';
import {
  listShipmentDebitSummary,
  listDebitMergeBoard,
  debitMergeKeys,
  lockShipmentCost,
  unlockShipmentCost,
  type DebitMergeItem,
} from '../api/shipmentDebit';
import {
  listSettlementRounds,
  DEBIT_SETTLEMENT_ROUNDS_KEY,
  createSettlementRound,
  listSettlementRounds,
  DEBIT_SETTLEMENT_ROUNDS_KEY,
  type AccountingDebitBoardRow,
  type CreateSettlementRoundBody,
  type DebitNoteRoundPreview,
} from '../api/accountingDebitClient';
import { useToast } from '../components/shared/Toast';
import { ApiError } from '../lib/api';
import { Breadcrumbs } from '../components/shared/Breadcrumbs';
import { Btn, Drawer, Modal } from '../components/UI';
import { UuiSelectField } from '../design-system/forms/UuiSelectField';
import { qk } from '../api/keys';
import { Alert } from '../components/shared/Alert';
import { Skeleton } from '../components/shared/Skeleton';
import { useReasonPrompt } from '../components/reason-prompt';
import { DebitMergeGrid } from '../features/accounting/DebitMergeGrid';
import { filterDebitMergeRows, sortDebitMergeRowsDesc } from '../features/accounting/debit-merge-view';
import { DateRangeFields } from '../design-system';
import { DebitLotLclFacts } from '../features/shipments/debit/DebitLotLclFacts';
import { DebitLotSettlementSummary, type DebitLotSettlementEntry } from '../features/shipments/debit/DebitLotSettlementSummary';
import { ShipmentDebitWorkspace } from '../features/shipments/debit/ShipmentDebitWorkspace';
import { DebitSettlementRoundDialog } from './accounting/DebitSettlementRoundDialog';
import { DebitNotePreviewDialog, type DebitNoteSavePayload } from './accounting/DebitNotePreviewDialog';
import { issueConsolidatedDebitNote, downloadRoundPreviewXlsx } from './accounting/debit-note-export';
import { lotLabelOf } from '../features/shipments/debit/debitMoney';
import { actionErrorMessage } from '../lib/api/action-error';
import './ShipmentDebitPage.css';

/** sessionStorage key for the L2 open-state restore (reload persistence). */
const EXPANDED_LOT_KEY = 'shipment-debit.expanded-lot';

/** The team toggle's EXACT label (ticket 18/11 Task 1.2). */
export const TEAM_TOGGLE_LABEL = 'Hiện thông tin lô hàng team';

/** The settlement dialog rides the chot-debit board's row contract; the
 *  merge rows carry every field it reads — the trả side carries ONLY the
 *  FIN-04 payable fallback (Lô 1 = nhóm rate, lô phụ 0₫; no giá vốn on this
 *  surface). Same adapter the staff page runs. */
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

export function ShipmentDebitPage() {
  const { user } = useAuth();
  const canManage = user?.role === Role.ADMIN
    || user?.role === Role.MANAGER
    || user?.role === Role.ACCOUNTANT
    || user?.role === Role.CUS;
  const [params, setSearchParams] = useQueuedSearchParams();
  const updateParam = (key: string, value: string | null) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (!value) next.delete(key);
      else next.set(key, value);
      return next;
    });
  };
  const customerId = params.get('customer') ?? '';
  const routeFilter = params.get('route') ?? '';
  // SIL-876 (hotfix CR-009.1) — tìm kiếm (Bill/Cont/KH) + lọc Tu ngày–Đen
  // ngày ride the URL like the other facets; sort DESC mặc định do helper lo.
  const search = params.get('q') ?? '';
  const dateFrom = params.get('from') ?? '';
  const dateTo = params.get('to') ?? '';
  // Task 1.2 — the toggle's URL state: absent/'false' = OFF (own-only).
  const team = params.get('team') === 'true';

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [settlementOpen, setSettlementOpen] = useState(false);
  // SIL-1395 (DEB-01) — the settlement form tracks the picked lots LIVE (the
  // old ref froze a snapshot at open, so a lot-state change mid-form never
  // reached it and the stale submit was only refused server-side as 409).
  const [settlementPickIds, setSettlementPickIds] = useState<number[]>([]);
  // SIL-1395 (DEB-01) — a 409 on Khóa lô/Mở khóa leaves the message + the
  // [Làm mới] remedy on screen (a toast alone fades before the operator acts).
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  // SIL-1416 (BUG-06) — the export step's state, the SAME shape the Ghép bộ
  // Debit page runs (SIL-866): consent modal for still-unlocked picks, then
  // the preview dialog over the đợt list.
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [exportingNote, setExportingNote] = useState(false);
  const [lockConfirmOpen, setLockConfirmOpen] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const { toast } = useToast();
  // SIL-1402 — the export step's state, the SAME shape the Ghép bộ Debit
  // page runs (SIL-866): consent modal for still-unlocked picks, then the
  // preview dialog over the đợt list.
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [exportingNote, setExportingNote] = useState(false);
  const [lockConfirmOpen, setLockConfirmOpen] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Khóa lô: ShipmentDebitWorkspace's canLock law, preserved verbatim.
  const canLock = user?.role === Role.ADMIN || user?.role === Role.ACCOUNTANT || user?.role === Role.CUS;
  // Ticket 2.3 (18/11) — CUS runs Chọn Debit like accounting once its picks
  // are fee-complete; the completeness + lock law lives in the grid.
  const canChooseDebit = user?.role === Role.ADMIN || user?.role === Role.MANAGER || user?.role === Role.ACCOUNTANT || user?.role === Role.CUS;
  // SIL-923 — the unlock trio (the /unlock route clearance, SIL-721): when
  // every picked lot is LOCKED they get [Mở khóa]; everyone else gets the
  // read-only [Đã khóa] face (24/11, mục 11 — no ticketing flow).
  const canUnlock = user?.role === Role.ADMIN || user?.role === Role.MANAGER || user?.role === Role.ACCOUNTANT;
  // SIL-1416 (BUG-06, ruling 29/11 — «Folio §6.3 im lặng về role của Export →
  // gán Export cho CUS như Accounting», «không chặn trước khi làm rõ»):
  // [Xuất Debit Note] follows the ISSUE endpoint's role rule —
  // POST /shipments/debit-notes = CUS | ACCOUNTANT | ADMIN — so CUS runs the
  // same chain as Accounting (SIL-866 preview-first, FB-094 lock consent).
  // Every role still SEES the action with the grid's disabled-reason tooltip
  // (3-action toolbar law); only the availability follows the role rule.
  const canExportDebitNote = user?.role === Role.ADMIN || user?.role === Role.ACCOUNTANT || user?.role === Role.CUS;
  const { prompt, dialog: reasonDialog } = useReasonPrompt();

  const queryClient = useQueryClient();
  // Task 1.2 — the team flag rides the summary call AND its cache identity
  // (prefix-invalidated by the workspace's saves via summaryAll).
  const summary = useQuery({
    queryKey: qk.shipmentDebit.summary(customerId, team),
    queryFn: () => listShipmentDebitSummary({
      customerId: customerId === '' ? null : Number(customerId),
      team,
    }),
  });
  // The merge grid's own board (6 groups). Same scoping law server-side.
  const board = useQuery({
    queryKey: debitMergeKeys.board(team),
    queryFn: () => listDebitMergeBoard({
      customerId: customerId === '' ? null : Number(customerId),
      team,
    }),
    // QA 28/11 F18 (CR-010 3.1) — mirror of the ghep-bo board: an approval
    // made in another tab must reach this open view without a manual reload.
    // 15s foreground poll + focus refetch on a 10s staleness window (the app
    // default turns refetchOnWindowFocus off); refetch is in-place, so filter
    // state and scroll survive.
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
  const bootstrap = useQuery({ queryKey: qk.shipmentDebit.bootstrap, queryFn: () => tripClient.getBootstrap() });
  // SIL-1401 (DEB-02) — the đợt chốt list behind the Chọn Debit popup's
  // Lần default + closed-slot labels: the SAME source the chot-debit board
  // reads (GET /debit-board/settlement-rounds is granted to CUS —
  // SETTLEMENT_ROUND_ROLES). Without it the CUS popup ran the blind Lần 1
  // default and never saw a closed lần.
  const roundsQuery = useQuery({
    queryKey: DEBIT_SETTLEMENT_ROUNDS_KEY,
    queryFn: listSettlementRounds,
  });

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
  // The L2 drawer still keys off the summary rows (its workspace needs the
  // summary row shape for lock state + LCL facts).
  const summaryItems = summary.data?.items ?? [];

  // SIL-1238 (K2.74) — the per-lot settlement band (lớp tổng) joins the
  // grid's own filtered row set with the L1 summary money by shipmentId, so
  // it always mirrors exactly the lots the operator sees above/below.
  // SIL-1254: a lot with no summary money renders NO band row (dải tổng chỉ
  // hiện dòng có số liệu); a kept row never fabricates a number — its
  // undetermined side reads '—'.
  const settlementEntries = useMemo<DebitLotSettlementEntry[]>(() => {
    const summaryByShipment = new Map((summary.data?.items ?? []).map((item) => [item.shipmentId, item]));
    return rows.map((row) => ({
      shipmentId: row.shipmentId,
      label: row.billOrBookNumber || `#${row.shipmentId}`,
      item: summaryByShipment.get(row.shipmentId) ?? null,
    }));
  }, [rows, summary.data]);

  // L2 open state survives a reload within the session (card _11).
  const [expandedId, setExpandedId] = useState<number | null>(() => {
    const stored = sessionStorage.getItem(EXPANDED_LOT_KEY);
    if (stored == null || !Number.isFinite(Number(stored))) return null;
    return Number(stored);
  });
  const toggleExpandedLot = (id: number) => {
    const next = expandedId === id ? null : id;
    setExpandedId(next);
    if (next == null) sessionStorage.removeItem(EXPANDED_LOT_KEY);
    else sessionStorage.setItem(EXPANDED_LOT_KEY, String(next));
  };

  const refreshBoards = () => {
    void queryClient.invalidateQueries({ queryKey: debitMergeKeys.all });
    void queryClient.invalidateQueries({ queryKey: qk.shipmentDebit.summaryAll });
  };

  const lockMutation = useMutation({
    mutationFn: async (shipmentIds: number[]) => {
      for (const shipmentId of shipmentIds) {
        await lockShipmentCost(shipmentId, crypto.randomUUID());
      }
      return shipmentIds;
    },
    onSuccess: (locked) => {
      // SIL-923 — the selection STAYS: the toolbar slot swaps [Khóa lô] →
      // [Mở khóa]/[Đã khóa] on the just-locked picks immediately.
      refreshBoards();
      toast({ kind: 'success', message: `Đã khóa chi phí ${locked.length} lô.` });
    },
    onError: (error: Error) => {
      toast({ kind: 'error', message: error instanceof ApiError ? error.message : 'Không khóa được lô. Vui lòng thử lại.' });
      // SIL-1395 (DEB-01) — a 409 means the real lot state moved: re-sync the
      // action availability immediately and keep message + [Làm mới] on screen.
      if (error instanceof ApiError && error.status === 409) {
        setConflictNotice(error.message);
        refreshBoards();
      }
    },
  });

  // SIL-923 — the toolbar's post-lock [Mở khóa] for the unlock trio: one
  // reason for the whole batch, the existing /unlock channel per lot. Roles
  // without clearance see the read-only [Đã khóa] face (24/11, mục 11).
  const unlockMutation = useMutation({
    mutationFn: async ({ shipmentIds, reason }: { shipmentIds: number[]; reason: string }) => {
      for (const shipmentId of shipmentIds) {
        await unlockShipmentCost(shipmentId, { reason }, crypto.randomUUID());
      }
      return shipmentIds;
    },
    onSuccess: (unlocked) => {
      setSelectedIds(new Set());
      refreshBoards();
      toast({ kind: 'success', message: `Đã mở khóa chi phí ${unlocked.length} lô.` });
    },
    onError: (error: Error) => {
      toast({ kind: 'error', message: error instanceof ApiError ? error.message : 'Không mở khóa được lô. Vui lòng thử lại.' });
      // SIL-1395 (DEB-01) — same conflict law as Khóa lô above.
      if (error instanceof ApiError && error.status === 409) {
        setConflictNotice(error.message);
        refreshBoards();
      }
    },
  });

  const settlementMutation = useMutation({
    mutationFn: createSettlementRound,
    onSuccess: () => {
      setSettlementOpen(false);
      setSelectedIds(new Set());
      refreshBoards();
      // SIL-1401 — the just-closed đợt must reach the NEXT Chọn Debit open:
      // the rounds list re-reads so the Lần default moves past the slot
      // this act closed (a stale list would suggest it again → 400).
      void queryClient.invalidateQueries({ queryKey: DEBIT_SETTLEMENT_ROUNDS_KEY });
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
      if (error instanceof ApiError && error.status === 409) refreshBoards();
    },
  });

  // SIL-1401 — the Chọn Debit popup's closed-slot set reads the đợt already
  // closed for THIS customer (the dialog's single-customer law; a mixed
  // selection cannot be scoped, so the unfiltered list stands).
  const settlementUsedRounds = useMemo(() => {
    // SIL-1423 (id 1871) — undefined while the đợt feed has NOT landed: the
    // dialog then requires an explicit Lần instead of blind-defaulting one
    // that may already be chốt. Known feed (incl. []) → the scoped list.
    const items = roundsQuery.data?.items;
    if (items == null) return undefined;
    const picked = rows.filter((row) => selectedIds.has(row.shipmentId));
    const customerIds = [...new Set(picked.map((row) => row.customerId).filter((id): id is number => id != null))];
    if (customerIds.length !== 1) return items;
    return items.filter((round) => round.customerId === customerIds[0]);
  }, [roundsQuery.data, rows, selectedIds]);

  // SIL-1416 (BUG-06) — the selection drives the export exactly as on the
  // Ghép bộ Debit page: the selection scopes the preview's đợt picker, and a
  // still-unlocked selection asks for consent first (FB-094).
  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.has(row.shipmentId)),
    [rows, selectedIds],
  );
  const selectedCustomerIds = useMemo(
    () => [...new Set(selectedRows.map((row) => row.customerId).filter((id): id is number => id != null))],
    [selectedRows],
  );
  const unlockedSelectedRows = useMemo(
    () => selectedRows.filter((row) => row.control.lockStatus !== 'LOCKED'),
    [selectedRows],
  );

  function requestExportDebitNote() {
    if (selectedRows.length === 0 || exportingNote) return;
    setPreviewError(null);
    // Every preview open re-reads the đợt list (SIL-1325 law): a chốt made
    // in another surface reaches the picker without a reload.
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
  /** The SAVE act — the ONE shared implementation (debit-note-export);
   *  this page only adds its board invalidation. */
  async function saveDebitNote(payload: DebitNoteSavePayload): Promise<void> {
    await issueConsolidatedDebitNote(payload);
    void queryClient.invalidateQueries({ queryKey: debitMergeKeys.all });
    void queryClient.invalidateQueries({ queryKey: qk.shipmentDebit.summaryAll });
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
      // SIL-1395 (DEB-01) — a 409 means the real lot state moved: re-sync the
      // boards immediately so every action re-derives availability (the
      // dialog keeps the message + [Làm mới]).
      if (error instanceof ApiError && error.status === 409) refreshBoards();
    } finally {
      setExportingNote(false);
    }
  }
  /** [Lưu và tải file XLSX] — the ONE shared preview builder
   *  (debit-note-export): export only, no Debit Note, no Công nợ. */
  async function downloadDebitNotePreview(preview: DebitNoteRoundPreview) {
    if (exportingNote) return;
    setExportingNote(true);
    setPreviewError(null);
    try {
      await downloadRoundPreviewXlsx(preview, selectedRows[0]?.billOrBookNumber || 'chua-xac-dinh');
      toast({ kind: 'success', message: `Đã tải file XLSX (${preview.items.length} lô, đợt Lần ${preview.round.roundNo} · ${preview.round.periodKey} · ${preview.round.direction === 'THU' ? 'Phải thu' : 'Phải trả'}) — bản xem trước, chưa ghi công nợ.` });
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

  return (
    <div className="shipment-debit-page data-workspace">
      <Breadcrumbs items={[{ label: 'Tổng quan lô hàng', to: '/shipments' }, { label: 'Chi phí - Quyết toán' }]} />
      {!canManage && <Alert variant="info">Chế độ chỉ xem tổng hợp. Tài khoản này không có quyền mở chi tiết.</Alert>}
      {(summary.isError || board.isError) && <Alert variant="error">Không thể tải danh sách quyết toán. Vui lòng thử lại.</Alert>}

      <section className="shipment-debit-workspace" aria-label="Bảng Ghép bộ Debit" aria-busy={board.isFetching}>
        <header className="shipment-debit-header" data-component="shipment-debit-header">
          <h1 className="shipment-debit-header__title">Chi phí - Quyết toán</h1>
          {/* Task 1.2 — the team toggle. EXACT label; default OFF = own-only;
              ON threads team=1 into the data call and shows NV phụ trách. */}
          <label className="shipment-debit-team-toggle">
            <input
              type="checkbox"
              checked={team}
              onChange={(event) => {
                setSelectedIds(new Set());
                updateParam('team', event.target.checked ? 'true' : null);
              }}
            />
            <span>{TEAM_TOGGLE_LABEL}</span>
          </label>
        </header>
        {/* SIL-1395 (DEB-01) — the 409 conflict surface: the server's clear
            message stays on screen with its [Làm mới] remedy (a toast fades
            before the operator can act on it). */}
        {conflictNotice != null && (
          <div role="alert" className="shipment-debit-conflict">
            <span>{conflictNotice}</span>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => { setConflictNotice(null); refreshBoards(); }}
            >
              Làm mới
            </button>
          </div>
        )}
        {board.isPending || summary.isPending ? (
          <Skeleton height={320} />
        ) : (
          <>
          {/* SIL-1238 — the settlement layer (lớp tổng) sits above the Ghép bộ
              Debit grid (lớp chi tiết), same filtered row set and order. */}
          {settlementEntries.length > 0 && (
            <DebitLotSettlementSummary
              entries={settlementEntries}
              hideCost={user?.role === Role.CUS}
              showLotLabels={user?.role !== Role.CUS}
            />
          )}
          <DebitMergeGrid
            rows={rows}
            storageKey="shipment-debit-hidden-cols"
            showCreator={team}
            selection={selectedIds}
            onSelectionChange={(id, next) => {
              setSelectedIds((current) => {
                const set = new Set(current);
                if (next) set.add(id);
                else set.delete(id);
                return set;
              });
            }}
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
            onChooseDebit={(picked) => {
              setSettlementPickIds(picked.map((row) => row.shipmentId));
              setSettlementOpen(true);
            }}
            /* SIL-1416 — the handler is passed for EVERY role so the action
               renders with its disabled-reason tooltip (3-action toolbar
               law); the grid's exportDisabledReason holds the role reason. */
            onExportDebitNote={() => requestExportDebitNote()}
            onOpenLot={canManage
              ? (row: DebitMergeItem) => toggleExpandedLot(row.shipmentId)
              : undefined}
            quickFilters={(
              <>
                <UuiSelectField
                  label="Khách hàng"
                  value={customerId}
                  onChange={(event) => { setSelectedIds(new Set()); updateParam('customer', event.target.value || null); }}
                  options={[{ value: '', label: 'Tất cả' }, ...customerOptions]}
                />
                {/* SIL-1383 — ô tìm kiếm nhận bộ modifier --search của họ
                    filter (floor 260px desktop, DebitMergePage precedent) để
                    placeholder 'Số Bill, container, khách hàng' hiện đủ ở
                    1440px thay vì cắt còn 'khách hàn...'. */}
                <label className="debit-merge-filter debit-merge-filter--search">
                  <span>Tìm kiếm</span>
                  {/* SIL-876 — Bill / Cont / Khách hàng trên cùng một ô. */}
                  <input
                    type="search"
                    value={search}
                    placeholder="Số Bill, container, khách hàng"
                    aria-label="Tìm lô theo số Bill, container hoặc khách hàng"
                    onChange={(event) => { setSelectedIds(new Set()); updateParam('q', event.target.value || null); }}
                  />
                </label>
                {/* SIL-876 — lọc Tu ngày–Đen ngày trên cột Ngày. */}
                <DateRangeFields
                  id="shipment-debit-date-range"
                  ariaLabel="Khoảng ngày giao"
                  from={dateFrom}
                  to={dateTo}
                  onChange={({ from, to }) => {
                    setSelectedIds(new Set());
                    setSearchParams((current) => {
                      const next = new URLSearchParams(current);
                      if (from) next.set('from', from); else next.delete('from');
                      if (to) next.set('to', to); else next.delete('to');
                      return next;
                    });
                  }}
                />
                <label className="debit-merge-filter">
                  <span>Tuyến đường</span>
                  <input
                    type="search"
                    value={routeFilter}
                    placeholder="Lọc tuyến"
                    onChange={(event) => updateParam('route', event.target.value || null)}
                  />
                </label>
              </>
            )}
          />
          </>
        )}
        <p className="shipment-debit-scroll-hint">Bảng cuộn ngang — dùng ← → hoặc vuốt để xem đủ cột.</p>
      </section>

      {/* A lot click opens the Chốt giá bán SIDE DRAWER — the L2 workspace
          (manage-only), the same drawer the flat board hosted. */}
      {(() => {
        const drawerLot = (canManage ? summaryItems.find((row) => row.shipmentId === expandedId) : undefined) ?? null;
        if (drawerLot == null) return null;
        return (
          <Drawer
            isOpen
            onClose={() => toggleExpandedLot(drawerLot.shipmentId)}
            title={`Chốt giá bán — ${lotLabelOf(drawerLot) === '—' ? drawerLot.code : lotLabelOf(drawerLot)}`}
            className="shipment-debit-drawer"
            expandable
          >
            {drawerLot.cargoMode === 'LCL' && (
              <DebitLotLclFacts
                row={drawerLot}
                plateOptions={(bootstrap.data?.trucks ?? [])
                  .filter((truck) => truck.licensePlate?.trim())
                  .map((truck) => ({ value: truck.licensePlate!.trim(), label: truck.licensePlate!.trim(), searchText: truck.licensePlate!.trim() }))}
                onChanged={() => refreshBoards()}
              />
            )}
            <ShipmentDebitWorkspace
              shipmentId={drawerLot.shipmentId}
              locked={drawerLot.lockStatus === 'LOCKED'}
              lotCode={drawerLot.code}
              onSaved={() => refreshBoards()}
            />
          </Drawer>
        );
      })()}

      {/* SIL-1416 (BUG-06) — FB-094 consent, moved with the button (SIL-866),
          the SAME surface the Ghép bộ Debit page runs: explicit consent
          before the export locks the still-unlocked lots in the selection.
          Cancel locks nothing; a lock refusal surfaces and the preview never
          opens. */}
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
              refreshBoards();
              setExportPreviewOpen(true);
            }}
          >
            Khóa &amp; xem trước
          </Btn>
        </div>
      </Modal>

      {/* SIL-1416 (BUG-06) — the preview between [Xuất Debit Note] and the
          issue, on the CUS settlement surface: gom theo đợt Lần/Tháng/Năm
          (server preview trên cùng nền khóa đông lạnh), 4 dòng tổng đối chiếu
          được; ONLY [Lưu] pushes the đợt to Công nợ. canReconcile rides the
          unlock clearance. */}
      <DebitNotePreviewDialog
        open={exportPreviewOpen}
        customerIds={selectedCustomerIds}
        rounds={roundsQuery.data?.items ?? []}
        busy={exportingNote}
        error={previewError}
        canReconcile={canUnlock}
        onSaveOnly={(payload) => void saveDebitNoteOnly(payload)}
        onDownloadXlsx={(preview) => void downloadDebitNotePreview(preview)}
        onRefresh={() => { setPreviewError(null); refreshBoards(); }}
        onClose={() => setExportPreviewOpen(false)}
      />

      <DebitSettlementDialogHost
        isOpen={settlementOpen}
        rows={settlementDialogRows}
        serverError={settlementMutation.error instanceof Error ? settlementMutation.error.message : null}
        isPending={settlementMutation.isPending}
        usedRounds={settlementUsedRounds}
        onSubmit={settlementMutation.mutateAsync}
        onRefresh={() => { settlementMutation.reset(); refreshBoards(); }}
        onClose={() => setSettlementOpen(false)}
      />
      {reasonDialog}
    </div>
  );
}

/** SIL-1395 (DEB-01) — the settlement dialog rides LIVE picked rows: a board
 *  refetch while the form is open must reach it so the state guard blocks a
 *  submit the real lot state no longer allows. SIL-1401 (DEB-02) — the
 *  customer-scoped closed-đợt set rides beside them: it drives the Lần
 *  default (smallest open lần) and the disabled «đã đóng» slots. */
function DebitSettlementDialogHost({ isOpen, rows, serverError, isPending, usedRounds, onSubmit, onRefresh, onClose }: {
  isOpen: boolean;
  rows: AccountingDebitBoardRow[];
  serverError: string | null;
  isPending: boolean;
  usedRounds?: Array<{ roundNo: number; periodKey: string; direction: 'THU' | 'TRA' }>;
  onSubmit: (body: CreateSettlementRoundBody) => void | Promise<unknown>;
  onRefresh: () => void;
  onClose: () => void;
}) {
  return (
    <DebitSettlementRoundDialog
      isOpen={isOpen}
      rows={rows}
      defaultDateFrom=""
      defaultDateTo=""
      serverError={serverError}
      usedRounds={usedRounds}
      onSubmit={onSubmit}
      onRefresh={onRefresh}
      onClose={onClose}
    />
  );
}

export default ShipmentDebitPage;
