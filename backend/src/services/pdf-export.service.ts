import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { BillingDocument } from '@tingting/shared';
import { statementReconciliation } from '@tingting/shared';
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
  return new Date(value).toLocaleDateString('vi-VN');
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
  const lines = [`${viDate(row.timestamp)} · ${row.note || row.tripCode || row.txnType}`];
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

export async function exportDebitNotePdf(docData: BillingDocument): Promise<Buffer> {
  return collectPdf((doc) => {
    heading(
      doc,
      'GIẤY BÁO NỢ',
      `Kỳ ${viDate(docData.rangeFrom)} – ${viDate(docData.rangeTo)}`,
    );
    doc.font('Bold').fontSize(11).fillColor('#14251d')
      .text(`Khách hàng: ${docData.entityName ?? 'Chưa xác định'}`);
    doc.font('Regular').fontSize(10)
      .text(`Trạng thái: ${docData.debitNoteStatus ?? 'DRAFT'}`);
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

    ensureSpace(doc, 60);
    doc.moveTo(48, doc.y).lineTo(doc.page.width - 48, doc.y)
      .strokeColor('#b8c8c0').stroke();
    doc.moveDown(0.6);
    doc.font('Bold').fontSize(13).fillColor('#0b5d3b')
      .text(`Tổng cộng: ${money(docData.totalInclVat)}`, { align: 'right' });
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
