// SIL-1402/SIL-1416 — ONE export act for BOTH debit surfaces. The Ghép bộ
// Debit page (/accounting/ghep-bo-debit) and the CUS settlement page
// (/shipments-debit) run the SAME [Xuất Debit Note] chain — preview-first
// (SIL-866/FB-094), issuance reconciled against the preview (SIL-855), XLSX
// export of the PREVIEW only (KB K10.37 §10.6.9 + K10.46 §10.7.4: only
// [Lưu] writes Công nợ). The pages own the busy/error state, cache
// invalidation and the consent modal; this module owns the two acts so the
// surfaces can never drift.
import { formatCurrency } from '../../lib/format';
import { downloadCSV } from '../../lib/csv';
import type { DebitNoteRoundPreview, DebitNoteRoundPreviewItem } from '../../api/accountingDebitClient';
import { createDebitNoteBatch } from '../../api/shipmentDebit';
import type { DebitNoteSavePayload } from './DebitNotePreviewDialog';

/** KB K10.37 §10.6.9 + K10.46 §10.7.4 — [Lưu và tải file XLSX] exports the
 *  PREVIEW as XLSX and creates NO Debit Note: no
 *  POST /shipments/debit-notes, nothing reaches Công nợ. SIL-1092
 *  (K3.86 + K6.32) — direction-aware file: a THU đợt prints the GIẤY BÁO NỢ
 *  (BKS báo khách); a TRA đợt prints the BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ
 *  (BKS thực + loại xe tính cước trả, never the billing plate). `fileStem`
 *  is the selection's leading Số Bill/Booking (or its fallback). */
export async function downloadRoundPreviewXlsx(preview: DebitNoteRoundPreview, fileStem: string): Promise<void> {
  // SIL-1092 (K3.86/K6.32) — chiều rides the label (Phải thu/Phải trả) so
  // the toast cannot confuse a THU and a TRA đợt of the same kỳ; the
  // subtitle below inherits it instead of repeating the ternary.
  const roundLabel = `Lần ${preview.round.roundNo} · ${preview.round.periodKey} · ${preview.round.direction === 'THU' ? 'Phải thu' : 'Phải trả'}`;
  const isTra = preview.round.direction === 'TRA';
  // SIL-1510 — the header names the STATEMENT'S RECIPIENT: a TRA workbook is
  // addressed to the nhà xe ('nhà xe: …' — the preview dialog's label, a named
  // gap '—' when unresolved, never a borrowed customer name), while the
  // customer stays a per-row fact only; the THU GIẤY BÁO NỢ keeps the customer
  // as its header identity, unchanged.
  const counterparty = isTra
    ? `nhà xe: ${preview.round.carrierLabel?.trim() || '—'}`
    : preview.round.customerName ?? '—';
  const plateHeaders: string[] = isTra
    ? ['BKS thực', 'Loại xe tính cước trả']
    : ['BKS báo khách', 'GHI CHÚ'];
  const headers = ['Lô', 'Khách hàng', ...plateHeaders, 'Tiền trước thuế'];
  const rowCells = (item: DebitNoteRoundPreviewItem): Array<string | number> => [
    item.billOrBooking ?? `#${item.shipmentId}`,
    item.customerName ?? preview.round.customerName ?? '—',
    ...(isTra
      ? [item.actualTruckNo?.trim() || '—', item.vehicleType?.trim() || '—']
      // SIL-1094 — GHI CHÚ: "Ghép xe cùng Bill [Số Bill Lô 1]" trên dòng lô
      // ghép; lô không ghép để trống (absence is not data).
      : [item.billingTruckNo?.trim() || '—', item.mergeNote?.trim() || '']),
    item.net,
  ];
  // The 4 closing rows keep the preview table's shape: label + one empty
  // cell per middle column + the money in the last column.
  const totalsRow = (label: string, value: number): Array<string | number> => [
    label, ...Array<string>(headers.length - 2).fill(''), value,
  ];
  await downloadCSV(
    `${isTra ? 'ban-ke-cong-no-nha-xe-phai-tra' : 'giay-bao-no'}-${fileStem}.xlsx`,
    headers,
    [
      ...preview.items.map(rowCells),
      // 4 dòng tổng — cùng bảng xem trước trong hộp thoại.
      totalsRow('Tổng tiền trước thuế', preview.totals.net),
      totalsRow('Giảm giá', 0),
      totalsRow('VAT', preview.totals.tax),
      totalsRow('Tổng tiền sau thuế', preview.totals.gross),
    ],
    {
      title: isTra ? 'BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ' : 'GIẤY BÁO NỢ',
      subtitle: `Đợt ${roundLabel} · ${counterparty} · VAT ${preview.round.vatRate}%`,
      // SIL-1094 — both directions share the 5-column shape now (GHI CHÚ
      // on the THU Debit Note, Loại xe tính cước trả on the TRA sheet).
      columnTypes: ['text', 'text', 'text', 'text', 'currency'],
      hideTotals: true,
    },
  );
}

/** The SAVE act (SIL-855 contract): [Lưu] issues the consolidated note for
 *  the CHOSEN ĐỢT — its full lot set — and reconciles the issued totals
 *  against the preview's. This is the ONLY act that pushes to Công nợ
 *  (KB K10.37 §10.6.9 + K10.46 §10.7.4); the caller invalidates its boards
 *  after a clean resolve. Throws the verbatim refusal the preview dialog
 *  surfaces inside the popup (pattern catch surface error.message). */
export async function issueConsolidatedDebitNote(payload: DebitNoteSavePayload): Promise<void> {
  if (payload.lotIds.length === 0) throw new Error('Không có lô nào được chọn.');
  const { id: documentId, totalNet, totalTax, totalGross } = await createDebitNoteBatch(payload.lotIds, payload.roundId);
  if (totalNet != null && (totalNet !== payload.totals.net || totalTax !== payload.totals.tax || totalGross !== payload.totals.gross)) {
    throw new Error(
      `Tổng Debit Note phát hành (#${documentId}) lệch bảng xem trước đợt ${payload.roundLabel}`
      + ` — phát hành ${formatCurrency(totalNet)}/${formatCurrency(totalTax)}/${formatCurrency(totalGross)}`
      + ` so với xem trước ${formatCurrency(payload.totals.net)}/${formatCurrency(payload.totals.tax)}/${formatCurrency(payload.totals.gross)}.`
      + ' Số liệu đã đẩy sang Công nợ. Không tự động tải file.',
    );
  }
}
