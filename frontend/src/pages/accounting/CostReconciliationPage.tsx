// SIL-779 — BẢNG ĐỐI SOÁT CHI PHÍ TẬP TRUNG & QUỸ CÁ NHÂN (/accounting/hoan-ung,
// spec REV2 IV.3.3.3): one table gathering every department-entered cost by
// lot (Ops khai, lái xe khai, chi phí chuyến) so kế toán can review against
// duplicates, tick [Xác nhận chi phí] / [Từ chối] with a mandatory reason, and
// fill Số hóa đơn even when Ops has not uploaded a photo yet (the invoice
// input never reads the evidence state). Below the table, each staff member's
// Quỹ cá nhân with the spec's signed warnings: '(−) Công ty phải chi hoàn trả
// thêm' when confirmed spend ran past the advance, '(+) Nhân viên phải nộp
// trả lại tiền thừa' when the advance outran the spend.
//
// The confirm action rides the EXISTING batch POST /expense-accounting/confirm
// through the row's confirmRef (ops-review law, card 20260921_10) — no forked
// confirmation path; rejection posts the dedicated /reject twin. The reads are
// the EXISTING expense-accounting list projection (cost-review service), so
// the numbers cannot fork from the books they report on.

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EXPENSE_REVIEW_PROGRESS,
  type CostReviewRow,
  type ExpenseReviewProgress,
  type ExpenseSourceRef,
} from '@tingting/shared';

import { SkeletonTable, StatusText } from '../../components/shared';
import { Money } from '../../components/shared/Money';
import { Btn, PageHeader } from '../../components/UI';
import { FilterDropdown } from '../../components/FilterDropdown';
import { DateRangeFields, EmptyState, FilterBar, Pagination, SummaryRail, UuiSelectField } from '../../design-system';
import { expenseAccountingClient } from '../../api/expenseAccountingClient';
import {
  opsReconciliationReportClient,
  opsReconciliationReportKeys,
} from '../../api/opsReconciliationReportClient';
import { qk } from '../../api/keys';
import { formatDate, formatMoney } from '../../lib/format';
import { ReconciliationDrillDownDialog } from '../../features/expense-accounting/ReconciliationDrillDownDialog';
import { useReasonPrompt } from '../../components/reason-prompt';
// The record-table base + ops-table typography: the shared table pattern
// (recipe at styles/record-table.css). Page CSS declares no table skin.
import '../../styles/record-table.css';
import '../../styles/operational-table-typography.css';
import './CostReconciliationPage.css';

const PROGRESS_LABELS: Record<ExpenseReviewProgress, string> = {
  CHUA_XAC_NHAN: 'Chưa xác nhận',
  DA_XAC_NHAN: 'Đã xác nhận',
  DA_LAP_PHIEU: 'Đã lập phiếu',
};

const SOURCE_KIND_LABELS: Record<string, string> = {
  OPS: 'Ops khai',
  DRIVER: 'Lái xe khai',
  TRIP: 'Chi phí chuyến',
};

const INVOICE_EDIT_REASON = 'Bổ sung số hóa đơn từ bảng đối soát chi phí tập trung.';

const rowKey = (row: Pick<CostReviewRow, 'sourceKind' | 'sourceId'>): string => `${row.sourceKind}:${row.sourceId}`;

function progressVariant(progress: ExpenseReviewProgress): 'warning' | 'success' | 'info' {
  return progress === 'CHUA_XAC_NHAN' ? 'warning' : progress === 'DA_XAC_NHAN' ? 'success' : 'info';
}

/** Card 071026141580 — blank feeName is the house sentinel: consumers fall
 *  back to the expense-type catalog label. SIL-806 AC3 — every Ops khai row
 *  shows its loại phí on line 1 of the CHI PHI cell; the label is shared by
 *  the row display, the reject prompt and the invoice aria-label. */
function costFeeLabel(row: Pick<CostReviewRow, 'feeName' | 'expenseTypeCode'>, typeNameByCode: Record<string, string>): string {
  return row.feeName?.trim() || typeNameByCode[row.expenseTypeCode] || '—';
}

