import { useEffect, useMemo, useRef, useState } from 'react';import { createPortal } from 'react-dom';
import { animate, spring, utils } from 'animejs';
import { useAnimatedOverlay, type EntranceFn, type ExitFn } from '../../hooks/useAnimatedOverlay';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { formatCurrency, formatDate } from '../../lib/format';
import { BufferedUuiDateInput } from '../../design-system/forms/BufferedUuiDateInput';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import {
  type AccountingDebitBoardRow,
  type CreateSettlementRoundBody,
} from '../../api/accountingDebitClient';
import { CARRIER_PAYABLE_DEFERRAL_NOTE } from './AccountingDebitClosePage.columns';

// Card 20260923_12 — the Chọn Debit settlement popup (đợt chốt debit).
// One act = one đợt per (customer, lần, tháng, chiều thu/trả): the popup shows
// the applied date range, the user-chosen lần + tháng, ONE direction tick
// (phải thu from the customer / phải trả to the nhà xe) that reveals the
// counterparty + amount, VAT 0/5/8/10 with the auto-multiplied VAT amount and
// Tổng tiền = amount + VAT, and a ghi chú. Confirm issues the round (issue act,
// not a filter). White surface + body portal + focus trap per design law §3.
const entrance: EntranceFn = (overlay, content, prefersReduced) => {
  if (prefersReduced) {
    utils.set(overlay, { opacity: 1 });
    utils.set(content, { opacity: 1, scale: 1 });
    return;
  }
  utils.set(overlay, { opacity: 0 });
  animate(overlay, { opacity: [0, 1], duration: 180, ease: 'out(2)' });
  utils.set(content, { opacity: 0, scale: 0.92, willChange: 'opacity, transform' });
  animate(content, { opacity: [0, 1], scale: [0.92, 1], duration: 350, ease: spring({ stiffness: 320, damping: 22 }) });
};

const exit: ExitFn = (overlay, content, onDone) => {
  animate(overlay, { opacity: [1, 0], duration: 160, ease: 'in(2)' });
  animate(content, { opacity: [1, 0], scale: [1, 0.92], duration: 200, ease: 'in(3)', onComplete: onDone });
};

const VAT_RATES: Array<0 | 5 | 8 | 10> = [0, 5, 8, 10];

const fieldStyle: React.CSSProperties = { display: 'grid', gap: 4 };
// House token pass (card 191026100030, same rule cddf3315 applied to the page):
// `--text-muted` is not a defined variable anywhere in the app — its #64748b
// fallback WAS the rendered color, a stray hex off the ink scale. The house
// muted ink is `--ink-3`; `--err` is real (tokens.css) so its fallback dies too.
const labelStyle: React.CSSProperties = { fontSize: 'var(--text-caption-size)', color: 'var(--ink-3)' };

function monthOptions() {
  return Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `Tháng ${i + 1}` }));
}

function yearOptions() {
  const now = new Date().getFullYear();
  const years: number[] = [];
  for (let y = now - 3; y <= now + 1; y++) years.push(y);
  return years.map((y) => ({ value: y, label: String(y) }));
}

interface DebitSettlementRoundDialogProps {
  isOpen: boolean;
  rows: AccountingDebitBoardRow[];
  defaultDateFrom: string;
  defaultDateTo: string;
  serverError: string | null;
  /** May return the mutation promise — the dialog CATCHES its rejection and
   *  surfaces error.message inside the popup (pattern catch surface
   *  error.message, mẫu màn close). */
  onSubmit: (body: CreateSettlementRoundBody) => void | Promise<unknown>;
  onClose: () => void;
  isPending: boolean;
  /** SIL-1395 (DEB-01) — the [Làm mới] remedy behind every blocked/refused
   *  submit: refetch the boards so the form re-derives availability from the
   *  real lot state. Absent → the notes name the close-and-reload path. */
  onRefresh?: () => void;
  /** SIL-1325 (K6.64) — the (customer-scoped) đợt the pages already know:
   *  the Lần default becomes the SMALLEST UNUSED lần of the (month, chiều)
   *  instead of a blind Lần 1 (QA: Lần 1 đã dùng cho tháng/chiều đó mà hộp
   *  vẫn mặc định Lần 1 → server 400 duplicate-lần). The server guard stays
   *  the backstop. SIL-1423 (id 1871) — undefined = CHƯA biết (the đợt feed
   *  has not landed): nothing is preselected — «— chọn Lần —» + explicit
   *  pick — because a blind default on an unknown feed can name a closed
   *  lần (the QA 400 class). «[]»/list = known. */
  usedRounds?: Array<{ roundNo: number; periodKey: string; direction: 'THU' | 'TRA' }>;
}

