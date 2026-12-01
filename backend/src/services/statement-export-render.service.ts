// Statement XLSX/HTML renderer shared by the customer and supplier statement
// leaves: one export-config shape drives both the Segoe-UI-styled workbook and
// the printable HTML letterhead. Extracted from statement.service.ts verbatim
// (pure code movement).
import { TxnType, statementClosingBalance, statementReconciliation } from '@tingting/shared';
import type { PeriodSummary } from '@tingting/shared';
import { escapeHtml } from '../lib/format';
import { isoDateVn } from '../lib/vn-date';
import { getCompanyInfo } from './company-info.service';
import { stampCompanyHeaderXlsx, companyHeaderHtml, loadLogoDataUrl } from './lib/export-company';
import type { EnrichedLedgerRow, CustomerStatementData } from './statement-shared.service';

// SIL-1443 — the receipt code the accountant typed (Folio §6.2 chứng từ) is
// the customer's reconciliation key against bank/cash books. It renders
// VERBATIM (leading zeros, '/') on every payment line of every statement
// output; rows that carry their own references keep them untouched.
// SIL-1481 (EXP-01) — "mỗi dòng thanh toán" includes AP payments
// (VENDOR_PAYMENT, receiptId là tham chiếu đối chiếu của NCC — Folio §6.2);
// trước đây chỉ dòng thu (PAYMENT_RECEIVED) mang mã nên sao kê NCC mất tham
// chiếu thanh toán.
export function statementReceiptCode(row: Pick<EnrichedLedgerRow, 'txnType' | 'receiptId'>): string | null {
  return (row.txnType === TxnType.PAYMENT_RECEIVED || row.txnType === TxnType.VENDOR_PAYMENT) && row.receiptId
    ? row.receiptId
    : null;
}

/** Ghi-chú cell text (XLSX): note plus the verbatim receipt code on its own line. */
export function statementNoteText(row: Pick<EnrichedLedgerRow, 'txnType' | 'receiptId' | 'note'>): string {
  const code = statementReceiptCode(row);
  return code ? `${row.note ?? ''}\n${code}` : (row.note ?? '');
}

/** Ghi-chú cell HTML (printable/PDF letter): note plus the receipt code line. */
export function statementNoteHtml(row: Pick<EnrichedLedgerRow, 'txnType' | 'receiptId' | 'note'>): string {
  const code = statementReceiptCode(row);
  return code
    ? `${escapeHtml(row.note ?? '')}<br><span class="ref">${escapeHtml(code)}</span>`
    : escapeHtml(row.note ?? '');
}

/** Owner ruling 29/11 (SIL-1413 supersession): ₫ is the only VND symbol. */
export const STATEMENT_XLSX_HEADERS = ['Ngày', 'Tuyến đường', 'Số Container', 'Loại giao dịch', 'Nợ (₫)', 'Có (₫)', 'Số dư (₫)', 'Ghi chú'] as const;

// SIL-1444 — "dư nợ" and "tiền thu chưa phân bổ" are two distinct metrics
// (Folio §6.2: phân biệt ghi nợ, thực thu và phân bổ). The reconciliation is
// a BRIDGE, not an identity claim (round 3, QA #13177): the receivable
// snapshot basis and the ledger closing basis can disagree (Long Minh: off by
// 12.775.000 ₫), so the printed equation carries the derived reconciling item
// "Chênh lệch đối chiếu" and stays true by construction on every dataset.
export const STATEMENT_RECONCILIATION = 'Số dư cuối kỳ = Dư nợ phải thu − Tiền thu chưa phân bổ − Chênh lệch đối chiếu';

// AC "Định nghĩa rõ dư nợ và tiền có chưa phân bổ": the definitions ship
// with every exported file (PDF / XLSX / HTML letter).
export const STATEMENT_METRIC_DEFINITIONS = 'Định nghĩa: Dư nợ phải thu = tổng các khoản còn phải thu · Tiền thu chưa phân bổ = tiền đã thu chưa ghép vào khoản phải thu · Chênh lệch đối chiếu = phần chênh giữa nợ phải thu và số dư sổ cái';

