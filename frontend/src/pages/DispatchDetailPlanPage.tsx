import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/UI';
import { useConfirm } from '../components/confirm-dialog';
import { detectSaveSoftConfirm, type SoftSaveConfirmFlag } from '../features/dispatch/detailed-plan/dispatchSoftConfirm';
import { Pagination } from '../design-system';
import { DetailedPlanGrid } from '../features/dispatch/detailed-plan/DetailedPlanGrid';
import { PairTripsDialog } from '../features/dispatch/detailed-plan/PairTripsDialog';
import { AssignTruckGroupDialog, lclGroupRowFromDetail } from '../features/dispatch/detailed-plan/AssignTruckGroupDialog';
import { LclGroupTruckEditDialog, type GroupCarrierPick } from '../features/dispatch/detailed-plan/LclGroupTruckEditDialog';
import { AddLotsToCostGroupDialog } from '../features/dispatch/detailed-plan/AddLotsToCostGroupDialog';
import { QuickAssignCarrierModal, type QuickAssignCarrierPayload } from '../features/dispatch/detailed-plan/QuickAssignCarrierModal';
import { selectPairCandidates } from '../features/dispatch/detailed-plan/pairCandidates';
import { useDispatchDetailPlan } from '../features/dispatch/detailed-plan/useDispatchDetailPlan';
import { notifyDispatchPlanDataChanged } from '../features/dispatch/dispatchPlanDataSync';
import { bulkIssueRowIdentity, bulkIssueRows, bulkIssueTargets, type BulkIssueOutcome, type BulkIssueWarning } from '../features/dispatch/detailed-plan/bulkIssueOrders';
import { clearBulkIssueProgress, loadBulkIssueProgress, reconcileBulkIssueProgress, saveBulkIssueProgress, type BulkIssueProgress } from '../features/dispatch/detailed-plan/bulkIssueProgress';
import { StuckTripsBanner } from '../features/dispatch/StuckTripsBanner';
import { costGroupOf, reassignTruckDriver, unmergeLclGroup, unmergeLclLot, type DispatchDetailPlanRow } from '../api/dispatchPlanningClient';
import { deleteCusShipment } from '../api/shipmentClient';
import { tripClient } from '../api/tripClient';
import { ShipmentActionModal, type ShipmentActionController } from '../components/shipments/ShipmentActionModal';
import { TripExternalPlateDialog } from '../components/trip/TripExternalPlateDialog';
import type { LclUnmergeLotRequest } from '../features/dispatch/detailed-plan/DetailedPlanGrid';
import { useToast } from '../components/shared/Toast';
import { useAuth } from '../hooks/useAuth';
import { Role } from '@tingting/shared';
import { billBookingReference } from '../lib/business-reference';
import { detailRowKey } from '../features/dispatch/detailed-plan/DispatchPlanCellValues';
import { formatVolumeCbm, formatWeight } from '../lib/format';
import './DispatchPlanPage.css';

/**
 * Kế hoạch Chi tiết (/dispatch-detail) — step 2 of dispatch planning: the
 * container-level grid auto-split from the carrier allocations made on
 * /dispatch (Kế hoạch Tổng quát). The dispatcher filters/sorts by run hour and
 * drop-off point to bundle trips, then assigns license plates per container.
 */
/** FB-095 — the SPEC §4 safety guard copy: a principal leaving hands Lô-1
 *  rights and 100% of the money to the next member; a non-principal leaving
 *  keeps the money where it is. */
function unmergeLotConfirmMessage(request: LclUnmergeLotRequest): string {
  const dissolve = request.memberCount === 2 ? ' Nhóm giải tán vì chỉ còn một lô.' : '';
  return request.order === 1
    ? `Hủy ghép nhóm ${request.memberCount ?? '?'} lô? Lô 2 sẽ thành Lô chính và nhận 100% tiền cước trả ĐV.${dissolve}`
    : `Hủy ghép lô này khỏi nhóm ${request.memberCount ?? '?'} lô? Lô 1 giữ nguyên 100% tiền cước trả ĐV; lô này trở về cước trả ĐV riêng.${dissolve}`;
}

/** SIL-898 (QA 24/11 12:37) — the batch confirm dialog's copy: warn-tier rows
 *  are listed with the server's 'Vẫn lưu?' text verbatim, and the confirm
 *  names exactly what it will do (re-release those rows ignoring the warn). */
function bulkIssueWarningsConfirmMessage(warnings: ReadonlyArray<BulkIssueWarning>): string {
  const list = warnings.map((warning) => `${warning.identity} — ${warning.message}`).join('  |  ');
  return `Có ${warnings.length} lô dính cảnh báo cần xác nhận: ${list} Xác nhận vẫn phát lệnh sẽ phát các lô này bỏ qua cảnh báo; Hủy giữ các lô ở 'Đã điều xe'.`;
}

/** Card 211026005623 (FB-095) — the delete confirm names the same promote law
 *  before the server moves the money: xóa Lô chính ⇒ quyền Lô chính + 100%
 *  cước trả ĐV sang lô kế tiếp (FB095-06 promote-on-delete); xóa thành viên
 *  ⇒ Lô 1 giữ cước, survivors renumber/dissolve (`promoteLclGroupsOnShipmentDelete`). */
function deleteLotLawNotice(row: DispatchDetailPlanRow): string | null {
  // SIL-1166 — cost-side copy ("trở về cước trả ĐV"): a rev-only group never
  // showed this notice and must not start now.
  const group = row.cargoMode === 'LCL' ? costGroupOf(row.lcl?.group) : null;
  if (!group) return null;
  const dissolve = group.memberCount === 2 ? ' Nhóm giải tán vì chỉ còn một lô.' : '';
  return group.order === 1
    ? `Lô này là Lô chính của nhóm ${group.memberCount ?? '?'} lô ghép trả ĐV — xóa lô sẽ chuyển 100% cước trả ĐV cho lô kế tiếp.${dissolve}`
    : `Lô này là thành viên nhóm ${group.memberCount ?? '?'} lô ghép trả ĐV — Lô 1 giữ nguyên 100% cước; các thành viên còn lại được đánh số lại.${dissolve}`;
}

