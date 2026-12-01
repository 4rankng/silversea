import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { BillingDocument } from '@tingting/shared';
import { statementReconciliation, DEBIT_NOTE_STATUS_LABELS } from '@tingting/shared';
import type { CustomerStatementData } from './statement.service';
import { statementReceiptCode, STATEMENT_RECONCILIATION, STATEMENT_METRIC_DEFINITIONS, statementPeriodLabel } from './statement-export-render.service';

const serviceDir = path.dirname(fileURLToPath(import.meta.url));

function fontPath(filename: string): string {
  const candidates = [
    path.resolve(serviceDir, '../assets', filename),
    path.resolve(serviceDir, '../../../frontend/public/fonts', filename),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error(`Không tìm thấy phông chữ PDF: ${filename}`);
  return found;
}

function money(value: number | string | null | undefined): string {
  return `${Number(value ?? 0).toLocaleString('vi-VN')} ₫`;
}

function viDate(value: string | Date): string {
  // SIL-1506 (EXP-08) — one business-date law (Asia/Ho_Chi_Minh) across UI,
  // PDF and XLSX: never the host/UTC date of the instant (an 17:00Z receipt
  // printed 28/11 while the UI and filter said 29/11).
  return new Date(value).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

function collectPdf(render: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Creator: 'TransTing' } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('Regular', fontPath('BeVietnamPro-Regular.ttf'));
    doc.registerFont('Bold', fontPath('BeVietnamPro-SemiBold.ttf'));
    render(doc);
    doc.end();
  });
}

function heading(doc: PDFKit.PDFDocument, title: string, subtitle: string): void {
  doc.font('Bold').fontSize(20).fillColor('#0b5d3b').text(title);
  doc.moveDown(0.25);
  doc.font('Regular').fontSize(10).fillColor('#52635b').text(subtitle);
  doc.moveDown(1);
}

