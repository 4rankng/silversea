import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Check, Info, Wallet, Receipt, FileText, User } from 'lucide-react';
import { formatCurrency, formatDate } from '../lib/format';
import { Money } from '../components/shared/Money';
import { Modal } from '../components/UI';
import { useToast } from '../components/shared/Toast';
import { NumberField } from '../design-system';
import { useAdminAdvanceBalances, useAdminSettlementEligibility, useCreateAdvanceSettlementForForwarder } from '../hooks/useForwarderQueries';
import { useCatalogs } from '../hooks/useCatalogs';
import { ExpenseEntryStatus } from '@tingting/shared';
import type { AdminCreateAdvanceSettlementInput } from '@tingting/shared';
import { expenseLabel } from '../features/forwarder/forwarder-settlement-model';

/**
 * SIL-487 — "Lập phiếu hoàn ứng" cho kế toán (nghiệp vụ chi hộ, PRD
 * PhanHeKeToan mockup ảnh 8/9). Kế toán chọn nhân viên có tạm ứng còn tồn,
 * chọn tạm ứng + khoản chi chưa gắn phiếu, khai tiền hoàn lại rồi tick
 * "Xác nhận hoàn ứng" trước khi ghi nhận. Same apply-at-creation contract as
 * the Ops self-service form: the tick of the SUBMITTER (here the accountant)
 * is the "xác nhận hoàn ứng" stamp (FB-100 Option B). Sign law (SIL-1056 QA
 * bounce): a balance-only phiếu is direction-locked to the staff's canonical
 * balance — the box reads the magnitude, the label names the direction
 * ('Hoàn lại (cấn trừ)' / 'Tiền công ty chi bù'), the payload carries the signed
 * value; linked-item phiếu keep the free signed field.
 */
