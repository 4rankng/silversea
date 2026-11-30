// Pure milestone/fuel-evidence helpers for the driver trip detail surface.
// Split from pages/DriverTripDetailPage.tsx in the 2026-09-01 structural wave (move-only).
import { DRIVER_FULFILLMENT_PROGRESS_SEQUENCE, DriverProgressEventType } from '@tingting/shared';
import { ApiError } from '../../lib/api';
import { isNetworkFailure, NETWORK_FAILURE_MESSAGE } from '../../lib/api/action-error';
import { formatDateTime24 } from '../../lib/format';
import { formatVietnamDateTimeInput } from '../../lib/shipment-operations';
import { getLocationPermissionIssue, isGeolocationError } from '../../lib/gps/geolocation';
import { useDriverTaskProgress } from '../../hooks/useDriverQueries';
import type { DriverTaskDetail, DriverJourneyCard } from '../../api/driverClient';

export type MilestoneType = (typeof DRIVER_FULFILLMENT_PROGRESS_SEQUENCE)[number];

export type MilestoneActionState = 'done' | 'available' | 'locked';

/**
 * SIL-1053 (K2.42) — the driver milestone strip is BACK: nhận lệnh → lấy
 * vỏ/hàng → đóng/trả hàng → hạ bãi/giao hàng, with per-stage evidence and a
 * timestamp per recorded stage. Supersedes the AC-DETAIL-003 "BỎ HOÀN TOÀN 4
 * mốc" reading (only the ORDER_RECEIVED action survived that wave): the KB
 * K2.42 law restores the milestones, and the SEQUENCE is the shared BE
 * constant (DRIVER_FULFILLMENT_PROGRESS_SEQUENCE) so the strip can never
 * drift from what the progress endpoint enforces (a 409 names the next
 * allowed stage; this page only ever enables that stage).
 */
export const MILESTONES: Array<{
  eventType: MilestoneType;
  title: string;
  help: string;
}> = [
  {
    eventType: DriverProgressEventType.ORDER_RECEIVED,
    title: 'Nhận lệnh',
    help: 'Xác nhận đã nhận lệnh vận chuyển. Thời điểm này được lưu để theo dõi SLA.',
  },
  {
    eventType: DriverProgressEventType.PICKED_UP,
    title: 'Lấy vỏ / Lấy hàng',
    help: 'Ghi nhận khi đã lấy vỏ tại cảng nâng hoặc đã nhận hàng tại kho.',
  },
  {
    eventType: DriverProgressEventType.LOADING_OR_RETURNING,
    title: 'Đóng / Trả hàng',
    help: 'Ghi nhận khi đã đóng hàng xong hoặc đã trả vỏ/hàng về điểm yêu cầu.',
  },
  {
    eventType: DriverProgressEventType.DELIVERED,
    title: 'Hạ bãi / Giao hàng',
    help: 'Ghi nhận khi đã hạ vỏ tại bãi hoặc đã giao hàng xong cho khách.',
  },
];

export const FUEL_EVIDENCE_OUTCOME_LABELS = {
  ACCEPTED: 'Ảnh bơm hợp lệ',
  UNREADABLE: 'Ảnh mờ hoặc không đọc được',
  MULTI_SCREEN: 'Ảnh có nhiều màn hình',
  NON_PUMP: 'Ảnh không phải màn hình bơm',
  ANOMALY: 'Số liệu OCR cần đối chiếu',
} as const;

export const FUEL_EVIDENCE_REVIEW_LABELS = {
  PENDING: 'OCR chưa xác minh',
  CONFIRMED: 'Đã đối chiếu trước đây',
  REJECTED: 'Không sử dụng (lịch sử)',
} as const;

export const formatDateTime = (value: string | null | undefined): string => {
  if (!value) return '—';
  // Editor drafts already use Vietnam wall-clock time; only instants need conversion.
  const localValue = /[Zz]$|[+-]\d{2}:?\d{2}$/.test(value)
    ? formatVietnamDateTimeInput(value)
    : value;
  return formatDateTime24(localValue) || '—';
};

export function valueOrDash(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : '—';
}

export const PAIR_LOCKED_MESSAGE = 'Cần hoàn thành trả hàng lệnh trước để mở khóa';

export function isTripPairLocked(card?: { pairLocked?: boolean } | null): boolean {
  return Boolean(card?.pairLocked);
}