function ensureSpace(doc: PDFKit.PDFDocument, height = 48): void {
  if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

// SIL-1443 — payment lines carry the accountant-typed receipt code verbatim
// (Folio §6.2 chứng từ), the same law as the web/print/XLSX outputs. Pure
// seam so the line composition is unit-testable without PDFKit/fonts.
export function customerStatementPdfRowLines(row: CustomerStatementData['ledgerRows'][number]): string[] {
  // SIL-1489 (QA-2) — không bao giờ rơi xuống mã chuyến nội bộ trên mặt khách.
  const lines = [`${viDate(row.timestamp)} · ${row.note || row.billNumber || row.txnType}`];
  const receiptCode = statementReceiptCode(row);
  if (receiptCode) lines.push(receiptCode);
  lines.push(`Ghi nợ: ${money(row.debit)}   Thanh toán: ${money(row.credit)}   Số dư: ${money(row.balance)}`);
  return lines;
}

// SIL-1444 — the statement head labels "dư nợ phải thu" and "tiền thu chưa
// phân bổ" separately and ends on the reconciliation (phép đối chiếu), so
// the PDF can never show two unlabelled "Số dư" meanings again.
export function customerStatementPdfHeaderLines(data: Pick<CustomerStatementData, 'totalOutstanding' | 'unappliedCash' | 'periodSummary' | 'ledgerRows'>): string[] {
  // SIL-1444 — one computation for "Số dư cuối kỳ" (computePeriodSummary's
  // closingBalance); statementClosingBalance keeps the absent-summary
  // fallback identical on web, PDF and XLSX — the statement's own row metric.
  // Round 3 (QA #13177): the reconciliation is a bridge — the derived
  // reconciling item "Chênh lệch đối chiếu" keeps the printed equation true
  // by construction (debt − unapplied − difference = closing).
  const recon = statementReconciliation({
    totalOutstanding: data.totalOutstanding,
    unappliedCash: data.unappliedCash,
    closingBalance: data.periodSummary?.closingBalance,
    ledgerRows: data.ledgerRows,
  });
  return [
    `Dư nợ phải thu: ${money(recon.totalOutstanding)}`,
    `Tiền thu chưa phân bổ: ${money(recon.unappliedCash)}`,
    `Chênh lệch đối chiếu: ${money(recon.difference)}`,
    `${STATEMENT_RECONCILIATION}: ${money(recon.closingBalance)}`,
    STATEMENT_METRIC_DEFINITIONS,
  ];
}

// SIL-1503 (EXP-05) — status labels come from @tingting/shared (one source for
// portal card + PDF; a parallel fix pins the parity test there).

/** SIL-1503 (EXP-05) — the debit-note header identity lines: the customer
 *  name from the portal record (the same live resolver the XLSX path uses —
 *  the frozen doc.entityName is often unstamped and printed 'Chưa xác định'),
 *  and the status localized with the shared portal labels, never a raw enum.
 *  Pure seam for the unit tree. */
export function customerDebitNotePdfHeaderLines(
  customerName: string | null | undefined,
  status: BillingDocument['debitNoteStatus'],
): string[] {
  return [
    `Khách hàng: ${customerName?.trim() || 'Chưa xác định'}`,
    `Trạng thái: ${DEBIT_NOTE_STATUS_LABELS[status ?? 'DRAFT'] ?? status ?? 'DRAFT'}`,
  ];
}

/** SIL-1504 (EXP-06) — the PDF's closing arithmetic with explicit fallbacks:
 *  the optional document totals (totalNet/totalTax/totalGross) may be
 *  unstamped on legacy rows — fall back to the line sums (effective amount =
 *  amountOverride ?? baseAmount) and totalInclVat, never a fabricated 0.
 *  vatRatePercent is the single uniform tax rate behind the tax amount, read
 *  from the lines' vatRate data (never a hardcoded 8%), else null. */
export function resolveDebitNotePdfTotals(
  docData: Pick<BillingDocument, 'lines' | 'totalNet' | 'totalTax' | 'totalGross' | 'totalInclVat'>,
): { net: number; tax: number; gross: number; vatRatePercent: number | null } {
  const lines = docData.lines.filter((line) => !line.excluded);
  const net = docData.totalNet
    ?? lines.reduce((sum, line) => sum + (line.amountOverride ?? line.baseAmount ?? 0), 0);
  const tax = docData.totalTax
    ?? lines.reduce((sum, line) => sum + (line.taxAmount ?? 0), 0);
  const gross = docData.totalGross ?? docData.totalInclVat;
  const rates = [...new Set(lines
    .filter((line) => (line.taxAmount ?? 0) !== 0 && line.vatRate != null)
    .map((line) => line.vatRate))];
  const vatRatePercent = rates.length === 1 && rates[0]! > 0 ? Math.round(rates[0]! * 100) : null;
  return { net, tax, gross, vatRatePercent };
}

/** SIL-1505 (EXP-07) — a canceled note must never forward as payable: the PDF
 *  carries the cancellation banner under the header. Null on live notes. */
export function debitNotePdfCancellationBanner(status: BillingDocument['debitNoteStatus']): string | null {
  return status === 'CANCELED'
    ? 'GIẤY BÁO NỢ ĐÃ HỦY — số tiền dưới đây là lịch sử, không còn phải trả.'
    : null;
}

/** SIL-1504 (EXP-06) — the pre-VAT subtotal + VAT lines that make the charge
 *  rows sum to the printed total without inference (4.160.000 + 550.000 +
 *  376.800 = 5.086.800). The rate label comes from the data; a missing or
 *  mixed rate prints plain "VAT". SIL-1505 (EXP-07): the total line reads as
 *  HISTORICAL on a canceled note. */
export function customerDebitNotePdfTotalLines(
  totals: { net: number; tax: number; gross: number; vatRatePercent: number | null },
  status: BillingDocument['debitNoteStatus'],
): string[] {
  return [
    `Tạm tính trước VAT: ${money(totals.net)}`,
    `VAT${totals.vatRatePercent != null ? ` (${totals.vatRatePercent}%)` : ''}: ${money(totals.tax)}`,
    `${status === 'CANCELED' ? 'Tổng thanh toán (chứng từ ĐÃ HỦY — không phải trả)' : 'Tổng thanh toán (bao gồm VAT)'}: ${money(totals.gross)}`,
  ];
}

export async function exportDebitNotePdf(docData: BillingDocument, customerName?: string | null): Promise<Buffer> {
  return collectPdf((doc) => {
    heading(
      doc,
      'GIẤY BÁO NỢ',
      `Kỳ ${viDate(docData.rangeFrom)} – ${viDate(docData.rangeTo)}`,
    );
    const [customerLine, statusLine] = customerDebitNotePdfHeaderLines(
      customerName ?? docData.entityName,
      docData.debitNoteStatus,
    );
    doc.font('Bold').fontSize(11).fillColor('#14251d')
      .text(customerLine);
    doc.font('Regular').fontSize(10)
      .text(statusLine);
    // SIL-1505 (EXP-07) — canceled notes print a prominent banner + the totals
    // read as historical below.
    const banner = debitNotePdfCancellationBanner(docData.debitNoteStatus);
    if (banner) {
      doc.font('Bold').fontSize(11).fillColor('#b91c1c').text(banner);
    }
    doc.moveDown(0.8);

    for (const [index, line] of docData.lines.filter((item) => !item.excluded).entries()) {
      ensureSpace(doc, 54);
      const amount = line.amountOverride ?? line.baseAmount;
      doc.font('Bold').fontSize(10).fillColor('#14251d')
        .text(`${index + 1}. ${line.typeLabel || line.description || 'Khoản phải thu'}`);
      doc.font('Regular').fontSize(9).fillColor('#52635b')
        .text(line.description || line.routeName || '—');
      doc.font('Bold').fontSize(10).fillColor('#14251d')
        .text(money(amount), { align: 'right' });
      doc.moveDown(0.5);
    }

    ensureSpace(doc, 72);
    doc.moveTo(48, doc.y).lineTo(doc.page.width - 48, doc.y)
      .strokeColor('#b8c8c0').stroke();
    doc.moveDown(0.6);
    // SIL-1504 (EXP-06) — the charge lines above print pre-VAT amounts, so the
    // total block must reconcile without manual inference: net + VAT = gross.
    const totals = resolveDebitNotePdfTotals(docData);
    const [subtotalLine, vatLine, totalLine] = customerDebitNotePdfTotalLines(totals, docData.debitNoteStatus);
    doc.font('Regular').fontSize(10).fillColor('#52635b')
      .text(subtotalLine, { align: 'right' });
    doc.font('Regular').fontSize(10).fillColor('#52635b')
      .text(vatLine, { align: 'right' });
    doc.font('Bold').fontSize(13).fillColor('#0b5d3b')
      .text(totalLine, { align: 'right' });
    doc.moveDown(1);
    doc.font('Regular').fontSize(8).fillColor('#708078')
      .text(`Xuất ngày ${new Date().toLocaleDateString('vi-VN')}`, { align: 'right' });
  });
}

export async function exportCustomerStatementPdf(data: CustomerStatementData): Promise<Buffer> {
  return collectPdf((doc) => {
    heading(doc, 'SAO KÊ CÔNG NỢ', `Khách hàng: ${data.customer.name}`);
    // SIL-1446 — the file states the period it covers.
    doc.font('Regular').fontSize(10).fillColor('#52635b')
      .text(statementPeriodLabel({ dateFrom: data.periodSummary?.dateFrom ?? null, dateTo: data.periodSummary?.dateTo ?? null }));
    const [debtLine, unappliedLine, reconciliationLine] = customerStatementPdfHeaderLines(data);
    doc.font('Bold').fontSize(12).fillColor('#14251d').text(debtLine);
    doc.font('Regular').fontSize(10).fillColor('#52635b').text(unappliedLine);
    doc.font('Regular').fontSize(10).fillColor('#52635b').text(reconciliationLine);
    doc.moveDown(0.8);

    if (data.ledgerRows.length === 0) {
      doc.font('Regular').fontSize(10).fillColor('#52635b')
        .text('Không có phát sinh trong khoảng thời gian này.');
    }

    for (const row of data.ledgerRows) {
      ensureSpace(doc, 54);
      const lines = customerStatementPdfRowLines(row);
      doc.font('Bold').fontSize(9).fillColor('#14251d').text(lines[0]);
      for (const line of lines.slice(1)) {
        doc.font('Regular').fontSize(8).fillColor('#52635b').text(line);
      }
      doc.moveDown(0.5);
    }

    doc.moveDown(0.8);
    doc.font('Regular').fontSize(8).fillColor('#708078')
      .text(`Xuất ngày ${new Date().toLocaleDateString('vi-VN')}`, { align: 'right' });
  });
}