// SIL-1446 — every exported file states the period it covers ("ghi rõ khoảng
// ngày trong file") so a file can never masquerade as another range. Date-only
// ISO is formatted manually — no TZ-dependent Date parsing on the server.
export function statementPeriodLabel(period?: { dateFrom: string | null; dateTo: string | null } | null): string {
  const fmt = (iso: string) => iso.split('-').reverse().join('/');
  if (period?.dateFrom && period.dateTo) return `Kỳ sao kê: Từ ${fmt(period.dateFrom)} đến ${fmt(period.dateTo)}`;
  if (period?.dateFrom) return `Kỳ sao kê: Từ ${fmt(period.dateFrom)}`;
  if (period?.dateTo) return `Kỳ sao kê: Đến ${fmt(period.dateTo)}`;
  return 'Kỳ sao kê: Toàn bộ lịch sử';
}

export interface StatementExportConfig {
  heading: string;
  sheetName?: string;
  entityLabel: string;
  entityName: string;
  contactLines: string[];
  txnLabels: Record<string, string>;
  ledgerRows: EnrichedLedgerRow[];
  totalOutstanding: number;
  /** SIL-1444 — the two labelled metrics + closing for the reconciliation
   *  block. Omitted (supplier leaves) renders only the debt total. */
  unappliedCash?: number;
  closingBalance?: number;
  /** SIL-1446 — the period the file covers ("ghi rõ khoảng ngày trong file").
   *  `null` bounds render "Toàn bộ lịch sử". */
  period?: { dateFrom: string | null; dateTo: string | null } | null;
  /** SIL-1481 (EXP-01) — "số dư đầu, phát sinh, số dư cuối" của kỳ sao kê.
   *  Omitted (AR leaves) keeps the file as-is; supplier leaves pass theirs. */
  periodSummary?: PeriodSummary;
  /** SIL-1481 (EXP-01) — the total-outstanding row's side wording: 'PHAI_THU'
   *  (default — customer/AR statements) or 'PHAI_TRA' (supplier/AP ones). A
   *  payable statement must never read "phải thu" (QA 13594(e)/13569). */
  debtSide?: 'PHAI_THU' | 'PHAI_TRA';
  agingBuckets: Array<{ range: string; amount: number }>;
  unpaidTrips?: CustomerStatementData['unpaidTrips'];
}
const SHARED_CSS = `body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1f2937; max-width: 900px; margin: 24px auto; padding: 0 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #6b7280; font-size: 13px; margin-bottom: 16px; }
  .total { font-size: 16px; font-weight: 700; color: #111827; margin: 12px 0; }
  .total-sub { font-size: 13px; color: #374151; margin: -6px 0 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 12.5px; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #e5e7eb; text-align: left; }
  th { background: #f3f4f6; font-weight: 700; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .ref { color: #6b7280; font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; font-size: 11.5px; }
  .aging { width: auto; margin-top: 8px; }
  .aging td { padding: 4px 12px 4px 0; }
  @media print { body { margin: 0; } }`;
