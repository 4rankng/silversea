import { forwarderClient, type LinkedExpense, type LinkedRequest } from '../api/forwarderClient';
import { Fragment, useState, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Printer, Loader2, FileSpreadsheet, X, Pencil, Save, CheckCircle2, RotateCcw } from 'lucide-react';
import { formatCurrency } from '../lib/format';
import { groupExpensesForSettlementSlip, rowContainerLabel } from '../lib/expense-breakdown';
import {
  ADVANCE_SETTLEMENT_STATUS_LABELS,
  settlementBalanceSummary,
  settlementResidualExplanation,
  settlementLedgerRowDisplay,
  settlementTraceCounterTotals,
  OPS_EXPENSE_TYPE_DEFAULTS,
  SETTLEMENT_TRACE_ACTION_LABELS as TRACE_ACTION_LABELS,
  SETTLEMENT_TRACE_LEDGER_LABELS as TRACE_LEDGER_LABELS,
  type AdvanceSettlementStatus,
  type SettlementTrace,
} from '@tingting/shared';
import {
  useForwarderSettlementDetail,
  useAdminSettlementDetail,
  useUpdateSettlementExpense,
  useReverseAdvanceSettlement,
} from '../hooks/useForwarderQueries';
import { useAuth } from '../hooks/useAuth';
import { PageHeader, StatusPill } from '../components/UI';
import { usePageAnimations } from '../hooks/animations';
import { useBackShortcut } from '../hooks/useBackShortcut';
import './SettlementPrintPage.css';
import { NumberField } from '../design-system';
import { OpsSettlementSheet } from '../features/ops/OpsSettlementsPanel';
import type { OpsSettlementDetail } from '../api/opsClient';

// ─── Tên phí cho cột "Nội dung" (SIL-1484) ───
// Ưu tiên feeName Ops tự đặt khi nhập → tên đã localize từ detail JSON → nhãn
// catalog. Không dùng map thiếu (EXPENSE_TYPE_LABELS) nữa: FEE_CLEANING /
// FEE_EXTENSION phải ra 'Phí vệ sinh' / 'Phí gia hạn', không bao giờ ra mã.
// Mirror luật pickExpenseDisplayName bên backend.
function expenseDisplayName(expenseType: string, feeName?: string | null, expenseTypeName?: string | null): string {
  const custom = feeName?.trim();
  if (custom && custom !== expenseType) return custom;
  const localized = expenseTypeName?.trim();
  if (localized && localized !== expenseType) return localized;
  return OPS_EXPENSE_TYPE_DEFAULTS[expenseType]?.name || expenseType;
}

// Catalog đủ cho typeLabel của groupExpensesForSettlementSlip phân giải đúng
// (không còn dựa map thiếu EXPENSE_TYPE_VI với fallback mã).
const EXPENSE_TYPE_OPTIONS = Object.entries(OPS_EXPENSE_TYPE_DEFAULTS).map(([code, cfg]) => ({ code, name: cfg.name }));

// ─── Lịch sử quyết toán / đảo phiếu (dấu vết §6.2) — từ vựng dùng chung với
// bản in/XLSX (shared settlement-balance.ts): một luật hiển thị cho mọi mặt
// bằng chứng của phiếu. ───

function settlementStatusVariant(status: AdvanceSettlementStatus): 'neutral' | 'info' | 'warn' | 'success' | 'danger' {
  switch (status) {
    case 'RECORDED': return 'success';
    case 'VOIDED': return 'danger';
    default: return 'neutral';
  }
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit' });
}

