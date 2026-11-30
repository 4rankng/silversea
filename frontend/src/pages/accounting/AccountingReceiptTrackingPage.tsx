// SIL-1465 (CR-012 CR12-04) — THEO DÕI PHIẾU THU. The board follows the
// theo-dõi-hóa-đơn structure (PageHeader + Xuất Excel, SummaryRail, FilterBar
// with search + DateRangeFields + presets, qk-keyed useQuery, dense
// record-table): one row per phiếu-thu cost lane (OPS wallet, phoi-phieu,
// expense-accounting, trip expenses), defaulting to "Chờ đổi HĐ".
//
// The one write is [Đổi sang Hóa đơn]: a row carrying a phiếu thu gets its
// official invoice number (V17 — a duplicate invoice refuses with 409 and the
// server's Vietnamese message surfaces inline), converting it to "Đã đổi HĐ".
// After a convert the board query AND the source surfaces (phoi-phieu rows,
// the Ops wallet) invalidate so every Số-HĐ cell syncs by refetch.

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileOutput } from 'lucide-react';
import { Btn, Modal, PageHeader } from '../../components/UI';
import { FilterDropdown } from '../../components/FilterDropdown';
import { DateRangeFields, DateRangePresets, DateRangePresetSelect, type DateRangePreset, type DateRangeValue } from '../../design-system/forms/DateRangeFields';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import { DateInput } from '../../design-system/forms/DateInput';
import { downloadCSV } from '../../lib/csv';
import { convertReceiptTracking, listReceiptTracking, type ReceiptTrackingRow } from '../../api/receiptTrackingClient';
import { qk } from '../../api/keys';
import { useCatalogs } from '../../hooks/useCatalogs';
import { businessDateISO, formatISODate, formatMoney } from '../../lib/format';
import { EmptyState, FilterBar, SummaryRail, useDebouncedValue } from '../../design-system';
import { SkeletonTable } from '../../components/shared/Skeleton';
import { usePeriodRange } from '../../hooks/usePeriodRange';
import '../../styles/record-table.css';
import '../../styles/operational-table-typography.css';

const CHO_DOI_LABEL = 'Chờ đổi HĐ';
const DA_DOI_LABEL = 'Đã đổi HĐ';

/** The page's status vocabulary, shared by the Trạng thái cell, the Excel
 *  export and the tests — one spelling law for both buckets. */
export function statusLabel(status: ReceiptTrackingRow['status']): string {
  return status === 'DA_DOI' ? DA_DOI_LABEL : CHO_DOI_LABEL;
}

/** Row source lane → the Loại-chi-phí cell's origin tag, so kế toán sees
 *  WHERE a phiếu-thu khoản was entered without leaving the board. */
const SOURCE_KIND_LABELS: Record<ReceiptTrackingRow['sourceKind'], string> = {
  OPS: 'Chi phí Ops',
  TRIP: 'Chi phí chuyến',
  EXPENSE: 'Chi phí kế toán',
  DRIVER: 'Chi phí lái xe',
};

/** Same period presets as theo-dõi-hóa-đơn (Tháng này / Tháng trước / Quý này),
 *  computed from the Vietnam business date. Day 0 of month INDEX m is the last
 *  day of calendar month m — the off-by-one the invoice board already fixed. */
