import { useCallback, useEffect, useRef, useState } from 'react';
import { getShipmentDetail } from '../../../api/shipmentClient';
import { ApiError } from '../../../lib/api';
import { ShipmentStatus } from '@tingting/shared';
import type { ShipmentDocumentSet, ShipmentLotStatusSummary } from '@tingting/shared';
import type { ShipmentContainerDraft, ShipmentCreateFormState } from './shipment-create-model';
import { buildShipmentEditPrefill, shipmentDriverContacts, type ShipmentEditDetail, type ShipmentEditSeed } from './shipment-edit-prefill';
import { shipmentPairFacts, type ShipmentPairFacts } from '../detail/shipment-pair-facts';

interface UseShipmentWorkspacePrefillArgs {
  /** The pinned lot — undefined in plain create mode (no fetch at all). */
  pinnedShipmentId: number | undefined;
  /** SIL-481 view mode: a locked lot still READS; the lock is reported
   *  through `viewLocked` instead of refusing the surface like edit mode. */
  viewMode: boolean;
  /** Stable useState setters — the effect owns the prefill commit. */
  setForm: (form: ShipmentCreateFormState) => void;
  setContainers: (containers: ShipmentContainerDraft[]) => void;
  setCustomerNotes: (notes: string) => void;
}

/**
 * SIL-171 (FB-147): load the pinned lot ONCE per shipmentId and prefill the
 * whole create form — same fields, same layout as "Tạo lô hàng", including
 * the Hình thức XNK radio. SIL-481 view mode rides the SAME fetch/prefill.
 *
 * Extracted from ShipmentCreateWorkspace so the worksheet keeps its frozen
 * structure-guard ceiling (split debt tracked on the D1 note since
 * 20260920_13); the mapping itself stays in shipment-edit-prefill.ts.
 *
 * A stale-response guard keeps a rapid id change from overwriting the newer
 * prefill. The dependency is the SCALAR id (not the target object) so a
 * re-render with a fresh prop literal cannot re-run the fetch and wipe
 * in-progress edits.
 */