/**
 * Spec tag taxonomy: ĐƠN/KẸP/KẾT HỢP (+ LCL's LẺ/LẤY LẺ). Resolution order:
 * an ACTIVE pair (pairKind) first, then the explicit classification labels
 * (COMBINED/LCL keep the SIL-815 label contract), then the trip's own
 * 2-container clamp (SIL-847 — the one shape that reads KẸP with no pair
 * row), then the awaiting state: a Kẹp-classified leg WITHOUT an ACTIVE
 * pair reads 'KẸP chờ ghép' — never a plain KẸP. SIL-1382 (QA 29/11, trips
 * 812/813) showed classification-only KẸP badges promising a pair the
 * trip_pairs table did not have, and pairing is dispatcher-manual since
 * SIL-668 (no auto-pair at issue).
 *
 * Shared by the journey LIST (DriverTripsPage) and the trip DETAIL screen
 * (DriverTripDetailPage, SIL-636 QA round-3b): both surfaces must resolve the
 * ghép-chuyến tag from the same source — so a card tagged KẸP/KẾT HỢP on the
 * list never loses its tag when the driver opens the detail.
 */
export function tagLabelFor(card?: Pick<DriverJourneyCard, 'pairKind' | 'classification' | 'linked' | 'containers'> | null): string {
  // An ACTIVE trip pair is the authoritative source for the tag (PRD §3.2:
  // tags are derived from the pair, not entered by hand).
  if (card?.pairKind === 'KEP') return 'KẸP';
  if (card?.pairKind === 'KET_HOP') return 'KẾT HỢP';
  // KẾT HỢP keeps the classification-label contract (SIL-815): KET_HOP
  // pairing is not issue-gated, so a COMBINED leg without a pair row is a
  // legitimate persistent arrangement and its label stays the declaration.
  if (card?.classification === 'COMBINED') return 'KẾT HỢP';
  if (card?.classification === 'LCL') return 'LẺ';
  // Lấy Lẻ must beat the kẹp-shape and `linked` branches below: an LCL row
  // is never a kẹp member, so without its own branch it would read as KẸP
  // on the driver app.
  if (card?.classification === 'LCL_PICKUP') return 'LẤY LẺ';
  // SIL-847 (QA 15/11, R3P-677-R): a trip carrying 2 own containers is the
  // 2×20' ghép-kẹp clamp — one truck, two boxes, the only 2-cont rig in the
  // domain — and its badge reads KẸP even when the fulfillment label is
  // still 'SINGLE' and no ACTIVE pair row exists (the physical truth beats
  // the classification, but never the explicit LCL labels above). Resolved
  // HERE, in the one shared classification-label resolution the card badge
  // and the trip-detail header both read (SIL-815 100%-match law), so the
  // two can never diverge.
  if ((card?.containers?.length ?? 0) >= 2) return 'KẸP';
  // SIL-1382 (DRI-03): the classification declares Kẹp but no ACTIVE pair
  // row stands (QA's unlinked legs 812/813; post-SIL-668 pairing is the
  // dispatcher's manual POST /trips/pairs, and the SIL-1382 issue gate
  // refuses unlinked DOUBLE legs going out). The awaiting label keeps the
  // declared kẹp visible WITHOUT claiming a live pair: it never matches the
  // exact 'KẸP' the partner-action laws key on, so an unlinked half can no
  // longer render pair affordances it does not have. Below the clamp branch:
  // a DOUBLE trip that physically carries both boxes is a clamp, not a
  // waiting half.
  if (card?.classification === 'DOUBLE') return 'KẸP chờ ghép';
  return card?.linked ? 'KẸP' : 'ĐƠN';
}

/**
 * Trip-DETAIL completion CTA (DRV-DET-06, PRD §4.3, SIL-638 TC9).
 * Completes the transport order. e-POD requiredness is runtime-switchable
 * since CR12-05 (require_epod_on_complete): the shipped law is BẮT BUỘC
 * (SIL-697 RE-OPEN 27/11) and the UAT switch may loosen it — the screens,
 * not this label helper, read the switch.
 * It must not read as an actionable "HOÀN THÀNH CHUYẾN" while disabled: only
 * IN_TRANSIT trips can proceed, COMPLETED is already done, and every other
 * status gets a neutral not-yet label.
 */
export function completeCtaLabel(status: DriverTaskDetail['status']): string {
  if (status === 'IN_TRANSIT') return 'Hoàn tất';
  if (status === 'COMPLETED') return 'Đã hoàn thành chuyến';
  return 'Chưa thể hoàn thành chuyến';
}

