import { useEffect, useMemo, useRef, useState } from 'react';
import { DISPATCH_CLASSIFICATION_LABELS } from '@tingting/shared';
import type { DispatchClassification } from '@tingting/shared';
import { costGroupOf, type DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';
import type { DispatchShipmentRequest } from '../../../api/shipmentClient';
import { billBookingReference } from '../../../lib/business-reference';
import { useToastOptional } from '../../../components/shared/Toast';
import { WaitingPlateChip } from '../../../components/shared/WaitingPlateChip';
import { displayNote } from '../../shipments/cus/cusUtils';
import { resolveLiftDropPoints } from '../../shipments/liftDropPoints';
import { LclSelectCheckbox } from '../LclSelectCheckbox';
import { bulkIssueEligibility } from './bulkIssueOrders';
import { DispatchIssueStatusChip, deriveDispatchIssueStatus } from '../components/DispatchIssueStatus';
import { DispatchPlanEditorCell, type AtomicPlanSaveResult, type IssueOrderResult } from './DispatchPlanEditorCell';
import { DispatchRowActionsMenu, type RowMenuOpenRequest } from './DispatchRowActionsMenu';
import { QuickIssueOrderButton } from './QuickIssueOrderButton';
import {
  detailRowKey,
  detailedScheduleLine,
  lclCargoLine,
  lclMeasureLine,
} from './DispatchPlanCellValues';
import { formatWeight } from '../../../lib/format';
import { clusterLclMergeGroups, lclMergeGroupKey, lclMergeGroupRowStyle } from './lclMergeGroupVisual';

/** Owner redesign 23/10 — spec A. The phone card's expanded note payload. */
export interface DispatchCardNoteRequest {
  title: string;
  text: string;
  driver?: boolean;
}

/** Everything the hidden editor-cell mount inside each card needs — the same
 *  bundle the table's Điều phối cell receives, forwarded verbatim by the grid
 *  so the two layouts can never drift in editor behaviour. */
export interface DispatchCardEditorProps {
  onAtomicSave: (
    row: DispatchDetailPlanRow,
    body: {
      carrierType: 'OWN' | 'EXTERNAL' | null;
      externalCarrierId?: number | null;
      truckId?: number | null;
      externalCarrierVehicleId?: number | null;
      plateNumber?: string | null;
      clearVehicle?: boolean;
      plannedRevenue: number | null;
      plannedCarrierCost: number | null;
      classification?: DispatchClassification;
      isCombined?: boolean;
    },
  ) => Promise<AtomicPlanSaveResult>;
  /** SIL-694 (id 806) — optional: role-gated by the hosting page; undefined
   *  removes the "Hoàn thành" card affordance the server would 403. */
  onCompleteExternalTrip?: (row: DispatchDetailPlanRow) => void;
  onIssueOrder: (
    row: DispatchDetailPlanRow,
    body: Omit<DispatchShipmentRequest, 'fulfillmentId' | 'expectedVersion'>,
  ) => Promise<IssueOrderResult>;
  onEnsureFulfillment?: (row: DispatchDetailPlanRow, options?: { autoOpen?: boolean }) => Promise<DispatchDetailPlanRow | null>;
  autoOpenFulfillmentId?: number | null;
  onAutoOpenConsumed?: (id: number) => void;
  onChangeGroupTruck?: (row: DispatchDetailPlanRow) => void;
  editRequest: { key: string; nonce: number; focusVehicle?: boolean } | null;
  onOpenRequestConsumed: () => void;
}

interface DispatchPlanCardListProps extends DispatchCardEditorProps {
  items: DispatchDetailPlanRow[];
  selectedLclRowKeys?: ReadonlySet<string>;
  onToggleLclSelection?: (row: DispatchDetailPlanRow, next: boolean) => void;
  /** SIL-1108 — mobile [Phát lệnh hàng loạt] selection state + toggle. */
  selectedBulkFulfillmentIds?: ReadonlySet<number>;
  onToggleBulkSelection?: (fulfillmentId: number, next: boolean, row: DispatchDetailPlanRow) => void;
  /** Row ⋯ menu wiring (Sửa / Đổi nhà xe/BKS / Hủy phân xe / Ghép / Tách nhóm / Xóa lô). */
  onEditPlan: (row: DispatchDetailPlanRow) => void;
  /** DIS-10 / K4.19 (SIL-955) — 'Đổi nhà xe/BKS' on assigned trip-CREATED rows. */
  onChangeVehicle?: (row: DispatchDetailPlanRow) => void;
  onChangeGroupTruckInline: (row: DispatchDetailPlanRow) => void;
  /** CR-011.2 Q8 — "Thêm lô vào nhóm" on a grouped LCL row (row ⋯ menu). */
  onAddLotsToGroup?: (row: DispatchDetailPlanRow) => void;
  /** SIL-708 — Hủy phân xe flow for live issued trips. */
  onCancelDispatch?: (row: DispatchDetailPlanRow) => void;
  /** SIL-714 — Cập nhật biển số for a live EXTERNAL trip awaiting its plate. */
  onUpdateExternalPlate?: (row: DispatchDetailPlanRow) => void;
  onOpenPair?: (row: DispatchDetailPlanRow) => void;
  onUnmergeLclGroup?: (groupId: string) => void;
  onDeleteLot?: (row: DispatchDetailPlanRow) => void;
  /** SIL-590 (id 690) — the row ⋯ menu's "Gộp hàng": enters the page's
   *  on-demand merge mode with this row pre-picked (in-place merge; pages
   *  pass it only while the merge mode is OFF). */
  onStartLclMerge?: (row: DispatchDetailPlanRow) => void;
  /** The group badge opens the grid's Xem nhóm / Hủy ghép modal. */
  onOpenGroupMenu?: (row: DispatchDetailPlanRow) => void;
  /** The truncated note line reopens the full text in the shared dialog. */
  onExpandNote: (note: DispatchCardNoteRequest) => void;
}

/** FB-092/FB-095 — the group tag's tooltip: dimension + truck identity
 *  (same copy the table's badge carries). */
// SIL-537: the group tag names ONLY the BKS thực. "BKS báo khách" (ảo) is a
// CUS-side output and must not surface anywhere on the Điều vận side (spec
// 23/10 §1, GP-03 sweep; display half removed 27/10).
function lclGroupTagTitle(group: { actualTruckNo: string | null; dimension?: 'COST' | 'REV' }): string {
  // SIL-1166 — a rev group (Gộp hàng) merges the THU side, so its tag names
  // that dimension; the cost group keeps the ĐV copy.
  return `${group.dimension === 'REV' ? 'Ghép thu cước' : 'Ghép trả ĐV'} · BKS ${group.actualTruckNo ?? '—'}`;
}

/** The card's one-line note preview: first present note, table-voiced. */
function firstNote(row: DispatchDetailPlanRow): DispatchCardNoteRequest & { preview: string } | null {
  if (row.notes.vehicleNote) {
    return { title: 'Ghi chú xe', text: row.notes.vehicleNote, driver: true, preview: `Xe: ${row.notes.vehicleNote.replace(/\n/g, ' ')}` };
  }
  const ops = row.notes.opsRecoveryNotes?.[0];
  if (ops) return { title: 'Ghi chú OPS', text: ops, preview: `OPS: ${ops.replace(/\n/g, ' ')}` };
  if (row.notes.customerNote) {
    const shown = displayNote(row.notes.customerNote);
    return { title: 'Ghi chú khách hàng', text: shown, preview: `Khách: ${shown.replace(/\n/g, ' ')}` };
  }
  return null;
}

/** Cargo identity line: FCL = serial + [KẸP/KẾT HỢP] + type + weight; LCL =
 *  package + measure. Issue #13 (card 3-dòng): the lot-kind prefix ("Lẻ") and
 *  the vehicle class ("Xe 3.5T") moved into the 3-line info block (dòng 3 and
 *  dòng 1 respectively), so this line carries only the lot's own cargo. */
function cargoLine(row: DispatchDetailPlanRow): string {
  if (row.cargoMode === 'FCL') {
    const serial = row.container.containerNumber?.trim() || 'Chưa có số cont';
    return [
      serial,
      row.container.containerTypeLabel,
      row.container.cargoWeightKg ? formatWeight(row.container.cargoWeightKg, 'FCL') : null,
    ].filter(Boolean).join(' · ');
  }
  return [
    lclCargoLine(row),
    lclMeasureLine(row),
  ].filter(Boolean).join(' · ');
}

/** SIL-1357 (KB §9.4 — "Cột Số tờ khai xuất hiện ở mọi bảng liệt kê container"):
 *  the card's Số tờ khai readout on its own body line — the FCL container
 *  line's declarationNumber, or the LCL lot's declaration list (the same read
 *  the desktop cell serves). Missing → the named placeholder, never a dash. */
function declarationLine(row: DispatchDetailPlanRow): string {
  if (row.cargoMode === 'FCL') {
    const value = row.container.declarationNumber?.trim();
    return value ? `Số tờ khai: ${value}` : 'Chưa có tờ khai';
  }
  const lotNumbers = (row.docs.declarationNumbers ?? []).map((value) => value.trim()).filter(Boolean);
  return lotNumbers.length > 0 ? `Số tờ khai: ${lotNumbers.join(', ')}` : 'Chưa có tờ khai';
}

/** Tuyến đi/trả as two short lines (FB-105 §3 LCL lift/drop swap law). */
function routeSides(row: DispatchDetailPlanRow): { lift: string; drop: string } {
  if (row.cargoMode === 'LCL') {
    const points = resolveLiftDropPoints({
      cargoMode: 'LCL',
      tradeDirection: row.docs.tradeDirection,
      warehouseName: row.liftDrop?.warehouseName,
      factoryName: row.customerRoute.factoryName,
      liftFallback: row.liftDrop?.liftFallback,
      dropFallback: row.liftDrop?.dropFallback,
    });
    return { lift: points.lift ?? '—', drop: points.drop ?? '—' };
  }
  return {
    lift: row.ports.pickupPortShortName ?? row.ports.pickupPortName ?? '—',
    drop: row.ports.dropoffPortShortName ?? row.ports.dropoffPortName ?? row.customerRoute.deliveryPoint ?? '—',
  };
}

/** Issue #13 (card 3-dòng, spec A dòng 2) — SĐT nhóm 3-4 số để đọc ra cả ở
 *  390px: digits group from the right in 3s, the leading group keeps the
 *  remainder (VN mobile 10 số → `0985 246 985`). Non-digits (ext suffixes)
 *  collapse; anything too short to group returns as-is. */
export function formatPhoneGroups(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 8) return trimmed;
  const groups: string[] = [];
  let rest = digits;
  while (rest.length > 4) {
    groups.unshift(rest.slice(-3));
    rest = rest.slice(0, -3);
  }
  groups.unshift(rest);
  return groups.join(' ');
}