interface SettlementData {
  id: number;
  version: number;
  code: string;
  forwarderId: number;
  forwarderName?: string;
  /** SIL-845 — present ONLY on OS- phiếu (ops settlements viewed through the
   *  forwarder proxy): the flat 6-column sheet grouping, so the page renders
   *  the same phiếu the /ops/wallet dialog prints. Advance phiếu (PL-/PT-)
   *  keep the chronological layout below. */
  grouping?: OpsSettlementDetail['grouping'];
  totalExpenseAmount: string;
  refundAmount: string;
  status: AdvanceSettlementStatus;
  checkedBy: number | null;
  checkedAt?: string | null;
  checkerName?: string | null;
  approvedBy: number | null;
  /** SIL-455: the as-create stamp's time — the shared AdvanceSettlement wire
   *  always carries it; optional here because the page casts a Pick. */
  approvedAt?: string | null;
  approverName?: string | null;
  note: string | null;
  createdAt: string;
  linkedRequests?: LinkedRequest[];
  linkedExpenses?: LinkedExpense[];
  eligibleAdvanceRequests?: LinkedRequest[];
  eligibleExpenses?: LinkedExpense[];
  /** Ledger + governed-action history (§6.2 dấu vết). */
  trace?: SettlementTrace;
}

export function settlementActionPermissions(input: {
  isPortal: boolean;
  role?: string;
  settlement: Pick<SettlementData, 'status'>;
}) {
  const canManageSettlements = !input.isPortal
    && (input.role === 'ACCOUNTANT' || input.role === 'ADMIN');
  return {
    canEditDraft: canManageSettlements && input.settlement.status === 'DRAFT',
    canCorrectRecorded: canManageSettlements && input.settlement.status === 'RECORDED',
  };
}

// Luật số dư + diễn giải hướng tiền sống ở shared (một luật cho cả FE slip và
// bản in/XLSX — @tingting/shared settlement-balance.ts, pin tại
// settlement-review-policy.test.ts); re-export để contract cũ của module này
// giữ nguyên (các test import từ './SettlementPrintPage').
export { settlementBalanceSummary };

// ─── Build table blocks: per-lot identity groups (SIL-811) ───
// Each block heads its rows with the identity title (KH viết tắt ·
// Bill/Booking + tờ khai · Số cont) and keeps the chronological row order
// inside (B6). The cont cell of a lot-wide row shows the lot's merged
// roll-call, never 'Không rõ container'.
function buildPrintGroups(expenses: LinkedExpense[]) {
  return groupExpensesForSettlementSlip(expenses, EXPENSE_TYPE_OPTIONS).map((block) => ({
    key: block.key,
    identityTitle: block.identityTitle,
    rows: [...block.expenses]
      .sort((a, b) => {
        const aDate = a.departureDate ?? '';
        const bDate = b.departureDate ?? '';
        if (aDate !== bDate) {
          if (!aDate) return 1;
          if (!bDate) return -1;
          return aDate < bDate ? -1 : 1;
        }
        return a.expenseType.localeCompare(b.expenseType);
      })
      .map((exp) => ({
        date: exp.departureDate ? formatDate(exp.departureDate) : '—',
        container: rowContainerLabel(exp),
        customer: exp.customerName || '—',
        expenseType: expenseDisplayName(exp.expenseType, exp.feeName, exp.expenseTypeName),
        amount: exp.buyAmount,
        invoice: exp.invoiceNumber || '',
      })),
  }));
}

