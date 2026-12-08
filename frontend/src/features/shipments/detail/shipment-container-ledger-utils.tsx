import type { ShipmentCusContainerFlatRow } from '@tingting/shared';
import { DISPATCH_CLASSIFICATION_LABELS } from '@tingting/shared';
import { mergedGroupTag } from './merged-group-tag';
import { formatVietnamDateTimeInput } from '../../../lib/shipment-operations';

/**
 * CHK35 evidence 27/11 (KB Ch.3 §3.7.4 + §3.6.2) — a merged hàng-lẻ row's
 * PHÂN LOẠI tag carries the group: `Lẻ · Ghép (k/N)`. The suffix itself is
 * the shared SIL-1166 helper (merged-group-tag.ts — cost side leads, rev
 * side follows, counts degrade to a bare Ghép) so this cell and the
 * pair-facts block can never disagree; an ungrouped row keeps the bare
 * classification.
 */
export function lclClassificationLabel(
  row: Pick<ShipmentCusContainerFlatRow, 'classification' | 'costGroupId' | 'costGroupOrder' | 'costGroupMemberCount' | 'revGroupId' | 'revGroupOrder' | 'revGroupMemberCount'>,
): string {
  const suffix = mergedGroupTag(row);
  return suffix == null
    ? DISPATCH_CLASSIFICATION_LABELS[row.classification]
    : `${DISPATCH_CLASSIFICATION_LABELS[row.classification]} · ${suffix}`;
}

export function directionLabel(direction: ShipmentCusContainerFlatRow['direction'], isLcl = false): string {
  // SIL-1526 follow-through: "Nhập lẻ/Xuất lẻ" is the LCL reading, not a
  // lot-level reading — a container-less lot classified SINGLE/COMBINED (the
  // SIL-1526 fallback law) is Đơn/Kết hợp and reads plain "Nhập"/"Xuất",
  // matching the Tổng quan badge. Callers pass `classification === 'LCL'`.
  if (direction === 'IMPORT') return isLcl ? 'Nhập lẻ' : 'Nhập';
  if (direction === 'EXPORT') return isLcl ? 'Xuất lẻ' : 'Xuất';
  return isLcl ? 'Lẻ' : '—';
}

export function formatScheduleTime(row: ShipmentCusContainerFlatRow): string | null {
  const value = row.customerAppointmentAt;
  const input = formatVietnamDateTimeInput(value);
  return input ? input.slice(11, 16) : null;
}

/**
 * SIL-645 (id 750): the lot-level row's schedule instant, for the LỊCH TRÌNH
 * cell. The cell used to print the date-only expectedDeliveryDate and DROP
 * the lot's real giờ even though the data carried one — the exact sources
 * the Tổng quan renders (scheduleTimestamp's LCL law):
 *   1. stored closingAt / plannedReturnAt (the "Chỉnh sửa Lịch trình" dialog
 *      writes the SHIPMENT-level instants; direction-aware cross-fallback),
 *   2. derivedScheduleAt — the legacy (pre-SIL-587) lot's live-trip "Giờ
 *      chạy" instant the BE derives under the SIL-610 law.
 * Null = only the bare EDD day exists: the cell keeps the honest date-only
 * render (SIL-586 law — never fabricate a 00:00). Container rows never take
 * this path (their schedule is the per-container appointment).
 */
export function lotScheduleInstantFor(row: ShipmentCusContainerFlatRow): string | null {
  if (!row.isLotLevel) return null;
  const stored = row.direction === 'IMPORT'
    ? (row.plannedReturnAt ?? row.closingAt)
    : (row.closingAt ?? row.plannedReturnAt);
  return stored ?? row.derivedScheduleAt ?? null;
}

export function fallback(value: string | null, label: string) {
  return value || <span className="shipment-container-ledger__missing">{label}</span>;
}
