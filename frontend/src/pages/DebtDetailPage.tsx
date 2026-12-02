import { useState, useMemo, useCallback, useEffect } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCurrency, formatDate } from '../lib/format';
import { TxnType, calendarDaysPastDue } from '@tingting/shared';
import type { LedgerEntry, PaymentReceiptResponse, PaymentReceiptResult } from '@tingting/shared';
import { AlertTriangle, Download, Phone, Building2, ArrowLeft, Plus, X, Loader2, Save, Truck } from 'lucide-react';
import { useCustomerStatement, useSupplierStatement } from '../hooks/useQueries';
import { financialClient, type CustomerAging } from '../api/financialClient';
import { api } from '../lib/api';
import { Modal } from '../components/UI';
import { FilterBar, NumberField, Tabs } from '../design-system';
import { UuiSelectField } from '../design-system/forms/UuiSelectField';
import { expenseAccountingClient } from '../api/expenseAccountingClient';
import type { TabItem } from '../design-system';
import { Breadcrumbs } from '../components/shared/Breadcrumbs';
import { FilterDropdown } from '../components/FilterDropdown';
import { Tooltip } from '../components/shared/Tooltip';
import AssetIcon from '../components/AssetIcon';
import BillingDocumentsPanel from '../components/billing/BillingDocumentsPanel';
import { useToast } from '../components/shared/Toast';
import { toastActionError } from '../lib/api/action-error';
import { usePageAnimations } from '../hooks/animations';
import { useBackShortcut } from '../hooks/useBackShortcut';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { qk } from '../api/keys';
import { SortHeader } from '../components/shared/SortHeader';
import { nextTableSort, sortClientSide, type TableSortState } from '../lib/table-sort';
import './DebtDetailPage.css';
import '../styles/table-sort.css';
import { money, rowTypeLabel, FILTER_OPTIONS, type LedgerFilter, type WorkspaceTab } from './debt-detail-ledger';
import { AR_AGING_RANGES, normalizeAging, activeAgingIndex, AGE_RULE_TIP, OVERDUE_RULE_TIP } from '../components/debt/aging';
import { PeriodFilter, resolvePeriodRange, initialPeriodState, applyModeSwitch } from '../components/debt/PeriodFilter';
import { PeriodSummaryCards } from '../components/debt/PeriodSummaryCards';
import { matchLinkedSupplierStatement } from './linked-supplier-statement';

const AR_LEDGER_SORT_ACCESSORS = {
  timestamp: (row: LedgerEntry) => row.timestamp,
  reference: (row: LedgerEntry) => row.tripCode ?? row.receiptId ?? row.note ?? null,
  content: (row: LedgerEntry) => row.routeName || row.serviceFeeLabel || row.note || null,
  txnType: (row: LedgerEntry) => rowTypeLabel(row),
  debit: (row: LedgerEntry) => parseFloat(row.debit) || 0,
  credit: (row: LedgerEntry) => parseFloat(row.credit) || 0,
  balance: (row: LedgerEntry) => parseFloat(row.balance) || 0,
} as const;

import { coerceFiniteNumber, nextPaymentRequestKey, paymentDraftFingerprint, paymentResultMessage } from '../features/accounting/debt-payment-model';
import { DualEntityLookupError, ReceivableLedgerRow, ReceivableLedgerCard } from '../features/accounting/receivable-ledger';
import { LinkedSupplierPayableLedger, LEDGER_TIEBREAKER } from '../features/accounting/linked-supplier-payable';

