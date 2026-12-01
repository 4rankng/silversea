import React, { useState, useMemo, useEffect } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Truck, Coffee, XCircle, DollarSign, Info, Edit, ArrowRightLeft, Clock3 } from 'lucide-react';
import { Money } from '../../components/shared/Money';
import { Modal } from '../../components/UI';
import { usePostDriverPayout } from '../../hooks/useFinancialQueries';
import { configClient } from '../../api/configClient';
import { expenseAccountingClient } from '../../api/expenseAccountingClient';
import { financialClient } from '../../api/financialClient';
import { qk } from '../../api/keys';
import type {
  WorkDayRecord,
  AttendanceSalary,
  SalaryPeriodAdjustmentItem,
  SalaryPeriodRange,
} from '../../api/salaryClient';
import { useToast } from '../../components/shared/Toast';
import { toastActionError } from '../../lib/api/action-error';
import { formatCurrency } from '../../lib/format';
import { TxnType, type TimesheetSalaryMode } from '@tingting/shared';
import { DateInput } from '../../design-system/forms/DateInput';
import { NumberField, UuiSelectField } from '../../design-system';
import { driverOptionLabel } from './driver-identity';
import { DOW_LABELS, STATUS_CONFIG } from './salary-attendance-constants';
import { salaryModeLabel } from '../timesheet/salary-modes';
import '../../pages/SalaryAttendancePage.css';


// ── Calendar Cell ─────────────────────────────────────────────────────────────
export interface CalCellProps {
  dateStr: string;
  day: number;
  isSunday: boolean;
  dayLabel: string;
  workDay: WorkDayRecord | undefined;
  isUpdating: boolean;
  isLocked: boolean;
  onCycle: (date: string, current: WorkDayRecord | undefined) => void;
}

export function CalCell({ dateStr, day: _day, isSunday, dayLabel, workDay, isUpdating, isLocked, onCycle }: CalCellProps) {
  const status = workDay?.status ?? (isSunday ? 'WEEKLY_OFF' : 'STANDBY');
  const cfg = status ? STATUS_CONFIG[status] : null;
  const isClickable = !isUpdating && !isLocked && status !== 'TRIP_DAY';
  // Full calendar date + attendance state as the accessible name — the
  // compact cell shows only a day number, so screen readers get the whole
  // sentence ("15/09/2026 — Đã làm việc").
  const [cy, cm, cd] = dateStr.split('-').map(Number);
  const fullDate = `${cd}/${cm}/${cy}`;
  const stateLabel = workDay?.trip?.tripCode
    ? `${workDay.trip.tripCode} – ${workDay.trip.routeName || ''}`
    : cfg?.label || '';
  const label = `${fullDate}${stateLabel ? ` — ${stateLabel}` : ''}`;

  return (
    <button
      type="button"
      title={workDay?.trip ? `${workDay.trip.tripCode || ''} – ${workDay.trip.routeName || ''}` : cfg?.label || ''}
      onClick={() => isClickable && onCycle(dateStr, workDay)}
      aria-label={label}
      aria-disabled={!isClickable}
      className={`cal-cell ${isClickable ? 'is-clickable' : ''} ${status ? `status-${status.toLowerCase()}` : ''}`}
    >
      <span className="cal-cell-day-num">
        {dayLabel}
      </span>
      {cfg && cfg.icon && (
        <div className="cal-cell-status-container">
          <span className="cal-cell-icon-wrap">
            <cfg.icon size={16} strokeWidth={2} />
          </span>
          {status === 'TRIP_DAY' && workDay?.trip?.tripCode && (
            <span className="cal-cell-trip-code">
              {workDay.trip.tripCode}
            </span>
          )}
        </div>
      )}
      {workDay?.note && (
        <div className="cal-cell-note-dot" />
      )}
    </button>
  );
}