export function buildReceiptPeriodPresets(today = businessDateISO()): DateRangePreset[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const last = (y2: number, m2: number) => new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  const iso = (yy: number, mm: number, dd: number) => `${String(yy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  return [
    { id: 'this-month', label: 'Tháng này', range: () => ({ from: iso(y, m, 1), to: today }) },
    { id: 'last-month', label: 'Tháng trước', range: () => {
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      return { from: iso(py, pm, 1), to: iso(py, pm, last(py, pm)) };
    } },
    { id: 'this-quarter', label: 'Quý này', range: () => {
      const qStart = Math.floor((m - 1) / 3) * 3 + 1;
      return { from: iso(y, qStart, 1), to: today };
    } },
  ];
}

/** Σ over the rows currently on screen (same screen-truth law as the invoice
 *  board's totals): count, money and the two status buckets. */
export function computeReceiptTotals(rows: ReadonlyArray<Pick<ReceiptTrackingRow, 'amount' | 'status'>>): {
  count: number;
  amount: number;
  choDoiCount: number;
  daDoiCount: number;
} {
  let amount = 0;
  let choDoiCount = 0;
  let daDoiCount = 0;
  for (const row of rows) {
    amount += Number(row.amount) || 0;
    if (row.status === 'DA_DOI') daDoiCount += 1; else choDoiCount += 1;
  }
  return { count: rows.length, amount, choDoiCount, daDoiCount };
}

/** Convert dialog: Số hóa đơn chính thức (required — the V17 duplicate 409
 *  lands here as the server's inline message), Ngày hóa đơn + Ghi chú optional. */
function ConvertInvoiceDialog({ row, onClose, onConverted }: {
  row: ReceiptTrackingRow;
  onClose: () => void;
  onConverted: () => void;
}) {
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: () => convertReceiptTracking({
      sourceKind: row.sourceKind,
      sourceId: row.sourceId,
      invoiceNumber: invoiceNumber.trim(),
      invoiceDate: invoiceDate || null,
      note: note.trim() || null,
    }),
    onSuccess: () => {
      setError(null);
      onConverted();
    },
    onError: (cause: Error) => setError(cause.message || 'Không đổi được sang hóa đơn. Vui lòng thử lại.'),
  });
  const canSubmit = invoiceNumber.trim() !== '' && !mutation.isPending;
  return (
    <Modal isOpen title="Đổi sang Hóa đơn" onClose={() => { if (!mutation.isPending) onClose(); }} maxWidth={480}>
      <form
        className="receipt-convert-form"
        onSubmit={(event) => { event.preventDefault(); if (canSubmit) mutation.mutate(); }}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <p style={{ margin: 0, fontSize: 'var(--text-body-size)', color: 'var(--fg-2)' }}>
          {row.feeLabel} · {formatMoney(Number(row.amount))} ₫{row.receiptNumber ? ` · Phiếu thu ${row.receiptNumber}` : ''}
        </p>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Số hóa đơn chính thức *
          <input
            className="input"
            value={invoiceNumber}
            required
            autoFocus
            maxLength={100}
            aria-label="Số hóa đơn chính thức"
            placeholder="Ví dụ: HD-2026-0001"
            onChange={(event) => setInvoiceNumber(event.target.value)}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Ngày hóa đơn
          <DateInput className="input" value={invoiceDate} onChange={setInvoiceDate} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Ghi chú
          <input
            className="input"
            value={note}
            maxLength={500}
            aria-label="Ghi chú đổi hóa đơn"
            placeholder="Ghi chú thêm…"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        {/* V17 — the server refuses a duplicate invoice with 409 and a
            Vietnamese message; it surfaces inline so kế toán fixes the number
            in place instead of losing the dialog. */}
        {error && <p role="alert" style={{ margin: 0, color: 'var(--danger, #b42318)' }}>{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Btn variant="ghost" size="sm" type="button" disabled={mutation.isPending} onClick={onClose}>Hủy</Btn>
          <Btn variant="primary" size="sm" type="submit" disabled={!canSubmit} icon={<FileOutput size={14} />}>
            {mutation.isPending ? 'Đang đổi…' : 'Đổi sang Hóa đơn'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

/** The phiếu-thu chip: a small amber badge naming the document kind while the
 *  invoice is still pending ("chờ đổi"). Same chip the phoi-phieu cell, the
 *  Ops accountant board and the debit-merge grid wear. */
export function ReceiptChip({ pending = true }: { pending?: boolean }) {
  return (
    <span
      title="Chờ đổi hóa đơn"
      style={{
        display: 'inline-block',
        padding: '1px 6px',
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: '16px',
        whiteSpace: 'nowrap',
        background: pending ? '#fef3c7' : 'var(--bg-2, #f3f4f6)',
        color: pending ? '#92400e' : 'var(--fg-3, #6b7280)',
        border: '1px solid',
        borderColor: pending ? '#fcd34d' : 'var(--border, #e5e7eb)',
      }}
    >
      Phiếu thu
    </span>
  );
}

export default function AccountingReceiptTrackingPage() {
  const queryClient = useQueryClient();
  const periodRange = usePeriodRange();
  const initialPeriod = useMemo(() => ({ from: periodRange.from, to: periodRange.to }), [periodRange.from, periodRange.to]);
  const periodPresets = useMemo(() => buildReceiptPeriodPresets(), []);
  const [period, setPeriod] = useState<DateRangeValue>(initialPeriod);
  const [status, setStatus] = useState('CHO_DOI');
  const [customerId, setCustomerId] = useState('');
  // The search rides the wire (q over Bill/Cont/Số phiếu thu), so the input
  // is debounced — one query per settled term, never per keystroke.
  const [searchInput, setSearchInput] = useState('');
  const search = useDebouncedValue(searchInput, 300);
  // The server contract carries no payer param — the người-chi filter narrows
  // the served rows client-side (same secondary-filter shape as the invoice
  // board's supplier dropdown).
  const [payer, setPayer] = useState('');
  const [convertRow, setConvertRow] = useState<ReceiptTrackingRow | null>(null);
  const { from, to } = period;

  const query = useQuery({
    queryKey: qk.receiptTracking.list(from, to, status, customerId, search.trim()),
    queryFn: () => listReceiptTracking({ from, to, status, customerId: customerId || undefined, q: search.trim() || undefined }),
  });
  const rows = useMemo(() => query.data?.rows ?? [], [query.data]);
  const payerOptions = useMemo(
    () => [...new Set(rows.map((row) => row.payerName?.trim()).filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b, 'vi')),
    [rows],
  );
  const filtered = useMemo(() => rows.filter((row) => {
    if (payer && row.payerName?.trim() !== payer) return false;
    return true;
  }), [rows, payer]);
  const totals = computeReceiptTotals(filtered);

  const catalogQuery = useCatalogs();
  const customerOptions = useMemo(
    () => (catalogQuery.data?.customers ?? []).map((customer) => ({ value: String(customer.id), label: customer.shortName || customer.name })),
    [catalogQuery.data],
  );

  // The period is a query condition (card 20261002_285 law): "applied" means
  // it differs from the seeded default, never merely non-empty.
  const periodChanged = period.from !== initialPeriod.from || period.to !== initialPeriod.to;
  const clearFilters = () => {
    setPeriod(initialPeriod);
    setStatus('CHO_DOI');
    setCustomerId('');
    setSearchInput('');
    setPayer('');
  };
  const hasActiveFilters = Boolean(periodChanged || status !== 'CHO_DOI' || customerId || search.trim() || payer);
  const secondaryCount = (customerId ? 1 : 0) + (payer ? 1 : 0);
  const resetSecondary = () => { setCustomerId(''); setPayer(''); };
  const presetNode = <DateRangePresets presets={periodPresets} value={period} onChange={setPeriod} ariaLabel="Kỳ theo dõi nhanh" />;
  const presetDialogNode = <DateRangePresetSelect presets={periodPresets} value={period} onChange={setPeriod} ariaLabel="Kỳ theo dõi nhanh" />;

  const invalidateAll = () => {
    // The board itself + the source surfaces the lanes live on: phoi-phieu
    // rows and the whole Ops wallet tree. Numbers sync on the next read —
    // and trivially after F5.
    void queryClient.invalidateQueries({ queryKey: qk.receiptTracking.all });
    void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll });
    void queryClient.invalidateQueries({ queryKey: qk.ops.root });
  };

  const exportExcel = () => {
    // The sheet carries exactly the CURRENT filtered rows, one row per lane.
    const headers = ['STT', 'Ngày chi', 'Khách hàng', 'Số Bill/Booking', 'Số container', 'Loại chi phí', 'Số tiền', 'Số phiếu thu', 'Người chi / Bộ phận', 'Số hóa đơn', 'Ngày hóa đơn', 'Trạng thái'];
    const body = filtered.map((row, index) => [
      index + 1,
      row.spentAt ? formatISODate(row.spentAt) : '',
      row.customerShortName ?? row.customerName ?? '',
      row.billBooking ?? '',
      row.containerNo ?? '',
      row.feeLabel,
      Number(row.amount) || 0,
      row.receiptNumber ?? '',
      row.payerName ?? '',
      row.invoiceNumber ?? '',
      // Empty dates export BLANK cells — the screen's '—' face is a display
      // face, never sheet data.
      row.invoiceDate ? formatISODate(row.invoiceDate) : '',
      statusLabel(row.status),
    ]);
    void downloadCSV('theo-doi-phieu-thu.xlsx', headers, body, {
      title: 'THEO DÕI PHIẾU THU',
      subtitle: `Kỳ ${formatISODate(from)} - ${formatISODate(to)}`,
    });
  };

  return (
    <div className="receipt-tracking-page data-workspace">
      <PageHeader
        title="Theo dõi phiếu thu"
        action={(
          <Btn variant="secondary" size="sm" icon={<Download size={14} />} onClick={exportExcel}>Xuất Excel</Btn>
        )}
      />

      <SummaryRail
        ariaLabel="Tổng cộng theo kỳ"
        items={[
          { label: 'Số khoản chi', value: String(totals.count) },
          { label: 'Tổng số tiền', value: `${formatMoney(totals.amount)} ₫` },
          { label: 'Chờ đổi HĐ', value: String(totals.choDoiCount), tone: totals.choDoiCount > 0 ? 'warning' : undefined },
          { label: 'Đã đổi HĐ', value: String(totals.daDoiCount) },
        ]}
      />

      <FilterBar
        search={{
          value: searchInput,
          onChange: setSearchInput,
          placeholder: 'Số Bill, Số container, Số phiếu thu…',
          ariaLabel: 'Tìm theo số Bill, số container, số phiếu thu',
        }}
        presets={presetNode}
        actions={(
          <Btn variant="ghost" size="sm" disabled={!hasActiveFilters} onClick={clearFilters}>Xóa lọc</Btn>
        )}
      >
        <DateRangeFields
          id="rt-period"
          ariaLabel="Kỳ theo dõi"
          size="sm"
          from={period.from}
          to={period.to}
          onChange={setPeriod}
        />
        <UuiSelectField
          label="Trạng thái"
          hideLabel
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          options={[
            { value: 'CHO_DOI', label: `Trạng thái: ${CHO_DOI_LABEL}` },
            { value: 'DA_DOI', label: `Trạng thái: ${DA_DOI_LABEL}` },
            { value: '', label: 'Trạng thái: tất cả' },
          ]}
        />
        <FilterDropdown
          count={secondaryCount}
          ariaLabel="Bộ lọc"
          dialogLabel="Bộ lọc phiếu thu"
          presets={presetDialogNode}
          onReset={resetSecondary}
        >
          <UuiSelectField
            label="Khách hàng"
            hideLabel
            value={customerId}
            onChange={(event) => setCustomerId(event.target.value)}
            options={[{ value: '', label: 'Khách hàng: tất cả' }, ...customerOptions]}
          />
          <UuiSelectField
            label="Người chi / Bộ phận"
            hideLabel
            value={payer}
            onChange={(event) => setPayer(event.target.value)}
            options={[{ value: '', label: 'Người chi: tất cả' }, ...payerOptions.map((name) => ({ value: name, label: name }))]}
          />
        </FilterDropdown>
      </FilterBar>

      {query.isPending && <SkeletonTable rows={8} cols={7} />}

      {!query.isPending && query.isError && (
        <p className="invoice-tracking-alert" role="alert">Không tải được dữ liệu. Vui lòng thử lại.</p>
      )}

      {!query.isPending && !query.isError && filtered.length === 0 && (
        <EmptyState
          variant="compact"
          context="finance"
          title="Không có khoản phiếu thu nào trong kỳ đã chọn"
          description={hasActiveFilters ? undefined : 'Khoản chi tích "Phiếu thu" sẽ tự xuất hiện ở đây ở trạng thái Chờ đổi HĐ.'}
          action={hasActiveFilters ? <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>Xóa bộ lọc</button> : undefined}
        />
      )}

      {!query.isPending && !query.isError && filtered.length > 0 && (
        <div className="record-table-wrap record-table-wrap--scroll record-table-wrap--table">
          <table className="record-table ops-table record-table--dense" style={{ minWidth: 1560 }}>
            <thead>
              <tr>
                <th style={{ width: 44 }}>STT</th>
                <th>Ngày chi</th>
                <th>Khách hàng</th>
                <th>Số Bill/Booking</th>
                <th>Số container</th>
                <th>Loại chi phí</th>
                <th className="num">Số tiền</th>
                <th>Số phiếu thu</th>
                <th>Người chi / Bộ phận</th>
                <th>Số hóa đơn</th>
                <th>Ngày hóa đơn</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row, index) => (
                <tr key={`${row.sourceKind}-${row.sourceId}`}>
                  <td data-label="STT">{index + 1}</td>
                  <td data-label="Ngày chi">{formatISODate(row.spentAt)}</td>
                  {/* shortName on the grid, FULL name on the tooltip. */}
                  <td data-label="Khách hàng" title={row.customerName ?? undefined}>
                    {row.customerShortName ?? row.customerName ?? '—'}
                  </td>
                  <td data-label="Số Bill/Booking"><span className="record-table__reference">{row.billBooking ?? '—'}</span></td>
                  <td data-label="Số container"><span className="record-table__reference">{row.containerNo ?? '—'}</span></td>
                  <td data-label="Loại chi phí">
                    {row.feeLabel}
                    <span style={{ display: 'block', color: 'var(--text-muted, #6b7280)', fontSize: 12 }}>{SOURCE_KIND_LABELS[row.sourceKind]}</span>
                  </td>
                  <td data-label="Số tiền" className="num">{`${formatMoney(Number(row.amount) || 0)} ₫`}</td>
                  <td data-label="Số phiếu thu">{row.receiptNumber ?? '—'}</td>
                  <td data-label="Người chi / Bộ phận">{row.payerName ?? '—'}</td>
                  <td data-label="Số hóa đơn">
                    {/* Chờ đổi → the amber chip names the pending document;
                        after the convert the real invoice number reads here. */}
                    {row.invoiceNumber
                      ? <span className="record-table__reference">{row.invoiceNumber}</span>
                      : (row.status === 'CHO_DOI' ? <ReceiptChip /> : '—')}
                  </td>
                  <td data-label="Ngày hóa đơn">{formatISODate(row.invoiceDate)}</td>
                  <td data-label="Trạng thái">{statusLabel(row.status)}</td>
                  <td data-label="Thao tác">
                    {row.status === 'CHO_DOI' && (
                      <Btn variant="secondary" size="sm" icon={<FileOutput size={13} />} onClick={() => setConvertRow(row)}>
                        Đổi sang Hóa đơn
                      </Btn>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {convertRow && (
        <ConvertInvoiceDialog
          row={convertRow}
          onClose={() => setConvertRow(null)}
          onConverted={() => {
            setConvertRow(null);
            invalidateAll();
          }}
        />
      )}
    </div>
  );
}