export async function buildStatementXlsx(config: StatementExportConfig, dateStr: string, writable: import('stream').Writable): Promise<void> {
  const ExcelJSMod = await import('exceljs');
  const ExcelJS = (ExcelJSMod as Record<string, unknown>).default
    ? ((ExcelJSMod as Record<string, unknown>).default as typeof ExcelJSMod)
    : ExcelJSMod;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(config.sheetName);

  // Enable grid lines
  sheet.views = [{ showGridLines: true }];

  // Border style
  const borderStyle = {
    top: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } },
    left: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } },
    bottom: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } },
    right: { style: 'thin' as const, color: { argb: 'FFD1D5DB' } }
  };

  // Company letterhead (configured on /config/company-info) — rows 1..4.
  const company = await getCompanyInfo();
  const afterHeader = await stampCompanyHeaderXlsx(workbook, sheet, company, { lastCol: 8 });

  // Header/Title Row
  const titleRow = afterHeader + 1;
  sheet.mergeCells(titleRow, 1, titleRow, 8);
  const titleCell = sheet.getCell(titleRow, 1);
  titleCell.value = config.heading.toUpperCase();
  titleCell.font = { name: 'Segoe UI', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00702F' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.getRow(titleRow).height = 36;

  // Partner Info
  const partnerRow = titleRow + 2;
  sheet.getCell(partnerRow, 1).value = `${config.entityLabel}:`;
  sheet.getCell(partnerRow, 1).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF374151' } };
  sheet.getCell(partnerRow, 2).value = config.entityName;
  sheet.getCell(partnerRow, 2).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF111827' } };
  sheet.mergeCells(partnerRow, 2, partnerRow, 8);
  sheet.getRow(partnerRow).height = 20;

  // Contact Info
  let currentOffset = partnerRow + 1;
  config.contactLines.forEach((line) => {
    sheet.getCell(`A${currentOffset}`).value = line;
    sheet.getCell(`A${currentOffset}`).font = { name: 'Segoe UI', size: 10, color: { argb: 'FF4B5563' } };
    sheet.mergeCells(`A${currentOffset}:H${currentOffset}`);
    sheet.getRow(currentOffset).height = 18;
    currentOffset++;
  });

  // Export date
  sheet.getCell(`A${currentOffset}`).value = `Ngày xuất: ${dateStr}`;
  sheet.getCell(`A${currentOffset}`).font = { name: 'Segoe UI', size: 10, italic: true, color: { argb: 'FF6B7280' } };
  sheet.mergeCells(`A${currentOffset}:H${currentOffset}`);
  sheet.getRow(currentOffset).height = 18;
  currentOffset++;

  // SIL-1446 — the period this file covers.
  if (config.period !== undefined) {
    sheet.getCell(`A${currentOffset}`).value = statementPeriodLabel(config.period);
    sheet.getCell(`A${currentOffset}`).font = { name: 'Segoe UI', size: 10, italic: true, color: { argb: 'FF6B7280' } };
    sheet.mergeCells(`A${currentOffset}:H${currentOffset}`);
    sheet.getRow(currentOffset).height = 18;
    currentOffset++;
  }

  // SIL-1481 (EXP-01) — "số dư đầu, phát sinh, số dư cuối" của kỳ sao kê.
  if (config.periodSummary) {
    const summaryRows: Array<[string, number]> = [
      ['SỐ DƯ ĐẦU KỲ:', config.periodSummary.openingBalance],
      ['PHÁT SINH TRONG KỲ:', config.periodSummary.periodActivity],
      ['SỐ DƯ CUỐI KỲ:', config.periodSummary.closingBalance],
    ];
    for (const [label, value] of summaryRows) {
      sheet.getCell(`A${currentOffset}`).value = label;
      sheet.getCell(`A${currentOffset}`).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF374151' } };
      sheet.mergeCells(`A${currentOffset}:D${currentOffset}`);
      sheet.getCell(`E${currentOffset}`).value = value;
      sheet.getCell(`E${currentOffset}`).font = { name: 'Segoe UI', size: 12, bold: true, color: { argb: 'FF374151' } };
      sheet.getCell(`E${currentOffset}`).numFmt = '#,##0" ₫"';
      sheet.mergeCells(`E${currentOffset}:H${currentOffset}`);
      sheet.getRow(currentOffset).height = 22;
      currentOffset++;
    }
  }

  // Total Outstanding Row
  const outstandingRow = currentOffset;
  const debtSideLabel = config.debtSide === 'PHAI_TRA' ? 'DƯ NỢ PHẢI TRẢ' : 'DƯ NỢ PHẢI THU';
  sheet.getCell(`A${outstandingRow}`).value = `TỔNG CỘNG NỢ HIỆN TẠI (${debtSideLabel}):`;
  sheet.getCell(`A${outstandingRow}`).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FFDC2626' } };
  sheet.mergeCells(`A${outstandingRow}:D${outstandingRow}`);

  sheet.getCell(`E${outstandingRow}`).value = config.totalOutstanding;
  sheet.getCell(`E${outstandingRow}`).font = { name: 'Segoe UI', size: 12, bold: true, color: { argb: 'FFDC2626' } };
  sheet.getCell(`E${outstandingRow}`).numFmt = '#,##0" ₫"';
  sheet.mergeCells(`E${outstandingRow}:H${outstandingRow}`);
  sheet.getRow(outstandingRow).height = 22;
  currentOffset++;

  // SIL-1444 — the second metric gets its own labelled row and the ending
  // balance carries its reconciliation (phép đối chiếu) in its label.
  if (config.unappliedCash !== undefined) {
    const unappliedRow = currentOffset;
    sheet.getCell(`A${unappliedRow}`).value = 'TIỀN THU CHƯA PHÂN BỔ:';
    sheet.getCell(`A${unappliedRow}`).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF374151' } };
    sheet.mergeCells(`A${unappliedRow}:D${unappliedRow}`);
    sheet.getCell(`E${unappliedRow}`).value = config.unappliedCash;
    sheet.getCell(`E${unappliedRow}`).font = { name: 'Segoe UI', size: 12, bold: true, color: { argb: 'FF374151' } };
    sheet.getCell(`E${unappliedRow}`).numFmt = '#,##0" ₫"';
    sheet.mergeCells(`E${unappliedRow}:H${unappliedRow}`);
    sheet.getRow(unappliedRow).height = 22;
    currentOffset++;

    // Round 3 (QA #13177) — the bridge's reconciling item is its own
    // labelled row, so the printed equation is true by construction:
    // debt − unapplied − difference = closing. Derived, never refitted.
    const recon = statementReconciliation(config);
    const diffRow = currentOffset;
    sheet.getCell(`A${diffRow}`).value = 'CHÊNH LỆCH ĐỐI CHIẾU:';
    sheet.getCell(`A${diffRow}`).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF374151' } };
    sheet.mergeCells(`A${diffRow}:D${diffRow}`);
    sheet.getCell(`E${diffRow}`).value = recon.difference;
    sheet.getCell(`E${diffRow}`).font = { name: 'Segoe UI', size: 12, bold: true, color: { argb: 'FF374151' } };
    sheet.getCell(`E${diffRow}`).numFmt = '#,##0" ₫"';
    sheet.mergeCells(`E${diffRow}:H${diffRow}`);
    sheet.getRow(diffRow).height = 22;
    currentOffset++;

    const closingRow = currentOffset;
    sheet.getCell(`A${closingRow}`).value = `${STATEMENT_RECONCILIATION.toLocaleUpperCase('vi-VN')}:`;
    sheet.getCell(`A${closingRow}`).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF00702F' } };
    sheet.mergeCells(`A${closingRow}:D${closingRow}`);
    // SIL-1444 — one computation for "Số dư cuối kỳ" (computePeriodSummary's
    // closingBalance via the customer export config); statementClosingBalance
    // keeps the absent-value fallback the same statement row metric the web
    // band and PDF use — never a second metric.
    sheet.getCell(`E${closingRow}`).value = statementClosingBalance(config);
    sheet.getCell(`E${closingRow}`).font = { name: 'Segoe UI', size: 12, bold: true, color: { argb: 'FF00702F' } };
    sheet.getCell(`E${closingRow}`).numFmt = '#,##0" ₫"';
    sheet.mergeCells(`E${closingRow}:H${closingRow}`);
    sheet.getRow(closingRow).height = 22;
    currentOffset++;

    // AC "Định nghĩa rõ" — the two metrics carry their definition on the file.
    const definitionsRow = currentOffset;
    sheet.getCell(`A${definitionsRow}`).value = STATEMENT_METRIC_DEFINITIONS;
    sheet.getCell(`A${definitionsRow}`).font = { name: 'Segoe UI', size: 9, italic: true, color: { argb: 'FF6B7280' } };
    sheet.mergeCells(`A${definitionsRow}:H${definitionsRow}`);
    currentOffset++;
  }

  // Space
  currentOffset++;

  // Aging header row
  const agingHeaderRow = currentOffset;
  sheet.mergeCells(`A${agingHeaderRow}:H${agingHeaderRow}`);
  const agingHeaderCell = sheet.getCell(`A${agingHeaderRow}`);
  agingHeaderCell.value = 'PHÂN TÍCH TUỔI NỢ';
  agingHeaderCell.font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF00702F' } };
  agingHeaderCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6F4EA' } };
  agingHeaderCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(agingHeaderRow).height = 24;
  currentOffset++;

  // Aging columns: horizontal grid
  const agingLabelRow = currentOffset;
  const agingValueRow = agingLabelRow + 1;

  config.agingBuckets.forEach((b, i) => {
    const colIdx = i + 1; // A, B, C, D
    const labelCell = sheet.getCell(agingLabelRow, colIdx);
    labelCell.value = b.range;
    labelCell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FF374151' } };
    labelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
    labelCell.alignment = { vertical: 'middle', horizontal: 'center' };
    labelCell.border = borderStyle;

    const valCell = sheet.getCell(agingValueRow, colIdx);
    valCell.value = b.amount;
    valCell.font = { name: 'Segoe UI', size: 10, color: b.amount > 0 ? { argb: 'FFDC2626' } : { argb: 'FF9CA3AF' } };
    valCell.numFmt = '#,##0';
    valCell.alignment = { vertical: 'middle', horizontal: 'center' };
    valCell.border = borderStyle;
  });

  // Aging Total Column (Columns 5 to 8 merged)
  const totalLabelCell = sheet.getCell(agingLabelRow, 5);
  totalLabelCell.value = 'Tổng cộng';
  totalLabelCell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  totalLabelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00702F' } };
  totalLabelCell.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.mergeCells(agingLabelRow, 5, agingLabelRow, 8);
  for (let c = 5; c <= 8; c++) {
    sheet.getCell(agingLabelRow, c).border = borderStyle;
  }

  const totalValueCell = sheet.getCell(agingValueRow, 5);
  totalValueCell.value = config.totalOutstanding;
  totalValueCell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FF00702F' } };
  totalValueCell.numFmt = '#,##0';
  totalValueCell.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.mergeCells(agingValueRow, 5, agingValueRow, 8);
  for (let c = 5; c <= 8; c++) {
    sheet.getCell(agingValueRow, c).border = borderStyle;
  }

  sheet.getRow(agingLabelRow).height = 20;
  sheet.getRow(agingValueRow).height = 20;
  currentOffset += 2;

  // Space
  currentOffset++;

  if (config.unpaidTrips && config.unpaidTrips.length > 0) {
    sheet.mergeCells(currentOffset, 1, currentOffset, 8);
    const dueHeader = sheet.getCell(currentOffset, 1);
    dueHeader.value = 'HẠN THANH TOÁN CÁC KHOẢN CHƯA THU';
    dueHeader.font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF00702F' } };
    dueHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6F4EA' } };
    currentOffset++;

    const dueHeaders = ['B/L · Chuyến', 'Ngày phát sinh', 'Hạn hợp đồng', 'Ngày xử lý', 'Còn phải thu'];
    dueHeaders.forEach((label, index) => {
      const cell = sheet.getCell(currentOffset, index + 1);
      cell.value = label;
      cell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FF374151' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
      cell.border = borderStyle;
    });
    currentOffset++;

    for (const item of config.unpaidTrips) {
      const values = [
        // SIL-1489 — customer statements carry the Bill/Booking (Số B/L) only;
        // the internal trip code is never customer-facing (QA-2: mã chuyến lan
        // tỏan toàn worksheet), so no-Bill rows fall back to the neutral label.
        item.billNumber ?? 'Chuyến chưa có mã',
        item.date,
        item.originalDueDate ?? 'Chưa có dữ liệu lịch sử',
        item.processingDueDate ?? 'Chưa có dữ liệu lịch sử',
        item.outstanding,
      ];
      values.forEach((value, index) => {
        const cell = sheet.getCell(currentOffset, index + 1);
        cell.value = value;
        cell.border = borderStyle;
        if (index === 4) cell.numFmt = '#,##0';
      });
      currentOffset++;
    }
    currentOffset++;
  }

  // Transaction Detail Header (Row 13+)
  const transHeaderRow = currentOffset;
  sheet.mergeCells(`A${transHeaderRow}:H${transHeaderRow}`);
  const transHeaderCell = sheet.getCell(`A${transHeaderRow}`);
  transHeaderCell.value = 'CHI TIẾT CÁC GIAO DỊCH';
  transHeaderCell.font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  transHeaderCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00702F' } };
  transHeaderCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(transHeaderRow).height = 24;
  currentOffset++;

  // Table header row
  const tableHeaderRow = currentOffset;
  const headers = STATEMENT_XLSX_HEADERS;
  headers.forEach((h, i) => {
    const cell = sheet.getCell(tableHeaderRow, i + 1);
    cell.value = h;
    cell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FF374151' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: i === 0 ? 'center' : (i >= 4 && i <= 6 ? 'right' : 'left'),
    };
    cell.border = borderStyle;
  });
  sheet.getRow(tableHeaderRow).height = 22;
  currentOffset++;

  // Populate data rows
  config.ledgerRows.forEach((row, i: number) => {
    const r = tableHeaderRow + 1 + i;
    const debit = parseFloat(row.debit || '0');
    const credit = parseFloat(row.credit || '0');
    const balance = parseFloat(row.balance || '0');

    const dateCell = sheet.getCell(r, 1);
    dateCell.value = row.timestamp ? isoDateVn(row.timestamp) : '';
    dateCell.alignment = { vertical: 'middle', horizontal: 'center' };

    const routeCell = sheet.getCell(r, 2);
    routeCell.value = row.routeName || '—';
    routeCell.alignment = { vertical: 'middle', horizontal: 'left' };

    const contCell = sheet.getCell(r, 3);
    contCell.value = row.containerNumbers && row.containerNumbers.length > 0
      ? row.containerNumbers.join(', ')
      : '—';
    contCell.alignment = { vertical: 'middle', horizontal: 'left' };

    const typeCell = sheet.getCell(r, 4);
    typeCell.value = config.txnLabels[row.txnType] || 'Khác';
    typeCell.alignment = { vertical: 'middle', horizontal: 'left' };

    const debitCell = sheet.getCell(r, 5);
    debitCell.value = debit || '';
    debitCell.numFmt = '#,##0';
    debitCell.alignment = { vertical: 'middle', horizontal: 'right' };

    const creditCell = sheet.getCell(r, 6);
    creditCell.value = credit || '';
    creditCell.numFmt = '#,##0';
    creditCell.alignment = { vertical: 'middle', horizontal: 'right' };

    const balCell = sheet.getCell(r, 7);
    balCell.value = balance;
    balCell.numFmt = '#,##0';
    balCell.alignment = { vertical: 'middle', horizontal: 'right' };
    balCell.font = { name: 'Segoe UI', size: 10, bold: true, color: balance > 0 ? { argb: 'FFDC2626' } : { argb: 'FF10B981' } };

    const noteCell = sheet.getCell(r, 8);
    noteCell.value = statementNoteText(row);
    noteCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };

    // Zebra striping and standard styling
    const zebraColor = i % 2 === 0 ? 'FFFFFFFF' : 'FFF9FBF9';
    for (let c = 1; c <= 8; c++) {
      const cell = sheet.getCell(r, c);
      if (c !== 7) {
        cell.font = { name: 'Segoe UI', size: 10, color: { argb: 'FF1F2937' } };
      }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebraColor } };
      cell.border = borderStyle;
    }

    // Payment rows carry a second note line (receipt code) and wrap — leave
    // them auto-height so the code is never clipped; single-line rows keep 20.
    if (!statementReceiptCode(row)) sheet.getRow(r).height = 20;
  });

  // Set column widths
  sheet.getColumn(1).width = 14; // Ngày (a bit wider — header label "Ngày" + ISO dates need breathing room)
  sheet.getColumn(2).width = 28; // Tuyến đường
  sheet.getColumn(3).width = 22; // Số Container
  sheet.getColumn(4).width = 22; // Loại giao dịch
  sheet.getColumn(5).width = 16; // Nợ
  sheet.getColumn(6).width = 16; // Có
  sheet.getColumn(7).width = 18; // Số dư
  sheet.getColumn(8).width = 35; // Ghi chú

  await workbook.xlsx.write(writable);
}

