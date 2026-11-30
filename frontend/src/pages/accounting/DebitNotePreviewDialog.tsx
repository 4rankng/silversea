import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCurrency } from '../../lib/format';
import { Btn, Modal } from '../../components/UI';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import { useReasonPrompt } from '../../components/reason-prompt';
import {
  getDebitNoteRoundPreview,
  getDebitRoundVariance,
  reconcileDebitRound,
  type DebitNoteRoundPreview,
  type DebitRoundVarianceComponentId,
  type DebitRoundVarianceReport,
  type DebitSettlementRoundRow,
} from '../../api/accountingDebitClient';
import { qk } from '../../api/keys';
import './DebitNotePreviewDialog.css';

/**
 * Ticket 18/11 Task 2.4 (SIL-855) — Bảng xem trước Xuất Debit Note theo ĐỢT
 * chốt (Lần · Tháng · Năm). [Xuất Debit Note] opens THIS dialog; kế toán
 * chọn đợt, dialog kéo TOÀN BỘ lô của đợt đó từ server — tính trên CÙNG nền
 * khóa lô đông lạnh mà [Lưu] phát hành (buildFrozenShipmentDebitLines) —
 * nên 4 dòng tổng xem trước ≡ số Công nợ nhận, và mỗi dòng in 100% BKS báo
 * khách. KB K10.37 §10.6.9 + K10.46 §10.7.4: "2 nút [Lưu] / [Lưu và tải file
 * Excel] — chỉ [Lưu] mới ghi vào công nợ." The buttons hand their acts to the
 * page:
 *   [Lưu]                    — ghi nhận Debit Note (đẩy số liệu sang Công nợ).
 *   [Lưu và tải file XLSX]   — export the preview as XLSX for review — KHÔNG
 *                              tạo Debit Note, không đụng Công nợ.
 * Nothing reaches Công nợ until [Lưu] runs, and no đợt → no act (the money
 * gate of the chốt law).
 */

export interface DebitNoteSavePayload {
  roundId: number;
  roundLabel: string;
  lotIds: number[];
  totals: { net: number; tax: number; gross: number };
}