export function DebitSettlementRoundDialog({ isOpen, rows, defaultDateFrom, defaultDateTo, serverError, onSubmit, onClose, isPending, onRefresh, usedRounds }: DebitSettlementRoundDialogProps) {
  // A server 400/403/409 must be readable INSIDE the popup — the page-level
  // status line sits behind the overlay while the dialog stays open, and a
  // toast alone failed the SIL-970 repro (403 im lặng). The submit promise's
  // rejection lands in submitError verbatim.
  const [submitError, setSubmitError] = useState<string | null>(null);
  const errorLine = submitError ?? serverError;
  const portalTarget = typeof document === 'undefined' ? null : document.body;
  const overlayRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  // SIL-1423 (id 1871) — NO blind initial Lần: the default is derived only
  // from a known đợt feed (the effect below), else explicit «— chọn Lần —».
  const [roundNo, setRoundNo] = useState<number | null>(null);
  // SIL-1325 — a manual Lần pick must stand (never re-defaulted under the
  // operator); reset per open with the rest of the seed.
  const roundNoTouched = useRef(false);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [direction, setDirection] = useState<'THU' | 'TRA' | null>(null);
  const [vatRate, setVatRate] = useState<0 | 5 | 8 | 10 | null>(null);
  const [ghiChu, setGhiChu] = useState('');

  // SIL-1325 (K6.64) + SIL-1401 (DEB-02) — smallest Lần NOT yet used for
  // (tháng, năm, chiều): the duplicate-lần server guard (400) names exactly
  // this pair, so the default reads the same key. No chiều yet → the lần
  // must be unused in EITHER direction (both are still open). SIL-1451
  // (id 1924) — the band is NOT capped at 12: when Lần 1–12 of the key are
  // all chốt the scan grows to the NEXT Lần (13) — the slot that creates
  // the new đợt — instead of dead-ending on closed slots (the QA repro:
  // every Lần «đã đóng», no Lần 13 trong danh sách, [Chốt đợt] disabled).
  // Only a scan that finds no open Lần at all returns null: the
  // «— chọn Lần —» explicit-choice backstop (SIL-1401) — a closed Lần is
  // never the default.
  const closedRoundNos = useMemo(() => {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const closed = new Set<number>();
    for (const round of usedRounds ?? []) {
      if (round.periodKey !== key) continue;
      if (direction != null && round.direction !== direction) continue;
      closed.add(round.roundNo);
    }
    return closed;
  }, [usedRounds, month, year, direction]);
  // SIL-1451 (id 1924) — the Lần band grows past 12 so an open Lần (the
  // next one to create) always exists in the selector.
  const maxUsedRoundNo = closedRoundNos.size > 0 ? Math.max(...closedRoundNos) : 0;
  const roundBandMax = Math.max(12, maxUsedRoundNo + 1);
  const nextOpenRoundNo = (forMonth: number, forYear: number, forDirection: 'THU' | 'TRA' | null): number | null => {
    const key = `${forYear}-${String(forMonth).padStart(2, '0')}`;
    const used = new Set(
      (usedRounds ?? [])
        .filter((round) => round.periodKey === key && (forDirection == null || round.direction === forDirection))
        .map((round) => round.roundNo),
    );
    const maxUsed = used.size > 0 ? Math.max(...used) : 0;
    const bandMax = Math.max(12, maxUsed + 1);
    for (let candidate = 1; candidate <= bandMax; candidate++) {
      if (!used.has(candidate)) return candidate;
    }
    return null;
  };

  // A freshly opened popup re-derives every field from the current selection —
  // never keeps the previous act's values.
  //
  // Card 191026160000 (§2d): the selection is grouped BY NGÀY and every date
  // carries its own tick (plus chọn/bỏ tất cả ngày). Only the ticked dates'
  // lots reach the round — kế toán closes theo ngày, not per whatever the
  // board selection happened to hold. All dates start ticked, so the previous
  // behavior (whole selection) remains the default. Seeded ONCE per open (the
  // ref guard): a board refetch while the dialog is open must not re-tick
  // dates the operator just excluded.
  const [tickedDates, setTickedDates] = useState<Set<string>>(new Set());
  const openedFor = useRef(false);
  const dateKeys = useMemo(
    () => [...new Set(rows.map((r) => r.ngay).filter((v): v is string => v != null))].sort(),
    [rows],
  );
  // SIL-1401 — a failed Chốt đợt (the 400-family refusal reads INSIDE the
  // popup) carries the operator's chiều + VAT into the NEXT open, so
  // reopening after an error never makes them re-pick the whole act; the
  // grid's lot selection survives on the pages (cleared on success only).
  // A clean open (no failed attempt in between) resets, per the standing
  // re-derive law.
  const carriedAfterErrorRef = useRef<{ direction: 'THU' | 'TRA'; vatRate: 0 | 5 | 8 | 10 } | null>(null);
  useEffect(() => {
    if (!isOpen) { openedFor.current = false; return; }
    if (openedFor.current) return;
    openedFor.current = true;
    setTickedDates(new Set(dateKeys));
    // The đợt's window seeds from the SELECTION's own span (min/max ticked
    // date at open); the page's month window is only the fallback. Card
    // 191026160000: the board now opens month-scoped, so letting the page
    // window win would date a cross-month selection wrongly.
    const dates = dateKeys;
    const fallbackFrom = dates[0] || defaultDateFrom || '';
    const fallbackTo = dates[dates.length - 1] || defaultDateTo || '';
    setDateFrom(fallbackFrom);
    setDateTo(fallbackTo);
    const parsedFrom = fallbackFrom ? Number(fallbackFrom.slice(0, 4)) : NaN;
    if (Number.isFinite(parsedFrom)) {
      setYear(parsedFrom);
      setMonth(Number(fallbackFrom.slice(5, 7)) || new Date().getMonth() + 1);
    }
    const carried = carriedAfterErrorRef.current;
    carriedAfterErrorRef.current = null;
    setDirection(carried?.direction ?? null);
    setVatRate(carried?.vatRate ?? null);
    setGhiChu('');
    roundNoTouched.current = false;
    setSubmitError(null);
    // dateKeys is derived from rows; see the ref guard above for why a change
    // while open does not re-seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-seed once per open; dateKeys/default* intentionally excluded so in-open changes cannot re-seed (ref guard above)
  }, [isOpen]);

  // SIL-1325 (K6.64) + SIL-1401 — the Lần default follows (tháng, chiều):
  // reopening on a month whose Lần 1 is taken lands on the next OPEN slot,
  // and picking the chiều re-keys the default to that direction — UNTIL the
  // operator picks a Lần by hand (touched law above). SIL-1451 — when Lần
  // 1–12 of the key are all chốt the default moves to the NEXT Lần (13, the
  // open slot that creates the đợt); only a scan with no open Lần at all
  // clears the default («— chọn Lần —», explicit choice) and the pre-submit
  // block explains — a closed lần is never preselected.
  useEffect(() => {
    if (!isOpen || roundNoTouched.current) return;
    // SIL-1423 (id 1871) — derive ONLY from a KNOWN feed: while the đợt list
    // has not landed nothing can be called còn trống, so nothing is
    // preselected («— chọn Lần —» + explicit pick). A blind default here can
    // name a closed lần — the exact QA 400 class this ticket kills.
    const candidate = usedRounds == null ? null : nextOpenRoundNo(month, year, direction);
    setRoundNo(candidate);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nextOpenRoundNo closes over usedRounds only; month/year/direction are the re-keys
  }, [isOpen, direction, month, year, usedRounds]);

  const scopedRows = useMemo(
    () => rows.filter((row) => row.ngay != null && tickedDates.has(row.ngay)),
    [rows, tickedDates],
  );
  const allDatesTicked = dateKeys.length > 0 && tickedDates.size === dateKeys.length;
  // The đợt's window follows the ticked span: a cross-month selection narrowed
  // by ticks must not file the lots under the stale month (review F4 —
  // periodKey drives the backend's duplicate-lần check). Runs in the HANDLER,
  // never inside a setState updater — an updater must stay pure; calling the
  // period setters from inside one re-rendered the dialog in a loop (the
  // CP2-D3/D4 timeouts).
  const syncPeriodToTicks = (span: ReadonlySet<string>) => {
    const sorted = [...span].sort();
    if (sorted.length === 0) return;
    setDateFrom(sorted[0]!);
    setDateTo(sorted[sorted.length - 1]!);
    setYear(Number(sorted[0]!.slice(0, 4)));
    setMonth(Number(sorted[0]!.slice(5, 7)) || new Date().getMonth() + 1);
  };
  const toggleDate = (date: string) => {
    const next = new Set(tickedDates);
    if (next.has(date)) next.delete(date);
    else next.add(date);
    setTickedDates(next);
    syncPeriodToTicks(next);
  };
  const toggleAllDates = () => {
    const next = allDatesTicked ? new Set<string>() : new Set(dateKeys);
    setTickedDates(next);
    if (next.size > 0) syncPeriodToTicks(next);
  };

  const customerNames = useMemo(
    () => [...new Set(scopedRows.map((r) => r.customerName).filter((v): v is string => v != null))],
    [scopedRows],
  );
  const carrierLabels = useMemo(
    () => [...new Set(scopedRows.flatMap((r) => r.phanXe))].sort(),
    [scopedRows],
  );
  const carrierKeyCount = useMemo(
    () => new Set(scopedRows.flatMap((r) => r.carrierKeys)).size,
    [scopedRows],
  );
  // FIN-04 — a TRA close needs EVERY lot to name its nhà xe and all lots to
  // share ONE. A lot the derivation could not resolve is named verbatim
  // ("Lô … chưa có phân xe" — the settlement guard's own refusal wording),
  // never a silent generic block.
  const missingCarrierLabels = useMemo(
    () => scopedRows
      .filter((r) => r.carrierKeys.length === 0)
      .map((r) => r.billOrBooking ?? r.code ?? `#${r.shipmentId}`),
    [scopedRows],
  );
  const sameCarrier = carrierKeyCount === 1 && missingCarrierLabels.length === 0;
  const { baseAmount, amountKnown } = useMemo(() => {
    let sum = 0;
    let known = scopedRows.length > 0;
    for (const row of scopedRows) {
      const cell = direction === 'TRA' ? row.tra.tong1 : row.thu.tongThu;
      if (cell == null) { known = false; continue; }
      sum += Number(cell);
    }
    return { baseAmount: sum, amountKnown: known };
  }, [scopedRows, direction]);

  const pairValid = scopedRows.length > 0 && customerNames.length === 1 && (direction !== 'TRA' || sameCarrier);
  // SIL-1395 (DEB-01) — availability follows the REAL lot state, live: a picked
  // lot that lost its cost lock (state changed after the form opened) blocks
  // the submit outright — 'Chọn Debit cần lô đã khóa' is the same law the
  // toolbar arms on. The blocked note names the lots; [Làm mới] re-derives.
  const staleLockedLabels = scopedRows
    .filter((row) => row.costLockedAt == null)
    .map((row) => row.billOrBooking ?? row.code ?? `#${row.shipmentId}`);
  // SIL-1401 (DEB-02) — a lần already closed for this (khách, tháng, chiều)
  // blocks BEFORE submit: the Chốt đợt button disables and the note names
  // the exact closed slot (the server's duplicate-lần 400 stays the
  // backstop, but the dialog never sends a doomed request).
  const roundClosed = roundNo != null && closedRoundNos.has(roundNo);
  const canSubmit = pairValid && direction != null && vatRate != null && roundNo != null
    && dateFrom !== '' && dateTo !== '' && dateFrom <= dateTo
    && staleLockedLabels.length === 0
    && !roundClosed;
  const vatAmount = vatRate == null ? 0 : Math.round(baseAmount * vatRate) / 100;
  const totalAmount = baseAmount + vatAmount;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);
  const { visible, handleClose } = useAnimatedOverlay({ overlayRef, contentRef: boxRef, isOpen, onClose, entrance, exit });
  useFocusTrap(boxRef, visible && isOpen);
  if (!portalTarget) return null;

  const handleRefresh = () => {
    setSubmitError(null);
    onRefresh?.();
  };

  const submit = async () => {
    if (!canSubmit || direction == null || vatRate == null || roundNo == null) return;
    setSubmitError(null);
    try {
      await onSubmit({
        // §2d: only the ticked dates' lots form the đợt.
        shipmentIds: scopedRows.map((r) => r.shipmentId),
        dateFrom, dateTo,
        roundNo,
        month, year,
        direction,
        vatRate,
        ghiChu: ghiChu.trim() || undefined,
      });
    } catch (error) {
      // Pattern catch surface error.message: the refusal (403/409/400) reads
      // INSIDE the still-open popup, never a silent failure. SIL-1401 — the
      // failed act's chiều + VAT carry into the next open (the operator
      // fixes only the Lần, never re-picks the whole form).
      carriedAfterErrorRef.current = { direction, vatRate };
      setSubmitError(
        error instanceof Error && error.message
          ? error.message
          : 'Không chốt được đợt. Vui lòng thử lại.',
      );
    }
  };

  return createPortal(visible ? (
    <div ref={overlayRef} className="confirm-overlay" onClick={handleClose}>
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-label="Chọn Debit — chốt đợt đối soát"
        className="confirm-box"
        style={{ width: 520, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100dvh - 48px)', overflowY: 'auto' }}
        onClick={(event) => event.stopPropagation()}
      >
        <p style={{ fontWeight: 600, margin: '0 0 10px' }}>Chọn Debit — chốt đợt đối soát ({scopedRows.length}/{rows.length} lô)</p>
        <div style={{ display: 'grid', gap: 12 }}>
          {/* §2d: mỗi ngày một ô tick — chọn/bỏ từng ngày vận chuyển hoặc cả
              nhóm, trước khi Chốt đợt. Chỉ các ngày được tick mới vào đợt. */}
          {dateKeys.length > 0 && (
            <fieldset style={{ border: '1px solid var(--border-1)', borderRadius: 8, margin: 0, padding: '8px 10px', display: 'grid', gap: 4 }}>
              <legend style={labelStyle}>Chọn ngày ({tickedDates.size}/{dateKeys.length} ngày · {scopedRows.length} lô)</legend>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={allDatesTicked}
                  onChange={toggleAllDates}
                  aria-label={allDatesTicked ? 'Bỏ chọn tất cả ngày' : 'Chọn tất cả ngày'}
                />
                <span>{allDatesTicked ? 'Bỏ chọn tất cả ngày' : 'Chọn tất cả ngày'}</span>
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px' }}>
                {dateKeys.map((date) => {
                  const lotsOfDay = rows.filter((row) => row.ngay === date).length;
                  return (
                    <label key={date} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={tickedDates.has(date)}
                        onChange={() => toggleDate(date)}
                        aria-label={`Chọn ngày ${date} (${lotsOfDay} lô)`}
                      />
                      <span>{formatDate(date)} <small style={{ color: 'var(--ink-3)' }}>({lotsOfDay} lô)</small></span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}
          <div style={{ display: 'grid', gap: 2 }}>
            <span style={labelStyle}>Khách hàng</span>
            <span>{customerNames.length === 1 ? customerNames[0] : '— nhiều khách hàng trong lựa chọn —'}</span>
          </div>
          <div style={{ display: 'grid', gap: 2 }}>
            <span style={labelStyle}>Nhà xe (từ phân xe của các lô)</span>
            <span>{carrierLabels.length > 0 ? carrierLabels.join(', ') : '—'}</span>
          </div>
          {customerNames.length !== 1 && (
            <p role="note" style={{ color: 'var(--err)', margin: 0 }}>Các lô đã chọn phải thuộc cùng một khách hàng.</p>
          )}
          {direction === 'TRA' && !sameCarrier && (
            <p role="note" style={{ color: 'var(--err)', margin: 0 }}>Chốt phải trả yêu cầu các lô cùng một nhà xe.</p>
          )}
          {direction === 'TRA' && missingCarrierLabels.length > 0 && (
            <p role="note" style={{ color: 'var(--err)', margin: 0 }}>Lô {missingCarrierLabels.join(', ')} chưa có phân xe.</p>
          )}
          {/* SIL-1395 (DEB-01) — a state change while the form is open reads as
              a BLOCKED action: named lots, no submit possible, and the [Làm mới]
              remedy re-derives availability from the real state. */}
          {staleLockedLabels.length > 0 && (
            <div role="alert" style={{ display: 'grid', gap: 6 }}>
              <p style={{ color: 'var(--err)', margin: 0 }}>
                {`Chọn Debit cần lô đã hoàn tất chi phí (đã khóa): ${staleLockedLabels.join(', ')} — trạng thái lô đã thay đổi, không thể chốt đợt.${onRefresh ? '' : ' Đóng hộp thoại rồi tải lại bảng.'}`}
              </p>
              {onRefresh && (
                <div><button type="button" className="btn btn--secondary btn--sm" onClick={handleRefresh}>Làm mới</button></div>
              )}
            </div>
          )}
          {/* SIL-1401 (DEB-02) — the pre-submit block: a closed (or exhausted)
              lần explains itself BEFORE [Chốt đợt], never as a server 400
              after the act. Gated on the chosen chiều: before it is picked
              the closed-slot labels in the Lần selector carry the state. */}
          {direction != null && roundClosed && (
            <p role="note" data-testid="dsr-round-closed-note" style={{ color: 'var(--err)', margin: 0 }}>
              Lần {roundNo} đã chốt cho khách hàng này trong tháng {month}/{year}
              {' '}(chiều {direction === 'TRA' ? 'phải trả' : 'phải thu'}) — chọn Lần chưa đóng.
            </p>
          )}
          {/* SIL-1451 (id 1924) — the đợt explains the NEXT Lần it creates
              (Lần 13 when 1–12 are all chốt) BEFORE [Chốt đợt], so the
              extended slot never reads as a mystery number. */}
          {direction != null && roundNo != null && roundNo > 12 && (
            <p role="note" data-testid="dsr-round-next-note" style={{ margin: 0 }}>
              Các Lần 1–{roundNo - 1} của khách hàng này trong tháng {month}/{year}
              {' '}(chiều {direction === 'TRA' ? 'phải trả' : 'phải thu'}) đã chốt — đợt này tạo Lần {roundNo} mới.
            </p>
          )}
          {/* SIL-1401 (DEB-02) — the no-open-Lần backstop (unreachable while
              the band grows past 12): nothing is preselected (the trigger
              reads «— chọn Lần —»), a closed Lần is never the default, and
              the explanation reads BEFORE [Chốt đợt] instead of a server
              400 after the act. */}
          {usedRounds != null && direction != null && roundNo == null && (
            <p role="note" data-testid="dsr-round-exhausted-note" style={{ color: 'var(--err)', margin: 0 }}>
              Các Lần của khách hàng này trong tháng {month}/{year}
              {' '}(chiều {direction === 'TRA' ? 'phải trả' : 'phải thu'}) đều đã chốt — không còn Lần mở để tạo đợt mới. Hãy chọn tháng khác hoặc liên hệ Kế toán.
            </p>
          )}
          {/* SIL-1423 (id 1871) — the đợt feed has not landed: nothing can be
              called còn trống yet, so the selector holds NOTHING preselected
              and says why instead of blind-defaulting a Lần that may already
              be chốt. */}
          {usedRounds == null && roundNo == null && (
            <p role="note" data-testid="dsr-round-unknown-note" style={{ color: 'var(--err)', margin: 0 }}>
              Chưa tải được danh sách đợt đã chốt — chưa xác định được Lần còn trống. Hãy chọn Lần rõ ràng trước khi Chốt đợt.
            </p>
          )}
          {errorLine && (
            <div style={{ display: 'grid', gap: 6 }}>
              <p role="note" style={{ color: 'var(--err)', margin: 0 }}>{errorLine}</p>
              {onRefresh && (
                <div><button type="button" className="btn btn--secondary btn--sm" onClick={handleRefresh}>Làm mới</button></div>
              )}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
            <BufferedUuiDateInput label="Từ ngày" value={dateFrom} onChange={setDateFrom} />
            <BufferedUuiDateInput label="Đến ngày" value={dateTo} onChange={setDateTo} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
            <UuiSelectField
              label="Lần"
              size="md"
              placeholder="— chọn Lần —"
              value={roundNo == null ? '' : String(roundNo)}
              onChange={(event) => { roundNoTouched.current = true; setRoundNo(Number(event.target.value)); }}
              // SIL-1401 — a lần already closed for the current
              // (khách, tháng, chiều) renders disabled + labelled «đã đóng»:
              // the selector shows WHY a slot cannot be picked, and the
              // default never lands on a closed lần (nextOpenRoundNo).
              // SIL-1451 — the band grows past 12 so the next open Lần (13)
              // is offered to create the new đợt.
              options={Array.from({ length: roundBandMax }, (_, i) => {
                const round = i + 1;
                const closed = closedRoundNos.has(round);
                return { value: String(round), label: closed ? `Lần ${round} — đã đóng` : `Lần ${round}`, disabled: closed };
              })}
            />
            <UuiSelectField
              label="Tháng"
              size="md"
              value={String(month)}
              onChange={(event) => setMonth(Number(event.target.value))}
              options={monthOptions().map((o) => ({ value: String(o.value), label: o.label }))}
            />
            <UuiSelectField
              label="Năm"
              size="md"
              value={String(year)}
              onChange={(event) => setYear(Number(event.target.value))}
              options={yearOptions().map((o) => ({ value: String(o.value), label: o.label }))}
            />
          </div>
          <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
            <legend style={labelStyle}>Chiều đối soát</legend>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="radio" name="dsr-direction" checked={direction === 'THU'} onChange={() => setDirection('THU')} />
              <span>Phải thu (từ khách hàng)</span>
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="radio" name="dsr-direction" checked={direction === 'TRA'} onChange={() => setDirection('TRA')} />
              <span>Phải trả (cho nhà xe)</span>
            </label>
          </fieldset>
          {direction != null && (
            <p style={{ margin: 0 }}>
              {direction === 'THU'
                ? <>Phải thu: <strong>{customerNames[0] ?? '—'}</strong></>
                : <>Phải trả: <strong>{carrierLabels.length === 1 ? carrierLabels[0] : '—'}</strong></>}
              {' — '}Số tiền: <strong>{amountKnown ? formatCurrency(baseAmount) : 'Chưa xác định'}</strong>
            </p>
          )}
          {/* SIL-1512 (LCL-04) — a deferred carrier payable names WHEN the
              price appears (the same vocabulary as the board's deferred
              cells): the payable leg is the one the deferral promise covers
              (the THU leg's receivable story is its own). */}
          {direction === 'TRA' && scopedRows.some((row) => row.carrierPayableDeferred === true) && (
            <p role="note" style={{ margin: 0 }}>{CARRIER_PAYABLE_DEFERRAL_NOTE}</p>
          )}
          <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
            <legend style={labelStyle}>VAT</legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
              {VAT_RATES.map((rate) => (
                <label key={rate} style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 'var(--control-touch-h)', minHeight: 'var(--control-touch-h)' }}>
                  <input type="radio" name="dsr-vat" checked={vatRate === rate} onChange={() => setVatRate(rate)} />
                  <span>{rate}%</span>
                </label>
              ))}
            </div>
            {direction != null && vatRate != null && (
              <p style={{ margin: 0 }}>
                Tiền VAT ({vatRate}%): <strong>{amountKnown ? formatCurrency(vatAmount) : 'Chưa xác định'}</strong>
                {' — '}Tổng tiền: <strong>{amountKnown ? formatCurrency(totalAmount) : 'Chưa xác định'}</strong>
              </p>
            )}
          </fieldset>
          <label style={fieldStyle}>
            <span style={labelStyle}>Ghi chú</span>
            <textarea className="input" rows={2} maxLength={500} value={ghiChu} onChange={(e) => setGhiChu(e.target.value)} placeholder="Ghi chú đợt chốt (tùy chọn)" />
          </label>
        </div>
        <div className="confirm-actions" style={{ marginTop: 14 }}>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>Hủy</button>
          <button type="button" className="btn btn--primary btn--sm" onClick={submit} disabled={!canSubmit || isPending}>
            {isPending ? 'Đang chốt…' : 'Chốt đợt'}
          </button>
        </div>
      </div>
    </div>
  ) : null, portalTarget);
}
