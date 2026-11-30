import { useEffect, useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { TxnType, statementReconciliation } from '@tingting/shared';
import type { CustomerStatement } from '@tingting/shared';
import { api } from '../../lib/api';
import { DateRangeFields, EmptyState, FilterBar } from '../../design-system';
import { SortHeader } from '../../components/shared/SortHeader';
import { nextTableSort, sortClientSide, type TableSortState } from '../../lib/table-sort';
import { useCustomerPortalScope } from './CustomerPortalScope';
import '../../styles/record-table.css';
import '../../styles/operational-table-typography.css';
import './PortalPages.css';
import { formatMoney, formatDate } from '../../lib/format';

function queryFor(dateFrom: string, dateTo: string, format?: 'xlsx' | 'pdf', customerId?: number | null) {
  const query = new URLSearchParams();
  if (dateFrom) query.set('dateFrom', dateFrom);
  if (dateTo) query.set('dateTo', dateTo);
  if (format) query.set('format', format);
  if (customerId != null) query.set('customerId', String(customerId));
  return query.toString() ? `?${query}` : '';
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function formatIsoDisplayDate(value: string | null | undefined): string {
  if (!value) return '—';
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}/${month}/${year}` : '—';
}

export default function PortalStatementPage() {
  const { selectedCustomerId, ready: customerScopeReady } = useCustomerPortalScope();
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [appliedRange, setAppliedRange] = useState({ dateFrom: '', dateTo: '' });
  // SIL-1446 — an invalid visible draft (e.g. inverted from/to) never emits,
  // so exports would silently run on the last applied period while the fields
  // show another range: gate the exports on the draft's real validity.
  const [draftValid, setDraftValid] = useState(true);
  const [sort, setSort] = useState<TableSortState | null>(null);
  const [data, setData] = useState<CustomerStatement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!customerScopeReady) return;
    let active = true;
    setLoading(true);
    setError(null);
    setExportError(null);
    api.get<CustomerStatement>(
      `/portal/statement${queryFor(appliedRange.dateFrom, appliedRange.dateTo, undefined, selectedCustomerId)}`,
    )
      .then((response) => { if (active) setData(response); })
      .catch(() => { if (active) setError('Không thể tải sao kê công nợ. Vui lòng thử lại.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [appliedRange, customerScopeReady, retryKey, selectedCustomerId]);

  const exportStatement = async (format: 'xlsx' | 'pdf') => {
    setExporting(true);
    setExportError(null);
    try {
      const path = `/portal/statement/export${queryFor(
        appliedRange.dateFrom,
        appliedRange.dateTo,
        format,
        selectedCustomerId,
      )}`;
      if (format === 'xlsx') {
        triggerDownload(await api.getBlob(path), 'sao-ke-cong-no.xlsx');
      } else {
        triggerDownload(await api.getBlob(path), 'sao-ke-cong-no.pdf');
      }
    } catch {
      setExportError('Không thể xuất sao kê. Vui lòng thử lại.');
    } finally {
      setExporting(false);
    }
  };

  const summary = data?.periodSummary;
  // Full statement arrives in one unpaginated response, so sorting happens
  // client-side. Only Ngày and Nội dung are sortable: the money columns and
  // Số dư are a running ledger — reordering rows by amount would strip the
  // balance column of its meaning. Empty sort state keeps the server's
  // chronological order (newest-first statement rows) untouched.
  const rows = useMemo(
    () => sortClientSide(data?.ledgerRows ?? [], sort, {
      timestamp: (row) => row.timestamp,
      note: (row) => row.note || row.tripCode || row.txnType,
    }, (a, b) => a.id - b.id),
    [data?.ledgerRows, sort],
  );
  const applySort = (key: string) => setSort((current) => nextTableSort(current, key));
  const openingBalance = Number(summary?.openingBalance ?? 0);
  // SIL-1444 — two distinct metrics (Folio §6.2): "dư nợ phải thu" and "tiền
  // thu chưa phân bổ" get their own labels and the ending balance carries its
  // reconciliation (phép đối chiếu). The band above closes over the same rows
  // as the table, so its closing IS the table's last balance.
  const debtOutstanding = Number(data?.totalOutstanding ?? 0);
  const unappliedCash = Number(data?.unappliedCash ?? 0);
  // One computation for "Số dư cuối kỳ" and its reconciliation bridge:
  // computePeriodSummary's closingBalance (same rows as the table);
  // statementClosingBalance keeps the absent-summary fallback identical on
  // web, PDF and XLSX — the statement's own row metric — so no surface can
  // fall back to a second metric. Round 3 (QA #13177): the receivable
  // snapshot and the ledger closing can disagree, so the bridge carries the
  // derived reconciling item "Chênh lệch đối chiếu" — the printed equation
  // is true by construction and snapshot drift stays visible as its own
  // number, never refitted into either metric.
  const reconciliation = statementReconciliation({
    totalOutstanding: debtOutstanding,
    unappliedCash,
    closingBalance: summary?.closingBalance,
    ledgerRows: data?.ledgerRows,
  });
  const closingBalance = reconciliation.closingBalance;
  const reconcilingDifference = reconciliation.difference;
  const differenceOperator = reconcilingDifference < 0 ? '+' : '−';
  const periodActivity = Number(summary?.periodActivity ?? (closingBalance - openingBalance));
  const reconciliationLabel = `Đối chiếu: dư nợ phải thu ${formatMoney(debtOutstanding)} đồng trừ tiền thu chưa phân bổ ${formatMoney(unappliedCash)} đồng ${reconcilingDifference < 0 ? 'cộng' : 'trừ'} chênh lệch đối chiếu ${formatMoney(Math.abs(reconcilingDifference))} đồng bằng số dư cuối kỳ ${formatMoney(closingBalance)} đồng`;
  const activityOperator = periodActivity < 0 ? '−' : '+';
  // SIL-1446 — the exports always follow the APPLIED period: state it exactly
  // next to the buttons and inside the blocking notice.
  const appliedRangeLabel = appliedRange.dateFrom && appliedRange.dateTo
    ? `Từ ${formatIsoDisplayDate(appliedRange.dateFrom)} đến ${formatIsoDisplayDate(appliedRange.dateTo)}`
    : appliedRange.dateFrom
      ? `Từ ${formatIsoDisplayDate(appliedRange.dateFrom)}`
      : appliedRange.dateTo
        ? `Đến ${formatIsoDisplayDate(appliedRange.dateTo)}`
        : 'Toàn bộ lịch sử';
  const balanceEquationLabel = [
    `Số dư đầu kỳ ${formatMoney(openingBalance)} đồng`,
    `${periodActivity < 0 ? 'trừ' : 'cộng'} ${formatMoney(Math.abs(periodActivity))} đồng`,
    `bằng số dư cuối kỳ ${formatMoney(closingBalance)} đồng`,
  ].join(', ');

  return (
    <div className="portal-page">
      <header className="portal-page__header">
        <div className="portal-page__title">
          <span className="portal-page__eyebrow">Công nợ phải thu</span>
          <h1>Sao kê công nợ</h1>
          <p>Đối chiếu số dư, các khoản phát sinh và thanh toán theo từng thời kỳ.</p>
        </div>
        <div className="portal-page__headline-stat" aria-label="Dư nợ phải thu hiện tại">
          <span>Dư nợ phải thu</span>
          <strong>{loading || error || !data ? '—' : `${formatMoney(Number(data.totalOutstanding))} ₫`}</strong>
          <small>{loading || error ? 'Tài khoản đang xem' : data?.customer.name ?? 'Tài khoản đang xem'}</small>
        </div>
      </header>

      <div className="portal-panel">
        <div className="portal-panel__heading">
          <div><span>Khoảng thời gian</span><h2>Lọc và xuất sao kê</h2></div>
          <strong>{appliedRange.dateFrom || appliedRange.dateTo ? `Kỳ đã áp dụng: ${appliedRangeLabel}` : 'Toàn bộ lịch sử'}</strong>
        </div>
        {/* One bar, app-wide (card 20260927_152): the from/to group is the
            shared `DateRangeFields` and `Áp dụng kỳ` + the exports ride the
            bar's actions slot. The form stays the submit boundary: Enter in
            either date field still applies the period. */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setAppliedRange({ dateFrom, dateTo });
          }}
        >
          <FilterBar
            actions={(
              <>
                <button type="submit" className="portal-button portal-button--primary" disabled={loading}>Áp dụng kỳ</button>
                <button type="button" className="portal-button" disabled={exporting || loading || Boolean(error) || !data || !draftValid} onClick={() => void exportStatement('xlsx')}><Download size={16} /> XLSX</button>
                <button type="button" className="portal-button" disabled={exporting || loading || Boolean(error) || !data || !draftValid} onClick={() => void exportStatement('pdf')}><Printer size={16} /> PDF</button>
              </>
            )}
          >
            <DateRangeFields
              id="portal-statement-date-range"
              ariaLabel="Khoảng ngày sao kê"
              from={dateFrom}
              to={dateTo}
              onChange={(next) => {
                setDateFrom(next.from);
                setDateTo(next.to);
              }}
              onValidityChange={setDraftValid}
            />
          </FilterBar>
        </form>

        {!draftValid && (
          <div className="portal-notice portal-notice--error" role="alert">
            Khoảng ngày đang nhập không hợp lệ — bản xuất bị chặn để tránh xuất nhầm phạm vi. Sửa hoặc xóa khoảng ngày; bản xuất luôn theo kỳ đã áp dụng: {appliedRangeLabel}.
          </div>
        )}

        {exportError && <div className="portal-notice portal-notice--error" role="alert">{exportError}</div>}
        {loading ? (
          <div className="portal-state" role="status">Đang tải sao kê…</div>
        ) : error ? (
          <div className="portal-state portal-state--error" role="alert">
            <div>
              <p>{error}</p>
              <button type="button" className="portal-button" aria-label="Thử lại sao kê" onClick={() => setRetryKey(value => value + 1)}>Thử lại</button>
            </div>
          </div>
        ) : !data ? (
          <EmptyState context="finance" title="Chưa có dữ liệu sao kê" />
        ) : (
          <>
            <div className="portal-balance-equation" aria-label={balanceEquationLabel}>
              <div><span>Số dư đầu kỳ</span><strong>{`${formatMoney(openingBalance)} ₫`}</strong></div>
              <span className="portal-balance-equation__operator" aria-hidden="true">{activityOperator}</span>
              <div><span>Phát sinh trong kỳ</span><strong>{`${formatMoney(Math.abs(periodActivity))} ₫`}</strong></div>
              <span className="portal-balance-equation__operator" aria-hidden="true">=</span>
              <div className="portal-balance-equation__result"><span>Số dư cuối kỳ</span><strong>{`${formatMoney(closingBalance)} ₫`}</strong></div>
            </div>
            {/* SIL-1444 — phép đối chiếu: the two metrics, labelled apart, bridge to the ending balance the table shows. Round 3 (QA #13177): the derived "Chênh lệch đối chiếu" term keeps the equation true whenever the receivable snapshot and the ledger closing disagree. */}
            <div className="portal-balance-equation portal-balance-equation--recon" aria-label={reconciliationLabel}>
              <div><span>Dư nợ phải thu</span><strong>{`${formatMoney(debtOutstanding)} ₫`}</strong></div>
              <span className="portal-balance-equation__operator" aria-hidden="true">−</span>
              <div><span>Tiền thu chưa phân bổ</span><strong>{`${formatMoney(unappliedCash)} ₫`}</strong></div>
              <span className="portal-balance-equation__operator" aria-hidden="true">{differenceOperator}</span>
              <div><span>Chênh lệch đối chiếu</span><strong>{`${formatMoney(Math.abs(reconcilingDifference))} ₫`}</strong></div>
              <span className="portal-balance-equation__operator" aria-hidden="true">=</span>
              <div className="portal-balance-equation__result"><span>Số dư cuối kỳ</span><strong>{`${formatMoney(closingBalance)} ₫`}</strong></div>
            </div>
            {data.unpaidTrips.length > 0 && (
              <section className="portal-due-list" aria-labelledby="portal-due-list-title">
                <div className="portal-due-list__heading">
                  <div>
                    <span>Cần theo dõi</span>
                    <h2 id="portal-due-list-title">Các khoản chưa thanh toán</h2>
                  </div>
                  <strong>{data.unpaidTrips.length} khoản</strong>
                </div>
                {data.unpaidTrips.map((trip) => (
                  <article key={trip.tripId} className="portal-due-row">
                    <div>
                      <strong>{trip.note || 'Chuyến chưa có mã'}</strong>
                      <span>{`${formatMoney(trip.outstanding)} ₫`} còn phải thanh toán</span>
                    </div>
                    <div>
                      <span>Ngày theo hợp đồng</span>
                      <strong>{formatIsoDisplayDate(trip.originalDueDate)}</strong>
                    </div>
                    <div>
                      <span>Ngày xử lý</span>
                      <strong>{formatIsoDisplayDate(trip.processingDueDate)}</strong>
                      {trip.dueDateAdjusted && <small>Đã chuyển sang ngày làm việc tiếp theo</small>}
                    </div>
                  </article>
                ))}
              </section>
            )}
            {rows.length === 0 ? (
              <EmptyState context="finance" title="Không có phát sinh trong khoảng thời gian này" />
            ) : (
              <section className="portal-ledger" aria-labelledby="portal-ledger-title">
                <div className="portal-ledger__heading">
                  <div><span>Chi tiết giao dịch</span><h2 id="portal-ledger-title">Phát sinh công nợ</h2></div>
                  <strong>{rows.length} dòng</strong>
                </div>
                <div className="record-table-wrap">
                  <table className="record-table ops-table portal-table">
                    <thead><tr><SortHeader label="Ngày" sortKey="timestamp" sort={sort} onSortChange={applySort} /><SortHeader label="Nội dung" sortKey="note" sort={sort} onSortChange={applySort} /><th className="num">Ghi nợ</th><th className="num">Thanh toán</th><th className="num">Số dư</th></tr></thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id}>
                          <td data-label="Ngày">{formatDate(row.timestamp)}</td>
                          <td data-label="Nội dung">
                            {row.note || row.tripCode || row.txnType}
                            {/* SIL-1443 — phiếu thu code is the customer's reconciliation key (Folio §6.2): verbatim on every payment line (leading zeros and '/' untouched). */}
                            {row.txnType === TxnType.PAYMENT_RECEIVED && row.receiptId
                              ? <small className="portal-table__receipt">{row.receiptId}</small>
                              : null}
                          </td>
                          <td data-label="Ghi nợ" className="portal-table__number">{`${formatMoney(Number(row.debit ?? 0))} ₫`}</td>
                          <td data-label="Thanh toán" className="portal-table__number">{`${formatMoney(Number(row.credit ?? 0))} ₫`}</td>
                          <td data-label="Số dư" className="portal-table__number portal-table__balance">{`${formatMoney(Number(row.balance ?? 0))} ₫`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
