import { TrendingUp, TrendingDown, AlertTriangle, Loader2, Calendar, CheckCircle2 } from 'lucide-react';
import { formatCurrency, formatNumber, formatDate } from '../lib/format';
import { PageHeader } from '../components/UI';
import { useSalaryPeriod, useDriverEarnings, useDriverPenalties, useDriverVehicleAlerts } from '../hooks/useQueries';
import { useDriverEarningsPeriod } from '../hooks/useDriverEarningsPeriod';
import { usePageAnimations } from '../hooks/animations';
import './DriverEarningsPage.css';
import { EmptyState } from '../design-system';

interface PenaltyEntry {
  id: number;
  amount: string;
  date: string;
  customReason: string | null;
  reasonText: string | null;
}

export default function DriverEarningsPage() {
  const { month, year } = useDriverEarningsPeriod();
  const { data: period } = useSalaryPeriod(month, year);
  const {
    data: earnings,
    isLoading: earningsLoading,
    error: earningsError,
    refetch: refetchEarnings,
    isFetching: earningsFetching,
  } = useDriverEarnings(month, year);
  const penaltyParams = period ? { dateFrom: period.start, dateTo: period.end } : undefined;
  const { data: penaltiesData, isLoading: penaltiesLoading, error: penaltiesError, refetch: refetchPenalties, isFetching: penaltiesFetching } = useDriverPenalties(penaltyParams);
  // N5 / B4: truck compliance/service reminders (overdue/due). Fetched
  // unconditionally; the section is only rendered when there's at least one
  // non-'ok' alert, so drivers with everything in order see nothing.
  const { data: vehicleAlertsData } = useDriverVehicleAlerts();
  const vehicleAlerts = vehicleAlertsData?.items ?? [];
  const rawPenalties = Array.isArray(penaltiesData)
    ? penaltiesData
    : (penaltiesData && !Array.isArray(penaltiesData) && 'items' in penaltiesData ? penaltiesData.items : []);
  const penalties: PenaltyEntry[] = rawPenalties.map((p) => ({
    id: p.id,
    amount: p.amount,
    date: p.date,
    customReason: p.customReason ?? null,
    reasonText: p.reasonText ?? null,
  }));
  const loading = earningsLoading || penaltiesLoading;
  const error = earningsError ? 'Không thể tải dữ liệu thu nhập' : null;
  const { rootRef } = usePageAnimations({ ready: !loading });

  if (loading) return (
    <div className="driver-earnings-page">
      <PageHeader title="Thu nhập" description="Tổng hợp thu nhập và khấu trừ" />
      <div className="earnings-loading">
        <Loader2 size={20} className="spin" />
        <p>Đang tải dữ liệu thu nhập…</p>
      </div>
    </div>
  );

  if (error) return (
    <div className="driver-earnings-page">
      <PageHeader title="Thu nhập" description="Tổng hợp thu nhập và khấu trừ" />
      <EmptyState
        role="alert"
        variant="compact"
        context="earnings"
        title={error}
        action={<button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={() => void refetchEarnings()}
          disabled={earningsFetching}
        >
          Thử lại
        </button>}
      />
    </div>
  );

  if (!earnings) return null;

  const netNum = parseFloat(earnings.netIncome);
  const adjustmentNum = earnings.adjustment ?? 0;
  const penaltyNum = parseFloat(earnings.penalties);
  const tripIncomeNum = parseFloat(earnings.productionSalary) + parseFloat(earnings.roadAllowance);
  const adjustmentLabel = adjustmentNum >= 0 ? 'Thưởng công' : 'Trừ công';
  const adjustmentValue = `${adjustmentNum >= 0 ? '+' : '-'}${formatNumber(Math.abs(adjustmentNum))}`;
  // KP-172: negative balance can be from excess advances, penalty
  // deductions, or both. Compare pre-penalty income to advances to
  // pick an accurate hero label.
  const paidOrAdvancedNum2 = parseFloat(earnings.paidOrAdvanced ?? '0');
  const incomeBeforePenalties = netNum + penaltyNum + tripIncomeNum;
  // SIL-1321 — 'chưa thanh toán' answers the DRIVER's question: thu nhập đã
  // phát sinh trong kỳ trừ đã tạm ứng/đã thanh toán. The SIL-1346 audit
  // reported the old formula (the accounting ledger balance) as a business
  // rule question ("reported, not changed here"); SIL-1321's expected results
  // resolve it — unpaid = incurred − paid. The ledger balance stays on the
  // screen as its own labelled fact (Số dư sổ lương), never the headline.
  const earnedNum = netNum + tripIncomeNum;
  const unpaidNum = earnedNum - paidOrAdvancedNum2;
  const payableState = unpaidNum > 0 ? 'positive' : unpaidNum < 0 ? 'negative' : 'zero';
  const payableLabel = unpaidNum >= 0
    ? 'Thu nhập chưa thanh toán'
    : (incomeBeforePenalties < paidOrAdvancedNum2
        ? 'Tạm ứng vượt thu nhập'
        : 'Khấu trừ vượt thu nhập');

  // ── SIL-1346 (audit 28/11) — display honesty ──
  // Every summary line names its own source (đã tính / đã trả / chưa trả);
  // when what the period computed as earned equals what was paid, the hero
  // states "Đã thanh toán đủ" with a tick. With SIL-1321's formula a zero
  // hero means exactly that settled state — the old grey "—" box carried no
  // meaning and is gone.
  const tripBased = earnings.salaryMode === 'PER_TRIP';
  const showDayWageRows = !(tripBased && netNum === 0);
  const paidInFull = earnedNum === paidOrAdvancedNum2;
  // The day-wage ledger card carries only zero rows for a trip-based driver —
  // an empty card frame reads as a data hole, so the card itself steps aside.
  const dayWageCardVisible = !(
    tripBased
    && parseFloat(earnings.baseSalary) === 0
    && !showDayWageRows
    && adjustmentNum === 0
    && penaltyNum === 0
  );

  return (
    <div ref={rootRef} className="driver-earnings-page">
      <PageHeader
        title="Thu nhập"
        description="Tổng hợp thu nhập và khấu trừ"
      />

      {/* ═══ N5 / B4 — Vehicle reminders (only when overdue/due) ═══ */}
      {vehicleAlerts.length > 0 && (
        <div className="vehicle-alerts-strip fade-up" role="status" aria-live="polite">
          <div className="vehicle-alerts-strip__head">
            <AlertTriangle size={16} />
            <span className="vehicle-alerts-strip__title">Nhắc nhở xe</span>
          </div>
          <ul className="vehicle-alerts-strip__list">
            {vehicleAlerts.map(a => (
              <li
                key={a.field}
                className={`vehicle-alerts-strip__item vehicle-alerts-strip__item--${a.status}`}
              >
                <span className="vehicle-alerts-strip__label">{a.label}</span>
                <span className="vehicle-alerts-strip__date">{formatDate(a.date)}</span>
                <span className="vehicle-alerts-strip__days">
                  {a.daysUntil < 0
                    ? `Quá hạn ${Math.abs(a.daysUntil)} ngày`
                    : `Còn ${a.daysUntil} ngày`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ═══ Zone 1 — Salary answer card ═══ */}
      <div className={`earnings-hero-bento fade-up earnings-hero-bento--${payableState}`}>
        <div className="earnings-hero-bento__content">
          <p className="earnings-hero-bento__eyebrow">{paidInFull ? 'Đã thanh toán đủ' : payableLabel}</p>
          <div className="earnings-hero-bento__amount">
            <span>{formatNumber(unpaidNum)}</span>
            <span className="earnings-hero-bento__currency">₫</span>
          </div>
          <p className="earnings-hero-bento__note">
            Thu nhập đã phát sinh trong kỳ trừ các khoản đã tạm ứng/đã thanh toán. Số dư sổ lương (kế toán): {formatNumber(earnings.payableBalance)} ₫.
          </p>
        </div>
        <div className="earnings-hero-bento__icon">
          {paidInFull
            ? <CheckCircle2 size={24} aria-label="Đã thanh toán đủ" />
            : payableState === 'positive'
              ? <TrendingUp size={24} />
              : <TrendingDown size={24} />
          }
        </div>
      </div>

      {earnings.salaryReconciliationRequired && (
        <p className="earnings-empty-note" role="status">
          {earnings.salarySnapshotState === 'UNAVAILABLE'
            ? 'Kỳ cũ chưa có bản lương đã chốt. Số liệu chỉ tham khảo; liên hệ kế toán để đối chiếu chứng từ gốc.'
            : 'Ngày công được bổ sung sau khi chốt. Bản lương giữ nguyên; kế toán sẽ ghi điều chỉnh ở kỳ đang mở nếu có chênh lệch.'}
        </p>
      )}
      {/* ═══ Zone 2 — Payslip summary ═══ */}
      <div className="earnings-equation-card fade-up-2" aria-label="Tóm tắt thu nhập">
        <div className="earnings-equation-card__head">
          <span>Tóm tắt kỳ này</span>
          {/* SIL-799 (KB Ch4 §4.2.9): the tab must NAME the period's money
              state — tạm tính / đã chốt / đã trả live as separate facts and a
              chốt is never read as a payment. LIVE/UNAVAILABLE read as
              estimates; CONFIRMED is an accounting state only — neutral ink,
              never the success green (color law §2). The đã-trả fact stays on
              the "Đã tạm ứng/đã thanh toán" line below. */}
          <span
            className="earnings-equation-card__state"
            data-testid="period-state"
            data-state={earnings.salarySnapshotState ?? 'LIVE'}
          >
            {earnings.salarySnapshotState === 'CONFIRMED'
              ? 'Đã chốt kế toán — chưa đồng nghĩa đã thanh toán'
              : earnings.salarySnapshotState === 'UNAVAILABLE'
                ? 'Chưa có bản lương chốt — số liệu tham khảo'
                : 'Tạm tính — kỳ đang mở'}
          </span>
          <strong>{month.toString().padStart(2, '0')}/{year}</strong>
        </div>
        <div className="earnings-equation">
          {/* SIL-1346: every line names its own money source — đã tính =
              computed for the period, đã trả = cash actually out, chưa trả =
              what the period still owes (SIL-1321: incurred − paid) — so
              "920.000 đã tính" beside "0 đã trả" reads as two facts that add
              up to the total below, not a broken sum. */}
          {showDayWageRows && (
            <div className="earnings-equation__item">
              <span>Lương ngày công <span className="earnings-equation__source">(đã tính)</span></span>
              <strong>{formatNumber(earnings.netIncome)} ₫</strong>
            </div>
          )}
          <div className="earnings-equation__item">
            <span>Lương chuyến + đi đường <span className="earnings-equation__source">(đã tính)</span></span>
            <strong>{formatNumber(tripIncomeNum)} ₫</strong>
          </div>
          <div className="earnings-equation__item">
            <span>Đã tạm ứng/đã thanh toán <span className="earnings-equation__source">(đã trả)</span></span>
            <strong>{formatNumber(earnings.paidOrAdvanced ?? '0')} ₫</strong>
          </div>
          <div className={`earnings-equation__item earnings-equation__item--total ${payableState === 'negative' ? 'earnings-equation__item--danger' : payableState === 'positive' ? 'earnings-equation__item--success' : 'earnings-equation__item--zero'}`}>
            <span>Còn chưa thanh toán <span className="earnings-equation__source">(chưa trả)</span></span>
            <strong>{formatNumber(unpaidNum)} ₫</strong>
          </div>
        </div>
      </div>

      <div className="earnings-ledger-grid fade-up-2">
        {/* SIL-1346: a trip-based (PER_TRIP — "không trốn vé") driver earns
            chuyến money, not day wages; 0 ₫ day-wage rows read as broken data
            beside a 920.000 ₫ trip line, so they step aside. Any live day-wage
            fact (a nonzero row, an adjustment or a penalty) keeps the card. */}
        {dayWageCardVisible && (
        <section className="earnings-ledger-card">
          {/* No total in the header: it restated the "Lương thực tế" row
              inside this card. */}
          <div className="earnings-ledger-card__header">
            <span>Lương ngày công</span>
          </div>
          <dl className="earnings-ledger-list">
            {!(tripBased && parseFloat(earnings.baseSalary) === 0) && (
              <div>
                <dt>Lương cơ bản</dt>
                <dd>{formatNumber(earnings.baseSalary)} ₫</dd>
              </div>
            )}
            {/* SIL-1321: zero day-wage rows with NO configured base read as a
                broken calculation ("30 ngày công nhưng lương ngày 0 đ"). The
                zeros are arithmetically right (0 rate × 30 công) — say WHY
                instead of leaving the operator to guess. */}
            {!tripBased && parseFloat(earnings.baseSalary) === 0 && (
              <div className="earnings-ledger-list__note">
                <dt>Ghi chú</dt>
                <dd>Chưa cấu hình lương cơ bản — các dòng ngày công tính ra 0.</dd>
              </div>
            )}
            {adjustmentNum !== 0 && (
              <div>
                <dt>{adjustmentLabel}</dt>
                <dd className={adjustmentNum >= 0 ? 'is-success' : 'is-danger'}>{adjustmentValue} ₫</dd>
              </div>
            )}
            <div>
              <dt>Khấu trừ kỷ luật</dt>
              <dd className={penaltyNum > 0 ? 'is-danger' : ''}>{penaltyNum > 0 ? '-' : ''}{formatNumber(earnings.penalties)} ₫</dd>
            </div>
            {showDayWageRows && (
              <div>
                <dt>Lương thực tế</dt>
                <dd>{formatNumber(earnings.netIncome)} ₫</dd>
              </div>
            )}
          </dl>
        </section>
        )}

        <section className="earnings-ledger-card">
          {/* No total in the header: it restated the "Lương sản xuất +
              tiền đi đường" pair already summed in "Tóm tắt kỳ này". */}
          <div className="earnings-ledger-card__header">
            <span>Lương chuyến & thanh toán</span>
          </div>
          <dl className="earnings-ledger-list">
            <div>
              <dt>Lương sản xuất</dt>
              <dd>{formatNumber(earnings.productionSalary)} ₫</dd>
            </div>
            <div>
              <dt>Tiền đi đường</dt>
              <dd>{formatNumber(earnings.roadAllowance)} ₫</dd>
            </div>
            <div>
              <dt>Đã tạm ứng/đã thanh toán</dt>
              <dd>{formatNumber(earnings.paidOrAdvanced ?? '0')} ₫</dd>
            </div>
            <div className="earnings-ledger-list__note">
              <dt>Ghi chú</dt>
              <dd>Số chưa thanh toán = thu nhập đã phát sinh trong kỳ − đã tạm ứng/đã thanh toán. Số dư sổ lương (kế toán) là số kế toán đã ghi, hiển thị ở thẻ trên.</dd>
            </div>
          </dl>
        </section>
      </div>

      {/* ═══ Zone 3 — Work-day Strip ═══ */}
      {earnings.standardWorkDays !== undefined && (
        <div className="earnings-workday-strip fade-up-3">
          <span>Công chuẩn: <strong>{earnings.standardWorkDays} ngày</strong></span>
          {earnings.paidDays !== undefined && (
            <span>Công hưởng lương: <strong>{earnings.paidDays} ngày</strong></span>
          )}
          {earnings.dailyRate !== undefined && earnings.dailyRate > 0 && (
            <span>Đơn giá ngày: <strong>{formatNumber(earnings.dailyRate)} ₫</strong></span>
          )}
        </div>
      )}

      {/* ═══ Zone 4 — Penalties Panel ═══ */}
      <div className="earnings-penalties-panel fade-up-3">
        <div className="earnings-penalties-panel__header">
          <span className="earnings-penalties-panel__title">Lịch sử khấu trừ</span>
          {!penaltiesError && <span className="earnings-penalties-panel__count">{penalties.length} khoản khấu trừ</span>}
        </div>
        {penaltiesError ? (
          <div className="earnings-penalties-empty">
            <EmptyState
              role="alert"
              variant="compact"
              context="error"
              title="Không thể tải lịch sử khấu trừ"
              action={<button type="button" className="btn btn--secondary btn--sm" aria-label="Thử lại lịch sử khấu trừ" disabled={penaltiesFetching} onClick={() => void refetchPenalties()}>
                Thử lại
              </button>}
            />
          </div>
        ) : penalties.length === 0 ? (
          <div className="earnings-penalties-empty">
            <EmptyState variant="compact" context="cleared" title="Chưa có khoản khấu trừ nào" />
          </div>
        ) : (
          penalties.map((p) => (
            <div key={p.id} className="earnings-penalty-row">
              <div className="earnings-penalty-row__icon">
                <AlertTriangle size={14} />
              </div>
              <div className="earnings-penalty-row__content">
                <div className="earnings-penalty-row__reason">
                  {p.reasonText || p.customReason || 'Vi phạm nội quy'}
                </div>
                <div className="earnings-penalty-row__date">
                  <Calendar size={11} />
                  {formatDate(p.date)}
                </div>
              </div>
              <div className="earnings-penalty-row__amount">
                -{formatCurrency(p.amount)}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