export default function CostReconciliationPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [progress, setProgress] = useState<'' | ExpenseReviewProgress>('');
  const [payerId, setPayerId] = useState('');
  const [page, setPage] = useState(1);
  // Selection of UNCONFIRMED rows for the tick-all batch confirm.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState('');
  // SIL-1146 (a) — the Quỹ cá nhân 'Số dư quỹ' cell opens the SAME drill-down
  // the Báo cáo hoàn ứng cell opens: the transaction list that composes it.
  const [fundDrill, setFundDrill] = useState<{ staffId: number; staffName: string; cellValue: number } | null>(null);
  const queryClient = useQueryClient();
  const { prompt, dialog } = useReasonPrompt();
  const validRange = !from || !to || from <= to;

  const filters = {
    from: from || undefined,
    to: to || undefined,
    progress: progress || undefined,
    payerId: payerId ? Number(payerId) : undefined,
    page,
    limit: 100,
  };

  const costs = useQuery({
    queryKey: qk.expenseAccounting.costReview(filters),
    queryFn: () => expenseAccountingClient.costReview(filters),
  });
  const catalog = useQuery({ queryKey: qk.expenseAccounting.catalog, queryFn: expenseAccountingClient.catalog });
  // Quỹ cá nhân per staff — the same authority the Báo cáo hoàn ứng reports
  // from, scoped to the same period so the two blocks agree by construction.
  const funds = useQuery({
    queryKey: opsReconciliationReportKeys.list({ from: from || undefined, to: to || undefined }),
    queryFn: () => opsReconciliationReportClient.report({ from: from || undefined, to: to || undefined }),
  });

  const rows = costs.data?.items ?? [];
  const totals = costs.data?.totals ?? { unconfirmedAmount: 0, confirmedAmount: 0, unconfirmedCount: 0, duplicateRows: 0 };
  const fundRows = funds.data?.rows ?? [];
  const expenseTypeNameByCode: Record<string, string> = Object.fromEntries((catalog.data?.expenseTypes ?? []).map((type) => [type.code, type.name]));
  const unconfirmedRows = rows.filter((row) => row.progress === 'CHUA_XAC_NHAN');
  // QA 28/11 finding 02 — every unconfirmed row joins the confirm batch: the
  // server no longer refuses an evidence-less row (Nov 22 approval rule), so
  // an evidence filter here would only hide rows the accountant must approve.
  const selectableRows = unconfirmedRows;
  const selectedRefs = selectableRows.filter((row) => selected.has(rowKey(row))).map((row) => row.confirmRef);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.expenseAccounting.all });
    void queryClient.invalidateQueries({ queryKey: opsReconciliationReportKeys.all });
  };

  const confirmMutation = useMutation({
    mutationFn: (refs: ExpenseSourceRef[]) => expenseAccountingClient.confirm(refs),
    onSuccess: () => { setActionError(''); setSelected(new Set()); invalidate(); },
    onError: (error: Error) => setActionError(error.message),
  });
  const invoiceMutation = useMutation({
    mutationFn: (input: { ref: ExpenseSourceRef; invoiceNumber: string }) =>
      expenseAccountingClient.update(input.ref, { expectedVersion: input.ref.expectedVersion, reason: INVOICE_EDIT_REASON, invoiceNumber: input.invoiceNumber }),
    onSuccess: () => { setActionError(''); invalidate(); },
    onError: (error: Error) => setActionError(error.message),
  });

  const rejectRow = async (row: CostReviewRow) => {
    const reason = await prompt(
      `Từ chối khoản chi ${costFeeLabel(row, expenseTypeNameByCode)} (${formatMoney(row.amount)} ₫) của ${SOURCE_KIND_LABELS[row.sourceKind] ?? row.sourceKind} — lô ${row.shipmentCode}. Khoản sẽ rời khỏi sổ chi phí, lịch sử giữ nguyên.`,
      { reasonLabel: 'Lý do từ chối (bắt buộc)', confirmLabel: 'Từ chối' },
    );
    if (!reason) return;
    try {
      await expenseAccountingClient.reject(row.confirmRef, reason);
      setActionError('');
      invalidate();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Không từ chối được khoản chi.');
    }
  };

  const toggleRow = (row: CostReviewRow) => {
    setSelected((current) => {
      const next = new Set(current);
      const key = rowKey(row);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const allSelected = selectableRows.length > 0 && selectableRows.every((row) => selected.has(rowKey(row)));
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(selectableRows.map(rowKey)));
  };

  const isEmptyResult = !costs.isPending && !costs.isError && rows.length === 0;
  const hasRows = !costs.isPending && !costs.isError && rows.length > 0;
  // Sort by lot so the accountant reviews one lô at a time — the grouping the
  // spec asks for, without a second table pattern.
  const sortedRows = [...rows].sort((a, b) =>
    a.shipmentCode.localeCompare(b.shipmentCode, 'vi')
    || a.expenseDate.localeCompare(b.expenseDate)
    || a.sourceKind.localeCompare(b.sourceKind)
    || a.sourceId - b.sourceId);

  return (
    <div className="cost-reconciliation-page">
      <PageHeader
        title="Bảng đối soát chi phí tập trung"
        description="Gom chi phí các bộ phận nhập theo lô hàng để rà soát chống trùng lặp: xác nhận, từ chối, bổ sung số hóa đơn ngay cả khi chưa có ảnh. Dưới bảng là Quỹ cá nhân từng nhân sự kèm cảnh báo chênh lệch."
      />
      <section aria-label="Bộ lọc">
        <FilterBar
          actions={(
            <Btn variant="secondary" size="sm" onClick={() => void costs.refetch()}>Lọc</Btn>
          )}
        >
          <DateRangeFields
            id="cost-reconciliation-date-range"
            ariaLabel="Kỳ đối soát"
            fromLabel="Từ ngày"
            toLabel="Đến ngày"
            from={from}
            to={to}
            onChange={({ from: nextFrom, to: nextTo }) => { setFrom(nextFrom); setTo(nextTo); setPage(1); setSelected(new Set()); }}
          />
          <FilterDropdown
            count={(progress ? 1 : 0) + (payerId ? 1 : 0)}
            ariaLabel="Bộ lọc"
            dialogLabel="Bộ lọc đối soát chi phí"
            onReset={() => { setProgress(''); setPayerId(''); setPage(1); setSelected(new Set()); }}
          >
            <UuiSelectField
              label="Tiến độ"
              ariaLabel="Tiến độ"
              value={progress}
              onChange={(event) => { setProgress(event.target.value as '' | ExpenseReviewProgress); setPage(1); setSelected(new Set()); }}
              options={[{ value: '', label: 'Tất cả' }, ...EXPENSE_REVIEW_PROGRESS.map((value) => ({ value, label: PROGRESS_LABELS[value] }))]}
            />
            <UuiSelectField
              label="Người lập lệnh chi"
              ariaLabel="Người lập lệnh chi"
              value={payerId}
              onChange={(event) => { setPayerId(event.target.value); setPage(1); setSelected(new Set()); }}
              options={[{ value: '', label: 'Tất cả' }, ...(catalog.data?.opsUsers ?? []).map((person) => ({ value: String(person.id), label: person.name }))]}
            />
          </FilterDropdown>
        </FilterBar>
      </section>

      {!validRange && <p role="alert">Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.</p>}
      {costs.isError && <p role="alert">{costs.error.message} <Btn variant="secondary" size="sm" onClick={() => void costs.refetch()}>Thử lại</Btn></p>}
      {actionError && <p role="alert">{actionError}</p>}

      <SummaryRail
        ariaLabel="Tổng trong trang đang mở"
        items={[
          { label: `Chưa xác nhận — trong trang (${totals.unconfirmedCount})`, value: `${formatMoney(totals.unconfirmedAmount)} ₫` },
          { label: 'Đã xác nhận — trong trang', value: `${formatMoney(totals.confirmedAmount)} ₫` },
          { label: 'Dòng trùng lặp cần rà — trong trang', value: String(totals.duplicateRows) },
        ]}
      />

      {hasRows && unconfirmedRows.length > 0 && (
        <div className="cost-reconciliation-page__actions" role="toolbar" aria-label="Xác nhận hàng loạt">
          <Btn
            variant="primary"
            size="sm"
            disabled={selectedRefs.length === 0 || confirmMutation.isPending}
            onClick={() => confirmMutation.mutate(selectedRefs)}
          >
            {confirmMutation.isPending ? 'Đang xác nhận…' : `Xác nhận chi phí (${selectedRefs.length})`}
          </Btn>
          {selectedRefs.length === 0 && !confirmMutation.isPending && (
            <small className="cost-reconciliation-page__hint">Chọn dòng chi phí để xác nhận.</small>
          )}
        </div>
      )}

      {costs.isPending && <SkeletonTable rows={5} cols={10} />}
      {isEmptyResult && (
        <EmptyState
          variant="compact"
          context="wallet"
          title="Không có dòng chi phí nào trong bộ lọc."
          description="Điều chỉnh kỳ, tiến độ hoặc người khai — hoặc chi phí chưa được khai báo."
        />
      )}
      {hasRows && (
        <div className="record-table-wrap record-table-wrap--table">
          <table className="record-table ops-table record-table--dense">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Chọn tất cả dòng chưa xác nhận"
                    checked={allSelected}
                    onChange={toggleAll}
                    disabled={unconfirmedRows.length === 0}
                  />
                </th>
                <th>Lô hàng</th>
                <th>Khách hàng / Nhà máy</th>
                <th>Chi phí</th>
                <th className="num">Số tiền</th>
                <th>Chứng từ</th>
                <th className="cost-reconciliation-page__decl-head">Số tờ khai</th>
                <th>Số HĐ</th>
                <th>Trạng thái</th>
                <th>Ghi chú</th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row) => (
                <CostRow
                  key={rowKey(row)}
                  row={row}
                  typeNameByCode={expenseTypeNameByCode}
                  selected={row.progress === 'CHUA_XAC_NHAN' && selected.has(rowKey(row))}
                  onToggle={() => toggleRow(row)}
                  onConfirm={() => confirmMutation.mutate([row.confirmRef])}
                  onReject={() => void rejectRow(row)}
                  onInvoice={(invoiceNumber) => invoiceMutation.mutate({ ref: row.confirmRef, invoiceNumber })}
                  confirming={confirmMutation.isPending}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* SIL-779 review-major: a reconciliation surface never hides rows —
          pager + the loader's total stay visible even when the current page is
          smaller than `limit` (the projection drops INVOICE rows post-query). */}
      {!costs.isPending && !costs.isError && costs.data != null && (
        <Pagination
          page={costs.data.page}
          totalPages={Math.max(1, Math.ceil(costs.data.total / (costs.data.limit || 100)))}
          totalItems={costs.data.total}
          pageSize={costs.data.limit}
          disabled={costs.isFetching}
          onChange={(next) => { setPage(next); setSelected(new Set()); }}
        />
      )}

      <section aria-label="Quỹ cá nhân từng nhân sự" className="cost-reconciliation-page__funds">
        <h2>Quỹ cá nhân từng nhân sự</h2>
        <p className="cost-reconciliation-page__fund-note">
          Số dư quỹ = Tổng đã ứng − Tổng chi phí ĐNTT đã xác nhận − Đã nộp lại − Đã tất toán qua phiếu + Đã chi tiền mặt (phiếu chi áp vào chi phí) (toàn thời gian) — cùng đúng số "Còn phải hoàn ứng" của thẻ Báo cáo hoàn ứng và cửa sổ lập phiếu hoàn ứng. (−) công ty phải hoàn trả thêm cho nhân viên; (+) cá nhân còn giữ tiền phải hoàn trả về công ty.
        </p>
        {funds.isPending && <SkeletonTable rows={3} cols={4} />}
        {funds.isError && <p role="alert">{funds.error.message} <Btn variant="secondary" size="sm" onClick={() => void funds.refetch()}>Thử lại</Btn></p>}
        {!funds.isPending && !funds.isError && fundRows.length === 0 && (
          <EmptyState variant="compact" context="wallet" title="Chưa có quỹ cá nhân nào trong kỳ." description="Số dư xuất hiện khi nhân sự được cấp tạm ứng hoặc có chi phí đã xác nhận." />
        )}
        {fundRows.length > 0 && (
          <div className="record-table-wrap record-table-wrap--table">
            <table className="record-table ops-table record-table--dense">
              <thead>
                <tr>
                  <th>Nhân sự</th>
                  <th className="num">Tổng đã ứng</th>
                  <th className="num">Chi ĐNTT đã xác nhận</th>
                  <th className="num">Đã nộp lại</th>
                  <th className="num">Đã tất toán qua phiếu</th>
                  <th className="num">Đã chi tiền mặt</th>
                  <th className="num">Số dư quỹ</th>
                  <th>Cảnh báo</th>
                </tr>
              </thead>
              <tbody>
                {fundRows.map((row) => {
                  // SIL-1083 — 'Số dư quỹ' IS 'Còn phải hoàn ứng': the signed
                  // settlement balance the backend computes (tổng đã ứng − tổng
                  // ĐNTT − tổng đã nộp lại − tổng đã tất toán qua phiếu, đúng
                  // dấu). The old client-side `advancedRecorded − dntt` was a
                  // SECOND law: it ignored the settled-through-phiếu amount, so
                  // a staff whose advance was fully settled read 23.210.000
                  // "cá nhân còn giữ tiền" here while the Báo cáo hoàn ứng card
                  // and the settlement dialog read 0 — one person, three
                  // answers. The spec demands one number: giống nhau ở bảng quỹ
                  // cá nhân, thẻ Báo cáo hoàn ứng và cửa sổ lập phiếu hoàn ứng,
                  // cùng chiều dấu.
                  //
                  // SIL-1146 (b) — the row's own visible math must reconcile:
                  // the columns read the row's WHOLE-BOOK components
                  // (recordedTotal − dnttTotal − returnedTotal − settledTotal
                  // + paidOutTotal),
                  // not the report window's flows, so the five displayed
                  // inputs always sum to the displayed balance — the
                  // prior-period / settled amounts that used to hide behind
                  // −322.000₫-style balances now sit in their own columns.
                  const balance = row.remainingSigned;
                  // SIL-1412 (id 1812) — the warning reads one line at ≥768px
                  // ("(+) 200.000 ₫ · Cá nhân còn giữ tiền…"), the FULL
                  // warning in the title; the card keeps the two stacked facts.
                  const warnAmount = balance > 0
                    ? `(+) ${formatMoney(balance)} ₫`
                    : `(−) ${formatMoney(Math.abs(balance))} ₫`;
                  const warnText = balance > 0
                    ? 'Cá nhân còn giữ tiền phải hoàn trả về công ty'
                    : 'Công ty phải hoàn trả thêm cho nhân viên';
                  return (
                    <tr key={row.staffId}>
                      <td data-label="Nhân sự">
                        {/* SIL-1412 (id 1812) — one line at ≥768px, the full
                            name in the title (SIL-467 factories pattern). */}
                        <span className="cost-reconciliation-page__cut" title={row.staffName}>{row.staffName}</span>
                      </td>
                      <td data-label="Tổng đã ứng" className="num"><Money value={row.recordedTotal} /></td>
                      <td data-label="Chi ĐNTT đã xác nhận" className="num"><Money value={row.dnttTotal} /></td>
                      <td data-label="Đã nộp lại" className="num"><Money value={row.returnedTotal} /></td>
                      <td data-label="Đã tất toán qua phiếu" className="num"><Money value={row.settledTotal} /></td>
                      <td data-label="Đã chi tiền mặt" className="num"><Money value={row.paidOutTotal} /></td>
                      <td data-label="Số dư quỹ" className="num" style={balance < 0 ? { color: 'var(--danger)' } : undefined}>
                        <button
                          type="button"
                          className="ops-recon-drill__cell"
                          aria-label={`Xem giao dịch tạo nên Số dư quỹ của ${row.staffName}`}
                          onClick={() => setFundDrill({ staffId: row.staffId, staffName: row.staffName, cellValue: balance })}
                        >
                          <Money value={Math.abs(balance)} sign={balance > 0 ? '+' : balance < 0 ? '−' : undefined} />
                        </button>
                      </td>
                      <td data-label="Cảnh báo">
                        {/* Two short facts, not one long nowrap line: the
                            StatusText primitive never wraps, so a full
                            sentence inside it overflows the record card at
                            narrow widths (uiux audit 2026-11-10). SIL-1412
                            (id 1812) — the two facts merge to one baseline at
                            ≥768px with the full warning in the title. */}
                        {balance !== 0
                          ? (<div className="record-cell-stack" title={`${warnAmount} · ${warnText}`}>
                            <StatusText variant={balance > 0 ? 'warning' : 'danger'} dot={false}>{warnAmount}</StatusText>
                            <small>{warnText}</small>
                          </div>)
                          : <StatusText variant="neutral">Không còn chênh lệch</StatusText>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dialog}
      {fundDrill && (
        <ReconciliationDrillDownDialog
          staffId={fundDrill.staffId}
          staffName={fundDrill.staffName}
          cellValue={fundDrill.cellValue}
          onClose={() => setFundDrill(null)}
        />
      )}
    </div>
  );
}

function CostRow({ row, typeNameByCode, selected, onToggle, onConfirm, onReject, onInvoice, confirming }: {
  row: CostReviewRow;
  typeNameByCode: Record<string, string>;
  selected: boolean;
  onToggle: () => void;
  onConfirm: () => void;
  onReject: () => void;
  onInvoice: (invoiceNumber: string) => void;
  confirming: boolean;
}) {
  const editable = row.progress === 'CHUA_XAC_NHAN';
  // QA 28/11 finding 02 — the Nov 22 approval rule: evidence never gates the
  // confirm (the row's evidence state stays visible above); the server no
  // longer refuses an evidence-less row, so selecting it cannot kill a batch.
  const [invoiceDraft, setInvoiceDraft] = useState<string | null>(null);
  const invoiceValue = invoiceDraft ?? row.invoiceNumber ?? '';
  // SIL-1412 (id 1812) — one-line desktop facts (≥768px): each merged cell
  // line ("primary · secondary") carries the FULL value in its title tooltip
  // for the dense table's ellipsis cut (SIL-467 factories pattern).
  const feeLabel = costFeeLabel(row, typeNameByCode);
  const feeMeta = `${SOURCE_KIND_LABELS[row.sourceKind] ?? row.sourceKind}${row.payerName ? ` · ${row.payerName}` : ''}`;
  const statusText = row.reconciliationCode
    ? `Số phiếu quyết toán: ${row.reconciliationCode}`
    : PROGRESS_LABELS[row.progress];
  const statusMeta = row.confirmedAt ? `${row.confirmedByName ?? '—'} · ${formatDate(row.confirmedAt)}` : '';
  const noteText = row.note?.trim() ?? '';
  return (
    <tr>
      <td data-label="Chọn">
        {/* QA 28/11 sweep — the checkbox stays on EVERY row: a confirmed row
            keeps its (disabled, explained) checkbox so the column reads
            consistently; only unconfirmed rows are selectable. */}
        <input
          type="checkbox"
          aria-label={editable
            ? `Chọn ${feeLabel}`
            : `${feeLabel} — đã xác nhận`}
          checked={selected}
          onChange={onToggle}
          disabled={!editable}
          title={editable ? undefined : 'Khoản đã xác nhận — không thể chọn'}
        />
      </td>
      <td data-label="Lô hàng"><span className="cost-reconciliation-page__lot">{row.shipmentCode}</span></td>
      <td data-label="Khách hàng / Nhà máy">
        {/* SIL-1412 (id 1812) — at ≥768px the stack merges to ONE baseline
            ("KH · Nhà máy") and cuts with the full identity in the title. */}
        <div
          className="record-cell-stack"
          title={[row.customerName, row.factoryName].filter(Boolean).join(' · ')}
        >
          <span>{row.customerName}</span>
          {row.factoryName && <small>{row.factoryName}</small>}
        </div>
      </td>
      <td data-label="Chi phí">
        {/* SIL-1412 (id 1812) — one line at ≥768px: fee · nguồn · người chi,
            the duplicate badge inline, the full facts in the title. */}
        <div
          className="record-cell-stack"
          title={[feeLabel, feeMeta, row.duplicateCount > 1 ? `⚠ Trùng ${row.duplicateCount} dòng cùng lô` : ''].filter(Boolean).join(' · ')}
        >
          <span>{feeLabel}</span>
          <small>{feeMeta}</small>
          {/* SIL-779 — chống trùng lặp: the badge names how many rows in the
              current window share this lot + fee name + amount. */}
          {row.duplicateCount > 1 && (
            <StatusText variant="warning" dot={false}>⚠ Trùng {row.duplicateCount} dòng cùng lô</StatusText>
          )}
        </div>
      </td>
      <td data-label="Số tiền" className="num"><Money value={row.amount} /></td>
      <td data-label="Chứng từ">
        {/* Photos never gate this screen: missing evidence is a neutral fact
            here, exactly the invoice-entry-late flow the spec allows. */}
        {row.evidenceMissing
          ? <StatusText variant="neutral">Chưa có ảnh</StatusText>
          : <StatusText variant="neutral">Đã có ảnh</StatusText>}
      </td>
      <td data-label="Số tờ khai" className="cost-reconciliation-page__decl">{row.declarationNumber ?? '—'}</td>
      <td data-label="Số HĐ">
        {editable ? (
          <span className="cost-reconciliation-page__invoice">
            {/* SIL-1288 retest — the empty input speaks the SAME marker as the
                read-only cell ('Chưa có'), so 'chưa có số' reads one way in the
                column whether or not the row is confirmed. */}
            <input
              type="text"
              aria-label={`Số hóa đơn ${feeLabel}`}
              value={invoiceValue}
              placeholder="Chưa có"
              maxLength={100}
              onChange={(event) => setInvoiceDraft(event.target.value)}
            />
            {invoiceDraft !== null && invoiceDraft !== (row.invoiceNumber ?? '') && (
              <Btn variant="secondary" size="sm" disabled={confirming} onClick={() => onInvoice(invoiceDraft.trim())}>Lưu</Btn>
            )}
          </span>
        ) : (
          /* SIL-1288/1388 doctrine (SIL-1412 keeps it): a business code is an
             atomic token — the column EXPANDS to it, the digits never break. */
          <span className="cost-reconciliation-page__token">{row.invoiceNumber ?? 'Chưa có'}</span>
        )}
      </td>
      {/* 18/11 ticket 3.3 — the phiếu quyết toán number replaces the progress
          word once the row is settled into a phiếu; until then the progress
          label stays. Duyệt/Từ chối live in this cell so Ghi chú can be the
          last column while the tick actions stay reachable. SIL-1412
          (id 1812) — at ≥768px the facts merge to ONE baseline beside a
          compact ONE-row Xác nhận / Từ chối pair (btn--sm, one primary +
          one secondary — never stacked full-width). */}
      <td data-label="Trạng thái">
        <div className="cost-reconciliation-page__status">
          <div className="record-cell-stack" title={[statusText, statusMeta].filter(Boolean).join(' · ')}>
            <StatusText variant={row.reconciliationCode ? 'info' : progressVariant(row.progress)}>{statusText}</StatusText>
            {row.confirmedAt && <small>{statusMeta}</small>}
          </div>
          {editable && (
            <div className="cost-reconciliation-page__row-actions">
              <Btn variant="primary" size="sm" disabled={confirming} onClick={onConfirm}>Xác nhận</Btn>
              <Btn variant="secondary" size="sm" disabled={confirming} onClick={onReject}>Từ chối</Btn>
            </div>
          )}
        </div>
      </td>
      <td data-label="Ghi chú">
        {/* SIL-1412 (id 1812) — the note cuts to one line at ≥768px with the
            full text in the title (SIL-467 factories pattern). */}
        <span className="cost-reconciliation-page__cut" title={noteText || undefined}>{noteText || '—'}</span>
      </td>
    </tr>
  );
}