export function DebitNotePreviewDialog({ open, customerIds, rounds, initialRoundId, busy, error, canReconcile = false, onSaveOnly, onDownloadXlsx, onRefresh, onClose }: {
  open: boolean;
  /** The selection's customer ids — scoping the đợt picker. */
  customerIds: number[];
  rounds: DebitSettlementRoundRow[];
  /** QA 28/11 finding 03 — the đợt the last Chọn Debit closed: preselected
   *  on open so the accountant continues straight to export. */
  initialRoundId?: number | null;
  busy: boolean;
  /** A save/export refusal (409 remedy text) surfaced verbatim INSIDE the
   *  dialog — pattern catch surface error.message (mẫu màn close), never a
   *  silent failure. */
  error: string | null;
  /** FIN-01 — the office trio (Quản trị/Giám đốc/Kế toán, the same clearance
   *  the server's reconcile route enforces): only they see the reconciliation
   *  action on a mismatched đợt. Omitted → the variance table still explains
   *  the block, with no action offered. */
  canReconcile?: boolean;
  onSaveOnly: (payload: DebitNoteSavePayload) => void;
  /** Export the picked đợt's preview as XLSX — no Debit Note, no Công nợ. */
  onDownloadXlsx: (preview: DebitNoteRoundPreview) => void;
  /** SIL-1395 (DEB-01) — the [Làm mới] remedy behind every refused
   *  save/preview load: re-sync the page boards so every action re-derives
   *  availability from the real lot state. Absent → the error names the
   *  close-and-reload path instead of a dead button. */
  onRefresh?: () => void;
  onClose: () => void;
}) {
  // The selection may span one customer; a settlement round is scoped to one
  // customer + carrier — default the picker to a round that matches.
  const candidateRounds = useMemo(
    () => (customerIds.length === 1
      ? rounds.filter((round) => round.customerId === customerIds[0])
      : rounds),
    [rounds, customerIds],
  );
  const [roundId, setRoundId] = useState<number | null>(null);
  // Each open starts the đợt choice fresh — the selection (and its customer
  // scope) may have changed between opens. A just-closed đợt (initialRoundId)
  // preselects when it survives the customer scope.
  useEffect(() => {
    if (!open) { setRoundId(null); return; }
    if (initialRoundId != null && roundId == null
      && candidateRounds.some((round) => round.id === initialRoundId)) {
      setRoundId(initialRoundId);
    }
  }, [open, initialRoundId, candidateRounds, roundId]);
  const selectedRound = candidateRounds.find((round) => round.id === roundId) ?? null;

  const previewQuery = useQuery({
    enabled: open && roundId != null,
    queryKey: qk.catalogs.debitNoteRoundPreview(roundId),
    queryFn: () => getDebitNoteRoundPreview(roundId!),
  });
  const preview = previewQuery.data ?? null;

  // SIL-1395 (DEB-01) — the [Làm mới] remedy: refetch the preview + re-sync
  // the page boards so the stale form can never resubmit and every action's
  // availability re-derives from the real lot state.
  const handleRefresh = () => {
    void previewQuery.refetch();
    onRefresh?.();
  };

  // FIN-01 — the line-level variance read rides EVERY picked đợt (not just a
  // failed preview): a mismatched đợt 409s the preview with only the two
  // aggregates, and this is the read that names the drifting line; a
  // reconciled đợt renders nothing extra (the 120k+0 control stays exactly as
  // before). A variance-query failure never blocks the dialog — the preview's
  // own error remains the source of truth for the block.
  const varianceQuery = useQuery({
    enabled: open && roundId != null,
    queryKey: qk.catalogs.debitRoundVariance(roundId),
    queryFn: () => getDebitRoundVariance(roundId!),
    retry: false,
  });
  const variance: DebitRoundVarianceReport | null = varianceQuery.data ?? null;
  // SIL-1324 (K2.173 §2.2.9) — the reconciliation table ALWAYS renders while
  // a đợt is picked (khớp renders the evidence table, lệch renders it under
  // the alert); the export gate additionally demands the agreement: [Lưu] +
  // [Lưu và tải file XLSX] stay locked until the variance read proves the
  // two computations agree line by line (reconciled). A variance-read
  // failure keeps the standing server gate (the preview's money law) — the
  // dialog degrades to the pre-FIN-01 behavior rather than brick exports.
  const exportProven = varianceQuery.isError || variance?.reconciled === true;

  /** The ticket's fixed component ladder, in KB order. */
  const COMPONENT_ROWS: Array<{ key: 'cuocGoc' | 'phuPhiDau' | 'chiPhiDuyet' | 'vat'; label: string }> = [
    { key: 'cuocGoc', label: 'Cước gốc' },
    { key: 'phuPhiDau', label: 'Phụ phí dầu' },
    { key: 'chiPhiDuyet', label: 'Chi phí đã duyệt' },
    { key: 'vat', label: 'VAT' },
  ];
  const COMPONENT_LABELS: Record<DebitRoundVarianceComponentId, string> = {
    cuocGoc: 'cước gốc',
    phuPhiDau: 'phụ phí dầu',
    chiPhiDuyet: 'chi phí đã duyệt',
    vat: 'VAT',
    net: 'tổng trước thuế',
  };

  /** The per-line × per-component reconciliation table shared by both states
   *  (lệch under the alert, khớp as the export evidence). The net row leads
   *  each line (the export gate), the four components follow; a wire without
   *  `components` (rolling deploy) degrades to the net row only. */
  const varianceComponentTable = (report: DebitRoundVarianceReport) => {
    // SIL-1404 — the two total rows obey ONE rule ('Tổng trước thuế' = Σ the
    // pre-VAT rows; 'Tổng' = trước thuế + VAT; VAT 0 → equal): the footer
    // renders the ROW-DERIVED gross, never the recorded total beside rows
    // that already count their own components. A rolling-deploy wire without
    // the gross fields degrades to the legacy figures.
    const tongExport = report.totals.exportGross ?? report.totals.exportNet;
    const tongClosed = report.totals.closedGross ?? report.totals.closedTotal;
    const tongDiff = tongExport != null && tongClosed != null ? tongExport - tongClosed : null;
    return (
    <table className="debit-round-variance__table">
      <thead>
        <tr>
          <th scope="col">Dòng</th>
          <th scope="col">Thành phần</th>
          <th scope="col">Debit Note sẽ xuất</th>
          <th scope="col">Đợt đã chốt</th>
          <th scope="col">Chênh lệch</th>
        </tr>
      </thead>
      <tbody>
        {report.items.map((item) => {
          const componentRows = item.components == null ? [] : COMPONENT_ROWS;
          return (
            <Fragment key={item.shipmentId}>
              <tr className={item.mismatch ? 'debit-round-variance__row--mismatch' : undefined}>
                <th scope="rowgroup" rowSpan={componentRows.length > 0 ? componentRows.length + 1 : 1}>
                  {item.billOrBooking ?? `#${item.shipmentId}`}
                </th>
                <td>Tổng trước thuế</td>
                <td className="debit-round-variance__money" title={item.basisError ?? undefined}>{item.exportNet == null ? '—' : formatCurrency(item.exportNet)}</td>
                <td className="debit-round-variance__money">{item.closedNet == null ? '—' : formatCurrency(item.closedNet)}</td>
                <td className={`debit-round-variance__money${item.diff != null && item.diff !== 0 ? ' debit-round-variance__diff' : ''}`}>
                  {item.diff == null ? '—' : formatCurrency(item.diff)}
                </td>
              </tr>
              {componentRows.map((row) => {
                const pair = item.components![row.key];
                return (
                  <tr key={row.key} className={pair.diff != null && pair.diff !== 0 ? 'debit-round-variance__row--component-diff' : undefined}>
                    <td>{row.label}</td>
                    <td className="debit-round-variance__money">{pair.export == null ? '—' : formatCurrency(pair.export)}</td>
                    <td className="debit-round-variance__money">{pair.closed == null ? '—' : formatCurrency(pair.closed)}</td>
                    <td className={`debit-round-variance__money${pair.diff != null && pair.diff !== 0 ? ' debit-round-variance__diff' : ''}`}>
                      {pair.diff == null ? '—' : formatCurrency(pair.diff)}
                    </td>
                  </tr>
                );
              })}
            </Fragment>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={2}>Tổng</td>
          <td className="debit-round-variance__money">{tongExport == null ? '—' : formatCurrency(tongExport)}</td>
          <td className="debit-round-variance__money">{tongClosed == null ? '—' : formatCurrency(tongClosed)}</td>
          <td className="debit-round-variance__money debit-round-variance__diff">{tongDiff == null ? '—' : formatCurrency(tongDiff)}</td>
        </tr>
      </tfoot>
    </table>
    );
  };

  const queryClient = useQueryClient();
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const reconcileMutation = useMutation({
    mutationFn: ({ reason }: { reason: string }) => reconcileDebitRound(roundId!, reason),
    onSuccess: () => {
      setReconcileError(null);
      // The block lifts through the EXISTING gate: the preview's money law
      // re-runs on the reconciled record — only an agreeing record previews,
      // and only a preview enables Save/XLSX. No gate logic changed here.
      void queryClient.invalidateQueries({ queryKey: qk.catalogs.debitNoteRoundPreview(roundId) });
      void queryClient.invalidateQueries({ queryKey: qk.catalogs.debitRoundVariance(roundId) });
    },
    onError: (mutationError: Error) => {
      setReconcileError(mutationError.message);
    },
  });
  const { prompt, dialog: reasonDialog } = useReasonPrompt();
  const requestReconcile = () => {
    if (variance == null || roundId == null) return;
    const varianceRoundLabel = `Lần ${variance.round.roundNo} · ${variance.round.periodKey} · ${variance.round.direction === 'THU' ? 'Phải thu' : 'Phải trả'}`;
    void prompt(
      `Đối chiếu đợt ${varianceRoundLabel} theo phí đã khóa: `
      // SIL-1363 — the act realigns the recorded total to the per-lot closed
      // basis (Σ số chốt từng lô), NEVER the frozen export basis — naming the
      // export number here would advertise pouring a legacy freeze's lost
      // component into the record.
      + `tổng ghi nhận ${formatCurrency(variance.totals.closedTotal)} → ${variance.totals.closedNet == null ? '—' : formatCurrency(variance.totals.closedNet)}. Lý do (bắt buộc) sẽ ghi cùng người sửa vào nhật ký đối chiếu.`,
      { confirmLabel: 'Đối chiếu', reasonLabel: 'Lý do đối chiếu (bắt buộc)' },
    ).then((reason) => {
      if (reason != null && reason.trim() !== '') reconcileMutation.mutate({ reason });
    });
  };

  const savePayload: DebitNoteSavePayload | null = preview == null ? null : {
    roundId: preview.round.id,
    // SIL-1092 (K3.86/K6.32) — the label carries the đợt's CHIỀU: a THU đợt
    // and a TRA đợt of the same Lần·kỳ render identical 'Lần N · YYYY-MM'
    // strings, so the save/export toasts on the merge page could not tell
    // them apart either. KB terminology: Phải thu = đợt THU, Phải trả = TRA.
    roundLabel: `Lần ${preview.round.roundNo} · ${preview.round.periodKey} · ${preview.round.direction === 'THU' ? 'Phải thu' : 'Phải trả'}`,
    lotIds: preview.items.map((item) => item.shipmentId),
    totals: preview.totals,
  };

  // SIL-1092 (K3.86/K6.32) — the dropdown label names the chiều too: without
  // it, đợt THU #2 and đợt TRA #11 of the same month collapse into two
  // indistinguishable 'Lần 1 · 2026-11' options.
  const roundLabel = (round: DebitSettlementRoundRow) => `Lần ${round.roundNo} · ${round.periodKey} · ${round.direction === 'THU' ? 'Phải thu' : 'Phải trả'}`;

  return (
    // SIL-855 QA 23/11 — the Modal default 480px cut the TIỀN TRƯỚC THUẾ
    // column past the right edge (QA had to scroll horizontally to read the
    // money). min(92vw, 860px) — the house action-dialog width — fits the
    // four-column table without scrolling at the QA viewport.
    <Modal isOpen={open} title="Xem trước Debit Note" onClose={onClose} maxWidth="min(92vw, 860px)">
      <p className="debit-note" style={{ margin: '0 0 8px' }}>
        Đợt chốt (Lần · Tháng · Năm){' '}
        <UuiSelectField
          label="Đợt chốt (Lần · Tháng · Năm)"
          value={roundId == null ? '' : String(roundId)}
          onChange={(event) => setRoundId(event.target.value === '' ? null : Number(event.target.value))}
          options={[
            { value: '', label: '— Chọn đợt (Lần · Tháng · Năm) —' },
            ...candidateRounds.map((round) => ({ value: String(round.id), label: roundLabel(round) })),
          ]}
        />
      </p>
      {roundId != null && previewQuery.isPending && (
        <p className="debit-note" style={{ margin: '8px 0' }}>Đang tải bảng xem trước của đợt…</p>
      )}
      {/* SIL-1395 (DEB-01) — a refused save/preview load keeps the server's
          clear message ON SCREEN with its [Làm mới] remedy (a toast fades
          before the operator can act on it). */}
      {previewQuery.isError && (
        <div role="alert" style={{ display: 'grid', gap: 6, margin: '8px 0' }}>
          <p className="debit-note" style={{ margin: 0, color: 'var(--err)' }}>
            {previewQuery.error.message}{onRefresh ? '' : ' Đóng hộp thoại rồi tải lại bảng.'}
          </p>
          {onRefresh && (
            <div><button type="button" className="btn btn--secondary btn--sm" onClick={handleRefresh}>Làm mới</button></div>
          )}
        </div>
      )}
      {error && (
        <div role="alert" style={{ display: 'grid', gap: 6, margin: '8px 0' }}>
          <p className="debit-note" style={{ margin: 0, color: 'var(--err)' }}>
            {error}{onRefresh ? '' : ' Đóng hộp thoại rồi tải lại bảng.'}
          </p>
          {onRefresh && (
            <div><button type="button" className="btn btn--secondary btn--sm" onClick={handleRefresh}>Làm mới</button></div>
          )}
        </div>
      )}
      {/* SIL-1324 (K2.173 §2.2.9) — the per-line 4-component reconciliation,
          ALWAYS visible while a đợt is picked: lệch renders it under the
          mismatch alert with the FIRST divergence named (and the office
          trio's reconciliation act), khớp renders the SAME table as the
          khớp evidence — no more silent export. Each line carries its four
          components (cước gốc / phụ phí dầu / chi phí đã duyệt / VAT) on both
          computations — Debit Note sẽ xuất vs đợt đã chốt — plus the net row
          that stays the export gate. A missing side reads '—', never a
          fabricated 0₫. */}
      {variance != null && !variance.reconciled && (
        <div className="debit-round-variance" role="region" aria-label="Đối chiếu chênh lệch theo lô">
          <p className="debit-round-variance__summary" role="alert">
            Đợt ghi nhận tổng {formatCurrency(variance.totals.closedTotal)}, phí hiện cho{' '}
            {variance.totals.exportNet == null ? '—' : formatCurrency(variance.totals.exportNet)}
            {' '}(chênh lệch {variance.totals.varianceNet == null ? '—' : formatCurrency(variance.totals.varianceNet)}){' '}
            — {variance.mismatchCount > 0 ? `${variance.mismatchCount} lô lệch` : 'chưa tính được đủ số dòng'}
            {variance.closedBasis === 'BOARD_FALLBACK' ? ' · số "đã chốt" mỗi lô đọc từ bảng điều động hiện hành (đợt cũ chưa ghi số chốt theo lô)' : ''}.
          </p>
          {variance.firstMismatch && (
            <p className="debit-round-variance__first">
              Điểm lệch đầu tiên: lô {variance.firstMismatch.billOrBooking ?? `#${variance.firstMismatch.shipmentId}`}
              {' — '}{COMPONENT_LABELS[variance.firstMismatch.component]} ({formatCurrency(variance.firstMismatch.diff)}).
            </p>
          )}
          {/* SIL-1363 (FIN-01) — "nếu chặn thì nêu rõ dòng thiếu": the named
              refusal, verbatim. When the bridge CAN carry the gap its named
              "bill trước" rows explain the delta at line level (the reason
              the historical comparison used to read unexplained). */}
          {variance.reconciliation?.block && (
            <p className="debit-round-variance__first" role="alert">
              {variance.reconciliation.block.message}
            </p>
          )}
          {variance.reconciliation && variance.reconciliation.lines.length > 0 && (
            <p className="debit-round-variance__first">
              Đối chiếu vào Debit Note: {variance.reconciliation.lines
                .map((line) => `${line.label} — ${formatCurrency(line.amount)}`)
                .join(' · ')}.
            </p>
          )}
          {varianceComponentTable(variance)}
          {reconcileError && (
            <p className="debit-note" role="alert" style={{ margin: '8px 0 0', color: 'var(--err)' }}>{reconcileError}</p>
          )}
          {canReconcile ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
              <Btn variant="secondary" size="sm" disabled={reconcileMutation.isPending} onClick={requestReconcile}>
                {reconcileMutation.isPending ? 'Đang đối chiếu…' : 'Đối chiếu theo phí đã khóa'}
              </Btn>
            </div>
          ) : (
            <p className="debit-round-variance__note" style={{ margin: '8px 0 0' }}>
              Chỉ Quản trị / Giám đốc / Kế toán đối chiếu được — liên hệ kế toán để xử lý chênh lệch.
            </p>
          )}
        </div>
      )}
      {variance != null && variance.reconciled && (
        <div className="debit-round-variance debit-round-variance--ok" role="region" aria-label="Đối soát từng dòng">
          <p className="debit-round-variance__ok">
            Đối soát từng dòng — khớp: Debit Note sẽ xuất ≡ đợt đã chốt ({variance.items.length} lô · 4 thành phần).
          </p>
          {variance.reconciliation && variance.reconciliation.lines.length > 0 && (
            <p className="debit-round-variance__first">
              Đối chiếu đủ phát sinh đợt chốt (kể cả bill trước): {variance.reconciliation.lines
                .map((line) => `${line.label} — ${formatCurrency(line.amount)}`)
                .join(' · ')}.
            </p>
          )}
          {varianceComponentTable(variance)}
        </div>
      )}
      {/* The audit trail: this đợt's reconciliation rows (who / why / when /
          old→new), visible even after the totals agree — the correction is
          never silent. */}
      {variance != null && variance.history.length > 0 && (
        <div className="debit-round-variance__history">
          <p className="debit-round-variance__history-title">Nhật ký đối chiếu</p>
          <ul>
            {variance.history.map((event) => (
              <li key={event.at}>
                {new Date(event.at).toLocaleString('vi-VN')} — {event.actorName ?? '—'}:{' '}
                {formatCurrency(event.beforeAmount)} → {formatCurrency(event.afterAmount)} (chênh lệch {formatCurrency(event.varianceNet)}) — “{event.reason}”
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview && (
        <div className="debit-note-preview__wrap" role="region" aria-label={preview.round.direction === 'TRA' ? 'Bảng bản kê công nợ nhà xe phải trả' : 'Bảng tổng hợp Debit Note'} tabIndex={0}>
          {/* SIL-1092 (K3.86 + K6.32) — the plate columns are DIRECTION-AWARE:
              a THU đợt is the customer Debit Note (BKS báo khách only); a TRA
              đợt is the BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ (BKS thực of the trips
              + loại xe tính cước trả). The billing plate is never rendered on
              the TRA side — the wire carries it as null. */}
          {preview.round.direction === 'TRA' && (
            <p className="debit-note" style={{ margin: '0 0 8px', fontWeight: 600 }}>
              Bản kê công nợ nhà xe phải trả
              {selectedRound?.carrierLabel ? ` — nhà xe: ${selectedRound.carrierLabel}` : ''}
              {' '}· in BKS thực, không in BKS báo khách
            </p>
          )}
          <table className="debit-note-preview">
            <thead>
              <tr>
                <th scope="col">Lô</th>
                <th scope="col">Khách hàng</th>
                {preview.round.direction === 'TRA' ? (
                  <>
                    <th scope="col">BKS thực</th>
                    <th scope="col">Loại xe tính cước trả</th>
                  </>
                ) : (
                  <>
                    <th scope="col">BKS báo khách</th>
                    {/* SIL-1094 (KB §3.6.5 K3.87) — dòng lô ghép mang chú
                        thích "Ghép xe cùng Bill [Số Bill Lô 1]". */}
                    <th scope="col">GHI CHÚ</th>
                  </>
                )}
                <th scope="col">Tiền trước thuế</th>
              </tr>
            </thead>
            <tbody>
              {preview.items.map((item) => (
                <tr key={item.shipmentId}>
                  {/* SIL-868 — the Lô cell names the SỐ BILL/BOOKING (the
                      customer-visible identity); the internal SHP-* code
                      never reaches the preview. */}
                  <td>{item.billOrBooking ?? `#${item.shipmentId}`}</td>
                  <td>{item.customerName ?? preview.round.customerName ?? '—'}</td>
                  {preview.round.direction === 'TRA' ? (
                    <>
                      <td>{item.actualTruckNo?.trim() || '—'}</td>
                      <td>{item.vehicleType?.trim() || '—'}</td>
                    </>
                  ) : (
                    <>
                      {/* Ticket 18/11 Task 2.4: hiển thị 100% BKS báo khách — the
                          same effectiveBillingPlate law the issued lines stamp. */}
                      <td>{item.billingTruckNo?.trim() || '—'}</td>
                      {/* SIL-1094 — GHI CHÚ: the merge note on a merged member
                          row; a lot without a merge carries no note (absence
                          is not data). */}
                      <td>{item.mergeNote ?? ''}</td>
                    </>
                  )}
                  <td className="debit-note-preview__money">{formatCurrency(item.net)}</td>
                </tr>
              ))}
              {/* SIL-1363 (FIN-01) — the bridge rows the note prints ("phát
                  sinh đợt chốt … bill trước"), named with their money. The
                  bridged money ALREADY rides its lot's row (the row = what
                  the note prints for that lot), so the amount stays in the
                  label — printing it in the money column again would
                  double-count the table against its own four closing totals. */}
              {(preview.reconciliationLines ?? []).map((line) => (
                <tr key={`recon-${line.shipmentId ?? 'round'}-${line.amount}`}>
                  <td colSpan={5}>{line.label} — {formatCurrency(line.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td colSpan={4}>Tổng tiền trước thuế</td><td className="debit-note-preview__money">{formatCurrency(preview.totals.net)}</td></tr>
              {/* Giảm giá has no source on the frozen billing path (a
                  negotiated discount folds into the receivable lines) — the
                  row renders the honest empty sum, never a fabricated number. */}
              <tr><td colSpan={4}>Giảm giá</td><td className="debit-note-preview__money">{formatCurrency(0)}</td></tr>
              <tr><td colSpan={4}>VAT</td><td className="debit-note-preview__money">{formatCurrency(preview.totals.tax)}</td></tr>
              <tr><td colSpan={4}>Tổng tiền sau thuế</td><td className="debit-note-preview__money">{formatCurrency(preview.totals.gross)}</td></tr>
            </tfoot>
          </table>
        </div>
      )}
      {candidateRounds.length === 0 && (
        <p className="debit-note" style={{ margin: '8px 0 0' }}>
          Chưa có đợt chốt (Lần/Tháng/Năm) cho khách của lựa chọn — tạo đợt ở [Chọn Debit] để gán trước khi lưu.
        </p>
      )}
      {selectedRound == null && candidateRounds.length > 0 && (
        <p className="debit-note" style={{ margin: '8px 0 0' }}>
          Chọn đợt chốt để gom toàn bộ lô của đợt vào bảng xem trước — chưa chọn đợt thì chưa thể lưu Debit Note.
        </p>
      )}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <Btn variant="secondary" size="sm" disabled={busy} onClick={onClose}>Hủy</Btn>
        {/* KB K10.46 §10.7.4 — the download button exports the preview as
            XLSX and NEVER creates a Debit Note; only [Lưu] writes Công nợ.
            SIL-1324 — both acts additionally demand the reconciliation
            evidence: the per-line table must prove the two computations
            agree (reconciled) before anything issues. */}
        <Btn variant="secondary" size="sm" disabled={busy || preview == null || !exportProven} onClick={() => onDownloadXlsx(preview!)}>
          {busy ? 'Đang xuất file…' : 'Lưu và tải file XLSX'}
        </Btn>
        <Btn variant="primary" size="sm" disabled={busy || savePayload == null || !exportProven} onClick={() => onSaveOnly(savePayload!)}>
          {busy ? 'Đang lưu…' : 'Lưu'}
        </Btn>
      </div>
      {/* FIN-01 — the reconciliation reason prompt (portal, same hook the
          unlock/adjust flows ride): Confirm stays disabled until a non-empty
          reason, so the server's mandatory-reason guard is the backstop, not
          the front line. */}
      {reasonDialog}
    </Modal>
  );
}