/** Issue #13 (spec A dòng 3 + C) — Loại lô · tuyến. The classification label
 *  (Đơn/Kẹp/Kết hợp/Lẻ/Lấy Lẻ — the label the old head badge carried) plus
 *  the one-line Nâng → Trả route; when both route sides are missing the
 *  schedule line stands in ("hoặc thời gian"). Completed rows keep this
 *  fallback: the row shape projects no completedAt/POD, and the spec's
 *  "Giao HH:mm dd/mm · POD" is explicitly "nếu có" — never faked here. */
function infoMetaLine(row: DispatchDetailPlanRow, lift: string, drop: string): string {
  const type = DISPATCH_CLASSIFICATION_LABELS[row.classification];
  const sides = [lift, drop].filter((side) => side && side !== '—');
  if (sides.length === 0) return `${type} · ${detailedScheduleLine(row)}`;
  return `${type} · ${sides.join(' → ')}`;
}

/** Owner redesign 23/10 + issue #13 (card 3-dòng, owner screenshots + Gemini
 *  consult 23/10 tối) — the <640px phone card list: one card per lô/tác vụ.
 *  Head = KHÁCH HÀNG + Bill/Booking + status chip (dot-leading, góc phải) +
 *  the ACTION SLOT (SIL-1357, KB §9.4): the send button stacked ABOVE the
 *  ⋯ trigger on every actionable card — the paper-plane arms khi chưa phát
 *  lệnh (1-tap Phát lệnh, tác vụ phụ qua tap card), a non-issuable row keeps
 *  it LOCKED with the state reason; KHÔNG nút khi hoàn thành (history đóng
 *  băng, DIS-09). Body = 3-dòng info hierarchy (BKS + Xe {class} / Tên · SĐT
 *  không bao giờ truncate / Loại lô · tuyến) + cargo · Số tờ khai · giờ ·
 *  ghi chú.
 *  The plan editor mounts hidden per card (its Modal portals to body) so
 *  the menu's "Sửa điều phối" opens the exact same dialog the table serves. */