export default function DebtDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const isCompactLedger = useMediaQuery('(max-width: 1023px)');
  const backPath = location.pathname.startsWith('/customers/') ? '/customers' : '/debt';
  const isCustomerRoute = location.pathname.startsWith('/customers/');
  const parentCrumb = isCustomerRoute
    ? { label: 'Khách hàng', to: '/customers' }
    : { label: 'Công nợ phải thu', to: '/debt' };
  const detailPath = location.pathname.startsWith('/customers/') ? `/customers/${id}` : `/debt/${id}`;
  const billingCreatePath = `${detailPath}/billing/new`;
  const isCreatingBillingDocument = location.pathname === billingCreatePath;

  // ── Period filter (ledger tab only) ──────────────────────────────────────
  // Declared before useCustomerStatement because the resolved range feeds the
  // statement query. Defaults to current month.
  const [period, setPeriod] = useState(() => initialPeriodState());
  const [appliedPeriod, setAppliedPeriod] = useState(period);
  const appliedPeriodRange = useMemo(
    () => resolvePeriodRange(appliedPeriod),
    [appliedPeriod],
  );

  // The customer profile is a current-state view. Keep it independent from
  // the period-scoped statement used by the ledger below.
  const {
    data: profileStatement,
    isLoading: isProfileLoading,
    error: profileQueryError,
  } = useCustomerStatement(id);
  const {
    data: statement,
    isFetching: isStatementFetching,
    refetch,
  } = useCustomerStatement(id, appliedPeriodRange);
  const error = profileQueryError ? (profileQueryError as Error).message : null;
  const { rootRef } = usePageAnimations({ ready: !isProfileLoading && !!profileStatement });

  const handleBack = () => navigate(backPath);
  useBackShortcut(handleBack);

  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all');
  const [ledgerSort, setLedgerSort] = useState<TableSortState | null>(null);
  const handleLedgerSort = (key: string) => setLedgerSort(current => nextTableSort(current, key));
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(() =>
    isCreatingBillingDocument ? 'debit-note' : 'ledger',
  );
  const isPeriodDirty = period.mode !== appliedPeriod.mode
    || period.month !== appliedPeriod.month
    || period.year !== appliedPeriod.year
    || period.dateFrom !== appliedPeriod.dateFrom
    || period.dateTo !== appliedPeriod.dateTo;

  useEffect(() => {
    if (isCreatingBillingDocument) setWorkspaceTab('debit-note');
  }, [isCreatingBillingDocument]);

  // Payment modal state — was missing entirely (BUG: no way to record
  // a payment from the debt detail page even though /api/payments/receive
  // exists on the backend).
  // SIL-1281 (id 1577) — ?pay=1 (the summary table's Lập Phiếu link) seeds
  // this dialog open on arrival. It renders only after the customer statement
  // lands (the loading returns below), so the seeded open is race-free.
  const [searchParams] = useSearchParams();
  const [showPay, setShowPay] = useState(() => searchParams.get('pay') === '1');
  const [payAmount, setPayAmount] = useState('');
  const [payReceipt, setPayReceipt] = useState('');
  // FIN 09 (SIL-1488) — Quỹ thu (optional): with a fund chosen the receipt
  // posts the treasury triple and lands on Sổ quỹ (exactly one dòng thu, the
  // SIL-1477 vendor-payment shape); without it the receipt keeps the v1
  // contract — công nợ only, no Sổ quỹ movement.
  const [payFundId, setPayFundId] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [payError, setPayError] = useState('');
  // Which field the banner is complaining about. Empty means the error is not
  // field-scoped (e.g. a network failure), so no input is painted red.
  const [payInvalidField, setPayInvalidField] = useState<'amount' | 'receipt' | null>(null);
  // SIL-1247 — kết quả ghi nhận giữ hộp thoại mở với bảng phân bổ (tiền vào
  // khoản nào, còn lại bao nhiêu chưa phân bổ) thay vì chỉ toast rồi đóng.
  const [payResult, setPayResult] = useState<PaymentReceiptResult | null>(null);
  // SIL-1445 — replayed resubmit of the same receipt: the result panel must
  // "chỉ rõ phiếu cũ" (mã + ngày ghi nhận) instead of claiming a new record.
  const [payReplayed, setPayReplayed] = useState(false);
  const [payRequestKey, setPayRequestKey] = useState(() => nextPaymentRequestKey());
  const queryClient = useQueryClient();
  const { toast: showToast } = useToast();

  const updatePaymentDraft = useCallback((next: { amount?: string; receiptId?: string }) => {
    const nextAmount = next.amount ?? payAmount;
    const nextReceiptId = next.receiptId ?? payReceipt;
    if (paymentDraftFingerprint(nextAmount, nextReceiptId) !== paymentDraftFingerprint(payAmount, payReceipt)) {
      setPayRequestKey(nextPaymentRequestKey());
    }
    // Editing the flagged field clears its own error, so the red invalid
    // boundary does not stick to an already-corrected draft (FB-048).
    const editedInvalidField = (payInvalidField === 'amount' && next.amount !== undefined)
      || (payInvalidField === 'receipt' && next.receiptId !== undefined);
    if (editedInvalidField) {
      setPayError('');
      setPayInvalidField(null);
    }
    if (next.amount !== undefined) setPayAmount(next.amount);
    if (next.receiptId !== undefined) setPayReceipt(next.receiptId);
  }, [payAmount, payReceipt, payInvalidField]);

  const downloadExport = async (format: string) => {
    try {
      const blob = await api.getBlob(`/ledger/customers/${id}/statement/export?format=${format}`);
      const url = URL.createObjectURL(blob);
      if (format === 'pdf') {
        window.open(url, '_blank');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = `sao-ke-${profileStatement?.customer.name}-${new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }).replace(/\//g, '-')}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      toastActionError(showToast, 'xuất sao kê', err, 'Lỗi xuất sao kê');
    }
  };

  // Debit-note export now lives in <BillingDocumentsPanel> below (saved-snapshot
  // Giấy báo nợ). The old stateless /finance/debit-note/export button was removed
  // when the export menu here was collapsed to a single statement-xlsx button.

  // ── Linked supplier data (dual-entity customers) ─────────────────────────
  // The customer statement doesn't expose linkedSupplierId directly, so we
  // carry it via the /finance/dual-entities call. However, to keep this
  // page self-contained we instead read it from the customer-aging cache,
  // or fall back to fetching the supplier statement once we know the id.
  // We derive linkedSupplierId from a lightweight dual-entity check.
  const customerId = id ? Number(id) : undefined;
  const {
    data: dualEntities,
    isError: isDualEntityLookupError,
    refetch: refetchDualEntities,
  } = useQuery<Array<{
    customerId: number; supplierId: number; arBalance: number; apBalance: number;
  }>>({
    queryKey: qk.tripForm.dualEntities,
    queryFn: () => api.get('/finance/dual-entities'),
    staleTime: 2 * 60 * 1000,
  });
  const dualEntity = dualEntities?.find(e => e.customerId === customerId);
  const linkedSupplierId = dualEntity?.supplierId ?? null;

  // Fetch supplier statement only when this customer has a linked supplier
  const {
    data: supplierStatement,
    isLoading: isSupplierStatementLoading,
    isPlaceholderData: isSupplierStatementPlaceholder,
    isError: isSupplierStatementError,
    refetch: refetchSupplierStatement,
  } = useSupplierStatement(linkedSupplierId ?? undefined);
  const matchedSupplierStatement = matchLinkedSupplierStatement(supplierStatement, linkedSupplierId);
  const isLinkedSupplierLoading = isSupplierStatementLoading
    || isSupplierStatementPlaceholder
    || (!!supplierStatement && !matchedSupplierStatement);
  const apBalance = matchedSupplierStatement?.totalOutstanding ?? dualEntity?.apBalance ?? 0;
  const arBalance = profileStatement?.totalOutstanding ?? 0;

  // SIL-599 C3 (review F1): the pill must print the /debt list's OWN
  // contractual span — the aging row's `maxOverdueDays` (the snapshot
  // authority: every open obligation incl. service fees/offsets, FIFO credit
  // netting), so pill and list can never disagree. Narrowed by name, matched
  // by id; a stale/absent row falls back to the unpaidTrips rule below.
  const { data: agingRow, isSuccess: agingRowSettled, isError: agingRowFailed } = useQuery({
    queryKey: qk.financial.customerAging({ search: profileStatement?.customer.name ?? '', limit: 200 }),
    queryFn: async (): Promise<CustomerAging | null> => {
      const res = await financialClient.getCustomerAging({ search: profileStatement?.customer.name ?? '', limit: 200 });
      return res?.customers?.find((row) => row.customerId === customerId) ?? null;
    },
    enabled: !!profileStatement && customerId != null,
    staleTime: 2 * 60 * 1000,
  });

  // FIN 09 (SIL-1488) — Quỹ thu catalog for the payment dialog (same feed as
  // the SIL-1477 vendor-payment and payroll dialogs: expenseAccountingClient).
  const payFundCatalog = useQuery({
    queryKey: qk.expenseAccounting.catalog,
    queryFn: expenseAccountingClient.catalog,
    enabled: showPay,
    staleTime: 60_000,
  });

  // ── Derived data ────────────────────────────────────────────────────────

  const agingAmounts = useMemo(() =>
    normalizeAging(profileStatement?.agingBuckets ?? []),
    [profileStatement?.agingBuckets]
  );

  const filteredRows = useMemo(() => {
    if (!statement) return [];
    if (ledgerFilter === 'all') return statement.ledgerRows;
    if (ledgerFilter === TxnType.SERVICE_FEE) {
      return statement.ledgerRows.filter(r => r.txnType === TxnType.SERVICE_FEE || Boolean(r.serviceFeeLabel));
    }
    if (ledgerFilter === TxnType.TRIP_REVENUE) {
      return statement.ledgerRows.filter(r => r.txnType === TxnType.TRIP_REVENUE && !r.serviceFeeLabel);
    }
    return statement.ledgerRows.filter(r => r.txnType === ledgerFilter);
  }, [statement, ledgerFilter]);

  const sortedLedgerRows = useMemo(
    () => sortClientSide(filteredRows, ledgerSort, AR_LEDGER_SORT_ACCESSORS, LEDGER_TIEBREAKER),
    [filteredRows, ledgerSort],
  );

  const activeAgingIdx = useMemo(() => activeAgingIndex(agingAmounts), [agingAmounts]);

  const lastPayment = useMemo(() => {
    if (!profileStatement) return null;
    return [...profileStatement.ledgerRows]
      .filter((row) => row.txnType === TxnType.PAYMENT_RECEIVED)
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0] ?? null;
  }, [profileStatement]);

  // SIL-599 C3 fallback: whole days past the effective due date over the open
  // trip/billing obligations (processingDueDate ?? originalDueDate; nothing
  // frozen = due at its recording date, the house fallback inside
  // calendarDaysPastDue) — the statement carries due dates for those
  // obligations alone, so the aging row above wins whenever it resolves.
  const unpaidOverdueDays = useMemo(() => {
    const now = new Date();
    return (profileStatement?.unpaidTrips ?? []).reduce((max, trip) => {
      if (trip.outstanding <= 0) return max;
      const span = calendarDaysPastDue(
        trip.processingDueDate ?? trip.originalDueDate ?? null,
        trip.issueTimestamp ?? trip.date,
        now,
      );
      return span > max ? span : max;
    }, 0);
  }, [profileStatement?.unpaidTrips]);
  const overdueDays = agingRow?.maxOverdueDays ?? unpaidOverdueDays;
  // Review F1 residual: never claim a due-status before the list row settles —
  // in flight the pill stays neutral instead of flashing a narrower number.
  const agingSettled = agingRowSettled || agingRowFailed;

  const totalOutstanding = profileStatement?.totalOutstanding ?? 0;

  // ── Loading / Error ─────────────────────────────────────────────────────

  if (isProfileLoading && !profileStatement) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'var(--fg-3)' }}>
        Đang tải dữ liệu...
      </div>
    );
  }

  if (!profileStatement) {
    return (
      <div className="debt-detail-page">
        <div className="dd-header">
          <button className="dd-back" aria-label="Quay lại" onClick={handleBack}>
            <ArrowLeft size={20} />
          </button>
          <div className="dd-meta">
            <h1 className="sr-only">Sổ kế toán</h1>
          </div>
        </div>
        <div className="dd-summary">
          <p style={{ color: 'var(--danger)', fontSize: 'var(--text-body-size)' }}>{error || 'Không tìm thấy dữ liệu'}</p>
        </div>
      </div>
    );
  }

  const { customer, ledgerRows } = profileStatement;
  const hasDebt = totalOutstanding > 0;
  const agingTotal = agingAmounts.reduce((s, a) => s + a, 0) || 1; // avoid /0
  const unpaidTrips = profileStatement.unpaidTrips ?? [];
  const oldestUnpaidTrip = unpaidTrips[0] ?? null;
  // SIL-1247 — bảng phân bổ của phiếu thu vừa ghi nhận (xem trong hộp thoại).
  // Result thiếu khóa allocations (deploy skew) → bảng rỗng, không sập trang.
  const payAllocationRows = payResult == null
    ? []
    : (Array.isArray(payResult.allocations) ? payResult.allocations : []).map((allocation) => {
        const trip = unpaidTrips.find((item) => item.tripId === allocation.tripId);
        return {
          tripId: allocation.tripId,
          amount: allocation.amount,
          // SIL-1488 — a fee-targeted allocation carries its own label (its
          // anchor is trip_expenses.id, no unpaid-trip row can name it).
          label: trip?.note ?? allocation.label ?? `Chuyến ${allocation.tripId}`,
          date: trip?.date ?? null,
        };
      });
  const activeAgingRange = activeAgingIdx >= 0 ? AR_AGING_RANGES[activeAgingIdx] : null;
  const activeAgingAmount = activeAgingIdx >= 0 ? agingAmounts[activeAgingIdx] : 0;
  // Workspace navigation — the shared boxed Tabs primitive (2026-09-27 ruling);
  // each cell keeps its two lines (business name + secondary meta line).
  const workspaceTabs: TabItem[] = [
    { id: 'ledger', label: <>Chi tiết công nợ<small className="dd-workspace-tab__meta">{statement?.ledgerRows.length ?? 0} khoản phát sinh</small></> },
    { id: 'payments', label: <>Thanh toán<small className="dd-workspace-tab__meta">{hasDebt ? `${unpaidTrips.length} chuyến chưa thu` : 'Không còn nợ'}</small></> },
    { id: 'statement', label: <>Bảng kê<small className="dd-workspace-tab__meta">Lập chứng từ thanh toán</small></> },
    { id: 'debit-note', label: <>Giấy báo nợ<small className="dd-workspace-tab__meta">Nhắc nợ theo mẫu</small></> },
  ];

  const openPaymentModal = () => {
    setPayAmount('');
    setPayReceipt('');
    setPayFundId('');
    setPayError('');
    setPayInvalidField(null);
    setPayResult(null);
    setPayReplayed(false);
    setPayRequestKey(nextPaymentRequestKey());
    setShowPay(true);
  };

  const submitPayment = async () => {
    setPayError('');
    // Clear first: a later non-field error (network) must not inherit the red
    // border from a previous validation failure on the same modal.
    setPayInvalidField(null);
    const amount = parseFloat(payAmount.replace(/[.,\s]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError('Số tiền không hợp lệ.');
      setPayInvalidField('amount');
      return;
    }
    if (!payReceipt.trim()) {
      setPayError('Mã biên lai là bắt buộc.');
      setPayInvalidField('receipt');
      return;
    }
    setPaySubmitting(true);
    try {
      // FIN 09 (SIL-1488) — with a Quỹ thu chosen the receipt carries the
      // treasury triple (SIL-1477 shape: fund + ngày giá trị + mã giao dịch
      // thực tế = mã phiếu thu, unique per receipt), so the apply step posts
      // exactly one Sổ quỹ dòng thu. No fund = v1 contract: công nợ only.
      const response = await api.post<PaymentReceiptResponse>('/payments/receive', {
        customerId: Number(id),
        receiptId: payReceipt.trim(),
        amount,
        ...(payFundId
          ? {
            treasuryAccountId: Number(payFundId),
            valueDate: new Date().toISOString().slice(0, 10),
            physicalReference: payReceipt.trim(),
          }
          : {}),
      }, {
        headers: { 'Idempotency-Key': payRequestKey },
      });
      // Broad prefix — invalidates every customer-statement query regardless
      // of period range, so the AR detail page's month/range-scoped statement
      // refetches alongside any other cached variant.
      await queryClient.invalidateQueries({ queryKey: qk.financial.customerStatementAll });
      await queryClient.invalidateQueries({ queryKey: qk.financial.debt });
      // V1: a payment also changes AR aging + the Dashboard overdue KPI, which
      // live under separate query keys — without these the DebtListPage hero
      // cards and the Dashboard attention chip go stale until staleTime (2m).
      await queryClient.invalidateQueries({ queryKey: qk.financial.customerAgingAll });
      await queryClient.invalidateQueries({ queryKey: qk.dashboard.receivablesSummary });
      await refetch();
      showToast({
        kind: response.replayed ? 'info' : 'success',
        message: paymentResultMessage(response.result, response.replayed),
      });
      // SIL-1247 — hộp thoại chuyển sang trạng thái kết quả với bảng phân bổ
      // (tiền vào khoản nào, còn lại bao nhiêu chưa phân bổ).
      setPayResult(response.result);
      setPayReplayed(Boolean(response.replayed));
    } catch (e: unknown) {
      setPayError((e as Error)?.message || 'Lỗi khi ghi nhận thanh toán.');
    } finally {
      setPaySubmitting(false);
    }
  };

  return (
    <div ref={rootRef} className="debt-detail-page">
      <Breadcrumbs
        className="debt-detail__crumbs"
        items={[
          { label: 'Tổng quan', to: '/dashboard' },
          { label: parentCrumb.label, to: parentCrumb.to },
          { label: customer.name },
        ]}
        renderLink={(to, children) => (
          <a onClick={() => navigate(to)} style={{ cursor: 'pointer' }}>{children}</a>
        )}
      />
      {/* ── Customer Header ─────────────────────────────────────────────── */}
      <div className="dd-header">
        <Tooltip label="Quay lại" side="right">
          <button className="dd-back" aria-label="Quay lại" onClick={handleBack}>
            <ArrowLeft size={20} />
          </button>
        </Tooltip>
        <div className="dd-avatar">
          <AssetIcon
            name="customer"
            size={28}
            alt="Biểu tượng khách hàng"
            className="dd-avatar__icon"
          />
        </div>
        <div className="dd-meta">
          <div className="dd-name-row" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h1>{customer.name}</h1>
            {customer.isCarrier && (
              <span className="dd-carrier-badge">
                <Truck size={12} aria-hidden="true" /> Xe ngoài
              </span>
            )}
          </div>
          <div className="dd-sub">
            {customer.contactInfo && (
              <span>
                <Phone size={15} />
                <span className="dd-mono">{customer.contactInfo}</span>
              </span>
            )}
            <span>
              <Building2 size={15} />
              Khách hàng doanh nghiệp
            </span>
            {hasDebt ? (
              <span className="dd-tag dd-tag--warn dd-tag--dot" title={OVERDUE_RULE_TIP}>
                {!agingSettled
                  ? 'Còn nợ'
                  : overdueDays > 0 ? `Còn nợ quá hạn · ${overdueDays} ngày` : 'Còn nợ trong hạn'}
              </span>
            ) : (
              <span className="dd-tag dd-tag--ok dd-tag--dot">Đã thanh toán đủ</span>
            )}
          </div>
        </div>
        <div className="dd-actions">
          {hasDebt && (
            <button
              className="btn btn--primary"
              data-tour-id="debt-record-payment"
              onClick={openPaymentModal}
            >
              <Plus size={14} />
              Ghi nhận thanh toán
            </button>
          )}
          <button
            className="btn btn--secondary"
            onClick={() => downloadExport('xlsx')}
          >
            <Download size={14} />
            Xuất sao kê
          </button>
        </div>
      </div>

      <section className="dd-account-strip" aria-label="Tóm tắt công nợ">
        <article className={`dd-account-card${hasDebt ? ' dd-account-card--debt' : ' dd-account-card--clear'}`}>
          <span>Dư nợ hiện tại</span>
          <strong>{money(totalOutstanding)}</strong>
          <small>{hasDebt ? 'Cần theo dõi thu hồi' : 'Đã tất toán'}</small>
        </article>
        {/* SIL-1361 (FIN-05) — "tách riêng tiền chưa ghép": unapplied receipt
            money is its own fact, never folded into "Dư nợ" (a prepayment must
            not read as "Đã tất toán" while a chuyến stands unpaid). Hidden
            when there is no unmatched cash. */}
        {(statement?.unappliedCash ?? 0) > 0 && (
          <article className="dd-account-card">
            <span>Tiền chưa ghép</span>
            <strong>{money(statement?.unappliedCash ?? 0)}</strong>
            <small>Chưa phân bổ vào khoản phải thu</small>
          </article>
        )}
        <article className="dd-account-card">
          <span>Chuyến chưa thu</span>
          <strong>{unpaidTrips.length}</strong>
          <small>{oldestUnpaidTrip ? `Cũ nhất ${formatDate(oldestUnpaidTrip.date)}` : 'Không phát sinh'}</small>
        </article>
        <article className="dd-account-card">
          <span>Phiếu thu gần nhất</span>
          <strong>{lastPayment ? money(parseFloat(lastPayment.credit) || 0) : '-'}</strong>
          <small>{lastPayment ? formatDate(lastPayment.timestamp) : 'Chưa có phiếu thu'}</small>
        </article>
        <article className="dd-account-card">
          <span>Nhóm tuổi nợ nổi bật</span>
          <strong>{activeAgingRange ? activeAgingRange.label : 'Không nợ'}</strong>
          <small>{activeAgingRange ? money(activeAgingAmount) : 'Không có số dư'}</small>
        </article>
      </section>

      {/* ── Q01: Credit-limit warning card ──────────────────────────────── */}
      {/* Surfaces the customer's creditLimit + early-warning threshold so the
          accountant can see if the customer is at 80% (vàng) or 100% (đỏ) of
          their limit. Hidden when no creditLimit is configured. */}
      {(() => {
        const limitStr = customer.creditLimit;
        const thresholdStr = customer.creditWarningThreshold;
        if (!limitStr) return null;
        const limit = Number(limitStr);
        if (!limit || !isFinite(limit) || limit <= 0) return null;
        const totalExposure = coerceFiniteNumber(profileStatement?.totalExposure);
        const approvedUncollected = coerceFiniteNumber(profileStatement?.approvedUncollected);
        if (totalExposure == null || approvedUncollected == null) return null;
        // Threshold is stored as a fraction (0.80 = 80%); default to 0.80.
        const threshold = thresholdStr ? Number(thresholdStr) : 0.80;
        const warnAt = isFinite(threshold) && threshold > 0 ? threshold : 0.80;
        const providedUtilization = coerceFiniteNumber(profileStatement?.utilization);
        const usedPct = providedUtilization ?? (totalExposure / limit);
        const pctLabel = Math.round(usedPct * 100);
        const exceedsLimit = usedPct >= 1;
        const nearLimit = !exceedsLimit && usedPct >= warnAt;
        const providedAvailableCapacity = coerceFiniteNumber(profileStatement?.availableCapacity);
        const remaining = providedAvailableCapacity ?? Math.max(0, limit - totalExposure);
        const badgeClass = exceedsLimit
          ? 'dd-credit--exceeded'
          : nearLimit
            ? 'dd-credit--warning'
            : 'dd-credit--ok';
        const badgeLabel = exceedsLimit
          ? 'Vượt hạn mức (100%)'
          : nearLimit
            ? `Gần đạt hạn mức (${Math.round(warnAt * 100)}%)`
            : 'Trong hạn mức';
        return (
          <section className={`dd-credit-strip ${badgeClass}`} aria-label="Hạn mức công nợ">
            <div className="dd-credit__info">
              <span className="dd-credit__label">Hạn mức công nợ</span>
              <strong className="dd-credit__limit">{money(limit)}</strong>
            </div>
            <div className="dd-credit__info">
              <span className="dd-credit__label">Tổng dư nợ kiểm hạn</span>
              <strong>{money(totalExposure)}</strong>
            </div>
            <div className="dd-credit__info">
              <span className="dd-credit__label">Đã ghi nhận, chưa thu</span>
              <strong>{money(approvedUncollected)}</strong>
            </div>
            <div className="dd-credit__info">
              <span className="dd-credit__label">Tỷ lệ sử dụng</span>
              <strong>{pctLabel}%</strong>
              <small className="dd-credit__pct">{pctLabel}% hạn mức</small>
            </div>
            <div className="dd-credit__info">
              <span className="dd-credit__label">Hạn mức còn lại</span>
              <strong>{money(remaining)}</strong>
            </div>
            <span className={`dd-credit__badge dd-credit__badge--${exceedsLimit ? 'exceeded' : nearLimit ? 'warning' : 'ok'}`}>
              <AlertTriangle size={14} aria-hidden="true" />
              {badgeLabel}
            </span>
          </section>
        );
      })()}

      {/* ── Aging Summary ───────────────────────────────────────────────── */}
      <details className="dd-aging-disclosure">
        <summary>Phân bổ theo tuổi nợ <span>{activeAgingRange ? `${activeAgingRange.label} · ${money(activeAgingAmount)}` : 'Không còn nợ'}</span></summary>
      <section className="dd-summary dd-summary--aging">
        <div className="dd-sum-top">
          <div>
            <div className="dd-sum-label">PHÂN BỔ THEO TUỔI NỢ</div>
            <p className="dd-sum-copy">
              {hasDebt
                ? 'Phân bổ dư nợ theo tuổi ghi nhận — càng cũ càng cần ưu tiên thu hồi.'
                : 'Khách hàng không còn công nợ đang mở.'}
            </p>
            {hasDebt && (
              <div className="dd-sum-note">
                <AlertTriangle size={17} style={{ color: 'var(--danger)', flexShrink: 0 }} />
                {activeAgingIdx <= 0
                  ? 'Toàn bộ công nợ trong nhóm tuổi 0–30 ngày — cần theo dõi thu hồi.'
                  : `Có công nợ ở nhóm ${AR_AGING_RANGES[activeAgingIdx].label.toLowerCase()} — cần ưu tiên thu hồi.`
                }
              </div>
            )}
          </div>
          <div className="dd-sum-update">
            Cập nhật lần cuối
            <b>{new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</b>
            {`${ledgerRows.length} giao dịch trong kỳ`}
          </div>
        </div>

        {/* Aging bar */}
        <div className="dd-aging-bar">
          {agingAmounts.map((amt, i) => {
            const pct = agingTotal > 0 ? (amt / agingTotal) * 100 : 0;
            return pct > 0
              ? <i key={i} className={`dd-seg-${i}`} style={{ width: `${pct}%` }} />
              : null;
          })}
        </div>

        {/* Aging grid */}
        <div className="dd-aging-grid" title={AGE_RULE_TIP}>
          {AR_AGING_RANGES.map((range, i) => {
            const amt = agingAmounts[i];
            const isActive = i === activeAgingIdx;
            const pct = agingTotal > 0 ? Math.round((amt / agingTotal) * 100) : 0;
            return (
              <div key={i} className={`dd-aging-cell${isActive ? ' dd-aging-cell--active' : ''}`}>
                <div className="dd-ac-head">
                  <span className="dd-ac-dot" style={{ background: range.dotColor }} />
                  {range.label}
                </div>
                <div className={`dd-ac-val${amt === 0 ? ' dd-ac-val--zero' : ''}`}>
                  {formatCurrency(amt)}
                </div>
                <div className="dd-ac-share">
                  {amt > 0 ? `${pct}% tổng công nợ` : 'Không phát sinh'}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      </details>

      {isDualEntityLookupError && (
        <DualEntityLookupError onRetry={() => { void refetchDualEntities(); }} />
      )}

      {/* ── AP ledger (dual-entity customers) ──────────────────────────── */}
      {linkedSupplierId != null && (
        <LinkedSupplierPayableLedger
          supplierId={linkedSupplierId}
          supplierName={matchedSupplierStatement?.supplier.name ?? 'nhà cung cấp liên kết'}
          rows={matchedSupplierStatement?.ledgerRows ?? []}
          isCompact={isCompactLedger}
          isLoading={isLinkedSupplierLoading}
          isError={isSupplierStatementError}
          onRetry={() => { void refetchSupplierStatement(); }}
          arBalance={arBalance}
          apBalance={apBalance}
        />
      )}

      <section className="dd-workspace" aria-label="Không gian làm việc công nợ">
        <div className="dd-workspace-head">
          <div>
            <span className="dd-panel-eyebrow">Hồ sơ khách hàng</span>
            <h2>Chi tiết & chứng từ công nợ</h2>
          </div>
          <Tabs
            className="dd-workspace-tabs"
            variant="boxed"
            tabs={workspaceTabs}
            value={workspaceTab}
            onChange={(id) => setWorkspaceTab(id as WorkspaceTab)}
            ariaLabel="Chọn nghiệp vụ công nợ"
          />
        </div>

        <div className="dd-workspace-body">
          {workspaceTab === 'statement' && id && (
            <BillingDocumentsPanel
              type="PAYMENT_STATEMENT"
              entityType="CUSTOMER"
              entityId={Number(id)}
              entityName={profileStatement.customer.name}
              buttonLabel="Tạo bảng kê"
            />
          )}

          {workspaceTab === 'debit-note' && id && (
            <BillingDocumentsPanel
              type="DEBIT_NOTE"
              entityType="CUSTOMER"
              entityId={Number(id)}
              entityName={profileStatement.customer.name}
              buttonLabel="Tạo giấy báo nợ"
              createBuilderOpen={isCreatingBillingDocument}
              onOpenCreate={() => navigate(billingCreatePath)}
              onBuilderClose={() => navigate(detailPath, { replace: true })}
            />
          )}

          {workspaceTab === 'payments' && (
            <section className="dd-payment-panel">
              <div className="dd-payment-panel__main">
                <span className="dd-panel-eyebrow">Phiếu thu</span>
                <h2>{hasDebt ? 'Ghi nhận thanh toán khách hàng' : 'Khách hàng đã thanh toán đủ'}</h2>
                <p>
                  {hasDebt
                    ? 'Khoản thu sẽ được phân bổ FIFO vào các chuyến còn nợ, bắt đầu từ chuyến cũ nhất.'
                    : 'Không có chuyến nào đang mở công nợ để ghi nhận thêm thanh toán.'}
                </p>
                <button
                  className="btn btn--primary"
                  data-tour-id="debt-record-payment"
                  type="button"
                  onClick={openPaymentModal}
                  disabled={!hasDebt}
                >
                  <Plus size={14} />
                  Ghi nhận thanh toán
                </button>
              </div>
              <div className="dd-payment-panel__side" aria-label="Tóm tắt thanh toán">
                <div>
                  <span>Còn nợ</span>
                  <strong>{money(totalOutstanding)}</strong>
                </div>
                <div>
                  <span>Chuyến chưa thu</span>
                  <strong>{unpaidTrips.length}</strong>
                </div>
                {oldestUnpaidTrip && (
                  <div>
                    <span>Chuyến cũ nhất</span>
                    <strong>{formatDate(oldestUnpaidTrip.date)}</strong>
                    <small>{money(oldestUnpaidTrip.outstanding)}</small>
                  </div>
                )}
              </div>
            </section>
          )}

          {workspaceTab === 'ledger' && (
            <section className="dd-ledger">
              <div className="dd-ledger-head dd-ledger-head--workspace">
                <div className="dd-ledger-heading">
                  <h2>Chi tiết công nợ phải thu</h2>
                  <p>Toàn bộ cước, phí chi hộ, khoản đã thu và điều chỉnh của khách hàng.</p>
                </div>
                <span className="dd-cnt">{filteredRows.length} giao dịch</span>
              </div>

              {/* ONE filter plane (card 20260927_152): the shared `FilterBar` band
                  hosts the period control as its primary criterion and the
                  ledger's txn-type chips ride `Bộ lọc` (the page's only
                  secondary criterion). */}
              <FilterBar>
                <PeriodFilter
                  mode={period.mode}
                  onModeChange={(m) => setPeriod(p => applyModeSwitch(p, m))}
                  month={period.month}
                  year={period.year}
                  onMonthYearChange={({ month, year }) => setPeriod(p => ({ ...p, month, year }))}
                  dateFrom={period.dateFrom}
                  dateTo={period.dateTo}
                  onRangeChange={(next) => setPeriod(p => ({ ...p, ...next }))}
                  onApply={() => setAppliedPeriod(period)}
                  isApplying={isStatementFetching}
                  isApplyDisabled={!isPeriodDirty || isStatementFetching}
                />
                {/* `Bộ lọc` rides LAST: the item that arrives and leaves as the width changes. */}
                <FilterDropdown
                  count={ledgerFilter === 'all' ? 0 : 1}
                  ariaLabel="Bộ lọc"
                  dialogLabel="Bộ lọc giao dịch"
                  onReset={() => setLedgerFilter('all')}
                >
                  {FILTER_OPTIONS.map(f => (
                    <button key={f.key} type="button" aria-pressed={ledgerFilter === f.key}
                      className={`filter-chip${ledgerFilter === f.key ? ' is-active' : ''}`}
                      onClick={() => setLedgerFilter(f.key)}>{f.label}</button>
                  ))}
                </FilterDropdown>
              </FilterBar>
              <PeriodSummaryCards
                summary={statement?.periodSummary}
                isLoading={isStatementFetching}
                entityType="CUSTOMER"
              />

              {isCompactLedger ? (
                <ul className="dd-ledger-mobile d-list" aria-label="Danh sách giao dịch công nợ phải thu">
                  {filteredRows.map(row => (
                    <ReceivableLedgerCard key={row.id} row={row} />
                  ))}
                  {filteredRows.length === 0 && (
                    <li className="dd-ledger-mobile-empty">Không có giao dịch</li>
                  )}
                </ul>
              ) : (
                <div className="table-scroll">
                  <table className="dd-table dd-detail-table">
                    <thead>
                      <tr>
                        <SortHeader label="NGÀY" sortKey="timestamp" sort={ledgerSort} onSortChange={handleLedgerSort} />
                        <SortHeader label="CHUYẾN / ĐỐI CHIẾU" sortKey="reference" sort={ledgerSort} onSortChange={handleLedgerSort} />
                        <SortHeader label="NỘI DUNG" sortKey="content" sort={ledgerSort} onSortChange={handleLedgerSort} />
                        <SortHeader label="LOẠI" sortKey="txnType" sort={ledgerSort} onSortChange={handleLedgerSort} />
                        <SortHeader label="PHÁT SINH PHẢI THU" sortKey="debit" sort={ledgerSort} onSortChange={handleLedgerSort} className="dd-r" />
                        <SortHeader label="ĐÃ THU" sortKey="credit" sort={ledgerSort} onSortChange={handleLedgerSort} className="dd-r" />
                        <SortHeader label="SỐ DƯ" sortKey="balance" sort={ledgerSort} onSortChange={handleLedgerSort} className="dd-r" />
                      </tr>
                    </thead>
                    <tbody>
                      {sortedLedgerRows.map(row => (
                        <ReceivableLedgerRow key={row.id} row={row} />
                      ))}
                      {filteredRows.length === 0 && (
                        <tr>
                          <td colSpan={7} className="dd-table-empty">Không có giao dịch</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      </section>

      {/* Payment modal — FIFO across unpaid trips */}
      <Modal
        isOpen={showPay}
        title={`Ghi nhận thanh toán — ${customer.name}`}
        onClose={() => { setShowPay(false); setPayResult(null); setPayReplayed(false); }}
        onConfirm={payResult ? undefined : submitPayment}
        footer={
          payResult ? (
            <button className="btn btn--primary btn--sm" onClick={() => { setShowPay(false); setPayResult(null); setPayReplayed(false); }}>
              <X size={14} /> Đóng
            </button>
          ) : (
          <>
            <button className="btn btn--ghost btn--sm" onClick={() => { setShowPay(false); setPayResult(null); setPayReplayed(false); }}>
              <X size={14} /> Hủy
            </button>
            <button
              className="btn btn--primary btn--sm"
              data-tour-id="debt-payment-submit"
              disabled={paySubmitting || !payAmount.trim() || !payReceipt.trim()}
              onClick={submitPayment}
            >
              {paySubmitting ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
              Ghi nhận
            </button>
          </>
          )
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {payError && (
            <div
              id="pay-error"
              role="alert"
              style={{ padding: '10px 12px', background: 'var(--danger-soft)', color: 'var(--danger)', borderRadius: 8, fontSize: 'var(--text-data-size)' }}
            >
              {payError}
            </div>
          )}
          {payResult ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p role="status" style={{ fontSize: 'var(--text-data-size)', color: 'var(--fg-2)', margin: 0 }}>
                {payReplayed
                  ? <>Phiếu thu <strong>{payResult.receiptId}</strong> đã được ghi nhận trước đó (ngày {formatDate(payResult.createdAt)}): phân bổ <strong>{formatCurrency(payResult.allocatedTotal)}</strong> vào {payAllocationRows.length} khoản nợ.</>
                  : <>Đã ghi nhận phiếu thu <strong>{payResult.receiptId}</strong>: phân bổ <strong>{formatCurrency(payResult.allocatedTotal)}</strong> vào {payAllocationRows.length} khoản nợ.</>}
              </p>
              {payAllocationRows.length > 0 && (
                <table className="dd-table">
                  <thead>
                    <tr>
                      <th>Khoản nợ</th>
                      <th>Ngày</th>
                      <th style={{ textAlign: 'right' }}>Số tiền phân bổ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payAllocationRows.map((row) => (
                      <tr key={row.tripId}>
                        <td>{row.label}</td>
                        <td>{row.date ? formatDate(row.date) : '—'}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-data)' }}>{formatCurrency(row.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {payResult.unappliedAmount > 0
                ? <p style={{ fontSize: 'var(--text-data-size)', color: 'var(--fg-2)', margin: 0 }}>Còn lại chưa phân bổ: <strong style={{ fontFamily: 'var(--font-data)' }}>{formatCurrency(payResult.unappliedAmount)}</strong>.</p>
                : <p style={{ fontSize: 'var(--text-data-size)', color: 'var(--fg-2)', margin: 0 }}>Toàn bộ số tiền đã được phân bổ.</p>}
            </div>
          ) : (<>
          <div style={{
            padding: '10px 12px', background: 'var(--bg-2)', borderRadius: 8,
            fontSize: 'var(--text-data-size)', color: 'var(--fg-2)',
          }}>
            Còn nợ: <strong style={{ color: 'var(--danger)', fontFamily: 'var(--font-data)' }}>
              {formatCurrency(totalOutstanding)}
            </strong> ({unpaidTrips.length} chuyến chưa thu)
          </div>
          <div className="field">
            <label htmlFor="pay-amount" style={{ display: 'block', fontSize: 'var(--text-label-size)', fontWeight: 600, color: 'var(--fg-2)', marginBottom: 6 }}>
              Số tiền nhận (₫) <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <NumberField
              id="pay-amount"
              grouped
              value={payAmount === '' ? '' : Number(payAmount)}
              // aria-invalid is the house invalid contract: base.css
              // (QA-AUDIT-UI57) paints the red boundary from this attribute.
              aria-invalid={payInvalidField === 'amount' || undefined}
              aria-describedby={['pay-amount-hint', payInvalidField === 'amount' ? 'pay-error' : undefined].filter(Boolean).join(' ') || undefined}
              onChange={(n) => {
                updatePaymentDraft({ amount: n === '' ? '' : String(n) });
              }}
              placeholder="Ví dụ: 5.000.000"
              autoFocus
            />
            <p id="pay-amount-hint" style={{ fontSize: 'var(--text-caption-size)', lineHeight: 1.35, color: 'var(--fg-3)', marginTop: 4 }}>
              Hệ thống sẽ tự phân bổ theo khoản đến hạn cũ nhất; phần vượt số dư hiện tại sẽ giữ ở trạng thái chưa phân bổ.
            </p>
          </div>
          <div className="field">
            <label htmlFor="pay-receipt" style={{ display: 'block', fontSize: 'var(--text-label-size)', fontWeight: 600, color: 'var(--fg-2)', marginBottom: 6 }}>
              Mã biên lai / phiếu thu <span style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <input
              id="pay-receipt"
              className="input"
              value={payReceipt}
              aria-invalid={payInvalidField === 'receipt' || undefined}
              aria-describedby={['pay-receipt-hint', payInvalidField === 'receipt' ? 'pay-error' : undefined].filter(Boolean).join(' ') || undefined}
              onChange={e => {
                updatePaymentDraft({ receiptId: e.target.value });
              }}
              placeholder="Ví dụ: PT-20260601-01"
            />
            <p id="pay-receipt-hint" style={{ fontSize: 'var(--text-caption-size)', lineHeight: 1.35, color: 'var(--fg-3)', marginTop: 6 }}>
              Bắt buộc để đối chiếu với sao kê ngân hàng / sổ quỹ. Giữ nguyên mã và nội dung nếu bạn chỉ đang gửi lại cùng một phiếu thu.
            </p>
          </div>
          {/* FIN 09 (SIL-1488) — Quỹ thu (SIL-1477 shape): chọn quỹ = tiền vào
              Sổ quỹ (một dòng thu theo mã phiếu); bỏ trống = v1, chỉ ghi công nợ. */}
          <UuiSelectField
            id="pay-fund"
            label="Quỹ thu"
            value={payFundId}
            onChange={e => setPayFundId(e.target.value)}
            options={[
              { value: '', label: '— Chọn quỹ thu —' },
              ...(payFundCatalog.data?.accounts ?? []).map(a => ({ value: String(a.id), label: a.name })),
            ]}
            wrapperClassName="field"
          />
          <p style={{ fontSize: 'var(--text-caption-size)', lineHeight: 1.35, color: 'var(--fg-3)', margin: 0 }}>
            Chọn quỹ thu để ghi tiền vào Sổ quỹ (một dòng thu theo mã phiếu). Bỏ trống: phiếu thu chỉ ghi công nợ — chưa ghi Sổ quỹ.
          </p>
          </>)}
        </div>
      </Modal>
    </div>
  );
}

// ── Sub-components ───────────────────────────────────────────────────────────