export async function buildStatementHtml(config: StatementExportConfig, dateStr: string): Promise<string> {
  const company = await getCompanyInfo();
  const logoDataUrl = await loadLogoDataUrl(company.logoStorageKey);
  const header = companyHeaderHtml(company, logoDataUrl);
  const rows = config.ledgerRows.map((row) => {
    const debit = parseFloat(row.debit || '0');
    const credit = parseFloat(row.credit || '0');
    const balance = parseFloat(row.balance || '0');
    const date = row.timestamp ? isoDateVn(row.timestamp) : '';
    const routeName = row.routeName || '—';
    const containerNumbers = row.containerNumbers && row.containerNumbers.length > 0
      ? row.containerNumbers.join(', ')
      : '—';
    return `<tr>
      <td>${date}</td>
      <td>${escapeHtml(routeName)}</td>
      <td>${escapeHtml(containerNumbers)}</td>
      <td>${escapeHtml(config.txnLabels[row.txnType] || 'Khác')}</td>
      <td class="num">${debit ? debit.toLocaleString('vi-VN') : ''}</td>
      <td class="num">${credit ? credit.toLocaleString('vi-VN') : ''}</td>
      <td class="num">${balance.toLocaleString('vi-VN')}</td>
      <td>${statementNoteHtml(row)}</td>
    </tr>`;
  }).join('');

  const agingRows = config.agingBuckets.map(b =>
    `<tr><td>${b.range}</td><td class="num">${b.amount.toLocaleString('vi-VN')} ₫</td></tr>`
  ).join('');

  const contactHtml = config.contactLines.map(l => escapeHtml(l)).join('<br>\n  ');
  const dueDateRows = (config.unpaidTrips ?? []).map(item => `<tr>
    <td>${escapeHtml(item.billNumber ?? 'Chuyến chưa có mã')}</td>
    <td>${escapeHtml(item.date)}</td>
    <td>${escapeHtml(item.originalDueDate ?? 'Chưa có dữ liệu lịch sử')}</td>
    <td>${escapeHtml(item.processingDueDate ?? 'Chưa có dữ liệu lịch sử')}</td>
    <td class="num">${item.outstanding.toLocaleString('vi-VN')} ₫</td>
  </tr>`).join('');
  const dueDateTable = dueDateRows
    ? `<h2>Hạn thanh toán các khoản chưa thu</h2>
<table>
  <thead><tr><th>B/L · Chuyến</th><th>Ngày phát sinh</th><th>Hạn hợp đồng</th><th>Ngày xử lý</th><th class="num">Còn phải thu</th></tr></thead>
  <tbody>${dueDateRows}</tbody>
</table>`
    : '';

  return `<!doctype html>
<html lang="vi"><head>
<meta charset="utf-8">
<title>${escapeHtml(config.heading)} — ${escapeHtml(config.entityName)}</title>
<style>
  ${SHARED_CSS}
</style>
</head><body>
${header}
<h1>${escapeHtml(config.heading)}</h1>
<div class="meta">
  ${config.entityLabel}: <strong>${escapeHtml(config.entityName)}</strong><br>
  ${contactHtml}<br>
  ${config.period !== undefined ? `${escapeHtml(statementPeriodLabel(config.period))}<br>` : ''}Ngày xuất: ${dateStr}
</div>
<div class="total">Tổng nợ (${config.debtSide === 'PHAI_TRA' ? 'dư nợ phải trả' : 'dư nợ phải thu'}): ${config.totalOutstanding.toLocaleString('vi-VN')} ₫</div>
${config.periodSummary ? `<div class="total-sub">Số dư đầu kỳ: ${config.periodSummary.openingBalance.toLocaleString('vi-VN')} ₫ · Phát sinh trong kỳ: ${config.periodSummary.periodActivity.toLocaleString('vi-VN')} ₫ · Số dư cuối kỳ: ${config.periodSummary.closingBalance.toLocaleString('vi-VN')} ₫</div>` : ''}
${config.unappliedCash !== undefined ? `<div class="total-sub">Tiền thu chưa phân bổ: ${config.unappliedCash.toLocaleString('vi-VN')} ₫ · Chênh lệch đối chiếu: ${statementReconciliation(config).difference.toLocaleString('vi-VN')} ₫ · ${escapeHtml(STATEMENT_RECONCILIATION)}: ${statementClosingBalance(config).toLocaleString('vi-VN')} ₫</div>
<div class="total-sub">${escapeHtml(STATEMENT_METRIC_DEFINITIONS)}</div>` : ''}
<table class="aging">${agingRows}</table>
${dueDateTable}
<table>
  <thead><tr><th>Ngày</th><th>Tuyến</th><th>Số Cont</th><th>Loại GD</th><th class="num">Nợ</th><th class="num">Có</th><th class="num">Số dư</th><th>Ghi chú</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
</body></html>`;
}