export function DispatchPlanCardList({
  items, selectedLclRowKeys, onToggleLclSelection, selectedBulkFulfillmentIds, onToggleBulkSelection,
  onEditPlan, onChangeVehicle, onChangeGroupTruckInline, onAddLotsToGroup, onCancelDispatch, onUpdateExternalPlate, onOpenPair, onUnmergeLclGroup, onDeleteLot, onStartLclMerge,
  onOpenGroupMenu, onExpandNote,
  onAtomicSave, onCompleteExternalTrip, onIssueOrder, onEnsureFulfillment, autoOpenFulfillmentId, onAutoOpenConsumed, onChangeGroupTruck,
  editRequest, onOpenRequestConsumed,
}: DispatchPlanCardListProps) {
  // Issue #13 — the card-body tap → ⋯ menu signal (nonce pattern; the menu
  // consumes it and opens at the tap-time anchor rect).
  const [menuRequest, setMenuRequest] = useState<RowMenuOpenRequest | null>(null);
  const menuNonceRef = useRef(0);
  // SIL-1357 — per-row handle to the slot send button: the ⋯ menu's "Phát
  // lệnh" item delegates its tap here so the soft-confirm issue flow (and its
  // confirm dialogs) stays single-sourced in the always-mounted button.
  const sendTriggers = useRef(new Map<string, HTMLButtonElement>());
  // Review m3 — a signal whose row unmounts before its menu consumes it
  // (filter change / refetch in the same tick) must not linger: a later row
  // mounting under the same detailRowKey would auto-open its menu.
  useEffect(() => {
    if (menuRequest != null && !items.some((item) => detailRowKey(item) === menuRequest.key)) {
      setMenuRequest(null);
    }
  }, [items, menuRequest]);
  // Review M1 — a failed 1-tap release reports through the shared toast
  // (owner law: errors in accessible toast/popover), never as text stuffed
  // into the 44px head slot. Null-safe: hosts without the provider keep the
  // button's inline role="alert" paragraph (QuickIssueOrderButton default).
  const toastApi = useToastOptional();
  const quickIssueOnError = toastApi
    ? (message: string | null) => {
      // R3 C4 — the reset (null) carries no report; the toast is transient
      // and needs no clearing.
      if (message != null) toastApi.toast({ kind: 'error', message });
    }
    : undefined;

  const orderedItems = useMemo(() => clusterLclMergeGroups(items), [items]);
  return (
    <ul className="dpcard-list" role="list">
      {orderedItems.map((row) => {
        const issueStatus = deriveDispatchIssueStatus({
          vehicleAssigned: row.dispatch.assignedPlate != null,
          carrierAssigned: row.dispatch.externalCarrierId != null,
          issued: row.taskStatus === 'DISPATCHED' && row.dispatch.tripId != null,
          completed: row.taskStatus === 'COMPLETED',
        });
        const issuedRow = row.taskStatus === 'DISPATCHED' && row.dispatch.tripId != null;
        // An ISSUED row never quick-issues again — including the plate-less
        // issued row that reads AWAITING_PLATE since the waiting chip outranks
        // 'Đã phát lệnh' there (display state, not a second release).
        const canQuickIssue = (issueStatus === 'PLATED_NOT_ISSUED' || issueStatus === 'AWAITING_PLATE') && !issuedRow;
        const canCompleteExternal = row.dispatch.carrierType === 'EXTERNAL'
          && row.dispatch.tripId != null
          && row.taskStatus === 'DISPATCHED';
        const completed = row.taskStatus === 'COMPLETED';
        // SIL-1357 (KB §9.4 "nút gửi phía trên, nút ⋯ phía dưới"; menu đủ theo
        // trạng thái) — the send button and both KB menu verbs stay present on
        // every actionable card; a state that can't run one locks it with the
        // reason (the aria-described house pattern), never a hidden verb.
        // Armed states match desktop exactly: "Phát lệnh" arms where the
        // desktop rail send arms, "Hoàn thành" where the desktop menu item arms.
        const quickIssueLockedReason = canQuickIssue
          ? null
          : issuedRow || issueStatus === 'ISSUED' || issueStatus === 'ACCEPTED'
            ? 'Đã phát lệnh — Hủy phân xe để phát lệnh mới.'
            // SIL-1157 (K4.71) — the carrier-less state reads its own reason
            // only; an OWN carrier picked but no vehicle yet reads its own
            // reason (the card never prints the unassigned label there).
            : row.dispatch.carrierName == null
              ? 'Chưa phân nhà xe — lưu điều phối trước khi phát lệnh.'
              : 'Chưa chọn xe — lưu xe trong Sửa điều phối trước khi phát lệnh.';
        const completeLockedReason = canCompleteExternal
          ? null
          : row.dispatch.tripId != null && row.taskStatus === 'DISPATCHED'
            ? 'Chỉ hoàn thành được với chuyến xe ngoài — xe nhà chốt chuyến trên app tài xế.'
            : 'Chưa phát lệnh — chưa có chuyến để hoàn thành.';
        const { lift, drop } = routeSides(row);
        const identity = row.container.containerNumber?.trim() || billBookingReference(row.docs.billNumber);
        const vehicleClass = row.cargoMode === 'LCL' ? costGroupOf(row.lcl?.group)?.vehicleClassCode : null;
        // K2.31 (SIL-934) — the run's moóc: the live trip's assigned trailer,
        // else the planned OWN tractor's current coupling (the same pair the
        // desktop Moóc column reads).
        const trailerPlate = row.dispatch.assignedTrailerPlate?.trim() || null;
        const trailerType = row.dispatch.assignedTrailerType?.trim() || null;
        const driverName = row.dispatch.assignedDriverName?.trim() || null;
        const driverPhone = row.dispatch.assignedDriverPhone?.trim() || null;
        const note = firstNote(row);
        const group = row.cargoMode === 'LCL' ? row.lcl?.group : undefined;
        const rowKey = detailRowKey(row);
        const openMenuFromCard = (anchor: { top: number; left: number; right: number; bottom: number }) => {
          menuNonceRef.current += 1;
          setMenuRequest({ key: rowKey, nonce: menuNonceRef.current, anchorRect: anchor });
        };
        // The 3-line info block (spec A). A button on live rows: tapping it
        // opens the ⋯ menu (the "tác vụ phụ qua tap card" law — unissued cards
        // carry no ⋯ trigger). Completed rows are frozen history: plain text.
        const infoBlock = (
          <>
            <span className="dpcard__info-top">
              {/* SIL-1157 (KB Ch.4 §4.1.3 K4.71 — HOT-03 card parity): the
                  plate slot reads the desktop Điều phối cell's THREE state
                  branches, one label per state. Đã có biển → BKS. Chưa phân
                  nhà xe (carrier-less) → the single muted 'Chưa phân nhà xe'
                  (SIL-932/K3.98 label law; FB-151/SIL-1524 wording), never the
                  chờ-biển chip. Xe nhà đã gán
                  chưa biển → carrier name + 'Chờ chọn xe', never
                  'Chưa phân nhà xe'. Xe ngoài đã gán chưa biển → the head chip's
                  single 'Chờ bổ sung biển' while AWAITING_PLATE (SIL-1398
                  DSP-07 — the Folio separate status for an empty plate; a
                  'Chờ bổ sung biển' pill here was the second, duplicate label QA
                  counted), or the 'Chờ bổ sung biển' pill
                  on issued runs (SIL-935 / KB §7.2.1 K7.20, desktop
                  parity). */}
              {row.dispatch.assignedPlate ? (
                <span className="dpcard__plate" title={row.dispatch.assignedPlate}>
                  {row.dispatch.assignedPlate}
                </span>
              ) : row.dispatch.carrierName == null ? (
                <span className="dpcard__plate" title="Chưa phân nhà xe">Chưa phân nhà xe</span>
              ) : row.dispatch.carrierType === 'OWN' ? (
                <>
                  <span className="dpcard__plate" title={row.dispatch.carrierName}>{row.dispatch.carrierName}</span>
                  <span className="dpcard__plate is-placeholder">Chờ chọn xe</span>
                </>
              ) : row.dispatch.carrierType === 'EXTERNAL' && issueStatus !== 'AWAITING_PLATE' ? (
                <WaitingPlateChip />
              ) : null}
              {/* K2.31 (SIL-934, QA 24/11) — the run's moóc. The desktop grid
                  carries it in its own column; on the phone card the rig
                  coupling would otherwise be invisible on every surface, so
                  the moóc rides the same top line as the plate (type muted in
                  the title — the line itself stays one short fact). */}
              {trailerPlate && (
                <span
                  className="dpcard__trailer"
                  title={trailerType ? `Moóc ${trailerPlate} · ${trailerType}` : `Moóc ${trailerPlate}`}
                >
                  {`Moóc ${trailerPlate}`}
                </span>
              )}
              {vehicleClass && <span className="dpcard__plate-class">{`Xe ${vehicleClass}`}</span>}
            </span>
            <span className="dpcard__driver">
              {/* The separator rides the NAME span: when the line overflows,
                  ellipsis only ever eats the name — the SĐT span is a
                  nowrap non-shrinking run and can never truncate (spec A). */}
              <span className="dpcard__driver-name" title={driverName ?? 'Chưa có tài xế'}>
                {driverName ? `${driverName} ·` : 'Chưa có tài xế'}
              </span>
              {driverPhone && (
                <span className="dpcard__driver-phone" title={`SĐT lái xe: ${driverPhone}`}>
                  {formatPhoneGroups(driverPhone)}
                </span>
              )}
              {/* QA 28/11 F-E — same unlink warning the table row prints; the
                  card keeps the dispatcher's wall visible on mobile too. */}
              {row.dispatch.driverLinked === false && (
                <span
                  className="dispatch-assignment-cell__driver-unlinked"
                  title={row.dispatch.driverLinkMessage ?? 'Tài xế chưa được liên kết tài khoản đăng nhập — vào Quản trị người dùng để liên kết, nếu không lệnh sẽ không vào hộp thư của lái xe.'}
                >
                  {row.dispatch.driverLinkLabel ?? 'Tài xế chưa liên kết'}
                </span>
              )}
            </span>
            <span className="dpcard__info-meta" title={`${DISPATCH_CLASSIFICATION_LABELS[row.classification]} · Nâng ${lift} → Trả ${drop}`}>
              {infoMetaLine(row, lift, drop)}
            </span>
          </>
        );
        const lclGroupKey = lclMergeGroupKey(row);
        return (
          <li
            key={rowKey}
            className={`dpcard${row.lotFullyPlated ? ' dpcard--plated' : ''}${completed ? ' dpcard--completed' : ''}${lclGroupKey ? ' dpcard--lcl-grouped' : ''}`}
            data-lcl-group-id={lclGroupKey ?? undefined}
            style={lclMergeGroupRowStyle(lclGroupKey)}
          >
            <div className="dpcard__head">
              {!onToggleLclSelection && onToggleBulkSelection && (() => {
                const { eligible, reason } = bulkIssueEligibility(row);
                const fid = row.fulfillmentId;
                return (
                  <LclSelectCheckbox
                    isSelected={fid != null && (selectedBulkFulfillmentIds?.has(fid) ?? false)}
                    isDisabled={!eligible || fid == null}
                    onToggle={(next: boolean) => {
                      if (fid != null && eligible) onToggleBulkSelection(fid, next, row);
                    }}
                    ariaLabel={`Chọn phát lệnh ${identity}`}
                    title={reason ?? 'Chọn dòng này để phát lệnh hàng loạt'}
                  />
                );
              })()}
              {onToggleLclSelection && (row.cargoMode === 'LCL' ? (
                <LclSelectCheckbox
                  isSelected={selectedLclRowKeys?.has(detailRowKey(row)) ?? false}
                  isDisabled={costGroupOf(row.lcl?.group) != null}
                  onToggle={(next: boolean) => onToggleLclSelection(row, next)}
                  ariaLabel={`Chọn lô ${billBookingReference(row.docs.billNumber)}`}
                  title={costGroupOf(row.lcl?.group) != null
                    ? 'Lô đã thuộc nhóm ghép — tách nhóm trước khi ghép lại.'
                    : 'Chọn lô lẻ này để ghép nhóm; dòng cont tích riêng để gán xe nhanh.'}
                />
              ) : (() => {
                /* CR-011.2 HOT-04 (QA 28/11) supersedes spec 23/10 §2's
                   LCL-only card law: an unassigned cont card ticks for per-row
                   quick assignment, same as the table row; issued/completed
                   cards say why instead of a flat refusal. */
                const assignable = row.taskStatus !== 'COMPLETED'
                  && (row.dispatch.tripId == null || row.dispatch.tripStatus === 'CANCELED');
                return (
                  <LclSelectCheckbox
                    isSelected={selectedLclRowKeys?.has(detailRowKey(row)) ?? false}
                    isDisabled={!assignable}
                    onToggle={(next: boolean) => { if (assignable) onToggleLclSelection(row, next); }}
                    ariaLabel={assignable
                      ? `Chọn lô ${billBookingReference(row.docs.billNumber)}${row.container.containerNumber ? ` · cont ${row.container.containerNumber}` : ''}`
                      : `Lô cont ${row.container.containerNumber ?? ''} không gán nhanh được`}
                    title={assignable
                      ? 'Chọn dòng cont để gán xe nhanh — mỗi dòng cont gán riêng cho một nhà xe.'
                      : 'Dòng đã phát lệnh hoặc đã hoàn thành — không gán nhanh được. Lô lẻ ghép nhóm, dòng cont gán riêng.'}
                  />
                );
              })())}
              <div className="dpcard__identity">
                <span className="dpcard__customer" title={row.customerRoute.customerName ?? undefined}>
                  {row.customerRoute.customerName || '—'}
                </span>
                <span className="dpcard__bill" title={billBookingReference(row.docs.billNumber)}>
                  {billBookingReference(row.docs.billNumber)}
                </span>
              </div>
              <span className="dpcard__issue"><DispatchIssueStatusChip status={issueStatus} /></span>
              {/* SIL-1260 + SIL-1357 (KB §9.4 "nút gửi phía trên, nút ⋯ phía
                  dưới") — every actionable card stacks the send button ABOVE
                  the ⋯ trigger (desktop rail parity): the paper-plane arms
                  when issuable, and a row that can't issue keeps the button
                  LOCKED with its state reason so the stack never collapses.
                  SIL-2142: completed cards drop only the send button — the ⋯
                  menu stays, carrying 'Sửa điều phối' as their correction
                  surface. */}
              <div className="dpcard__action">
                {!completed && (
                  <QuickIssueOrderButton
                    row={row}
                    onIssueOrder={onIssueOrder}
                    variant="icon"
                    onError={quickIssueOnError}
                    lockedReason={quickIssueLockedReason}
                    buttonRef={(element) => {
                      if (element) sendTriggers.current.set(rowKey, element);
                      else sendTriggers.current.delete(rowKey);
                    }}
                  />
                )}
                <DispatchRowActionsMenu
                  row={row}
                  onEditPlan={onEditPlan}
                  onChangeVehicle={onChangeVehicle}
                  onChangeGroupTruckInline={onChangeGroupTruckInline}
                  onAddLotsToGroup={onAddLotsToGroup}
                  onCancelDispatch={onCancelDispatch}
                  onUpdateExternalPlate={onUpdateExternalPlate}
                  onOpenPair={onOpenPair}
                  onUnmergeLclGroup={onUnmergeLclGroup}
                  onDeleteLot={onDeleteLot}
                  onStartLclMerge={onStartLclMerge}
                  cardVerbs={{
                    onQuickIssue: () => { sendTriggers.current.get(rowKey)?.click(); },
                    quickIssueLockedReason,
                    completeGranted: onCompleteExternalTrip != null,
                    onComplete: canCompleteExternal && onCompleteExternalTrip != null
                      ? () => onCompleteExternalTrip(row)
                      : null,
                    completeLockedReason,
                  }}
                  openRequest={menuRequest?.key === rowKey ? menuRequest : null}
                  onOpenRequestConsumed={() => setMenuRequest(null)}
                />
              </div>
            </div>
            {/* SIL-2142 — the info block opens the row menu on completed
                cards too: their menu carries 'Sửa điều phối'. */}
            <button
              type="button"
              className="dpcard__info"
              aria-label={`Mở thao tác dòng · ${identity}`}
              aria-haspopup="menu"
              title="Mở thao tác dòng (Sửa điều phối · Ghép · Xóa lô…)"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                openMenuFromCard({ top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom });
              }}
            >
              {infoBlock}
            </button>
            <div className="dpcard__body">
              <div className="dpcard__line dpcard__line--strong" title={cargoLine(row)}>{cargoLine(row)}</div>
              {/* SIL-1357 (KB §9.4) — Số tờ khai on its own wrapping line (a
                  long value wraps, never cuts @390 — outside the .dpcard__line
                  one-line ellipsis contract). */}
              <div className="dpcard__decl">{declarationLine(row)}</div>
              <div className="dpcard__line dpcard__line--muted" title={detailedScheduleLine(row)}>{detailedScheduleLine(row)}</div>
              {group && (group.dimension === 'REV' || !onOpenGroupMenu ? (
                <span className="detailed-plan-grid__lcl-group-tag dpcard__group" title={lclGroupTagTitle(group)}>
                  {`Ghép (${group.order ?? '?'}/${group.memberCount ?? '?'})`}
                </span>
              ) : (
                <button
                  type="button"
                  className="detailed-plan-grid__lcl-group-tag detailed-plan-grid__lcl-group-tag--action dpcard__group"
                  title={lclGroupTagTitle(group)}
                  onClick={() => onOpenGroupMenu(row)}
                >
                  {`Ghép (${group.order ?? '?'}/${group.memberCount ?? '?'})`}
                </button>
              ))}
              {note && (
                <button type="button" className="dpcard__note" title="Bấm để xem toàn bộ ghi chú" onClick={() => onExpandNote({ title: note.title, text: note.text, driver: note.driver })}>
                  {note.preview}
                </button>
              )}
            </div>
            {/* The plan editor: facts hidden (the card prints its own compact
                assignment line), dialog portalled to body by the shared Modal. */}
            <div className="dpcard__editor">
              <DispatchPlanEditorCell
                row={row}
                onAtomicSave={onAtomicSave}
                onCompleteExternalTrip={onCompleteExternalTrip}
                onIssueOrder={onIssueOrder}
                onEnsureFulfillment={onEnsureFulfillment}
                autoOpenFulfillmentId={autoOpenFulfillmentId}
                onAutoOpenConsumed={onAutoOpenConsumed}
                onChangeGroupTruck={onChangeGroupTruck}
                openRequest={editRequest?.key === rowKey ? editRequest : null}
                onOpenRequestConsumed={onOpenRequestConsumed}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