export default function DispatchDetailPlanPage() {
  const detailPlan = useDispatchDetailPlan();
  const { toast } = useToast();
  // Card 211026005623 (FB-095) — the Điều vận surface's "Xóa lô": same delete
  // flow as the /shipments drawer + lot detail (confirm + lý do →
  // deleteCusShipment). Role law stays CUS/ADMIN (`requestShipmentDelete`
  // 403s everyone else — cards 351/352 + 20261007_396). SIL-688 (owner,
  // 07/11): the row menu must NOT render the item for roles without the
  // authority — a menu entry whose only answer is "bạn không có quyền" is a
  // blocked affordance (Điều vận no longer holds delete per SIL-706), so the
  // item vanishes for them instead of answering.
  const { user } = useAuth();
  const canDeleteLot = user?.role === Role.CUS || user?.role === Role.ADMIN;
  // SIL-694 (id 806): the external-trip close (POST /trips/:id/complete-external)
  // is allowlisted server-side to exactly these roles; ACCOUNTANT and OPS
  // read the board but never get the actionable "Hoàn thành" affordance the
  // server would 403 (SIL-551 writer law — a control that always errors is
  // the loop QA reported: click → 403 → row unchanged → click again).
  const canCloseExternalTrip = user?.role === Role.ADMIN
    || user?.role === Role.MANAGER
    || user?.role === Role.DISPATCHER
    || user?.role === Role.CUS;
  const [deleteRow, setDeleteRow] = useState<DispatchDetailPlanRow | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  // HOT-04 (CR-011.2): in-place [+ Gán xe] quick-assign selection mode.
  const [quickAssignMode, setQuickAssignMode] = useState(false);
  const [quickAssignSelectedMap, setQuickAssignSelectedMap] = useState<Map<string, DispatchDetailPlanRow>>(() => new Map());
  const [quickAssignModalOpen, setQuickAssignModalOpen] = useState(false);
  const [quickAssignSaving, setQuickAssignSaving] = useState(false);
  // The batch's own soft-409 confirm ('Vẫn lưu?'): savePlan's warn tiers
  // (RIG_OVERLAP_COMPLETED, KEP weight, pair split) used to surface here as a
  // dead-end error toast — the hook's pendingWeightWarning dialog is not
  // rendered on this page, so the batch could never answer the question the
  // backend asked ('1 xe chạy 2 kế hoạch bị chặn trùng lịch'). Same contract
  // as the editor's attemptSave: ask once per row per soft check, confirmed
  // retry carries the flag, a repeated flag is a terminal error.
  const { confirm: confirmQuickAssignWarning, dialog: quickAssignConfirmDialog } = useConfirm();
  const selectedQuickAssignKeys = useMemo(() => new Set(quickAssignSelectedMap.keys()), [quickAssignSelectedMap]);
  const selectedQuickAssignRows = useMemo(() => [...quickAssignSelectedMap.values()], [quickAssignSelectedMap]);
  const exitQuickAssignMode = () => {
    setQuickAssignMode(false);
    setQuickAssignSelectedMap(new Map());
    setQuickAssignModalOpen(false);
  };
  const toggleQuickAssignSelection = (rowKey: string, next: boolean, row: DispatchDetailPlanRow) => {
    setQuickAssignSelectedMap((prev) => {
      const copy = new Map(prev);
      if (next) copy.set(rowKey, row);
      else copy.delete(rowKey);
      return copy;
    });
  };
  // SIL-1525 (FB-152, KB Ch.3 §3.7.4) — clicking the 'Chưa phân nhà xe'
  // placeholder in the Điều phối cell opens the SAME quick-assign modal the
  // [Gán xe] selection flow uses, preloaded with this one row: nhà xe LẪN xe
  // (biển số + tài xế) chọn ngay tại ô. The master-plan count sync is
  // inherent — runQuickAssign saves through savePlan into shipment_fulfillments
  // and refetches, the shared read model both plan screens render.
  // While the quick-assign selection mode is ON the checkboxes own the flow —
  // the cell click stays unwired so a stray click can never silently drop
  // the batch picks (the map is the batch session).
  const openQuickAssignForRow = (row: DispatchDetailPlanRow) => {
    setQuickAssignSelectedMap(new Map([[detailRowKey(row), row] as const]));
    setQuickAssignModalOpen(true);
  };
  // SIL-1397 (DSP-06) — the group 'Đổi nhà xe/BKS' carrier pick: persist the
  // carrier for EVERY member lot of the cost group, one plan-carrier write per
  // member (the same savePlan path the quick-assign batch uses — no new
  // backend contract). Throws the joined per-row messages so the dialog can
  // show the refusal reason; the refetch rides the dialog's onSaved.
  const saveGroupCarrier = async (row: DispatchDetailPlanRow, pick: GroupCarrierPick) => {
    const groupId = costGroupOf(row.lcl?.group)?.groupId ?? null;
    const members = groupId == null
      ? [row]
      : detailPlan.items.filter((member) => costGroupOf(member.lcl?.group)?.groupId === groupId);
    const errors: string[] = [];
    for (const member of members) {
      try {
        await detailPlan.savePlan(member, {
          carrierType: pick.carrierType,
          externalCarrierId: pick.externalCarrierId,
          plannedRevenue: member.estimates.plannedRevenue != null ? Number(member.estimates.plannedRevenue) : null,
          plannedCarrierCost: member.estimates.plannedCarrierCost != null ? Number(member.estimates.plannedCarrierCost) : null,
        });
      } catch (err) {
        const ref = billBookingReference(member.docs.billNumber);
        errors.push(`${ref}: ${err instanceof Error ? err.message : 'Lưu nhà xe thất bại'}`);
      }
    }
    if (errors.length > 0) throw new Error(errors.slice(0, 2).join(' · '));
  };
  const runQuickAssign = async (payload: QuickAssignCarrierPayload) => {
    if (selectedQuickAssignRows.length === 0) return;
    setQuickAssignSaving(true);
    let okCount = 0;
    let declinedCount = 0;
    const succeededKeys: string[] = [];
    const errors: string[] = [];
    try {
      // SIL-1158 — OWN: 'BKS + tài xế đi cùng nhau'. The dispatcher's roster
      // pick lands through the consolidated truck↔driver pairing (the
      // dispatch-owned endpoint), so every row's plan save binds the picked
      // driver through the truck exactly like the roster default would.
      if (payload.carrierType === 'OWN' && payload.truckId != null && payload.driverId != null) {
        await reassignTruckDriver(payload.truckId, payload.driverId);
      }
      for (const picked of selectedQuickAssignRows) {
        try {
          // Each savePlan bumps the shipment version, so a pick-time snapshot
          // of a same-lot sibling is stale by the time its turn comes (409
          // 'Lô hàng đã thay đổi'). Re-resolve the live row from the store —
          // savePlan replaces rows in place after every save.
          const key = detailRowKey(picked);
          let targetRow = detailPlan.items.find((item) => detailRowKey(item) === key) ?? picked;
          if (!targetRow.fulfillmentId) {
            const ensured = await detailPlan.ensureFulfillment(targetRow, { autoOpen: false });
            if (ensured != null) {
              targetRow = ensured;
            }
          }
          // The soft-409 confirm loop — the same accumulation law as the
          // editor's attemptSave: each soft check asks ONCE per row, the
          // confirmed retry carries its flag, and the same flag returning
          // again is terminal. Declining skips just this row.
          let confirmedFlags: Partial<Record<SoftSaveConfirmFlag, boolean>> = {};
          let saved = false;
          let declined = false;
          while (!saved && !declined) {
            try {
              await detailPlan.savePlan(targetRow, {
                carrierType: payload.carrierType,
                externalCarrierId: payload.externalCarrierId,
                ...(payload.truckId ? { truckId: payload.truckId } : {}),
                ...(payload.plateNumber ? { plateNumber: payload.plateNumber } : {}),
                // SIL-1158 — xe ngoài: the typed contact rides the same payload
                // (SIL-1138 touch-gated plan keys — omitted when untouched).
                ...(payload.externalDriverName ? { externalDriverName: payload.externalDriverName } : {}),
                ...(payload.externalDriverPhone ? { externalDriverPhone: payload.externalDriverPhone } : {}),
                // SIL-1528 — Phân loại + Ghi chú tác vụ picked in the quick-assign
                // dialog. Omitted keys ride the plan PATCH's own law (undefined =
                // stored value untouched), so an empty pair preserves the 4-field
                // quick-assign flow byte-for-byte.
                ...(payload.classification ? { classification: payload.classification } : {}),
                ...(payload.operationalNotes ? { operationalNotes: payload.operationalNotes } : {}),
                plannedRevenue: targetRow.estimates.plannedRevenue != null ? Number(targetRow.estimates.plannedRevenue) : null,
                plannedCarrierCost: targetRow.estimates.plannedCarrierCost != null ? Number(targetRow.estimates.plannedCarrierCost) : null,
                ...confirmedFlags,
              });
              saved = true;
            } catch (saveError) {
              const soft = detectSaveSoftConfirm(saveError);
              if (soft == null || confirmedFlags[soft.flag] === true) throw saveError;
              const proceed = await confirmQuickAssignWarning(soft.confirmPrompt, { variant: 'warning' });
              if (!proceed) {
                declined = true;
                // savePlan armed the hook's assignmentError banner + pending
                // warning for this warn tier; the batch owns the interaction
                // now, so drop the stale 'Vẫn lưu?' banner behind the modal.
                detailPlan.clearAssignmentError();
              } else {
                confirmedFlags = { ...confirmedFlags, [soft.flag]: true };
              }
            }
          }
          if (saved) {
            okCount += 1;
            succeededKeys.push(key);
          } else {
            declinedCount += 1;
          }
        } catch (err) {
          const ref = billBookingReference(picked.docs.billNumber);
          errors.push(`${ref}: ${err instanceof Error ? err.message : 'Lưu thất bại'}`);
        }
      }
      await detailPlan.refresh();
      if (okCount > 0) {
        toast({ kind: 'success', message: `Đã gán nhà xe cho ${okCount}/${selectedQuickAssignRows.length} dòng.${declinedCount > 0 ? ` ${declinedCount} dòng đã bỏ qua (không đồng ý cảnh báo).` : ''}` });
      } else if (declinedCount > 0) {
        toast({ kind: 'info', message: `Đã bỏ qua ${declinedCount} dòng (không đồng ý cảnh báo) — chưa lưu thay đổi nào.` });
      }
      if (errors.length > 0) {
        toast({ kind: 'error', message: errors.slice(0, 2).join(' · ') });
        // Keep the selection mode open for a retry, but drop the succeeded
        // rows — retrying them re-saves (and their refreshed versions would
        // 409 the batch anyway).
        if (succeededKeys.length > 0) {
          setQuickAssignSelectedMap((prev) => {
            const copy = new Map(prev);
            for (const k of succeededKeys) copy.delete(k);
            return copy;
          });
          setQuickAssignModalOpen(false);
        }
      } else {
        exitQuickAssignMode();
      }
    } finally {
      setQuickAssignSaving(false);
    }
  };
  // SIL-708: Hủy phân xe — replaces Phân xe lại. Cancels the live trip and clears the vehicle.
  const [cancelDispatchRow, setCancelDispatchRow] = useState<DispatchDetailPlanRow | null>(null);
  const [cancelingDispatch, setCancelingDispatch] = useState(false);
  // SIL-714 (Spec I.4e): Cập nhật biển số for a live external trip awaiting
  // its plate — same roles as the server allowlist (ADMIN/MANAGER/DISP/CUS);
  // the dialog itself is shared with the CUS surface.
  const canUpdateExternalPlate = user?.role === Role.ADMIN
    || user?.role === Role.MANAGER
    || user?.role === Role.DISPATCHER
    || user?.role === Role.CUS;
  const [plateRow, setPlateRow] = useState<DispatchDetailPlanRow | null>(null);

  const handleExternalPlateSaved = () => {
    setPlateRow(null);
    void detailPlan.refresh();
    notifyDispatchPlanDataChanged();
    toast({ kind: 'success', message: 'Đã cập nhật biển số xe ngoài.' });
  };

  const unassignPlannedRow = async (row: DispatchDetailPlanRow) => {
    await detailPlan.savePlan(row, {
      carrierType: null,
      externalCarrierId: null,
      clearVehicle: true,
      plannedRevenue: row.estimates.plannedRevenue != null ? Number(row.estimates.plannedRevenue) : null,
      plannedCarrierCost: row.estimates.plannedCarrierCost != null ? Number(row.estimates.plannedCarrierCost) : null,
    });
  };

  const handleCancelDispatch = async () => {
    if (!cancelDispatchRow) return;
    setCancelingDispatch(true);
    try {
      const hasLiveTrip = cancelDispatchRow.dispatch.tripId != null
        && cancelDispatchRow.dispatch.tripStatus !== 'CANCELED';
      if (hasLiveTrip) {
        await tripClient.cancelTrip(cancelDispatchRow.dispatch.tripId!);
      } else {
        await unassignPlannedRow(cancelDispatchRow);
      }
      await detailPlan.refresh();
      notifyDispatchPlanDataChanged();
      toast({
        kind: 'success',
        message: 'Đã hủy phân xe. Lô hàng đã trở về trạng thái Chưa phân nhà xe để phân xe mới.',
      });
      setCancelDispatchRow(null);
    } catch (err) {
      toast({
        kind: 'error',
        message: err instanceof Error && err.message ? err.message : 'Không thể hủy phân xe. Vui lòng thử lại.',
      });
    } finally {
      setCancelingDispatch(false);
    }
  };
  // Ghép chuyến (LoHangKepKetHop §3.1): the row whose trip anchors the pair;
  // null keeps the dialog closed. Candidates are the loaded unpaired OWN
  // rows with trips — the same set the grid offers the button for.
  const [pairRow, setPairRow] = useState<DispatchDetailPlanRow | null>(null);
  const pairCandidates = useMemo(
    () => selectPairCandidates(detailPlan.items, pairRow),
    [detailPlan.items, pairRow],
  );
  // Staff close for external-carrier trips: external drivers don't use the
  // app, so dispatch/CUS confirm the completion from the grid row.
  const [completingRow, setCompletingRow] = useState<DispatchDetailPlanRow | null>(null);
  const [completing, setCompleting] = useState(false);
  // K2.45 (SIL-1082) — the payment-term reason travels BEFORE the close, not
  // only in the after-toast: GET /trips/:id already resolves the carrier
  // warning, so the confirm dialog quotes it while the dispatcher decides.
  const [completingWarning, setCompletingWarning] = useState<string | null>(null);

  function openCompleteExternalDialog(row: DispatchDetailPlanRow) {
    setCompletingWarning(null);
    setCompletingRow(row);
    if (row.dispatch.tripId == null) return;
    Promise.resolve(tripClient.getTrip(row.dispatch.tripId))
      .then((trip) => setCompletingWarning(trip?.paymentTermWarning ?? null))
      .catch(() => setCompletingWarning(null));
  }

  // FB-092 LCL grouping: the dispatcher's selected lots in click order —
  // index 0 becomes Lô 1 (100% cước trả ĐV). Only ungrouped LCL rows join a
  // new group; rows already in one are refused until un-merged (FB-095).
  // Spec 23/10 (261023110000 §2): the selection is ON-DEMAND — `lclMergeMode`
  // gates the grid's CHỌN column; exiting the mode (or finishing a group)
  // drops the selection and hides the column again.
  const [selectedLclRows, setSelectedLclRows] = useState<DispatchDetailPlanRow[]>([]);
  const [lclMergeMode, setLclMergeMode] = useState(false);
  const [truckGroupOpen, setTruckGroupOpen] = useState(false);
  const truckGroupTriggerRef = useRef<HTMLButtonElement | null>(null);
  // SIL-884 (5.1) — [Phát lệnh hàng loạt]: the on-demand release mode. The
  // selection rides the grid's leading checkbox column (rows 'Đã điều xe'
  // without a lệnh); the page owns the set, the batch run and the partial-
  // success outcome (failures land in the summary table below the grid).
  // BUG-03 retest (SIL-898): the pick is GLOBAL across searches — a map of
  // fulfillmentId → pick-time row, so ticking through different search rounds
  // keeps every pick even when a later search no longer lists the row.
  const [bulkIssueMode, setBulkIssueMode] = useState(false);
  const [selectedBulkRows, setSelectedBulkRows] = useState<ReadonlyMap<number, DispatchDetailPlanRow>>(new Map());
  const selectedBulkIds = useMemo(() => new Set(selectedBulkRows.keys()), [selectedBulkRows]);
  const [bulkIssueBusy, setBulkIssueBusy] = useState(false);
  const [bulkIssueOutcome, setBulkIssueOutcome] = useState<BulkIssueOutcome | null>(null);
  // DSP-04 — the submitted batch's progress persists as it happens: leaving
  // mid-batch leaves a reconcilable record ("đánh dấu rõ lô dở dang"), never
  // a forgotten half-batch. Loaded once on mount (it survives page closes).
  const [bulkIssueProgress, setBulkIssueProgress] = useState<BulkIssueProgress | null>(null);
  useEffect(() => {
    setBulkIssueProgress(loadBulkIssueProgress());
  }, []);
  const bulkIssueRecovery = useMemo(
    () => (bulkIssueProgress ? reconcileBulkIssueProgress(bulkIssueProgress, detailPlan.items) : null),
    [bulkIssueProgress, detailPlan.items],
  );
  // SIL-898 (QA 24/11 12:37) — warn-tier rows pause the batch: the dialog
  // lists them and a confirmed choice re-releases just those rows with the
  // per-row confirm flags. The pending promise resolves through the dialog's
  // two buttons; Escape/close answers Hủy (rows stay unissued).
  const [bulkIssueWarnings, setBulkIssueWarnings] = useState<{
    warnings: ReadonlyArray<BulkIssueWarning>;
    resolve: (proceed: boolean) => void;
  } | null>(null);
  const exitBulkIssueMode = () => {
    setBulkIssueMode(false);
    setSelectedBulkRows(new Map());
    setBulkIssueOutcome(null);
    setBulkIssueWarnings(null);
  };
  function settleBulkIssueWarnings(proceed: boolean) {
    if (!bulkIssueWarnings) return;
    bulkIssueWarnings.resolve(proceed);
    setBulkIssueWarnings(null);
  }
  const toggleBulkIssueMode = () => {
    if (bulkIssueMode) {
      exitBulkIssueMode();
      return;
    }
    // The on-demand select modes share the leading column — entering one
    // exits the others, so the grid never renders competing checkbox semantics.
    if (lclMergeMode) exitLclMergeMode();
    if (quickAssignMode) exitQuickAssignMode();
    setBulkIssueMode(true);
  };
  function toggleBulkSelection(fulfillmentId: number, next: boolean, row: DispatchDetailPlanRow) {
    setSelectedBulkRows((current) => {
      const nextRows = new Map(current);
      if (next) nextRows.set(fulfillmentId, row);
      else nextRows.delete(fulfillmentId);
      return nextRows;
    });
  }
  async function runBulkIssue(explicitTargets?: ReadonlyArray<DispatchDetailPlanRow>) {
    if (bulkIssueBusy) return;
    // The release set is the whole pick, not the current search window (BUG-03
    // retest SIL-898): rows still listed ride the fresher grid row, rows from
    // earlier searches ride their pick-time snapshot — the server's
    // expectedVersion + issued-trip guard owns that staleness, and
    // bulkIssueRows re-gates every row, so a pick flipped mid-mode lands in
    // the summary table with its reason instead of vanishing silently.
    const targets = explicitTargets ?? bulkIssueTargets(selectedBulkRows, detailPlan.items);
    if (targets.length === 0) return;
    setBulkIssueBusy(true);
    // DSP-04 — persist the batch as it runs: the per-row hook records every
    // outcome, so an interrupted batch reconciles against the server's
    // per-container states on return instead of vanishing half-done.
    const progress: BulkIssueProgress = {
      startedAt: new Date().toISOString(),
      targets: targets.map((row) => ({ fulfillmentId: row.fulfillmentId, identity: bulkIssueRowIdentity(row) })),
      succeeded: [],
      failed: [],
    };
    saveBulkIssueProgress(progress);
    setBulkIssueProgress(progress);
    try {
      const outcome = await bulkIssueRows(targets, detailPlan.issueOrder, {
        confirmWarnings: (warnings) => {
          const { promise, resolve } = Promise.withResolvers<boolean>();
          setBulkIssueWarnings({ warnings, resolve });
          return promise;
        },
        onRowOutcome: (event) => {
          if (event.ok) {
            progress.succeeded.push(event.fulfillmentId);
          } else {
            progress.failed.push({ fulfillmentId: event.fulfillmentId, message: event.message ?? 'Lưu thất bại.' });
          }
          saveBulkIssueProgress(progress);
          setBulkIssueProgress({ ...progress, succeeded: [...progress.succeeded], failed: [...progress.failed] });
        },
      });
      // The loop finished — every target was attempted and its outcome is
      // reported live in the summary table. Only an INTERRUPTED batch (the
      // page dying mid-loop) leaves the store behind for the recovery banner.
      clearBulkIssueProgress();
      setBulkIssueProgress(null);
      setBulkIssueOutcome(outcome);
      setSelectedBulkRows(new Map());
      toast({
        kind: outcome.failures.length === 0 ? 'success' : 'warning',
        message: outcome.failures.length === 0
          ? `Đã phát lệnh ${outcome.issued} lô.`
          : `Đã phát lệnh ${outcome.issued}/${targets.length} lô — ${outcome.failures.length} lô lỗi, xem bảng tổng kết dưới bảng kế hoạch.`,
      });
      await detailPlan.refresh();
    } finally {
      setBulkIssueBusy(false);
    }
  }
  /** DSP-04 — "nút tiếp tục": issue exactly the outstanding rows. The retry
   *  set is reconciled against the server's per-container states, so a row
   *  that already carries a trip is never re-issued (the duplicate guard the
   *  report asks to preserve also stays inside every row's release). */
  async function retryOutstandingBulkIssue() {
    if (bulkIssueRecovery == null || bulkIssueRecovery.outstanding.length === 0) return;
    const outstandingIds = new Set(bulkIssueRecovery.outstanding.map((target) => target.fulfillmentId));
    const rows = detailPlan.items.filter((item) => outstandingIds.has(item.fulfillmentId));
    if (rows.length === 0) {
      clearBulkIssueProgress();
      setBulkIssueProgress(null);
      return;
    }
    await runBulkIssue(rows);
  }
  const exitLclMergeMode = () => {
    setLclMergeMode(false);
    setSelectedLclRows([]);
  };
  // SIL-590 (id 690) — the row ⋯ menu's "Gộp hàng": the customer looks for
  // the merge verb ON THE ROW. It enters the on-demand merge mode with that
  // lot pre-picked (index 0 — the Lô 1 candidate), so the whole flow — CHỌN
  // checkboxes → chọn thêm lô → Gán xe nhóm — runs right here on Kế hoạch
  // Chi tiết. Nothing navigates to Kế hoạch Tổng quát (the old build's
  // defect); the page passes the handler only while the mode is OFF.
  const startLclMergeFromRow = (row: DispatchDetailPlanRow) => {
    if (bulkIssueMode) exitBulkIssueMode();
    if (quickAssignMode) exitQuickAssignMode();
    setSelectedLclRows([row]);
    setLclMergeMode(true);
  };
  // SPEC 18/10/2026 §4 — Tách nhóm: the COST group id awaiting confirmation.
  const [unmergeGroupId, setUnmergeGroupId] = useState<string | null>(null);
  const [unmergingGroup, setUnmergingGroup] = useState(false);
  // FB-095 (card 181026145610) — Hủy ghép for ONE lot leaving its group; the
  // guard copy names the SPEC §4 promotion before the server moves the money.
  const [unmergeLot, setUnmergeLot] = useState<LclUnmergeLotRequest | null>(null);
  const [unmergingLot, setUnmergingLot] = useState(false);
  // SIL-1021 (KB Ch.3 §3.5 K3.50) — the Hủy ghép confirm row: a paired
  // dispatch row whose ACTIVE trip pair the dispatcher wants to undo.
  const [unpairRow, setUnpairRow] = useState<DispatchDetailPlanRow | null>(null);
  const [unpairing, setUnpairing] = useState(false);
  // Card 191026100010 (DV-B1-03/04) — "Đổi BKS nhóm": page sở hữu dialog +
  // refetch (cùng luật wiring của Hủy ghép / Gán xe nhóm); hai affordance
  // (menu nhóm trên grid + dòng nhóm trong popup điều phối) cùng raise dòng.
  const [groupTruckRow, setGroupTruckRow] = useState<DispatchDetailPlanRow | null>(null);
  // CR-011.2 Q8 — "Thêm lô vào nhóm": the grouped row whose group receives
  // new members.
  const [addLotsGroupRow, setAddLotsGroupRow] = useState<DispatchDetailPlanRow | null>(null);
  // Card _171026133000: the group popup unmounts on close, so its loại xe /
  // nhà xe picks are held here and survive a "Hủy" + reopen inside one
  // selection session. Cleared with the selection itself, below.
  const [groupDraft, setGroupDraft] = useState<{ vehicleClassId: string; carrierKey: string }>({
    vehicleClassId: '',
    carrierKey: '',
  });

  useEffect(() => {
    if (selectedLclRows.length > 0) return;
    setGroupDraft((current) => (
      current.vehicleClassId || current.carrierKey
        ? { vehicleClassId: '', carrierKey: '' }
        : current
    ));
  }, [selectedLclRows.length]);

  function handleGroupDraftChange(draft: { vehicleClassId: string; carrierKey: string }) {
    setGroupDraft((current) => (
      current.vehicleClassId === draft.vehicleClassId && current.carrierKey === draft.carrierKey
        ? current
        : draft
    ));
  }
  // DSP-02 — the selection is ROW-grained (one CONTAINER ROW per pick): the
  // grid's checkboxes read the same row keys the toggle writes.
  const selectedLclRowKeys = useMemo(
    () => new Set(selectedLclRows.map((row) => detailRowKey(row))),
    [selectedLclRows],
  );
  const selectionTotals = useMemo(() => {
    let weight = 0;
    let volume = 0;
    for (const row of selectedLclRows) {
      const kg = Number(row.container.cargoWeightKg);
      if (Number.isFinite(kg)) weight += kg;
      const cbm = Number(row.lcl?.cargoVolumeCbm);
      if (Number.isFinite(cbm)) volume += cbm;
    }
    return { weight, volume };
  }, [selectedLclRows]);

  // CR-011.2 HOT-04 (QA 28/11 retest) — a merge selection holding a cont row
  // carries the per-row quick-assign intent: [Gán xe] routes the whole
  // selection into the quick-assign session (QuickAssignCarrierModal) instead
  // of the group dialog. LCL-only selections keep the ≥2 group law unchanged.
  const mergeSelectionHasCont = useMemo(
    () => selectedLclRows.some((row) => row.cargoMode !== 'LCL'),
    [selectedLclRows],
  );

  const handleAssignFromMergeSelection = () => {
    if (mergeSelectionHasCont) {
      // Transfer every ticked row into the quick-assign session: its floating
      // bar + [Thoát gán xe] own the picks from here, and runQuickAssign saves
      // each row individually (the same save the row's plan editor uses — no
      // new backend contract).
      setQuickAssignSelectedMap(new Map(selectedLclRows.map((row) => [detailRowKey(row), row] as const)));
      exitLclMergeMode();
      setQuickAssignMode(true);
      setQuickAssignModalOpen(true);
      return;
    }
    if (selectedLclRows.length >= 2) {
      setTruckGroupOpen(true);
    }
  };

  function toggleLclSelection(row: DispatchDetailPlanRow, next: boolean) {
    // DSP-02 — one CONTAINER ROW per pick: a lot-level fulfillment can cover
    // several container rows (2×20DC), so a shipment-grained toggle ticked
    // both while saving one. The row key is the shared identifier the checkbox,
    // the counts and the save payload all read.
    const key = detailRowKey(row);
    setSelectedLclRows((current) => {
      if (!next) return current.filter((item) => detailRowKey(item) !== key);
      if (current.some((item) => detailRowKey(item) === key)) return current;
      return [...current, row];
    });
  }

  async function confirmCompleteExternalTrip() {
    if (!completingRow) return;
    setCompleting(true);
    try {
      await detailPlan.completeExternalTrip(completingRow);
      setCompletingRow(null);
    } catch {
      // assignmentError banner already surfaced the failure; keep the dialog
      // open only until the next render — the row flips or the error shows.
      setCompletingRow(null);
    } finally {
      setCompleting(false);
    }
  }

  async function confirmUnmergeGroup() {
    if (unmergeGroupId == null) return;
    setUnmergingGroup(true);
    try {
      const result = await unmergeLclGroup({ groupId: unmergeGroupId, dimension: 'COST' });
      toast({
        kind: 'success',
        message: `Đã tách nhóm ${result.memberCount} lô — mỗi lô trở về cước trả ĐV độc lập`,
      });
      setUnmergeGroupId(null);
      void detailPlan.refresh();
    } catch (err) {
      toast({ kind: 'error', message: err instanceof Error ? err.message : 'Tách nhóm thất bại' });
    } finally {
      setUnmergingGroup(false);
    }
  }

  async function confirmUnmergeLot() {
    if (!unmergeLot) return;
    setUnmergingLot(true);
    try {
      const result = await unmergeLclLot({ shipmentId: unmergeLot.shipmentId, dimension: 'COST' });
      toast({
        kind: 'success',
        message: result.promoted
          ? `Đã hủy ghép — Bill ${result.promoted.reference} nhận 100% cước trả ĐV${result.dissolved ? ' — nhóm giải tán' : ''}`
          : result.dissolved
            ? 'Đã hủy ghép — nhóm giải tán'
            : `Đã hủy ghép — lô rời nhóm, còn ${result.remaining.length} lô trong nhóm`,
      });
      setUnmergeLot(null);
      void detailPlan.refresh();
    } catch (err) {
      toast({ kind: 'error', message: err instanceof Error ? err.message : 'Hủy ghép thất bại' });
    } finally {
      setUnmergingLot(false);
    }
  }

  // Card 211026005623 — the row action routes: authorized roles open the
  // delete confirm. The page only wires onDeleteLot for CUS/ADMIN (see the
  // canDeleteLot comment), so the menu item never renders for other roles
  // (SIL-688) and this handler needs no further role check.
  function requestDeleteLot(row: DispatchDetailPlanRow) {
    setDeleteRow(row);
  }

  // SIL-1021 (KB Ch.3 §3.5 K3.50) — Hủy ghép cặp chuyến: POST
  // /api/trips/pairs/:id/unpair. Both legs survive with their own schedules;
  // the server restores the second leg's toll/wage and both PHÂN LOẠI stamps
  // (SIL-1020) return to Đơn. A refusal (accounting lock, already-unpaired
  // 409) surfaces verbatim; a retry after success is the deterministic 409,
  // never a second break.
  async function confirmUnpairTrip() {
    if (!unpairRow?.dispatch.activePairId) return;
    setUnpairing(true);
    try {
      await tripClient.unpairPair(unpairRow.dispatch.activePairId);
      toast({ kind: 'success', message: `Đã hủy ghép — các lệnh của lô ${unpairRow.shipmentCode ?? ''} trở về Đơn.` });
      setUnpairRow(null);
      void detailPlan.refresh();
    } catch (err) {
      toast({ kind: 'error', message: err instanceof Error ? err.message : 'Hủy ghép cặp chuyến thất bại' });
    } finally {
      setUnpairing(false);
    }
  }

  // Card 211026005623 — delete flow: version-gated soft-delete (the same
  // DELETE /api/shipments/cus-workspace/:id the CUS surfaces call). The
  // FB-095 group guards (settled-group 409, promote-on-delete) run
  // server-side; a refusal surfaces its verbatim reason and keeps the dialog
  // open (card 20260923_1 law — answer with a reason, never vanish).
  async function submitDeleteLot() {
    if (!deleteRow || !deleteReason.trim()) return;
    setDeleteSubmitting(true);
    try {
      await deleteCusShipment(deleteRow.shipmentId, deleteRow.shipmentVersion, deleteReason.trim());
      toast({ kind: 'success', message: `Đã xóa lô ${billBookingReference(deleteRow.docs.billNumber)}` });
      setDeleteRow(null);
      setDeleteReason('');
      void detailPlan.refresh();
    } catch (err) {
      toast({ kind: 'error', message: err instanceof Error ? err.message : 'Xóa lô thất bại' });
    } finally {
      setDeleteSubmitting(false);
    }
  }

  const deleteActions: ShipmentActionController = {
    actionItem: deleteRow ? { id: deleteRow.shipmentId } : null,
    actionMode: 'delete',
    reason: deleteReason,
    setReason: setDeleteReason,
    submitting: deleteSubmitting,
    closeAction: () => {
      if (deleteSubmitting) return;
      setDeleteRow(null);
      setDeleteReason('');
    },
    submitAction: submitDeleteLot,
  };

  return (
    <div className="dispatch-plan-page dispatch-plan-page--wide page-anim">
      <section className="dispatch-plan-page__workspace">
        {/* SIL-817 — điều vận's strand watchlist above the plan grid. */}
        <StuckTripsBanner />
        <DetailedPlanGrid
          filters={detailPlan.filters}
          onFilterChange={detailPlan.updateFilters}
          loadDeliveryPointFacets={detailPlan.loadDeliveryPointFacets}
          loadPickupPortFacets={detailPlan.loadPickupPortFacets}
          loadDropoffPortFacets={detailPlan.loadDropoffPortFacets}
          items={detailPlan.items}
          loading={detailPlan.loading}
          error={detailPlan.error}
          onRetry={detailPlan.refresh}
          assignmentError={detailPlan.assignmentError}
          lotBanner={detailPlan.lotBanner}
          onClearLotBanner={detailPlan.clearLotBanner}
          presence={detailPlan.presence}
          zones={detailPlan.zones}
          assignmentCounts={detailPlan.assignmentStatusCounts}
          sortKey={detailPlan.sortKey}
          sortDirection={detailPlan.sortDirection}
          onToggleSort={detailPlan.toggleSort}
          onAtomicSave={detailPlan.savePlan}
          onCancelDispatch={setCancelDispatchRow}
          onUpdateExternalPlate={canUpdateExternalPlate ? setPlateRow : undefined}
          onCompleteExternalTrip={canCloseExternalTrip ? openCompleteExternalDialog : undefined}
          onIssueOrder={detailPlan.issueOrder}
          onOpenPair={(row) => {
            setPairRow(row);
            // Card 353: a stale grid window (rows fetched before a just-issued
            // sibling got its tripId) left "Lệnh ghép cùng" empty. Refresh on
            // open so the candidates always reflect the issued pairs.
            void detailPlan.refresh();
          }}
          onUnpairTrip={setUnpairRow}
          onEnsureFulfillment={detailPlan.ensureFulfillment}
          autoOpenFulfillmentId={detailPlan.autoOpenFulfillmentId}
          onAutoOpenConsumed={detailPlan.consumeAutoOpen}
          selectedLclRowKeys={selectedLclRowKeys}
          onToggleLclSelection={lclMergeMode ? toggleLclSelection : undefined}
          lclMergeMode={lclMergeMode}
          onAssignSelectedLcl={handleAssignFromMergeSelection}
          onToggleLclMergeMode={() => {
            // Spec 23/10 §2 — the toggle both exits and enters: leaving the
            // mode clears every pick so a reopened mode never shows a stale
            // floating bar.
            if (lclMergeMode) exitLclMergeMode();
            else {
              // SIL-884 (5.1) — the leading select column is shared: entering
              // merge mode exits the bulk-release mode (and drops its picks).
              exitBulkIssueMode();
              setLclMergeMode(true);
            }
          }}
          bulkIssueMode={bulkIssueMode}
          selectedBulkFulfillmentIds={selectedBulkIds}
          onToggleBulkSelection={bulkIssueMode ? toggleBulkSelection : undefined}
          onToggleBulkIssueMode={toggleBulkIssueMode}
          bulkIssueCount={selectedBulkIds.size}
          onBulkIssueSelected={() => void runBulkIssue()}
          bulkIssueBusy={bulkIssueBusy}
          quickAssignMode={quickAssignMode}
          selectedQuickAssignKeys={selectedQuickAssignKeys}
          onToggleQuickAssignSelection={quickAssignMode ? toggleQuickAssignSelection : undefined}
          onToggleQuickAssignMode={() => {
            if (quickAssignMode) exitQuickAssignMode();
            else {
              exitLclMergeMode();
              exitBulkIssueMode();
              setQuickAssignMode(true);
            }
          }}
          // SIL-1525 (FB-152) — the cell-click assign trigger; hidden while
          // the quick-assign selection mode owns the flow (see the handler).
          onQuickAssignRow={quickAssignMode ? undefined : openQuickAssignForRow}
          // SIL-590 (id 690) — the row menu's "Gộp hàng" owns the OFF state:
          // it turns the mode on with the row pre-picked; while ON, the CHỌN
          // checkboxes own the flow and the menu entry disappears.
          onStartLclMerge={lclMergeMode ? undefined : startLclMergeFromRow}
          onUnmergeLclGroup={setUnmergeGroupId}
          onUnmergeLclLot={setUnmergeLot}
          onLclTruckUpdated={() => {
            void detailPlan.refresh();
            notifyDispatchPlanDataChanged();
          }}
          onChangeGroupTruck={setGroupTruckRow}
          onAddLotsToGroup={setAddLotsGroupRow}
          onDeleteLot={canDeleteLot ? requestDeleteLot : undefined}
          onRowsChanged={() => { void detailPlan.refresh(); }}
        />
        {quickAssignMode && selectedQuickAssignRows.length > 0 && (
          <div className="lcl-selection-bar" role="status">
            <span className="lcl-selection-bar__totals">
              Đang chọn {selectedQuickAssignRows.length} dòng để gán nhà xe
            </span>
            <button
              type="button"
              className="lcl-selection-bar__clear"
              onClick={() => setQuickAssignSelectedMap(new Map())}
            >
              Bỏ chọn
            </button>
            <button
              type="button"
              className="lcl-selection-bar__assign"
              onClick={() => setQuickAssignModalOpen(true)}
            >
              {`Gán nhà xe cho ${selectedQuickAssignRows.length} dòng đã chọn`}
            </button>
          </div>
        )}
        {selectedLclRows.length > 0 && (
          <div className="lcl-selection-bar" role="status">
            {/* CR-011.2 HOT-04 — a selection holding cont rows reads as the
                quick-assign session: no LCL weight/volume totals (cont rows
                own no group freight math) and no "Lô 1 giữ 100%" line. */}
            <span className="lcl-selection-bar__totals">
              {mergeSelectionHasCont
                ? `Đang chọn ${selectedLclRows.length} dòng để gán nhà xe`
                : `Đang chọn ${selectedLclRows.length} lô: Tổng ${formatWeight(String(selectionTotals.weight), 'LCL')}`
                  + ` | ${formatVolumeCbm(String(selectionTotals.volume))}`}
            </span>
            {!mergeSelectionHasCont && (
              <span className="lcl-selection-bar__first" title="Lô 1 giữ 100% cước trả ĐV">
                — Lô 1 giữ 100% cước trả ĐV: {billBookingReference(selectedLclRows[0]!.docs.billNumber)}
              </span>
            )}
            <button
              type="button"
              className="lcl-selection-bar__clear"
              onClick={() => setSelectedLclRows([])}
            >
              Bỏ chọn
            </button>
            {mergeSelectionHasCont ? (
              /* HOT-04 — per-row quick assignment: every ticked row (cont or
                  mixed-in lot) saves individually to the picked carrier, and
                  the ĐIỀU PHỐI column updates on the refresh after the batch. */
              <button
                type="button"
                className="lcl-selection-bar__assign"
                title="Gán xe nhanh — mỗi dòng đã chọn gán riêng cho nhà xe được chọn"
                onClick={handleAssignFromMergeSelection}
              >
                Gán xe nhanh
              </button>
            ) : (
              <>
            {/* Card 171026154000 (C): the reason rides the aria-described +
                aria-disabled pattern (DisabledActionTip's contract) with the
                description as REAL text beside the action — the owner asked
                for chữ, not another tooltip bubble. The handler guards the
                same condition the text names; the button never goes natively
                `disabled` (unfocusable = unreachable explanation). */}
            <button
              type="button"
              className="lcl-selection-bar__assign"
              aria-disabled={selectedLclRows.length < 2 || undefined}
              aria-describedby={selectedLclRows.length < 2 ? 'lcl-group-assign-reason' : undefined}
              title="Gán xe nhóm trả ĐV"
              onClick={(event) => {
                if (selectedLclRows.length < 2) return;
                truckGroupTriggerRef.current = event.currentTarget;
                setTruckGroupOpen(true);
              }}
            >
              Gán xe nhóm
            </button>
            {selectedLclRows.length < 2 && (
              <span id="lcl-group-assign-reason" className="lcl-selection-bar__hint">
                Nhóm ghép cần ít nhất 2 lô — chọn thêm lô hàng lẻ.
              </span>
            )}
              </>
            )}
          </div>
        )}
        {/* DSP-04 — the interrupted-batch recovery banner ("đánh dấu rõ lô
            dở dang + nút tiếp tục"): counts reconcile against the server's
            per-container states, the outstanding container identifiers let
            the dispatcher see exactly what remains, and [Tiếp tục] issues
            only those rows — the duplicate guard keeps issued rows out. */}
        {!bulkIssueBusy && bulkIssueRecovery != null && bulkIssueRecovery.outstanding.length > 0 && (
          <div className="bulk-issue-outcome" role="status">
            <div className="bulk-issue-outcome__head">
              <strong>
                {`Đợt phát lệnh đang dở — ${bulkIssueRecovery.succeeded.length} thành công, ${bulkIssueRecovery.failed.length} lỗi, ${bulkIssueRecovery.outstanding.length} chưa phát`}
              </strong>
            </div>
            {bulkIssueRecovery.failed.length > 0 && (
              <table className="tt-table bulk-issue-outcome__table">
                <thead>
                  <tr>
                    <th>Kết quả</th>
                    <th>Cont / Bill</th>
                    <th>Lý do</th>
                  </tr>
                </thead>
                <tbody>
                  {bulkIssueRecovery.failed.map((failure) => (
                    <tr key={failure.fulfillmentId}>
                      <td data-label="Kết quả" className="bulk-issue-outcome__status bulk-issue-outcome__status--fail">✘ Lỗi</td>
                      <td data-label="Cont / Bill">{failure.identity}</td>
                      <td data-label="Lý do">{failure.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {bulkIssueRecovery.outstanding.map((target) => (
                <li key={target.fulfillmentId}>{target.identity}</li>
              ))}
            </ul>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => void retryOutstandingBulkIssue()}
              >
                {`Phát nốt ${bulkIssueRecovery.outstanding.length} dòng còn lại`}
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => { clearBulkIssueProgress(); setBulkIssueProgress(null); }}
              >
                Bỏ qua
              </button>
            </div>
          </div>
        )}
        {/* SIL-884 (5.1) — PARTIAL SUCCESS outcome: the batch never aborts on
            one bad row; CR-010.1 BUG-03 — the summary table lists EVERY
            released row (thành công + thất bại + lý do) so the dispatcher
            sees the whole dot at once. Identity is the cont/Bill — internal
            codes never print. */}
        {bulkIssueOutcome && (
          <div className="bulk-issue-outcome" role="status">
            <div className="bulk-issue-outcome__head">
              <strong>
                {`Phát lệnh hàng loạt — thành công ${bulkIssueOutcome.issued}, lỗi ${bulkIssueOutcome.failures.length}`}
              </strong>
              <button
                type="button"
                className="bulk-issue-outcome__close"
                onClick={() => setBulkIssueOutcome(null)}
                aria-label="Đóng bảng kết quả phát lệnh hàng loạt"
              >
                ×
              </button>
            </div>
            <table className="tt-table bulk-issue-outcome__table">
              <thead>
                <tr>
                  <th>Kết quả</th>
                  <th>Cont / Bill</th>
                  <th>Lý do</th>
                </tr>
              </thead>
              <tbody>
                {bulkIssueOutcome.successes.map((success) => (
                  <tr key={success.fulfillmentId} className="bulk-issue-outcome__row--ok">
                    <td data-label="Kết quả" className="bulk-issue-outcome__status bulk-issue-outcome__status--ok">✔ Thành công</td>
                    <td data-label="Cont / Bill">{success.identity}</td>
                    <td data-label="Lý do" aria-hidden="true">—</td>
                  </tr>
                ))}
                {bulkIssueOutcome.failures.map((failure) => (
                  <tr key={failure.fulfillmentId}>
                    <td data-label="Kết quả" className="bulk-issue-outcome__status bulk-issue-outcome__status--fail">✘ Lỗi</td>
                    <td data-label="Cont / Bill">{failure.identity}</td>
                    <td data-label="Lý do">{failure.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {detailPlan.total > detailPlan.pageSize && (
          <Pagination
            page={detailPlan.page}
            totalPages={detailPlan.totalPages}
            totalItems={detailPlan.total}
            pageSize={detailPlan.pageSize}
            onChange={detailPlan.setPage}
          />
        )}
      </section>

      <QuickAssignCarrierModal
        open={quickAssignModalOpen}
        rows={selectedQuickAssignRows}
        saving={quickAssignSaving}
        onClose={() => {
          if (quickAssignSaving) return;
          setQuickAssignModalOpen(false);
          // SIL-1525 — a cell-click session that closes without saving owns
          // no floating bar (the selection mode is OFF), so its map row must
          // not linger; the batch session (mode ON) keeps its picks.
          if (!quickAssignMode) setQuickAssignSelectedMap(new Map());
        }}
        onConfirm={runQuickAssign}
      />

      {/* The batch's soft-409 'Vẫn lưu?' dialog — the confirmable overlap /
          weight / pair-split warns the quick-assign saves can raise. Portal
          overlay stacks above the open quick-assign modal. */}
      {quickAssignConfirmDialog}

      <ConfirmDialog
        isOpen={cancelDispatchRow != null}
        message={
          cancelDispatchRow
            ? (cancelDispatchRow.dispatch.tripId != null && cancelDispatchRow.dispatch.tripStatus !== 'CANCELED'
              ? `Bạn có chắc chắn muốn hủy phân xe cho lô ${billBookingReference(cancelDispatchRow.docs.billNumber)}? Chuyến xe sẽ bị hủy và lô hàng sẽ được trả về trạng thái Chưa phân nhà xe để bạn có thể phân xe mới.`
              : `Bạn có chắc chắn muốn hủy phân xe cho lô ${billBookingReference(cancelDispatchRow.docs.billNumber)}? Nhà xe và biển số dự kiến sẽ bị gỡ để bạn có thể phân xe mới.`)
            : ''
        }
        confirmLabel={cancelingDispatch ? 'Đang hủy…' : 'Hủy phân xe'}
        cancelLabel="Đóng"
        variant="danger"
        onConfirm={handleCancelDispatch}
        onCancel={() => { if (!cancelingDispatch) setCancelDispatchRow(null); }}
      />

      <PairTripsDialog
        row={pairRow}
        candidates={pairCandidates}
        onClose={() => setPairRow(null)}
        onPaired={detailPlan.refresh}
      />

      <TripExternalPlateDialog
        tripId={plateRow?.dispatch.tripId ?? null}
        carrierName={plateRow?.dispatch.carrierName ?? null}
        onClose={() => setPlateRow(null)}
        onSaved={handleExternalPlateSaved}
      />

      {truckGroupOpen && selectedLclRows.length > 0 && (
        <AssignTruckGroupDialog
          rows={selectedLclRows.map(lclGroupRowFromDetail)}
          openerRef={truckGroupTriggerRef}
          initialVehicleClassId={groupDraft.vehicleClassId}
          initialCarrierKey={groupDraft.carrierKey}
          onDraftChange={handleGroupDraftChange}
          onClose={() => setTruckGroupOpen(false)}
          onAssigned={() => {
            // Spec 23/10 §2 — completing the group exits the mode: the CHỌN
            // column hides itself and the floating bar closes with it.
            exitLclMergeMode();
            void detailPlan.refresh();
            notifyDispatchPlanDataChanged();
          }}
        />
      )}

      {/* Card 191026100010 (DV-B1-03/04) — "Đổi BKS nhóm": updateLclTruck
          (FB-093) lan BKS thực cả nhóm + BKS ảo lô nêu tên; refetch mang về
          grid BKS mới trên mọi thành viên. */}
      {groupTruckRow && (
        <LclGroupTruckEditDialog
          row={groupTruckRow}
          onClose={() => setGroupTruckRow(null)}
          onSaved={() => {
            void detailPlan.refresh();
            notifyDispatchPlanDataChanged();
          }}
          onCarrierSave={(pick) => saveGroupCarrier(groupTruckRow, pick)}
        />
      )}

      {/* CR-011.2 Q8 — "Thêm lô vào nhóm": eligible ungrouped LCL lots join
          the row's COST group; the BE lands the members-0₫ law on them. */}
      {addLotsGroupRow && (
        <AddLotsToCostGroupDialog
          groupRow={addLotsGroupRow}
          candidates={detailPlan.items}
          onClose={() => setAddLotsGroupRow(null)}
          onAdded={() => {
            void detailPlan.refresh();
            notifyDispatchPlanDataChanged();
          }}
        />
      )}

      <ConfirmDialog
        isOpen={unmergeGroupId != null}
        message="Tách nhóm ghép trả ĐV? Mỗi lô trở về cước trả ĐV độc lập — tiền cước 100% của Lô 1 vẫn giữ nguyên trên Lô 1, các lô còn lại chờ định giá lại khi ghép nhóm mới."
        confirmLabel={unmergingGroup ? 'Đang tách…' : 'Tách nhóm'}
        onConfirm={() => void confirmUnmergeGroup()}
        onCancel={() => { if (!unmergingGroup) setUnmergeGroupId(null); }}
      />

      {/* FB-095 — one lot leaves its group; the guard names the promotion
          before the server transfers the money (SPEC §4). */}
      <ConfirmDialog
        isOpen={unmergeLot != null}
        message={unmergeLot ? unmergeLotConfirmMessage(unmergeLot) : ''}
        confirmLabel={unmergingLot ? 'Đang hủy…' : 'Hủy ghép'}
        onConfirm={() => void confirmUnmergeLot()}
        onCancel={() => { if (!unmergingLot) setUnmergeLot(null); }}
      />

      {/* SIL-1021 (KB Ch.3 §3.5 K3.50) — Hủy ghép cặp chuyến: K3.50 says the
          unpair needs no approval flow beyond this one confirm, updates
          lịch xe/cước/lương and leaves no duplicate schedule. */}
      <ConfirmDialog
        isOpen={unpairRow != null}
        message={`Hủy ghép cặp chuyến của lô ${unpairRow?.shipmentCode ?? ''}? Cả 2 lệnh trở về Đơn; Lệnh 1 giữ nguyên xe và lịch, Lệnh 2 giữ giờ hẹn nhưng trả xe về chờ phân công (không để lịch xe trùng); cước và lương cập nhật về giá trị từng lệnh riêng lẻ.`}
        confirmLabel={unpairing ? 'Đang hủy ghép…' : 'Hủy ghép'}
        onConfirm={() => void confirmUnpairTrip()}
        onCancel={() => { if (!unpairing) setUnpairRow(null); }}
      />

      {/* Card 211026005623 — the lot-delete confirm (shared CUS/Điều vận
          dialog): required lý do + the FB-095 promote-law notice when the row
          belongs to a COST group. */}
      <ShipmentActionModal
        actions={deleteActions}
        notice={deleteRow ? deleteLotLawNotice(deleteRow) : null}
      />

      <ConfirmDialog
        isOpen={completingRow != null}
        message={`Hoàn thành chuyến với xe ngoài ${
          completingRow?.container.containerNumber?.trim()
            || billBookingReference(completingRow?.docs.billNumber)
        }? Xe ngoài không dùng app nên điều vận/CUS chốt chuyến thay tài xế.${completingWarning ? ` ${completingWarning}` : ''}`}
        confirmLabel={completing ? 'Đang hoàn thành…' : 'Hoàn thành chuyến'}
        onConfirm={() => void confirmCompleteExternalTrip()}
        onCancel={() => { if (!completing) { setCompletingRow(null); setCompletingWarning(null); } }}
      />

      {/* SIL-898 — the batch warn confirm: lists the warn-tier rows with the
          server's 'Vẫn lưu?' copy; confirming re-releases ONLY those rows
          with the per-row confirm flags, cancelling leaves them unissued. */}
      <ConfirmDialog
        isOpen={bulkIssueWarnings != null}
        message={bulkIssueWarnings ? bulkIssueWarningsConfirmMessage(bulkIssueWarnings.warnings) : ''}
        confirmLabel="Xác nhận vẫn phát lệnh"
        cancelLabel="Hủy"
        variant="warning"
        onConfirm={() => settleBulkIssueWarnings(true)}
        onCancel={() => settleBulkIssueWarnings(false)}
      />
    </div>
  );
}