// ── Work-day note modal (Nghỉ riêng bắt buộc có lý do) ─────────────────────────
export function WorkDayNoteModal({
  isOpen,
  dateLabel,
  value,
  error,
  isPending,
  onChange,
  onClose,
  onSubmit,
}: {
  isOpen: boolean;
  dateLabel: string;
  value: string;
  error: string | null;
  isPending: boolean;
  onChange: (v: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <Modal
      isOpen={isOpen}
      title={`Nghỉ riêng — ${dateLabel}`}
      onClose={onClose}
      onConfirm={onSubmit}
      maxWidth={420}
      footer={
        <>
          <button className="btn btn--secondary btn--sm" onClick={onClose} disabled={isPending}>
            Hủy bỏ
          </button>
          <button className="btn btn--primary btn--sm" onClick={onSubmit} disabled={isPending}>
            {isPending ? 'Đang lưu...' : 'Lưu ngày công'}
          </button>
        </>
      }
    >
      <div className="commission-form">
        <div className="field">
          <label htmlFor="work-day-leave-note">
            Lý do nghỉ riêng <span className="req" aria-hidden="true">*</span>
          </label>
          <input
            id="work-day-leave-note"
            className="input"
            type="text"
            maxLength={500}
            value={value}
            onChange={e => onChange(e.target.value)}
            aria-invalid={error ? true : undefined}
            placeholder="Ví dụ: việc gia đình"
          />
          {error && (
            <div className="commission-form__error" role="alert">{error}</div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ── Salary Summary Card ───────────────────────────────────────────────────────
export function SalarySummaryCard({ salary, onEditBaseSalary, driverName, salaryMode }: { salary: AttendanceSalary; onEditBaseSalary?: () => void; driverName?: string; salaryMode?: TimesheetSalaryMode | null }) {
  return (
    <div className="salary-summary-dark">
      <div className="salary-summary-dark__topline">
        <h3 className="salary-summary-dark__label">Tổng kết lương tháng</h3>
        <span className={`salary-summary-dark__status ${salary.confirmationStatus === 'CONFIRMED' ? 'is-confirmed' : ''}`}>
          {/* SIL-1436 — the per-driver chip says XÁC NHẬN, never 'Đã chốt':
              chốt is the whole-period close word (the Kỳ lương toàn kỳ panel),
              a single-driver confirmation is a different, narrower state. */}
          {salary.salarySnapshotState === 'UNAVAILABLE' ? 'Cần đối chiếu' : salary.confirmationStatus === 'CONFIRMED' ? 'Đã xác nhận' : 'Bản nháp'}
        </span>
      </div>
      {salary.salaryReconciliationRequired && (
        <p role="status" className="salary-summary-dark__mini">
          {salary.salarySnapshotState === 'UNAVAILABLE'
            ? 'Kỳ cũ chưa lưu bản lương đã chốt. Số liệu dưới đây chỉ tham khảo; cần đối chiếu chứng từ gốc trước khi thanh toán.'
            : 'Ngày công vận hành đã thay đổi sau khi chốt. Bản lương giữ nguyên; ghi điều chỉnh vào kỳ đang mở nếu có chênh lệch.'}
        </p>
      )}
      <div className="salary-summary-dark__big mono">
        <Money value={salary.netSalary} />
      </div>
      <div className="salary-summary-dark__mini">Lương thực nhận sau các khoản điều chỉnh</div>

      <div className="salary-summary-dark__rows">
        <div className="salary-summary-dark__row">
          <span className="salary-summary-dark__row-lbl">
            <DollarSign size={12} /> Lương cứng
          </span>
          <span className="salary-summary-dark__row-val" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Money value={salary.baseSalary} />
            {onEditBaseSalary && <button
              type="button"
              className="salary-edit-link"
              title="Sửa lương cứng"
              onClick={() => onEditBaseSalary?.()}
              aria-label={`Sửa lương cứng ${driverName ?? ''}`}
            >
              <Edit size={10} />
            </button>}
          </span>
        </div>

        {/* FB-103 (ticket 171026215600) — hình thức lương hiện trên card để
            kế toán thấy chỗ đổi (nút bút chì mở dialog có select chế độ).
            SIL-841 (QA fd0f7f14): bút chì nằm NGAY trên dòng chế độ — "bảng
            lương từng lái xe" phải cho đổi Trốn vé / Không trốn vé tại chỗ. */}
        <div className="salary-summary-dark__row">
          <span className="salary-summary-dark__row-lbl">
            <DollarSign size={12} /> Hình thức lương
          </span>
          <span className="salary-summary-dark__row-val salary-summary-dark__row-val--wrap" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {salaryModeLabel(salaryMode)}
            {onEditBaseSalary && <button
              type="button"
              className="salary-edit-link"
              title="Sửa hình thức lương"
              onClick={() => onEditBaseSalary?.()}
              aria-label={`Sửa hình thức lương ${driverName ?? ''}`}
            >
              <Edit size={10} />
            </button>}
          </span>
        </div>

        {/* SIL-841 (QA fail fd0f7f14) — tiền chuyến + KPI vượt chuyến của luật
            15/11 cộng thẳng vào lương thực nhận; số chuyến đọc từ bảng chấm
            công (đúng nguồn Đối chiếu, hai màn không thể lệch nhau). Kỳ đã
            chốt TRƯỚC 15/11 (snapshot cũ không mang fact này) giữ nguyên luật
            cũ của nó — dòng ẩn khi không có số liệu. */}
        {salary.perTripPay != null && (
          <div className="salary-summary-dark__row">
            <span className="salary-summary-dark__row-lbl">
              <Truck size={12} />{` Tiền chuyến${salary.timesheetTrips != null ? ` (${salary.timesheetTrips} chuyến)` : ''}`}
            </span>
            <span className="salary-summary-dark__row-val">
              <Money value={salary.perTripPay} />
            </span>
          </div>
        )}
        {(salary.extraTripBonus ?? 0) > 0 && (
          <div className="salary-summary-dark__row">
            <span className="salary-summary-dark__row-lbl">
              <Clock3 size={12} /> KPI vượt chuyến
            </span>
            <span className="salary-summary-dark__row-val">
              <Money value={salary.extraTripBonus!} />
            </span>
          </div>
        )}

        <div className="salary-summary-dark__row">
          <span className="salary-summary-dark__row-lbl">
            <Info size={12} /> Điều chỉnh công
          </span>
          <span className={`salary-summary-dark__row-val ${salary.adjustment > 0 ? 'salary-summary-dark__row-val--pos' : salary.adjustment < 0 ? 'salary-summary-dark__row-val--neg' : ''}`}>
            <Money value={Math.abs(salary.adjustment)} sign={salary.adjustment > 0 ? '+' : salary.adjustment < 0 ? '-' : ''} />
          </span>
        </div>

        {(salary.postCloseAdjustment ?? 0) !== 0 && (
          <div className="salary-summary-dark__row">
            <span className="salary-summary-dark__row-lbl">
              <ArrowRightLeft size={12} /> Điều chỉnh liên kỳ
            </span>
            <span className={`salary-summary-dark__row-val ${(salary.postCloseAdjustment ?? 0) > 0 ? 'salary-summary-dark__row-val--pos' : 'salary-summary-dark__row-val--neg'}`}>
              <Money
                value={Math.abs(salary.postCloseAdjustment ?? 0)}
                sign={(salary.postCloseAdjustment ?? 0) > 0 ? '+' : '-'}
              />
            </span>
          </div>
        )}

        <div className="salary-summary-dark__row">
          <span className="salary-summary-dark__row-lbl">
            <XCircle size={12} /> Phạt kỷ luật
          </span>
          <span className={`salary-summary-dark__row-val ${salary.totalPenalties > 0 ? 'salary-summary-dark__row-val--neg' : ''}`}>
            <Money value={salary.totalPenalties} sign={salary.totalPenalties > 0 ? '-' : ''} />
          </span>
        </div>

        <div className="salary-summary-dark__row salary-summary-dark__row--total">
          <span className="salary-summary-dark__row-lbl">Lương thực nhận</span>
          <span className="salary-summary-dark__row-val"><Money value={salary.netSalary} /></span>
        </div>

        <div className="salary-summary-dark__section">
          Phân bổ chi phí
        </div>

        <div className="salary-summary-dark__row salary-summary-dark__row--muted">
          <span className="salary-summary-dark__row-lbl">
            <Truck size={12} />{` Lương chuyến (${salary.tripDays} ngày)`}
          </span>
          <span className="salary-summary-dark__row-val">
            <Money value={salary.totalTripSalary} />
          </span>
        </div>

        <div className="salary-summary-dark__row salary-summary-dark__row--muted">
          <span className="salary-summary-dark__row-lbl">
            <Coffee size={12} />{` Lương chờ việc (${salary.standbyDays} ngày)`}
          </span>
          <span className="salary-summary-dark__row-val">
            <Money value={salary.supplementPay} />
          </span>
        </div>
      </div>
    </div>
  );
}


// ── Mobile Day List (replaces calendar grid on mobile) ────────────────────────
export interface MobileDayListProps {
  dates: string[];
  workDayMap: Map<string, WorkDayRecord>;
  isUpdating: boolean;
  isConfirmed: boolean;
  onCycle: (date: string, current: WorkDayRecord | undefined) => void;
  parseLocalDate: (s: string) => Date;
}

export function MobileDayList({ dates, workDayMap, isUpdating, isConfirmed, onCycle, parseLocalDate }: MobileDayListProps) {
  return (
    <div className="mobile-day-list">
      {dates.map(dateStr => {
        const dateObj = parseLocalDate(dateStr);
        const day = dateObj.getDate();
        const cellMonth = dateObj.getMonth() + 1;
        const dow = dateObj.getDay(); // 0=Sun
        const dowLabel = DOW_LABELS[dow];
        const isSun = dow === 0;
        const workDay = workDayMap.get(dateStr);
        const status = workDay?.status ?? (isSun ? 'WEEKLY_OFF' : 'STANDBY');
        const cfg = STATUS_CONFIG[status];
        const isClickable = !isUpdating && !isConfirmed && status !== 'TRIP_DAY';
        const stateLabel = workDay?.trip?.tripCode
          ? `${workDay.trip.tripCode} – ${workDay.trip.routeName || ''}`
          : cfg?.label || '';
        const ariaLabel = `${day}/${cellMonth} — ${stateLabel}`;

        return (
          <div
            key={dateStr}
            role="button"
            tabIndex={isClickable ? 0 : undefined}
            aria-disabled={!isClickable}
            aria-label={ariaLabel}
            onClick={() => isClickable && onCycle(dateStr, workDay)}
            onKeyDown={(e) => {
              if (isClickable && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onCycle(dateStr, workDay);
              }
            }}
            className={`mobile-day-row status-${status.toLowerCase()} ${isClickable ? 'is-clickable' : ''}`}
          >
            {/* Date column */}
            <div className="mobile-day-row__date-col">
              <span className="mobile-day-row__day-num">{day}/{cellMonth}</span>
              <span className={`mobile-day-row__dow ${isSun ? 'is-sunday' : ''}`}>{dowLabel}</span>
            </div>

            {/* Status column */}
            <div className="mobile-day-row__status-col">
              <span className="mobile-day-row__status-icon" style={{ background: cfg.bg, color: cfg.color }}>
                <cfg.icon size={15} strokeWidth={2} />
              </span>
              <span className="mobile-day-row__status-label">{cfg.label}</span>
            </div>

            {/* Right column: trip code */}
            <div className="mobile-day-row__right-col">
              {status === 'TRIP_DAY' && workDay?.trip?.tripCode ? (
                <span className="mobile-day-row__trip-badge" title={workDay.trip.routeName || undefined}>
                  {workDay.trip.tripCode}
                </span>
              ) : null}
            </div>
          </div>
        );
      })}

      {/* Compact legend */}
      <div className="mobile-day-legend">
        {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
          <span key={key} className={`mobile-day-legend__item status-${key.toLowerCase()}`}>
            <cfg.icon size={11} strokeWidth={2} />
            {cfg.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function PostCloseAdjustmentList({
  items,
}: {
  items: SalaryPeriodAdjustmentItem[];
}) {
  if (items.length === 0) {
    return (
      <div className="salary-empty-inline" style={{ padding: '18px 14px' }}>
        <Clock3 size={16} />
        <span>Chưa có điều chỉnh liên kỳ cho lái xe này.</span>
      </div>
    );
  }

  return (
    <div className="payslip-container">
      {items.map((item) => {
        const incoming = item.relationship === 'TARGET';
        return (
          <div key={item.adjustmentId} className="payslip-row">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <ArrowRightLeft size={14} />
                <span>{incoming ? `Từ kỳ ${item.sourcePeriod}` : `Sang kỳ ${item.targetPeriod}`}</span>
              </div>
              <span className={`payslip-value ${incoming ? 'is-positive' : 'is-negative'}`}>
                <Money value={Math.abs(item.amount)} sign={incoming ? '+' : '-'} />
              </span>
            </div>
            <div style={{ marginTop: 6, fontSize: 'var(--text-data-size)', color: 'var(--fg-2)' }}>{item.reason}</div>
            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 'var(--text-caption-size)', color: 'var(--fg-3)' }}>
              <span>Ghi nhận bởi {item.approvedByName || 'Người dùng không xác định'}</span>
              <span>{new Date(item.approvedAt).toLocaleDateString('vi-VN')}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function PostCloseAdjustmentModal({
  isOpen,
  onClose,
  sourcePeriod,
  onSubmit,
  submitting,
}: {
  isOpen: boolean;
  onClose: () => void;
  sourcePeriod: string;
  onSubmit: (payload: { targetPeriod: string; amount: number; reason: string }) => Promise<void> | void;
  submitting: boolean;
}) {
  const [targetPeriod, setTargetPeriod] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setTargetPeriod('');
      setAmount('');
      setReason('');
      setError(null);
    }
  }, [isOpen]);

  const handleSubmit = async () => {
    const normalizedTarget = targetPeriod.trim();
    const normalizedReason = reason.trim();
    const parsedAmount = Number(amount.replace(/[^0-9-]/g, ''));

    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(normalizedTarget)) {
      setError('Kỳ đích phải ở dạng YYYY-MM');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount === 0) {
      setError('Số tiền điều chỉnh phải khác 0');
      return;
    }
    if (!normalizedReason) {
      setError('Lý do điều chỉnh là bắt buộc');
      return;
    }

    setError(null);
    await onSubmit({
      targetPeriod: normalizedTarget,
      amount: parsedAmount,
      reason: normalizedReason,
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Tạo khoản điều chỉnh liên kỳ">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 'var(--text-data-size)', color: 'var(--fg-2)' }}>
          Kỳ nguồn: <strong>{sourcePeriod}</strong>. Kỳ cũ giữ nguyên snapshot, khoản điều chỉnh sẽ đi vào kỳ đích đang mở.
        </div>
        <label className="input-group">
          <span>Kỳ đích (YYYY-MM)</span>
          <input className="input" value={targetPeriod} onChange={(event) => setTargetPeriod(event.target.value)} placeholder="2026-08" />
        </label>
        <label className="input-group">
          <span>Số tiền điều chỉnh (₫)</span>
          <input className="input" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="250000" />
        </label>
        <label className="input-group">
          <span>Lý do điều chỉnh</span>
          <textarea className="input" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} placeholder="Ví dụ: bổ sung công chuyến hoàn tất sau khi đã phát hành phiếu lương" />
        </label>
        {error && <div style={{ fontSize: 'var(--text-body-size)', color: 'var(--danger)' }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn btn--secondary" onClick={onClose} disabled={submitting}>Hủy</button>
          <button className="btn btn--primary" onClick={() => { void handleSubmit(); }} disabled={submitting}>
            {submitting ? 'Đang gửi…' : 'Gửi yêu cầu'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ── Driver payout modal (B1 — feedback202606 GAP 4) ──────────────────────────
// MANAGER/ACCOUNTANT records a salary/cash payout to a driver. Posts a
// DRIVER_PAYOUT debit on the DRIVER ledger, reducing the company's payable
// balance for that driver. Drivers may not record their own payouts.

export interface DriverPayoutForm {
  driverId: number | '';
  amount: string;
  method: 'CASH' | 'BANK';
  payoutDate: string;
  note: string;
  /** SIL-1419 — the fund the cash leaves; the Sổ quỹ OUT movement keys on it. */
  treasuryAccountId: string;
  physicalReference: string;
}

/** Kỳ lương đích của một khoản chi = kỳ có khoảng [start, end] chứa ngày chi —
 *  cùng luật ghi nhận với bucket "Đã thanh toán" của backend (ngày dòng tiền
 *  nằm trong khoảng kỳ). Chưa resolve được cấu hình kỳ thì đọc theo tháng của
 *  ngày chi (mặc định kỳ lương là 1 → cuối tháng). */
export function payoutPeriodLabel(dayISO: string, ranges: SalaryPeriodRange[]): string {
  for (const range of ranges) {
    if (range.start && range.end && dayISO >= range.start && dayISO <= range.end) {
      return `${String(range.month).padStart(2, '0')}/${range.year}`;
    }
  }
  return `${dayISO.slice(5, 7)}/${dayISO.slice(0, 4)}`;
}

/** (tháng, năm) quanh mỗi ngày chi cần gắn nhãn — kỳ cấu hình lệch
 *  (default_start_day/end_day) có thể khiến ngày chi thuộc kỳ của tháng kề. */
function candidatePeriodMonths(days: string[]): Array<{ month: number; year: number }> {
  const seen = new Map<string, { month: number; year: number }>();
  for (const day of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const year = Number(day.slice(0, 4));
    const month = Number(day.slice(5, 7));
    for (const m of [month - 1, month, month + 1]) {
      const norm = m === 0 ? { month: 12, year: year - 1 } : m === 13 ? { month: 1, year: year + 1 } : { month: m, year };
      seen.set(`${norm.year}-${norm.month}`, norm);
    }
  }
  return [...seen.values()];
}

export function DriverPayoutModal({
  isOpen,
  onClose,
  initialDriverId,
  drivers,
  periodLabel,
}: {
  isOpen: boolean;
  onClose: () => void;
  initialDriverId: number | null;
  drivers: Array<{
    id: number;
    name: string;
    code?: string | null;
    /** SIL-1448 round 3 — bộ nhận diện nghiệp vụ phân biệt người trùng tên
     *  (SĐT / GPLX / biển số xe) — không bao giờ khóa dòng kỹ thuật. */
    phone?: string | null;
    licenseNumber?: string | null;
    assignedTruckPlate?: string | null;
    /** SIL-1419 — exactly the salary fields the breakdown reads. */
    salary?: {
      netSalary?: number;
      confirmationStatus?: string;
      adjustment?: number;
      postCloseAdjustment?: number;
    } | null;
  }>;
  /** The salary period the screen is on — the breakdown's heading, e.g. '11/2026'. */
  periodLabel: string;
}) {
  const payout = usePostDriverPayout();
  const { toast } = useToast();
  const today = new Date().toISOString().slice(0, 10);
  // SIL-1419 — the payout must also write one Sổ quỹ movement (the QA
  // acceptance: 'Sổ quỹ có dòng khớp'), which the backend derives from the
  // treasury triple: fund account + valueDate + physical reference.
  const catalog = useQuery({
    queryKey: qk.expenseAccounting.catalog,
    queryFn: expenseAccountingClient.catalog,
    staleTime: 60_000,
  });
  const [form, setForm] = useState<DriverPayoutForm>({
    driverId: '', amount: '', method: 'CASH', payoutDate: today, note: '', treasuryAccountId: '', physicalReference: '',
  });

  useEffect(() => {
    if (isOpen) {
      setForm({
        driverId: initialDriverId ?? '',
        amount: '',
        method: 'CASH',
        payoutDate: today,
        note: '',
        treasuryAccountId: '',
        physicalReference: '',
      });
    }
  }, [isOpen, initialDriverId, today]);

  const sortedDrivers = useMemo(
    () => drivers.slice().sort((a, b) => a.name.localeCompare(b.name, 'vi')),
    [drivers],
  );

  // SIL-1419 — QA-R14 retest: 'Hộp thoại không giải thích khoản nào đã thanh
  // toán hay cách tính số dư từ bảng lương'. The DRIVER ledger is the payable
  // authority ('Số dư là số dư chạy'): its rows say which payouts consumed it
  // and its running balance is what the guard admits.
  const selectedDriverId = form.driverId === '' ? null : Number(form.driverId);
  const ledger = useQuery({
    queryKey: qk.financial.driverLedgerEntries(selectedDriverId ?? 0),
    queryFn: () => financialClient.getLedgerEntries({ entityType: 'DRIVER', entityId: selectedDriverId as number, limit: 100 }),
    enabled: isOpen && selectedDriverId !== null,
    staleTime: 30_000,
  });
  const ledgerItems = ledger.data?.items ?? [];
  const payoutRows = ledgerItems.filter((entry) => entry.txnType === TxnType.DRIVER_PAYOUT);
  const paidTotal = payoutRows.reduce((sum, entry) => sum + Number(entry.debit || 0), 0);
  const payable = ledgerItems.length > 0 ? Number(ledgerItems[0].balance || 0) : 0;
  const selectedSalary = sortedDrivers.find((driver) => driver.id === selectedDriverId)?.salary ?? null;
  const confirmedNet = selectedSalary?.confirmationStatus === 'CONFIRMED' ? Math.round(Number(selectedSalary.netSalary ?? 0)) : null;
  const confirmedAdjustment = confirmedNet !== null
    ? Math.round(Number(selectedSalary?.adjustment ?? 0)) + Math.round(Number(selectedSalary?.postCloseAdjustment ?? 0))
    : 0;

  // SIL-1478 — "kỳ lương đích của mỗi thanh toán": khoảng [start, end] của kỳ
  // quyết định khoản chi thuộc kỳ nào (cùng luật với bucket backend).
  const formDay = form.payoutDate.trim();
  const periodCandidates = candidatePeriodMonths([
    ...payoutRows.slice(0, 5).map((entry) => entry.timestamp.slice(0, 10)),
    formDay,
  ]);
  const periodQueries = useQueries({
    queries: periodCandidates.map(({ month, year }) => ({
      queryKey: qk.catalogs.salaryPeriod(month, year),
      queryFn: () => configClient.getSalaryPeriodResolve(month, year),
      staleTime: 60_000,
      enabled: isOpen,
    })),
  });
  const periodRanges: SalaryPeriodRange[] = periodQueries.flatMap((q) => (q.data ? [q.data] : []));

  const amountNum = Number(form.amount);
  const overLimit = Number.isFinite(amountNum) && amountNum > 1_000_000_000;
  // SIL-1485 (FIN-05) — số dư payable là ĐIỀU KIỆN của thanh toán: sổ cái chưa
  // tải xong (hoặc lỗi đọc) thì "Còn được thanh toán" chưa xác minh được nên
  // hộp phải khóa đến khi có số. Trước đây gate mở sẵn trong cửa sổ này nên
  // mức 1 ₫ trên 0 ₫ khả dụng vẫn bấm được "Ghi nhận".
  const payableUnknown = ledger.data === undefined;
  // Chặn thanh toán vượt số dư payable CÒN LẠI trước khi post (SIL-1475) —
  // so với đúng số "Còn được thanh toán" đang hiển thị, không nới +1.
  const overBalance = !payableUnknown && Number.isFinite(amountNum) && amountNum > payable;
  // SIL-1493 (UX-07) — kỳ lương "Chưa xác nhận" là điều kiện cấm, không chỉ
  // payable = 0: chưa xác nhận thì chưa được chi lương cho kỳ này.
  const canSubmit =
    !payout.isPending &&
    !payableUnknown &&
    confirmedNet !== null &&
    form.driverId !== '' &&
    form.amount.trim() !== '' &&
    Number.isFinite(amountNum) &&
    amountNum > 0 &&
    !overLimit &&
    !overBalance &&
    form.payoutDate.trim() !== '' &&
    form.treasuryAccountId !== '';

  const handleSubmit = () => {
    if (!canSubmit || form.driverId === '') return;
    const physicalReference = form.physicalReference.trim() || `LUONG-${form.payoutDate}`;
    // Ghi nhận kỳ lương mà thanh toán thuộc về (SIL-1475) — kỳ đích theo ngày chi.
    const period = /^\d{4}-\d{2}-\d{2}$/.test(formDay)
      ? payoutPeriodLabel(formDay, periodRanges)
      : null;
    const note = [form.note.trim(), period ? `Kỳ lương ${period}` : ''].filter(Boolean).join(' — ');
    payout.mutate(
      {
        driverId: Number(form.driverId),
        amount: amountNum,
        method: form.method,
        payoutDate: form.payoutDate,
        note: note || undefined,
        treasuryAccountId: Number(form.treasuryAccountId),
        valueDate: form.payoutDate,
        physicalReference,
      },
      {
        onSuccess: () => {
          toast({ kind: 'success', message: 'Đã ghi thanh toán lương cho lái xe.' });
          onClose();
        },
        onError: (err) => {
          toastActionError(toast, 'ghi thanh toán lương cho lái xe', err, 'Không thể ghi thanh toán.');
        },
      },
    );
  };

  const error = payout.error ? (payout.error as Error).message : null;

  return (
    <Modal
      isOpen={isOpen}
      title="Ghi thanh toán lương"
      onClose={onClose}
      onConfirm={handleSubmit}
      maxWidth={480}
      footer={
        <>
          <button className="btn btn--secondary btn--sm" onClick={onClose} disabled={payout.isPending}>
            Hủy bỏ
          </button>
          <button className="btn btn--primary btn--sm" onClick={handleSubmit} disabled={!canSubmit}>
            {payout.isPending ? 'Đang ghi...' : 'Ghi nhận'}
          </button>
        </>
      }
    >
      <div className="commission-form">
        {error && (
          <div className="commission-form__error" role="alert">{error}</div>
        )}
        <UuiSelectField
          id="payout-driver"
          label="Lái xe"
          required
          value={form.driverId === null || form.driverId === undefined ? '' : String(form.driverId)}
          onChange={e => setForm(f => ({ ...f, driverId: e.target.value === '' ? '' : Number(e.target.value) }))}
          options={[{ value: '', label: '— Chọn lái xe —' }, ...sortedDrivers.map(d => ({ value: String(d.id), label: driverOptionLabel(d, sortedDrivers) }))]}
          wrapperClassName="field commission-form__field--full"
        />
        {selectedDriverId !== null && (
          <div
            className="field commission-form__field--full"
            role="status"
            aria-label={`Tình hình thanh toán lương kỳ ${periodLabel} — lương kỳ này và số tích lũy mọi kỳ`}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--text-data-size)', color: 'var(--fg-2)' }}
          >
            <strong style={{ fontSize: 'var(--text-body-size)', color: 'var(--fg-1)' }}>
              Tình hình thanh toán lương · kỳ lương {periodLabel}
            </strong>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span>Lương đã xác nhận (kỳ {periodLabel})</span>
              <strong>{confirmedNet !== null ? formatCurrency(confirmedNet) : 'Chưa xác nhận'}</strong>
            </div>
            {confirmedNet !== null && confirmedAdjustment !== 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, paddingLeft: 12 }}>
                <span>trong đó điều chỉnh kỳ</span>
                <span>{formatCurrency(confirmedAdjustment)}</span>
              </div>
            )}
            {/* SIL-1478 — sổ cái DRIVER là sổ chạy: các số bên dưới là TÍCH LŨY
                qua mọi kỳ lương, không thuộc riêng kỳ đang mở. */}
            <div style={{ fontWeight: 600, color: 'var(--fg-1)', paddingTop: 2 }}>
              Số TÍCH LŨY — mọi kỳ lương đến hôm nay
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span>Đã thanh toán (tích lũy)</span>
              <strong>{formatCurrency(paidTotal)}</strong>
            </div>
            {payoutRows.slice(0, 5).map((entry) => (
              <div
                key={entry.id}
                style={{ display: 'flex', justifyContent: 'space-between', gap: 12, paddingLeft: 12, overflow: 'hidden' }}
              >
                <span style={{ whiteSpace: 'nowrap' }}>
                  • {new Date(entry.timestamp).toLocaleDateString('vi-VN')} · kỳ lương {payoutPeriodLabel(entry.timestamp.slice(0, 10), periodRanges)}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {formatCurrency(entry.debit)}{entry.note ? ` · ${entry.note}` : ''}
                </span>
              </div>
            ))}
            {payoutRows.length > 5 && <div style={{ paddingLeft: 12 }}>+{payoutRows.length - 5} khoản khác (tích lũy)</div>}
            <div
              style={{
                display: 'flex', justifyContent: 'space-between', gap: 12,
                borderTop: '1px solid var(--border, rgba(128,128,128,0.35))', paddingTop: 4,
              }}
            >
              <span>Còn được thanh toán (tích lũy)</span>
              <strong style={{ color: 'var(--fg-1)' }}>{payableUnknown ? '—' : formatCurrency(payable)}</strong>
            </div>
            {/* SIL-1485 (FIN-05) — chưa xác minh được số dư thì không nhận thanh
                toán;0 ₫ phải là số thật, không phải giá trị mặc định khi đang tải. */}
            {payableUnknown && (
              <div role="status" style={{ fontWeight: 600, color: 'var(--fg-1)', paddingTop: 2 }}>
                Chưa xác minh được số dư còn phải trả — chưa thể ghi thanh toán.
              </div>
            )}
            {/* SIL-1493 (UX-07) — không thanh toán được thì nói rõ LÝ DO và bước
                lương tiếp theo (xác nhận / chốt kỳ) thay vì chỉ cảnh báo "vượt sẽ
                bị từ chối"; kỳ "Chưa xác nhận" cấm chi bất kể số dư tích lũy. */}
            {ledger.data !== undefined && (payable <= 0 || confirmedNet === null) && (
              <div role="status" style={{ fontWeight: 600, color: 'var(--fg-1)', paddingTop: 2 }}>
                {payable <= 0
                  ? (confirmedNet === null
                      ? `Không có khoản được thanh toán (còn ${formatCurrency(payable)}) — kỳ lương ${periodLabel} chưa xác nhận. Bước tiếp theo: xác nhận bảng lương kỳ ${periodLabel}, sau đó chốt kỳ, rồi mới ghi thanh toán.`
                      : `Không còn khoản được thanh toán (còn ${formatCurrency(payable)}) — không thể ghi thêm thanh toán.`)
                  : `Kỳ lương ${periodLabel} chưa xác nhận — chưa thể ghi thanh toán. Bước tiếp theo: xác nhận bảng lương kỳ ${periodLabel}, sau đó chốt kỳ, rồi mới ghi thanh toán.`}
              </div>
            )}
            <div>
              Số dư trên sổ cái DRIVER: lương đã xác nhận được ghi có khi xác nhận bảng lương, mỗi
              khoản thanh toán ghi nợ. "Đã thanh toán" và "Còn được thanh toán" là số TÍCH LŨY qua
              mọi kỳ lương — không riêng kỳ {periodLabel}; kỳ lương đích của từng khoản theo ngày chi.
              Khoản vượt số dư còn lại sẽ bị từ chối.
            </div>
          </div>
        )}
        <div className="field">
          <label htmlFor="payout-amount">Số tiền <span className="req" aria-hidden="true">*</span></label>
          <NumberField
            id="payout-amount"
            grouped
            placeholder="Ví dụ: 5000000"
            value={form.amount === '' ? '' : Number(form.amount)}
            onChange={n => setForm(f => ({ ...f, amount: n === '' ? '' : String(n) }))}
          />
          {overLimit && (
            <div className="commission-form__error" role="note">Số tiền vượt quá giới hạn tối đa 1 tỷ ₫.</div>
          )}
          {overBalance && (
            <div className="commission-form__error" role="alert">
              Số tiền vượt số dư còn phải trả (còn {formatCurrency(payable)}) — khoản ghi bị từ chối.
            </div>
          )}
        </div>
        <UuiSelectField
          id="payout-method"
          label="Phương thức"
          required
          value={form.method}
          onChange={e => setForm(f => ({ ...f, method: e.target.value as 'CASH' | 'BANK' }))}
          options={[{ value: 'CASH', label: 'Tiền mặt' }, { value: 'BANK', label: 'Chuyển khoản' }]}
          wrapperClassName="field"
        />
        <UuiSelectField
          id="payout-treasury"
          label="Quỹ chi"
          required
          value={form.treasuryAccountId}
          onChange={e => setForm(f => ({ ...f, treasuryAccountId: e.target.value }))}
          options={[
            { value: '', label: '— Chọn quỹ chi —' },
            ...(catalog.data?.accounts ?? []).map(a => ({ value: String(a.id), label: a.name })),
          ]}
          wrapperClassName="field commission-form__field--full"
        />
        <div className="field">
          <label htmlFor="payout-reference">Số tham chiếu chi (tuỳ chọn)</label>
          <input
            id="payout-reference"
            className="input"
            type="text"
            maxLength={160}
            placeholder={`Mặc định: LUONG-${form.payoutDate}`}
            value={form.physicalReference}
            onChange={e => setForm(f => ({ ...f, physicalReference: e.target.value }))}
          />
        </div>
        <div className="field">
          <label htmlFor="payout-date">Ngày thanh toán <span className="req" aria-hidden="true">*</span></label>
          <DateInput
            id="payout-date"
            className="input"
            value={form.payoutDate}
            onChange={(value) => setForm(f => ({ ...f, payoutDate: value }))}
          />
          {/* SIL-1478 — kỳ lương đích của khoản chi follow ngày thanh toán
              (cùng luật ghi nhận với bucket backend), nói trước khi gửi. */}
          {/^\d{4}-\d{2}-\d{2}$/.test(formDay) && (
            <p id="payout-period-hint" style={{ fontSize: 'var(--text-caption-size)', lineHeight: 1.35, color: 'var(--fg-3)', marginTop: 4 }}>
              Kỳ lương đích của khoản chi này: kỳ lương {payoutPeriodLabel(formDay, periodRanges)} — theo ngày thanh toán.
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="payout-note">Ghi chú (tuỳ chọn)</label>
          <input
            id="payout-note"
            className="input"
            type="text"
            maxLength={500}
            placeholder="Ví dụ: Tạm ứng tháng lương"
            value={form.note}
            onChange={e => setForm(f => ({ ...f, note: e.target.value }))}
          />
        </div>
      </div>
    </Modal>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