export default function AdminAdvanceSettlementCreateDialog({ open, onClose, initialForwarderId, initialRemaining }: { open: boolean; onClose: () => void; /** SIL-728 — preselect the staff the report row named (Báo cáo hoàn ứng entry). */ initialForwarderId?: number; /** CR-011 §6.4 — prefill "Hoàn lại (cấn trừ)" with the row's signed "Còn phải hoàn ứng" so the phiếu reads the same number as the Báo cáo tab (positive = staff returns, negative = company reimburses). */ initialRemaining?: number }) {
  const [forwarderId, setForwarderId] = useState<number | null>(null);
  const [selectedRequestIds, setSelectedRequestIds] = useState<Set<number>>(new Set());
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<Set<number>>(new Set());
  const [refundAmount, setRefundAmount] = useState('0');
  // SIL-751 — the refund box used to stay 0 while the phiếu needed
  // advance − expense to balance; saving with 0 hit the backend 400
  // 'Phiếu chưa cân đối'. While the accountant has not typed an amount, the
  // box shows the balance as the suggestion; a manual edit wins from then on.
  const [refundEdited, setRefundEdited] = useState(false);
  const [note, setNote] = useState('');
  // FB-100 — the live submit's own mandatory tick; gates BOTH the footer
  // button and the handler (keyboard/programmatic submit must not bypass it).
  const [refundConfirmed, setRefundConfirmed] = useState(false);

  const { data: balancesData } = useAdminAdvanceBalances();
  const eligibility = useAdminSettlementEligibility(open ? forwarderId : null);
  const { data: catalogs } = useCatalogs();
  const createSettlement = useCreateAdvanceSettlementForForwarder();
  // SIL-1056 — a 200/201 announces itself: green toast naming the phiếu. The
  // old close was silent (no toast, no refetch signal) and kế toán re-clicked
  // or doubted the phiếu had landed.
  const { toast } = useToast();

  const balances = useMemo(() => balancesData?.items ?? [], [balancesData?.items]);

  // SIL-728 — the Báo cáo hoàn ứng entry names its staff: preselect them on
  // open so kế toán lands one click away from the phiếu, same dialog as the
  // /advances tab. A manual staff change still resets the drafted inputs
  // (pickForwarder's own law).
  useEffect(() => {
    if (open && initialForwarderId != null) setForwarderId(initialForwarderId);
    // CR-011 §6.4 — the report row's signed remaining prefills the refund box
    // as an already-edited value. A manual staff change still wipes it
    // (pickForwarder's own law); reopening without a remaining keeps 0.
    if (open && initialRemaining != null && initialRemaining !== 0) {
      setRefundAmount(String(initialRemaining));
      setRefundEdited(true);
    }
  }, [open, initialForwarderId, initialRemaining]);
  const advances = eligibility.data?.advances ?? [];
  const expenses = eligibility.data?.expenses ?? [];
  const expenseTypeOptions = useMemo(() => catalogs?.forwarderExpenseTypes ?? [], [catalogs]);

  const selectedStaff = useMemo(
    () => balances.find((b) => b.forwarderId === forwarderId) ?? null,
    [balances, forwarderId],
  );
  const totalAdvance = advances
    .filter(r => selectedRequestIds.has(r.id))
    .reduce((sum, r) => sum + Number(r.amount), 0);
  const totalExpense = expenses
    .filter(e => selectedExpenseIds.has(e.id))
    .reduce((sum, e) => sum + Number(e.buyAmount), 0);
  const hasLinkedItems = selectedRequestIds.size > 0 || selectedExpenseIds.size > 0;
  // When no specific advance/expense rows are ticked, default to the staff's canonical
  // signed balance (positive = staff returns excess; negative = company reimburses).
  const suggestedRefund = hasLinkedItems
    ? totalAdvance - totalExpense
    : Number(selectedStaff?.outstanding ?? 0);
  const typedRefund = refundEdited ? (Number(refundAmount) || 0) : suggestedRefund;
  // SIL-1056 QA bounce 26/11 #4 — a balance-only phiếu (no linked tạm ứng/khoản
  // chi) cannot invent its own direction: the phiếu IS the settlement of the
  // staff's canonical balance, so the DẤU follows that balance. Typing
  // +123.000 into the 'Tiền công ty chi bù' box used to post a staff-returns
  // phiếu against a company-pays row — the refetched report read −246.000
  // (trừ thêm thay vì tính đã tất toán) with the [Lập phiếu] button still live
  // while server truth was 0. Magnitude stays the accountant's choice; the
  // direction belongs to the balance (linked-item phiếu keep the free FB-100
  // signed field — their refund is computed, not balance-settling).
  // The direction source is the FIRST non-zero of the two views of the same
  // balance: the canonical list keeps a settled staff with activity (SIL-1396,
  // outstanding 0), whose row still names the direction through the cell value
  // (initialRemaining).
  const directionSource = selectedStaff && Number(selectedStaff.outstanding) !== 0
    ? Number(selectedStaff.outstanding)
    : (initialRemaining ?? 0);
  const refundDirectionSign = !hasLinkedItems && directionSource !== 0 ? Math.sign(directionSource) : 0;
  const totalRefund = refundDirectionSign !== 0 ? refundDirectionSign * Math.abs(typedRefund) : typedRefund;
  const balance = hasLinkedItems ? totalAdvance - totalExpense - totalRefund : 0;

  function pickForwarder(id: number) {
    if (id === forwarderId) return;
    setForwarderId(id);
    setSelectedRequestIds(new Set());
    setSelectedExpenseIds(new Set());
    // SIL-487 review — refund/note typed for the previous staff must not ride
    // into another staff's phiếu; the balance warning alone is not a guard.
    setRefundAmount('0');
    setRefundEdited(false);
    setNote('');
    setRefundConfirmed(false);
  }

  function toggleRequest(id: number) {
    setSelectedRequestIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleExpense(id: number) {
    const expense = expenses.find(item => item.id === id);
    // Same readiness law as the Ops form: Ops phải kê xong khoản chi trước
    // khi phiếu nhận nó (settlement never promotes an incomplete cost).
    if (expense?.completionStatus !== ExpenseEntryStatus.COMPLETED) return;
    setSelectedExpenseIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function reset() {
    setForwarderId(null);
    setSelectedRequestIds(new Set());
    setSelectedExpenseIds(new Set());
    setRefundAmount('0');
    setRefundEdited(false);
    setNote('');
    setRefundConfirmed(false);
  }

  function handleClose() {
    if (createSettlement.isPending) return;
    createSettlement.reset();
    reset();
    onClose();
  }

  const hasSettlementBasis = selectedRequestIds.size > 0 || selectedExpenseIds.size > 0 || totalRefund !== 0;

  async function handleSubmit() {
    // FB-100 — the tick gates the handler too, not just the button.
    if (forwarderId == null || !hasSettlementBasis || !refundConfirmed || createSettlement.isPending) return;
    const payload: AdminCreateAdvanceSettlementInput = {
      forwarderId,
      refundAmount: totalRefund,
      note: note || undefined,
      advanceRequestIds: Array.from(selectedRequestIds),
      ...(selectedExpenseIds.size > 0 ? { tripExpenseIds: Array.from(selectedExpenseIds) } : {}),
    };
    try {
      const created = await createSettlement.mutateAsync(payload);
      toast({ kind: 'success', message: `Đã ghi nhận phiếu hoàn ứng ${created.code} thành công.` });
      reset();
      onClose();
    } catch {
      // 4xx/5xx keep the modal + selections; the mutation error renders
      // inside the dialog (role=alert below).
    }
  }

  const isFormReady = forwarderId != null && hasSettlementBasis && refundConfirmed;

  return (
    <Modal
      isOpen={open}
      title="Lập phiếu hoàn ứng"
      subtitle="Nghiệp vụ chi hộ"
      polished
      ariaLabel="Lập phiếu hoàn ứng cho nhân viên"
      maxWidth={640}
      onClose={handleClose}
      footer={
        <>
          <span className="as-create__footer-hint">
            {forwarderId == null
              ? 'Chọn nhân viên trước.'
              : !hasSettlementBasis
                ? 'Chọn tạm ứng, khoản chi đã duyệt, hoặc nhập số tiền hoàn ứng khác 0.'
                : !refundConfirmed
                  ? 'Tích "Xác nhận hoàn ứng" trước khi ghi nhận phiếu.'
                  : undefined}
          </span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={handleClose}>
            Hủy
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={!isFormReady || createSettlement.isPending}
            onClick={handleSubmit}
          >
            {createSettlement.isPending ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
            Ghi nhận phiếu
          </button>
        </>
      }
    >
      <div className="as-create">
        {/* ── Bước 1: chọn nhân viên (tồn tạm ứng) ── */}
        <fieldset className="as-create__section">
          <legend className="as-create__section-title"><User size={14} aria-hidden="true" /> Nhân viên được quyết toán</legend>
          {balances.length === 0 ? (
            <p className="as-create__empty">Không có tạm ứng nào còn tồn trên hệ thống.</p>
          ) : (
            <div className="as-create__pick-list" role="radiogroup" aria-label="Nhân viên được quyết toán">
              {balances.map(item => (
                <label key={item.forwarderId} className={`as-create__pick${forwarderId === item.forwarderId ? ' as-create__pick--selected' : ''}`}>
                  <input
                    type="radio"
                    name="as-create-forwarder"
                    checked={forwarderId === item.forwarderId}
                    onChange={() => pickForwarder(item.forwarderId)}
                  />
                  <span className="as-create__pick-name">{item.name}</span>
                  {/* SIL-1396 — a zero balance keeps its row (staff with
                      activity never vanish mid-session) and reads the
                      explanation, never 'Còn tạm ứng 0₫'. */}
                  <span className="as-create__pick-meta" style={Number(item.outstanding) < 0 ? { color: 'var(--danger)' } : undefined}>
                    {Number(item.outstanding) === 0
                      ? 'Không còn số dư phải quyết toán'
                      : <>
                          {Number(item.outstanding) < 0 ? 'Chi vượt ứng ' : 'Còn tạm ứng '}
                          <Money value={Math.abs(Number(item.outstanding))} sign={Number(item.outstanding) > 0 ? '+' : Number(item.outstanding) < 0 ? '−' : undefined} />
                        </>}
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        {forwarderId != null && (
          eligibility.isPending ? (
            <p className="as-create__loading" role="status"><Loader2 size={14} className="spin" /> Đang tải tạm ứng và khoản chi…</p>
          ) : eligibility.isError ? (
            <p className="as-create__empty" role="alert">{eligibility.error instanceof Error ? eligibility.error.message : 'Không tải được danh sách tạm ứng.'}</p>
          ) : (
            <>
              {/* ── Bước 2a: tạm ứng chưa quyết toán ── */}
              <fieldset className="as-create__section">
                <legend className="as-create__section-title"><Wallet size={14} aria-hidden="true" /> Tạm ứng chưa quyết toán</legend>
                {advances.length === 0 ? (
                  <p className="as-create__empty">
                    Nhân viên này không có tạm ứng đủ điều kiện (chưa giải ngân đủ hoặc đã nằm trong phiếu khác).
                  </p>
                ) : (
                  <div className="as-create__pick-list">
                    {advances.map(r => (
                      <label key={r.id} className={`as-create__pick${selectedRequestIds.has(r.id) ? ' as-create__pick--selected' : ''}`}>
                        <input type="checkbox" checked={selectedRequestIds.has(r.id)} onChange={() => toggleRequest(r.id)} />
                        <span className="as-create__pick-name">{formatCurrency(Number(r.amount))}</span>
                        <span className="as-create__pick-meta">{r.reason} · {formatDate(r.createdAt)}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>

              {/* ── Bước 2b: khoản chi chưa gắn phiếu ── */}
              <fieldset className="as-create__section">
                <legend className="as-create__section-title"><Receipt size={14} aria-hidden="true" /> Khoản chi chưa gắn phiếu</legend>
                {expenses.length === 0 ? (
                  <p className="as-create__empty">Không có khoản chi nào chưa thanh toán.</p>
                ) : (
                  <div className="as-create__pick-list">
                    {expenses.map(exp => {
                      const settled = exp.completionStatus !== ExpenseEntryStatus.COMPLETED;
                      return (
                        <label
                          key={exp.id}
                          className={`as-create__pick${selectedExpenseIds.has(exp.id) ? ' as-create__pick--selected' : ''}${settled ? ' as-create__pick--disabled' : ''}`}
                        >
                          <input type="checkbox" checked={selectedExpenseIds.has(exp.id)} disabled={settled} onChange={() => toggleExpense(exp.id)} />
                          <span className="as-create__pick-name">{expenseLabel(exp.expenseType, expenseTypeOptions)}</span>
                          <span className="as-create__pick-meta">
                            {formatCurrency(Number(exp.buyAmount))}
                            {exp.tripCode ? ` · ${exp.tripCode}` : ''}
                            {settled ? ' · Ops chưa xác nhận kê xong' : ''}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </fieldset>

              {/* ── Tổng kết + tiền hoàn lại ── */}
              <div className="as-create__summary">
                <div className="as-create__summary-row"><FileText size={14} aria-hidden="true" /> <span>Tạm ứng</span> <strong><Money value={totalAdvance} /></strong></div>
                <div className="as-create__summary-row"><span>Chi phí</span> <strong><Money value={totalExpense} sign={totalExpense === 0 ? undefined : '−'} /></strong></div>
                <div className="as-create__summary-row as-create__summary-row--refund">
                  {/* SIL-1056 — số dư âm: tiền công ty chi bù nhân viên, không
                      phải tiền nhân viên hoàn lại — nhãn đọc đúng nghĩa bút toán
                      (refundAmount < 0 = phiếu chi bù, same sign law as CR-011). */}
                  <label className="as-create__refund-label" htmlFor="as-create-refund">{totalRefund < 0 ? 'Tiền công ty chi bù' : 'Hoàn lại (cấn trừ)'}</label>
                  <NumberField
                    grouped
                    signed
                    id="as-create-refund"
                    /* Direction-locked (balance-only) mode: the box reads the
                       MAGNITUDE — the label carries the direction, the payload
                       carries the signed value, so a positive number can never
                       silently flip a chi-bù phiếu into a staff-returns phiếu. */
                    value={refundDirectionSign !== 0
                      ? Math.abs(refundEdited ? (Number(refundAmount) || 0) : suggestedRefund)
                      : (refundEdited ? (refundAmount === '' ? '' : Number(refundAmount)) : suggestedRefund)}
                    onChange={(n) => { setRefundEdited(true); setRefundAmount(n === '' ? '' : String(n)); }}
                    placeholder="0"
                  />
                </div>
                {/* FIN 06 (SIL-1486) — phiếu hoàn ứng là bút toán CẤN TRỬ: số
                    'Hoàn lại (cấn trừ)' không di chuyển tiền quỹ (Treasury không có
                    dòng mới). Tiền thật chỉ đi qua Phiếu thu / Phiếu chi riêng
                    (Folio §6.2) — nói rõ TRƯỚC khi xác nhận phiếu, và link thẳng
                    tới chỗ ghi phiếu tiền thật. */}
                <p className="as-create__warn" role="status">
                  <Info size={14} aria-hidden="true" />
                  Phiếu hoàn ứng là bút toán cấn trừ tạm ứng — không phát sinh tiền quỹ. Nếu nhân viên thực trả/nhận tiền mặt, lập{' '}
                  <Link to={`/advances?view=report&opsUserId=${forwarderId ?? ''}`}>Phiếu thu / Phiếu chi riêng</Link>.
                </p>
                {balance !== 0 && (
                  <p className="as-create__warn" role="status">
                    <Info size={14} aria-hidden="true" />
                    Chênh lệch: {formatCurrency(balance)} (tạm ứng − chi phí − hoàn lại)
                  </p>
                )}
                <label className="as-create__confirm" data-field-id="admin-settlement-refund-confirmed">
                  <input
                    type="checkbox"
                    checked={refundConfirmed}
                    onChange={e => setRefundConfirmed(e.target.checked)}
                    disabled={createSettlement.isPending}
                  />
                  Xác nhận hoàn ứng
                </label>
              </div>
            </>
          )
        )}

        {createSettlement.error && (
          <p className="as-create__empty" role="alert">
            {createSettlement.error instanceof Error ? createSettlement.error.message : 'Không ghi nhận được phiếu hoàn ứng. Thử lại.'}
          </p>
        )}
      </div>
    </Modal>
  );
}