// ─── Component ───
export default function SettlementPrintPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isPortal = user?.role === 'OPS' || user?.role === 'DRIVER';
  
  const fwdQuery = useForwarderSettlementDetail(isPortal ? Number(id) : 0);
  const admQuery = useAdminSettlementDetail(!isPortal ? Number(id) : 0);
  
  const settlement = isPortal ? fwdQuery.data : admQuery.data;
  const isLoading = isPortal ? fwdQuery.isLoading : admQuery.isLoading;
  const error = isPortal ? fwdQuery.error : admQuery.error;
  const { rootRef } = usePageAnimations({ ready: !isLoading });
  const [showPreview, setShowPreview] = useState(false);
  const [exportPending, setExportPending] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [editingExpense, setEditingExpense] = useState<LinkedExpense | null>(null);
  const [editedAmount, setEditedAmount] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [reversalReason, setReversalReason] = useState('');
  const [governanceNotice, setGovernanceNotice] = useState<string | null>(null);
  const updateExpense = useUpdateSettlementExpense();
  const reverseSettlement = useReverseAdvanceSettlement();
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const handleBack = () => navigate(-1);
  useBackShortcut(handleBack);

  const handleExport = async (format: 'html' | 'xlsx') => {
    if (exportPending) return;
    setExportPending(true);
    setExportError(null);
    try {
      const blob = await forwarderClient.getSettlementExport(Number(id), format, isPortal ? 'SELF' : 'OFFICE');
      if (format === 'html') {
        setPreviewHtml(await blob.text());
        setShowPreview(true);
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `phieu-thanh-toan-${settlement?.code ?? id}.xlsx`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      }
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Không thể tải phiếu thanh toán. Vui lòng thử lại.');
    } finally {
      setExportPending(false);
    }
  };

  const handleIframePrint = () => {
    iframeRef.current?.contentWindow?.print();
  };

  if (isLoading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 80, gap: 10, color: 'var(--ink-3)' }}>
        <Loader2 size={20} className="spin" />
        <span style={{ fontSize: 14 }}>Đang tải phiếu thanh toán…</span>
      </div>
    );
  }

  if (error || !settlement) {
    return (
      <div className="fade-up">
        <div className="card" style={{ padding: 24 }}>
          <p style={{ color: 'var(--danger)', fontSize: 14 }}>{error ? String(error) : 'Không tìm thấy phiếu thanh toán'}</p>
          <button className="btn btn--secondary btn--sm" style={{ marginTop: 12 }} onClick={() => navigate('/my-settlements')}>
            Quay lại
          </button>
        </div>
      </div>
    );
  }

  const s = settlement as SettlementData;
  const expenses = s.linkedExpenses || [];
  const requests = s.linkedRequests || [];
  const totalAdvance = requests.reduce((sum, r) => sum + Number(r.allocatedAmount ?? r.amount), 0);
  const refund = Number(s.refundAmount || 0);
  // SIL-1420 — a chi-bù phiếu cân đối số dư (no tạm ứng, no expense rows,
  // refund < 0) records the overspend it settles: the API derives that total
  // (|refund|) on every read, legacy rows included. 'Tổng chi phí 0 ₫' on an
  // overspend phiếu is the QA-defect this page must never render.
  const totalExpense = expenses.length > 0
    ? expenses.reduce((sum, e) => sum + Number(e.buyAmount), 0)
    : requests.length === 0 && refund < 0
      ? Number(s.totalExpenseAmount || 0)
      : 0;
  const { balance, label: balanceLabel, notice: settlementNotice } = settlementBalanceSummary(totalAdvance, totalExpense, refund);

  const expenseGroups = buildPrintGroups(expenses);
  const totalFromRows = expenseGroups.reduce((sum, group) => sum + group.rows.reduce((groupSum, r) => groupSum + Number(r.amount || 0), 0), 0);
  const {
    canCorrectRecorded,
  } = settlementActionPermissions({
    isPortal,
    role: user?.role,
    settlement: s,
  });

  const startEditingExpense = (expense: LinkedExpense) => {
    setEditingExpense(expense);
    setEditedAmount(expense.buyAmount);
    setAdjustmentReason(expense.adjustmentReason ?? '');
  };

  const saveExpenseAdjustment = async () => {
    if (!editingExpense || !adjustmentReason.trim() || Number(editedAmount) <= 0) return;
    await updateExpense.mutateAsync({
      settlementId: s.id,
      expenseId: editingExpense.id,
      expectedVersion: s.version,
      buyAmount: Number(editedAmount),
      invoiceNumber: editingExpense.invoiceNumber,
      note: editingExpense.note,
      adjustmentReason: adjustmentReason.trim(),
    });
    setEditingExpense(null);
    if (s.status === 'RECORDED') {
      setGovernanceNotice('Đã lưu điều chỉnh và cập nhật số liệu quyết toán.');
    }
  };

  const requestReversal = async () => {
    const reason = reversalReason.trim();
    if (!reason) return;
    await reverseSettlement.mutateAsync({ id: s.id, expectedVersion: s.version, reason });
    setReversalReason('');
    setGovernanceNotice('Đã hoàn tác phiếu và ghi nhận bút toán đảo.');
  };

  return (
    <div ref={rootRef}>
      {/* ── Page Header (hidden in print) ── */}
      <div className="no-print">
        <PageHeader
          title={s.grouping ? `PHIẾU QUYẾT TOÁN ${s.code}` : `Phiếu thanh toán ${s.code}`}
          iconName="settlement"
          description={s.forwarderName || ''}
          action={
            <div className="settlement-detail__header-actions">
              <StatusPill variant={settlementStatusVariant(s.status)}>
                {ADVANCE_SETTLEMENT_STATUS_LABELS[s.status] || s.status}
              </StatusPill>
              <button className="btn btn--secondary btn--sm" onClick={handleBack}>
                <ArrowLeft size={14} /> Trở về
              </button>
              <button className="btn btn--primary btn--sm" onClick={() => void handleExport('html')} disabled={exportPending}>
                <Printer size={14} /> In
              </button>
              <button
                className="btn btn--secondary btn--sm"
                onClick={() => void handleExport('xlsx')}
                disabled={exportPending}
              >
                <FileSpreadsheet size={14} /> Excel
              </button>
            </div>
          }
        />
      </div>

      {exportError && <p className="settlement-finalize__error no-print" role="alert">{exportError}</p>}

      <div className="settlement-detail">
        {/* ── Info Grid ── */}
        <div className="settlement-detail__section">
          <div className="settlement-detail__info">
            <div className="settlement-detail__info-item">
              <span className="settlement-detail__info-label">Số phiếu</span>
              <span className="settlement-detail__info-value">{s.code}</span>
            </div>
            <div className="settlement-detail__info-item">
              <span className="settlement-detail__info-label">Ngày lập</span>
              <span className="settlement-detail__info-value">{new Date(s.createdAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</span>
            </div>
            <div className="settlement-detail__info-item">
              <span className="settlement-detail__info-label">Nhân viên</span>
              <span className="settlement-detail__info-value">{s.forwarderName || '—'}</span>
            </div>
          </div>
        </div>

        {/* ── Advances ── */}
        {!s.grouping && requests.length > 0 && (
          <div className="settlement-detail__section">
            <h2 className="settlement-detail__section-title">Tạm ứng đã sử dụng</h2>
            <div className="settlement-detail__advances">
              {requests.map(r => (
                <div key={r.id} className="settlement-detail__advance-row">
                  <span className="settlement-detail__advance-amount">{formatCurrency(Number(r.allocatedAmount ?? r.amount))}</span>
                  <span className="settlement-detail__advance-reason">{r.reason}</span>
                  <span className="settlement-detail__advance-date">{new Date(r.createdAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</span>
                </div>
              ))}
              <div className="settlement-detail__advance-total">
                <span>Tổng tạm ứng đã sử dụng:</span>
                <strong>{formatCurrency(totalAdvance)}</strong>
              </div>
            </div>
          </div>
        )}

        {/* ── Expense Table ── */}
        <div className="settlement-detail__section">
          <h2 className="settlement-detail__section-title">Chi tiết chi phí</h2>
          {editingExpense && (
            <div className="settlement-expense-editor no-print">
              <div>
                <strong>{expenseDisplayName(editingExpense.expenseType, editingExpense.feeName, editingExpense.expenseTypeName)}</strong>
                <span>Số Ops kê: {formatCurrency(Number(editingExpense.submittedBuyAmount ?? editingExpense.buyAmount))}</span>
              </div>
              <label>
                Số tiền kế toán chốt
                <NumberField grouped value={editedAmount === '' ? '' : Number(editedAmount)} onChange={(n) => setEditedAmount(n === '' ? '' : String(n))} />
              </label>
              <label>
                Lý do điều chỉnh *
                <input className="input" value={adjustmentReason} onChange={event => setAdjustmentReason(event.target.value)} placeholder="Ví dụ: Điều chỉnh theo hóa đơn thực tế" />
              </label>
              <div className="settlement-expense-editor__actions">
                <button className="btn btn--ghost" onClick={() => setEditingExpense(null)}>Hủy</button>
                <button className="btn btn--primary" disabled={!adjustmentReason.trim() || Number(editedAmount) <= 0 || updateExpense.isPending} onClick={saveExpenseAdjustment}>
                  {updateExpense.isPending ? <Loader2 size={16} className="spin" /> : <Save size={16} />} Lưu điều chỉnh
                </button>
              </div>
            </div>
          )}
          {s.grouping ? (
            /* SIL-845 — the OS- phiếu renders the SAME flat 6-column sheet
               the /ops/wallet dialog prints (one grouping builder, one
               format on xem/in/Excel); the advance-phiếu grid below stays
               for PL-/PT-. */
            <OpsSettlementSheet grouping={s.grouping} meta={{ code: s.code, createdAt: s.createdAt, opsName: s.forwarderName ?? null, note: s.note ?? null }} />
          ) : (
          <div className="settlement-expense-grid">
            <div className="settlement-expense-grid__header">
              <span>Ngày</span>
              <span>Nội dung</span>
              <span>Khách hàng</span>
              <span>Số cont</span>
              <span className="u-right">Thành tiền</span>
              <span>Hóa đơn</span>
            </div>
            {expenseGroups.map(group => (
              <Fragment key={group.key}>
                {/* SIL-811 — the block's identity title line. */}
                <div className="settlement-expense-grid__group">{group.identityTitle}</div>
                {group.rows.map((row, idx) => (
                  <div key={idx} className="settlement-expense-grid__row">
                    <span data-label="Ngày" className="u-muted">{row.date}</span>
                    <span data-label="Nội dung">{row.expenseType}</span>
                    <span data-label="Khách hàng" className="u-wrap">{row.customer}</span>
                    <span data-label="Số cont" className="u-mono u-wrap">{row.container}</span>
                    <span data-label="Thành tiền" className="u-right u-num">{formatCurrency(Number(row.amount))}</span>
                    <span data-label="Hóa đơn">{row.invoice || "—"}</span>
                  </div>
                ))}
              </Fragment>
            ))}
            <div className="settlement-expense-grid__total">
              <span className="u-bold" style={{ gridColumn: '1 / 5' }}>Tổng cộng</span>
              <span className="u-right u-num u-bold">{formatCurrency(totalFromRows)}</span>
              <span></span>
            </div>
          </div>
          )}
          {canCorrectRecorded && (
            <div className="settlement-expense-actions no-print">
              <p className="settlement-editor-hint">
                Thay đổi có hiệu lực ngay khi lưu; hệ thống giữ lịch sử và bút toán đối ứng.
              </p>
              {expenses.map(expense => (
                <button
                  key={expense.id}
                  className="btn btn--secondary btn--sm"
                  onClick={() => startEditingExpense(expense)}
                >
                  <Pencil size={14} /> Lập điều chỉnh {expense.tripCode || 'chuyến chưa có mã'}
                </button>
              ))}
              <label>
                Lý do hoàn tác
                <input
                  className="input"
                  value={reversalReason}
                  onChange={event => setReversalReason(event.target.value)}
                  placeholder="Nhập lý do hoàn tác phiếu"
                />
              </label>
              <button
                className="btn btn--danger btn--sm"
                disabled={!reversalReason.trim() || reverseSettlement.isPending}
                onClick={requestReversal}
              >
                {reverseSettlement.isPending ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />}
                Hoàn tác phiếu
              </button>
              {governanceNotice && <p role="status">{governanceNotice}</p>}
              {reverseSettlement.error && <p className="settlement-finalize__error">{String(reverseSettlement.error)}</p>}
            </div>
          )}
        </div>

        {/* ── Summary (advance-phiếu concepts; an OS- quyết toán phiếu shows
            its own three closing totals inside the sheet) ── */}
        {!s.grouping && (
        <div className="settlement-detail__summary">
          <div className="settlement-detail__summary-card">
            <div className="settlement-detail__summary-label">Tổng tạm ứng đã sử dụng</div>
            <div className="settlement-detail__summary-value">{formatCurrency(totalAdvance)}</div>
          </div>
          <div className="settlement-detail__summary-card">
            <div className="settlement-detail__summary-label">Tổng chi phí</div>
            <div className="settlement-detail__summary-value">{formatCurrency(totalExpense)}</div>
          </div>
          {refund > 0 ? (
            <div className="settlement-detail__summary-card settlement-detail__summary-card--refund">
              <div className="settlement-detail__summary-label">Hoàn lại (cấn trừ)</div>
              <div className="settlement-detail__summary-value settlement-detail__summary-value--positive">{formatCurrency(refund)}</div>
            </div>
          ) : refund < 0 ? (
            // SIL-1420 — 'nguồn cấu thành số tiền': a chi-bù refund is money the
            // company tops up, and it must show as its own component (mirror of
            // 'Hoàn lại (cấn trừ)') instead of hiding inside the balance card.
            <div className="settlement-detail__summary-card settlement-detail__summary-card--refund">
              <div className="settlement-detail__summary-label">Công ty chi bù (cấn trừ)</div>
              <div className="settlement-detail__summary-value settlement-detail__summary-value--negative">{formatCurrency(-refund)}</div>
            </div>
          ) : null}
          <div className="settlement-detail__summary-card settlement-detail__summary-card--balance">
            <div className="settlement-detail__summary-label">{balanceLabel}</div>
            <div className={`settlement-detail__summary-value ${balance > 0 ? 'settlement-detail__summary-value--positive' : balance < 0 ? 'settlement-detail__summary-value--negative' : ''}`}>
              {formatCurrency(Math.abs(balance))}
            </div>
          </div>
        </div>
        )}

        {/* Card 2026-10-05_1544 (spec 5.10): the settlement instruction — who
            owes whom — stated in words, not left for the reader to infer from a
            signed number. Reuses this page's existing note block so the design
            vocabulary stays unchanged; role=status announces it without stealing
            focus. */}
        {!s.grouping && settlementNotice && (
          <div className="settlement-detail__note" role="status">
            <strong>Quyết toán tạm ứng:</strong> {settlementNotice}.
          </div>
        )}

        {/* SIL-1420 — 'ai nợ ai' stated explicitly: every voucher that moves
            money names the payer and the payee — phiếu vượt ứng: công ty trả,
            nhân viên nhận; phiếu hoàn lại: ngược lại. */}
        {!s.grouping && refund !== 0 && (
          <div className="settlement-detail__note" role="note">
            <strong>Chiều tiền:</strong>{' '}
            {refund < 0 ? 'Công ty trả — Nhân viên nhận.' : 'Nhân viên trả — Công ty nhận.'}
          </div>
        )}

        {/* ── Phiếu hoàn ứng = cấn trừ: không phát sinh tiền quỹ. Sổ quỹ chỉ
            chứa dòng Phiếu thu / Phiếu chi, nên thiếu dòng sổ quỹ tại phiếu
            này KHÔNG phải là mất tiền. ── */}
        {!s.grouping && (
          <div className="settlement-detail__note" role="note" data-field-id="settlement-fund-statement">
            <strong>Không phát sinh tiền quỹ — phiếu hoàn ứng cấn trừ tạm ứng.</strong>{' '}
            Phiếu chỉ quyết toán trên sổ tạm ứng (chi phí đã duyệt so với tiền đã ứng), không tạo
            dòng thu/chi quỹ — vì thế phiếu không có trong Sổ quỹ / Ngân hàng và bản xuất Excel
            của sổ; thiếu dòng sổ quỹ tại đây không phải là mất tiền. Tiền thật chỉ đi qua
            Phiếu thu / Phiếu chi riêng (giải ngân tạm ứng, chi bù, nộp lại) gắn đúng nguồn quỹ.
          </div>
        )}

        {/* FIN 06 (SIL-1486) — hành động lập phiếu thu/chi phải DISCOVERABLE
            đúng chỗ workbook dặn 'tiền thật chỉ đi qua Phiếu thu / Phiếu chi
            riêng': mở Quỹ cá nhân của nhân viên — nơi các phiếu tiền thật được
            ghi — thay vì chỉ nói suông. */}
        {!s.grouping && refund !== 0 && (
          <div className="settlement-detail__note" role="note">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => navigate(`/advances?view=report&opsUserId=${s.forwarderId}`)}
            >
              {refund > 0 ? 'Lập phiếu thu khi nhân viên nộp tiền thật' : 'Lập phiếu chi khi công ty chi tiền thật'}
            </button>
          </div>
        )}

        {/* ── SIL-1450 — diễn giải nghĩa số tiền còn lại bằng lời: ai nợ ai
            (QA 1128: 'Còn dư chưa hoàn 43.648 đ' thời build cũ đọc ngược —
            thực chất công ty còn nợ nhân viên), tiền thật đi qua kênh nào, và
            link sang dấu vết lịch sử quyết toán / đảo phiếu ngay trên phiếu. ── */}
        {!s.grouping && (
          <div className="settlement-detail__note" role="note" data-field-id="settlement-money-meaning">
            <strong>Diễn giải số tiền:</strong> {settlementResidualExplanation(totalAdvance, totalExpense, refund)}
            {((s.trace?.events.length ?? 0) + (s.trace?.ledgerEntries.length ?? 0)) > 0 && (
              <>
                {' '}Xem <a href="#settlement-trace">Lịch sử quyết toán / đảo phiếu</a>.
              </>
            )}
          </div>
        )}

        {/* ── Note ── */}
        {s.note && (
          <div className="settlement-detail__note">
            <strong>Ghi chú:</strong> {s.note}
          </div>
        )}

        {/* ── FB-100 (card 141026230770): the filer's "Xác nhận hoàn ứng"
            tick is stamped at creation (approved_by/approved_at — the
            as-create contract; card 191026160000 §3b keeps checked_by for
            kế toán's XÁC NHẬN HOÀN ỨNG only). SIL-455 (QA fail 06/11,
            PT-2610-0001/0002): the phiếu itself must SHOW that confirmation
            — the voucher carried no confirmation line at all for the whole
            as-create class. ── */}
        {s.approvedBy != null && (
          <div className="settlement-detail__confirm" data-field-id="settlement-creator-confirm-fact">
            <CheckCircle2 size={14} />
            <span>
              Xác nhận hoàn ứng (người lập): <strong>{s.approverName ?? `#${s.approvedBy}`}</strong>
              {s.approvedAt ? ` · ${new Date(s.approvedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}` : ''}
            </span>
          </div>
        )}

        {/* ── FB-100 (card 141026230770, F-W1-1 ruling Option B): the
            confirmation is the filer's own tick at creation. Card
            191026160000 (§3b): checked_by now belongs to kế toán's DUYỆT
            PHIẾU HOÀN ỨNG; the ONLY creation-time stamp still carrying the
            submitter's id is the legacy Option-B shape (checked_by === the
            phiếu's forwarder), which named no accountant — that line reads
            as the filer's own tick, never as a KT duyệt (review F6). ── */}
        {s.checkedBy != null && s.checkedBy !== s.forwarderId && (
          <div className="settlement-detail__confirm no-print" data-field-id="settlement-confirm-fact">
            <CheckCircle2 size={14} />
            <span>
              Đã duyệt (KT): <strong>{s.checkerName ?? `#${s.checkedBy}`}</strong>
              {s.checkedAt ? ` · ${new Date(s.checkedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}` : ''}
            </span>
          </div>
        )}

        {/* ── Lịch sử quyết toán / đảo phiếu: sự kiện hoàn tác, điều chỉnh
            (ai / lý do / thời điểm) kèm bút toán sổ tạm ứng đối ứng mà phiếu
            này đã ghi — §6.2 "Hủy hoặc đảo phiếu cần quyền và lý do, giữ lại
            dấu vết". ── */}
        {!s.grouping && (
          (s.trace?.events.length ?? 0) > 0 || (s.trace?.ledgerEntries.length ?? 0) > 0
        ) && (
          <div className="settlement-detail__section" id="settlement-trace" data-field-id="settlement-trace">
            <h2 className="settlement-detail__section-title">Lịch sử quyết toán / đảo phiếu</h2>
            {(s.trace?.events ?? []).map((event, idx) => (
              <div key={`trace-event-${idx}`} className="settlement-detail__confirm" data-trace-kind={event.actionKind}>
                <CheckCircle2 size={14} />
                <span>
                  <strong>{TRACE_ACTION_LABELS[event.actionKind] ?? event.actionKind}</strong>
                  {event.reason ? ` — ${event.reason}` : ''}
                  {event.actorName ? ` · ${event.actorName}` : ''}
                  {` · ${new Date(event.at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`}
                  {event.reversalAmount ? ` · ${formatCurrency(Math.abs(Number(event.reversalAmount)))}` : ''}
                </span>
              </div>
            ))}
            {(s.trace?.ledgerEntries ?? []).map((row) => {
              const display = settlementLedgerRowDisplay(row);
              return (
                <div key={`trace-ledger-${row.id}`} className="settlement-detail__confirm" data-trace-ledger={row.txnType}>
                  <CheckCircle2 size={14} />
                  <span>
                    <strong>{TRACE_LEDGER_LABELS[row.txnType] ?? row.txnType}</strong>
                    {row.note ? ` — ${row.note}` : ''}
                    {` · ${new Date(row.timestamp).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`}
                    {` · ${display.label} ${formatCurrency(display.amount)}`}
                  </span>
                </div>
              );
            })}
            {(s.trace?.ledgerEntries.length ?? 0) > 0 && (() => {
              // SIL-1450 — quan hệ ĐỐI ỨNG nói thẳng: cặp ghi/đảo triệt tiêu
              // nhau (net 0) là dấu vết của phiếu cấn trừ, không phát sinh tiền quỹ.
              const totals = settlementTraceCounterTotals(s.trace?.ledgerEntries ?? []);
              return (
                <div className="settlement-detail__confirm" data-trace-net>
                  <CheckCircle2 size={14} />
                  <span>
                    <strong>{totals.net === 0 ? 'Bút toán đối ứng trên sổ tạm ứng' : 'Bút toán trên sổ tạm ứng'}:</strong>
                    {` Nợ ${formatCurrency(totals.totalDebit)} − Có ${formatCurrency(totals.totalCredit)} = ${formatCurrency(totals.net)}`}
                    {totals.net === 0 ? ' — dòng ghi và dòng đảo triệt tiêu nhau, không phát sinh tiền quỹ.' : '.'}
                  </span>
                </div>
              );
            })()}
          </div>
        )}

        {/* ── Signatures (print only) ── */}
        <div className="settlement-detail__signatures">
          <div className="settlement-detail__sig-block">
            <div className="settlement-detail__sig-label">Người lập</div>
            <div className="settlement-detail__sig-line">(Ký, họ tên)</div>
          </div>
          <div className="settlement-detail__sig-block">
            <div className="settlement-detail__sig-label">Kế toán</div>
            <div className="settlement-detail__sig-line">(Ký, họ tên)</div>
          </div>
          <div className="settlement-detail__sig-block">
            <div className="settlement-detail__sig-label">Quản lý</div>
            <div className="settlement-detail__sig-line">(Ký, họ tên)</div>
          </div>
        </div>
      </div>

      {/* ── Print Preview Modal ── */}
      {showPreview && previewHtml && (
        <div className="print-preview-overlay">
          <div className="print-preview-toolbar">
            <span className="print-preview-title">Phiếu thanh toán {s.code}</span>
            <div className="print-preview-actions">
              <button className="btn btn--primary btn--sm" onClick={handleIframePrint}>
                <Printer size={14} /> In / Lưu PDF
              </button>
              <button className="btn btn--secondary btn--sm" onClick={() => setShowPreview(false)}>
                <X size={14} /> Đóng
              </button>
            </div>
          </div>
          <div className="print-preview-body">
            <iframe
              ref={iframeRef}
              className="print-preview-iframe"
              title={`Phiếu thanh toán ${s.code}`}
              srcDoc={previewHtml}
            />
          </div>
        </div>
      )}
    </div>
  );
}