/**
 * e-POD footer completion CTA (DRV-DET-06, PRD §4.3): the ONE surface allowed
 * to render the uppercase `HOÀN THÀNH CHUYẾN` literal. It submits the e-POD
 * and closes the trip in a single action, so every other state keeps the
 * neutral/affirmative labels — the uppercase command is never shown while the
 * action cannot run.
 */
export function podCompleteCtaLabel(status: DriverTaskDetail['status']): string {
  if (status === 'IN_TRANSIT') return 'HOÀN THÀNH CHUYẾN';
  if (status === 'COMPLETED') return 'Đã hoàn thành chuyến';
  return 'Chưa thể hoàn thành chuyến';
}

/**
 * Classify a fuel-evidence upload error for the driver.
 *
 * A 409 (version mismatch, sequencing violation, or a domain conflict such as
 * "vehicle already on another trip") or 428 (precondition required) is a
 * terminal *conflict* — surface the server's Vietnamese message so the driver
 * understands the blocker. Geolocation failures map to actionable permission
 * hints. Any other failure (network blip, 5xx, auth) falls back to a generic
 * retry message.
 *
 * NOTE: we inspect `ApiError.status`, never the message. The message is a
 * Vietnamese human-readable string and never contains the HTTP status code, so
 * a regex on `error.message` would silently misclassify every API error.
 */
export function fuelEvidenceUploadErrorMessage(error: unknown): string {
  if (isGeolocationError(error)) {
    const issue = getLocationPermissionIssue(error);
    switch (issue.type) {
      case 'denied':
        return 'Chưa được cấp quyền vị trí. Hãy cho phép GPS rồi chụp lại ảnh nhiên liệu.';
      case 'timeout':
        return 'GPS phản hồi chậm. Vui lòng thử lại khi thiết bị bắt vị trí tốt hơn.';
      case 'unavailable':
        return 'Thiết bị chưa bắt được GPS. Vui lòng thử lại ở nơi có tín hiệu tốt hơn.';
      case 'inaccurate':
        return 'GPS chưa đủ chính xác để lưu ảnh nhiên liệu. Vui lòng thử lại.';
      default:
        return 'Thiết bị không hỗ trợ GPS để lưu ảnh nhiên liệu.';
    }
  }
  if (error instanceof ApiError) return error.message;
  // SIL-1035 — a raw fetch TypeError is engine English, never a server reason
  // (the request never reached the server): the one offline sentence instead.
  if (isNetworkFailure(error)) return NETWORK_FAILURE_MESSAGE;
  return error instanceof Error && error.message
    ? error.message
    : 'Không thể tải ảnh nhiên liệu. Vui lòng thử lại.';
}

export function getLatestMilestoneEvent(
  trip: ReturnType<typeof useDriverTaskProgress>['data'],
  eventType: MilestoneType,
) {
  return [...(trip?.items ?? [])]
    .reverse()
    .find((item) => item.eventType === eventType);
}

export function milestoneActionState(eventFound: boolean, nextMilestoneIndex: number, index: number): MilestoneActionState {
  if (eventFound) return 'done';
  if (nextMilestoneIndex === index) return 'available';
  return 'locked';
}

/**
 * SIL-1053 (r28d) — the Hoàn tất gate law (K2.42): on the driver's
 * self-recorded flow ("nhận lệnh đã ghi") completion opens only when all four
 * stages of DRIVER_FULFILLMENT_PROGRESS_SEQUENCE are recorded, and the
 * tooltip names what is missing. A dispatch-started trip (ORDER_RECEIVED
 * never recorded) keeps the SIL-817 completion-inference lane and is never
 * gated — the BE infers the missing stages on completion for that lane only.
 */
export function completionMilestoneGate(
  recorded: ReadonlyArray<DriverProgressEventType>,
): { gated: boolean; reason: string | null; missing: string[] } {
  const missing = MILESTONES.filter((milestone) => !recorded.includes(milestone.eventType));
  const missingTitles = missing.map((milestone) => milestone.title);
  if (!recorded.includes(DriverProgressEventType.ORDER_RECEIVED) || missing.length === 0) {
    return { gated: false, reason: null, missing: missingTitles };
  }
  return {
    gated: true,
    reason: `Ghi đủ các mốc tiến độ trước khi hoàn tất chuyến. Còn thiếu: ${missingTitles.join(', ')}.`,
    // SIL-1248 (K2.174) — the bare missing-milestone titles so the trip
    // detail screen can list them NEXT TO the Hoàn tất button (the tooltip
    // sentence alone hides the next step from touch users).
    missing: missingTitles,
  };
}