export function useShipmentWorkspacePrefill({
  pinnedShipmentId,
  viewMode,
  setForm,
  setContainers,
  setCustomerNotes,
}: UseShipmentWorkspacePrefillArgs) {
  const [editSeed, setEditSeed] = useState<ShipmentEditSeed | null>(null);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  // SIL-1305: a 404 has no lot to go back to — the escape button needs to
  // know "Tổng quan lô" is itself a dead end and send the user to the list.
  const [editLoadNotFound, setEditLoadNotFound] = useState(false);
  // SIL-481 view mode: a locked lot still READS fine — the lock only disables
  // "Sửa" (edit mode refuses to open at all, see the fetch below).
  const [viewLocked, setViewLocked] = useState(false);
  // The pristine baseline the leave-confirm dirty diff reads (edit + view).
  const editBaselineRef = useRef<string | null>(null);
  // SIL-453: the lot's business label for the review page's cost drawer
  // (drawer context line names the Số Bill/Booking, never the internal id).
  const [viewLotCode, setViewLotCode] = useState<string | null>(null);
  const editRequestRef = useRef(0);
  // SIL-720 (id 840): a silent refresh — the inline tờ khai save runs on the
  // server (FB-109 auto-copies the number onto the lot's still-empty sibling
  // containers), so the lot page must re-read to SHOW the synced rows. The
  // reload keeps the current seed on screen (no blank skeleton) and only the
  // fetched values change.
  const [reloadNonce, setReloadNonce] = useState(0);
  const reload = useCallback(() => setReloadNonce((value) => value + 1), []);
  // SIL-1073 — the lot's original-document-set summary, kept across reloads
  // like the seed so the card never flashes empty while refetching.
  const [viewDocumentSet, setViewDocumentSet] = useState<ShipmentDocumentSet | null>(null);
  // SIL-1095 — the lot's five-lane status summary, kept across reloads like
  // the seed so the status block never flashes empty while refetching.
  const [viewStatusSummary, setViewStatusSummary] = useState<ShipmentLotStatusSummary | null>(null);
  // SIL-1246 (KB §1.1.4) — 'Khai chi phí' trên lô đã hoàn thành phải có cảnh
  // báo đối soát (không chặn lưu): cờ này nuôi banner của khoản-chi drawer.
  const [viewLotCompleted, setViewLotCompleted] = useState(false);
  // SIL-1020 (K3.40) — the lot's PHÂN LOẠI + tên lô ghép cùng, kept across
  // reloads like the seed so the block never flashes empty while refetching.
  const [viewPairFacts, setViewPairFacts] = useState<ShipmentPairFacts | null>(null);
  // SIL-1508 (DIS-09) — the lot's recorded external driver contacts, kept
  // across reloads like the seed so the PHÂN XE readback never flashes empty.
  const [viewDriverContacts, setViewDriverContacts] = useState<string[]>([]);
  // SIL-1508 (DIS-09) — the SAME payload's structured carrier assignments:
  // the edit-mode PHÂN XE section's per-row source (fulfillment id/version +
  // stored contact + estimates echo for the plan save). Kept across reloads
  // like the sibling readback so the rows never flash empty while refetching.
  const [viewCarrierAssignments, setViewCarrierAssignments] = useState<ShipmentEditDetail['carrierAssignments']>([]);

  useEffect(() => {
    if (pinnedShipmentId == null) return;
    const reqId = ++editRequestRef.current;
    const isReload = reloadNonce > 0;
    if (!isReload) {
      setEditLoadError(null);
      setEditLoadNotFound(false);
      setViewLocked(false);
      // A reload is a refresh, not a re-open: the seed stays mounted so the
      // page never flashes an empty skeleton under the operator's cursor.
      setEditSeed(null);
    }
    setViewLotCode(null);
    getShipmentDetail(pinnedShipmentId)
      .then((detail) => {
        if (editRequestRef.current !== reqId) return;
        const prefill = buildShipmentEditPrefill(detail);
        // SIL-1073 — the review card reads the same payload's Lớp-2 state.
        setViewDocumentSet(detail.documentSet);
        // SIL-1095 — the same payload's five-lane status summary.
        setViewStatusSummary(detail.statusSummary ?? null);
        setViewLotCompleted(detail.shipment.status === ShipmentStatus.COMPLETED);
        // SIL-1020 (K3.40) — the same payload's PHÂN LOẠI + tên lô ghép cùng
        // (per-leg pair facts, rolled up to the lot's one relation).
        setViewPairFacts(shipmentPairFacts(detail.containers, detail.shipment));
        // SIL-1508 (DIS-09) — the same payload's external driver contacts
        // (read-through law), the PHÂN XE readback rows on the review page.
        setViewDriverContacts(shipmentDriverContacts(detail.carrierAssignments));
        // SIL-1508 (DIS-09) — the same payload's structured assignments, the
        // edit-mode PHÂN XE section's per-row source.
        setViewCarrierAssignments(detail.carrierAssignments ?? []);
        // SIL-453: the review page's cost drawer names the lot by its
        // business key (AGENTS §2: internal ids never display).
        setViewLotCode(detail.shipment.shipmentCode ?? detail.shipment.blNumber ?? detail.shipment.bookingRef ?? null);
        // Server refuses every non-notes write on a locked lot (ruling
        // 2026-09-20 carve-out aside) — arming a full editable form would
        // waste the whole edit on a guaranteed 409, so the lock stops edit
        // mode here. The read-only view keeps reading; its edit button
        // disables instead (viewLocked).
        if (detail.accountingLock) {
          if (!viewMode) {
            setEditLoadError('Lô hàng đã bị khóa kế toán nên không thể sửa thông tin. Ghi chú vẫn sửa được ở Tổng quan.');
            return;
          }
          setViewLocked(true);
        }
        // SIL-1054 (K3.92) — the cost lock (Khóa lô trên Ghép bộ Debit)
        // freezes hồ sơ the same way: refusing to arm the form avoids an
        // edit that the API now guarantees 409s. Notes stay writable per the
        // same carve-out as the accounting lock.
        if (detail.costLock) {
          if (!viewMode) {
            setEditLoadError('Lô hàng đã khóa kế toán (khóa lô) nên không thể sửa thông tin. Ghi chú vẫn sửa được ở Tổng quan.');
            return;
          }
          setViewLocked(true);
        }
        setForm(prefill.form);
        setContainers(prefill.containers);
        setCustomerNotes(prefill.customerNotes);
        editBaselineRef.current = JSON.stringify([prefill.form, prefill.containers, prefill.customerNotes]);
        setEditSeed(prefill.seed);
      })
      .catch((error: unknown) => {
        if (editRequestRef.current !== reqId) return;
        // SIL-720 (id 840): a FAILED RE-READ after a successful save must not
        // replace the page with a dead-end error — the save already landed on
        // the server, and the operator's data is on screen. The lot stays as it
        // is; the next navigation re-reads it.
        if (isReload) return;
        // SIL-593: a 404 is definitive — the lot does not exist, so retrying can
        // never succeed. It must not share the transient-failure wording (that
        // conflation read as "the page is broken" and masked an id/data gap).
        const notFound = error instanceof ApiError && error.status === 404;
        setEditLoadNotFound(notFound);
        setEditLoadError(notFound
          ? 'Không tìm thấy lô hàng.'
          : viewMode
            ? 'Không thể tải thông tin lô hàng. Vui lòng thử lại.'
            : 'Không thể tải thông tin lô hàng để sửa. Vui lòng thử lại.');
      });
    // The setters are stable useState fns; pinnedShipmentId is the scalar the
    // comment above describes.
  }, [pinnedShipmentId, reloadNonce, setContainers, setCustomerNotes, setForm, viewMode]);

  return { editSeed, editLoadError, editLoadNotFound, viewLocked, editBaselineRef, viewLotCode, viewDocumentSet, viewStatusSummary, viewLotCompleted, viewPairFacts, viewDriverContacts, viewCarrierAssignments, reload };
}
