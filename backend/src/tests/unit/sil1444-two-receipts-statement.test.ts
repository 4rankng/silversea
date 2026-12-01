// SIL-1444 (id 1917) round 2 — pins on QA's EXACT scenario (QA #12869,
// customer QA Silversea UI 1128, Toàn bộ lịch sử): opening 0, TWO unallocated
// receipts in period — 17.453 ₫ (QA-PORTAL/000753) + 17.863 ₫ (QA-AUD/00862).
// QA saw the summary say "đầu kỳ 0 + phát sinh 0 = cuối kỳ 0" while rows ran
// −17.453 ₫ and −35.316 ₫, PDF carried "Số dư: 0 ₫" next to "Số dư: -35.316 ₫",
// XLSX "TỔNG CỘNG NỢ HIỆN TẠI: 0" next to −35316/−17453 row balances.
//
// Sign convention (verified, single source — statement-shared.service.ts):
// receivable balance = Σ(ghi nợ − thực thu); a receipt (credit) drives the
// balance NEGATIVE (QA's −17.453/−35.316). computePeriodSummary CUSTOMER:
// periodActivity = debitTotal − creditTotal, same law as
// withReceivableProjectionBalances and LedgerService.postEntry.
//
// ONE computation produces "Số dư cuối kỳ": computePeriodSummary's
// closingBalance, closing over the same rows the table shows. Web band, PDF
// and XLSX read that number; when a payload omits the period summary every
// surface falls back to the SAME statement row metric (the table's own final
// running balance) — never to the receivable snapshot.
//
// Round 3 (QA #13177): the reconciliation is a BRIDGE, not an identity —
// "Dư nợ phải thu − Tiền thu chưa phân bổ = Số dư cuối kỳ" was arithmetically
// false whenever the receivable snapshot and the ledger basis disagree (Long
// Minh, staging ecb72b26: 312.265.482 − 2.673.000 ≠ 296.817.482, off by
// 12.775.000 ₫). Every surface now prints the reconciling item "Chênh lệch
// đối chiếu" (= debt − unapplied − closing, derived, signed) so the printed
// equation is true by construction and snapshot drift stays visible as its
// own number (pin g), never refitted into either metric.
//
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import ExcelJS from 'exceljs';
import { TxnType } from '@tingting/shared';
import {
  computePeriodSummary,
  withReceivableProjectionBalances,
} from '../../services/statement.service';
import type { EnrichedLedgerRow } from '../../services/statement.service';
import {
  customerStatementPdfHeaderLines,
  customerStatementPdfRowLines,
} from '../../services/pdf-export.service';
import {
  buildStatementXlsx,
  buildStatementHtml,
  STATEMENT_RECONCILIATION,
  STATEMENT_METRIC_DEFINITIONS,
  STATEMENT_XLSX_HEADERS,
} from '../../services/statement-export-render.service';
import type { StatementExportConfig } from '../../services/statement-export-render.service';
import { db } from '../../db';

const n = (value: number) => `${value.toLocaleString('vi-VN')} ₫`;

// QA's exact receipts — 17.453 ₫ then 17.863 ₫, both unallocated.
function receiptRow(overrides: Partial<EnrichedLedgerRow>): EnrichedLedgerRow {
  return {
    id: 1,
    timestamp: new Date('2026-11-29T09:00:00.000Z'),
    txnType: TxnType.PAYMENT_RECEIVED,
    txnId: 0,
    receiptId: 'QA-PORTAL/000753',
    entityType: 'CUSTOMER',
    entityId: 76,
    credit: '17453',
    debit: '0',
    balance: '0',
    note: 'Thanh toán thừa — giữ ở trạng thái chưa phân bổ',
    originalDueDate: null,
    processingDueDate: null,
    paymentTermDaysApplied: null,
    paymentDatePolicyApplied: null,
    financialPostingId: null,
    createdAt: new Date('2026-11-29T09:00:00.000Z'),
    ...overrides,
  };
}

function qaRows(): EnrichedLedgerRow[] {
  return [
    receiptRow({}),
    receiptRow({
      id: 2,
      timestamp: new Date('2026-11-30T09:00:00.000Z'),
      createdAt: new Date('2026-11-30T09:00:00.000Z'),
      receiptId: 'QA-AUD/00862',
      credit: '17863',
      note: 'Thanh toán đối soát — giữ ở trạng thái chưa phân bổ',
    }),
  ];
}

function collectWritable(): { writable: Writable; done: Promise<Buffer> } {
  const chunks: Buffer[] = [];
  const writable = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  const done = new Promise<Buffer>((resolve) => {
    writable.on('finish', () => resolve(Buffer.concat(chunks)));
  });
  return { writable, done };
}

interface XlsxScan {
  labels: Map<string, unknown>;
  numericValues: number[];
  stringCells: string[];
}

async function xlsxScan(config: StatementExportConfig): Promise<XlsxScan> {
  const { writable, done } = collectWritable();
  await buildStatementXlsx(config, '30/11/2026', writable);
  const workbook = new ExcelJS.Workbook();
  // exceljs load() pins an older Buffer generic — same cast as
  // quotation-export-contract.test.ts (runtime accepts the Buffer).
  const workbookBytes = (await done) as unknown as ArrayBuffer;
  await workbook.xlsx.load(workbookBytes);
  const sheet = workbook.worksheets[0];
  const labels = new Map<string, unknown>();
  const numericValues: number[] = [];
  const stringCells: string[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      if (typeof cell.value === 'number') numericValues.push(cell.value);
      if (typeof cell.value === 'string') stringCells.push(cell.value);
    });
    const label = row.getCell(1).value;
    if (typeof label === 'string') labels.set(label, row.getCell(5).value);
  });
  return { labels, numericValues, stringCells };
}

function xlsxConfig(
  rows: EnrichedLedgerRow[],
  closingBalance: number | undefined,
  totalOutstanding: number,
  unappliedCash: number | undefined,
): StatementExportConfig {
  return {
    heading: 'Sao kê công nợ',
    sheetName: 'Sao kê công nợ',
    entityLabel: 'Khách hàng',
    entityName: 'QA Silversea UI 1128',
    contactLines: [],
    txnLabels: {
      [TxnType.PAYMENT_RECEIVED]: 'Thu tiền',
      [TxnType.TRIP_REVENUE]: 'Doanh thu chuyến',
      [TxnType.SERVICE_FEE]: 'Phí dịch vụ',
    },
    ledgerRows: rows,
    totalOutstanding,
    unappliedCash,
    closingBalance,
    period: { dateFrom: null, dateTo: null },
    agingBuckets: [],
  };
}

describe('SIL-1444 round 2 — QA two unallocated receipts (17.453 ₫ + 17.863 ₫)', () => {
  it('a/b — full history: period math counts BOTH receipts (credit-is-negative) and closes on the table\'s final running balance', () => {
    const rows = withReceivableProjectionBalances(qaRows());
    // Newest-first table order: QA-AUD/00862 (−35.316) then QA-PORTAL/000753 (−17.453).
    assert.equal(rows[0].balance, '-35316');
    assert.equal(rows[1].balance, '-17453');

    const summary = computePeriodSummary(rows, undefined, undefined, 'CUSTOMER');
    assert.equal(summary.openingBalance, 0);
    assert.equal(summary.debitTotal, 0);
    assert.equal(summary.creditTotal, 35316); // BOTH receipts counted — QA item 5
    assert.equal(summary.periodActivity, -35316); // 0 − 35.316, not 0, not −17.453
    assert.equal(summary.closingBalance, -35316);
    // The band's own equation must hold…
    assert.equal(summary.openingBalance + summary.periodActivity, summary.closingBalance);
    // …and the closing metric IS the table's final running balance.
    assert.equal(summary.closingBalance, Number(rows[0].balance));
  });

  it('a — monthly mode (11/2026) and a narrowed window still close on the displayed rows', () => {
    const rows = withReceivableProjectionBalances(qaRows());
    const monthly = computePeriodSummary(rows, '2026-11-01', '2026-11-30', 'CUSTOMER');
    assert.equal(monthly.openingBalance, 0);
    assert.equal(monthly.periodActivity, -35316);
    assert.equal(monthly.closingBalance, -35316);
    assert.equal(monthly.openingBalance + monthly.periodActivity, monthly.closingBalance);
    assert.equal(monthly.closingBalance, Number(rows[0].balance));

    // Window covering only the second receipt (VN day 30/11): the opening
    // carries the first receipt and the closing still equals the displayed
    // in-window row's balance.
    const secondOnly = computePeriodSummary(rows, '2026-11-30', '2026-11-30', 'CUSTOMER');
    assert.equal(secondOnly.openingBalance, -17453);
    assert.equal(secondOnly.periodActivity, -17863);
    assert.equal(secondOnly.closingBalance, -35316);
    assert.equal(secondOnly.openingBalance + secondOnly.periodActivity, secondOnly.closingBalance);
    assert.equal(secondOnly.closingBalance, Number(rows[0].balance));
  });

  it('d — PDF: 3 labelled summary lines + reconciliation, numbers equal the web band; no bare "Số dư:" summary line', () => {
    const rows = withReceivableProjectionBalances(qaRows());
    const summary = computePeriodSummary(rows, undefined, undefined, 'CUSTOMER');
    const lines = customerStatementPdfHeaderLines({
      totalOutstanding: 0,
      unappliedCash: 35316,
      periodSummary: summary,
      ledgerRows: rows,
    });
    assert.deepEqual(lines, [
      `Dư nợ phải thu: ${n(0)}`,
      `Tiền thu chưa phân bổ: ${n(35316)}`,
      `Chênh lệch đối chiếu: ${n(0)}`,
      `${STATEMENT_RECONCILIATION}: ${n(-35316)}`,
      STATEMENT_METRIC_DEFINITIONS,
    ]);
    // The ambiguous pre-fix summary label can never come back.
    for (const line of lines) assert.ok(!line.startsWith('Số dư: '), line);

    // Row lines keep the running balances the web table shows (−35.316 / −17.453).
    const newRowLines = customerStatementPdfRowLines(rows[0]);
    assert.ok(newRowLines.some((line) => line.includes(`Số dư: ${n(-35316)}`)), newRowLines.join(' | '));
    const oldRowLines = customerStatementPdfRowLines(rows[1]);
    assert.ok(oldRowLines.some((line) => line.includes(`Số dư: ${n(-17453)}`)), oldRowLines.join(' | '));
  });

  it('e — XLSX: TIỀN THU CHƯA PHÂN BỔ + reconciliation rows; the ending total is the single closing metric; headers ₫ only', async (t) => {
    // drizzle seam: answer the company-info read with empty settings (white-
    // label letterhead) instead of touching the pool — pure unit, no DB.
    const fakeSelect = (() => ({
      from: () => ({ where: () => Promise.resolve([]) }),
    })) as unknown as typeof db.select;
    t.mock.method(db, 'select', fakeSelect);

    const rows = withReceivableProjectionBalances(qaRows());
    const summary = computePeriodSummary(rows, undefined, undefined, 'CUSTOMER');
    const scan = await xlsxScan(xlsxConfig(rows, summary.closingBalance, 0, 35316));

    const debtRow = scan.labels.get('TỔNG CỘNG NỢ HIỆN TẠI (DƯ NỢ PHẢI THU):');
    assert.ok(debtRow !== undefined, 'debt total row present, labelled with its metric');
    assert.equal(debtRow, 0);

    const unappliedRow = scan.labels.get('TIỀN THU CHƯA PHÂN BỔ:');
    assert.ok(unappliedRow !== undefined, 'unapplied row present');
    assert.equal(unappliedRow, 35316);

    const diffRow = scan.labels.get('CHÊNH LỆCH ĐỐI CHIẾU:');
    assert.ok(diffRow !== undefined, 'reconciling difference row present');
    // QA case reconciles cleanly: 0 − 35.316 − 0 = −35.316.
    assert.equal(diffRow, 0);

    const closingRow = scan.labels.get(`${STATEMENT_RECONCILIATION.toLocaleUpperCase('vi-VN')}:`);
    assert.ok(closingRow !== undefined, 'reconciliation closing row present');
    // The ending total == the single closing metric == the table's final
    // running balance — never "TỔNG CỘNG NỢ HIỆN TẠI: 0" beside −35316 rows.
    assert.equal(closingRow, -35316);
    assert.equal(closingRow, Number(rows[0].balance));

    for (const cell of scan.stringCells) {
      if (cell.includes('TỔNG CỘNG NỢ HIỆN TẠI')) {
        assert.ok(cell.includes('(DƯ NỢ PHẢI THU)'), `ambiguous total label: ${cell}`);
      }
    }
    // Row balances reach the sheet.
    assert.ok(scan.numericValues.includes(-35316) && scan.numericValues.includes(-17453), String(scan.numericValues));
    // Headers: ₫ is the only VND symbol (owner ruling 29/11).
    assert.ok(scan.stringCells.some((cell) => cell.includes('Số dư (₫)')));
    for (const header of STATEMENT_XLSX_HEADERS) {
      assert.ok(!/VND|VNĐ/.test(header), `header "${header}" must not carry VND`);
    }
    for (const cell of scan.stringCells) assert.ok(!/VND|VNĐ/.test(cell), `cell "${cell}" must not carry VND`);
    // AC "Định nghĩa rõ": the two metrics carry their definition on the file.
    assert.ok(scan.stringCells.includes(STATEMENT_METRIC_DEFINITIONS), 'definitions caption on the sheet');
  });

  it('e — HTML letter carries the same labelled totals as the web band', async (t) => {
    const fakeSelect = (() => ({
      from: () => ({ where: () => Promise.resolve([]) }),
    })) as unknown as typeof db.select;
    t.mock.method(db, 'select', fakeSelect);

    const rows = withReceivableProjectionBalances(qaRows());
    const summary = computePeriodSummary(rows, undefined, undefined, 'CUSTOMER');
    const html = await buildStatementHtml(xlsxConfig(rows, summary.closingBalance, 0, 35316), '30/11/2026');
    assert.ok(html.includes('Tổng nợ (dư nợ phải thu): 0 ₫'), 'debt metric on the letter');
    assert.ok(html.includes('Tiền thu chưa phân bổ: 35.316 ₫'), 'unapplied metric on the letter');
    assert.ok(html.includes('Chênh lệch đối chiếu: 0 ₫'), 'reconciling item on the letter');
    assert.ok(html.includes(STATEMENT_RECONCILIATION), 'reconciliation equation on the letter');
    assert.ok(html.includes('-35.316 ₫'), 'closing metric on the letter');
    assert.ok(html.includes(STATEMENT_METRIC_DEFINITIONS), 'definitions caption on the letter');
  });

  it('f — before/after ALLOCATION: the receipt moves between the labelled metrics and the equation holds both times', () => {
    // BEFORE (QA state): both receipts unallocated.
    const beforeRows = withReceivableProjectionBalances(qaRows());
    const before = computePeriodSummary(beforeRows, undefined, undefined, 'CUSTOMER');
    const beforeDebt = 0;
    const beforeUnapplied = 35316;
    const beforeDiff = beforeDebt - beforeUnapplied - before.closingBalance;
    assert.equal(beforeDiff, 0); // clean bridge — the QA case reconciles
    assert.equal(beforeDebt - beforeUnapplied - beforeDiff, before.closingBalance); // 0 − 35.316 − 0 = −35.316
    assert.equal(before.closingBalance, Number(beforeRows[0].balance));
    const beforeLines = customerStatementPdfHeaderLines({
      totalOutstanding: beforeDebt,
      unappliedCash: beforeUnapplied,
      periodSummary: before,
      ledgerRows: beforeRows,
    });
    assert.equal(beforeLines[2], `Chênh lệch đối chiếu: ${n(0)}`);
    assert.equal(beforeLines[3], `${STATEMENT_RECONCILIATION}: ${n(-35316)}`);

    // AFTER: a 50.000 ₫ bill lands and QA-AUD/00862 (17.863 ₫) is allocated
    // to it; QA-PORTAL/000753 stays unallocated.
    const billRow = receiptRow({
      id: 3,
      timestamp: new Date('2026-11-27T09:00:00.000Z'),
      createdAt: new Date('2026-11-27T09:00:00.000Z'),
      txnType: TxnType.TRIP_REVENUE,
      receiptId: null,
      credit: '0',
      debit: '50000',
      note: 'Giấy báo nợ #12',
    });
    const afterRows = withReceivableProjectionBalances([...qaRows(), billRow]);
    const after = computePeriodSummary(afterRows, undefined, undefined, 'CUSTOMER');
    const afterDebt = 50000 - 17863; // bill minus the allocated receipt
    const afterUnapplied = 35316 - 17863; // the allocated receipt LEFT the metric
    assert.equal(afterUnapplied, 17453);
    const afterDiff = afterDebt - afterUnapplied - after.closingBalance;
    assert.equal(afterDiff, 0); // clean bridge after allocation too
    assert.equal(afterDebt - afterUnapplied - afterDiff, after.closingBalance); // 32.137 − 17.453 − 0 = 14.684
    assert.equal(after.closingBalance, 14684);
    assert.equal(after.openingBalance + after.periodActivity, after.closingBalance);
    assert.equal(after.closingBalance, Number(afterRows[0].balance));
    const afterLines = customerStatementPdfHeaderLines({
      totalOutstanding: afterDebt,
      unappliedCash: afterUnapplied,
      periodSummary: after,
      ledgerRows: afterRows,
    });
    assert.equal(afterLines[1], `Tiền thu chưa phân bổ: ${n(17453)}`);
    assert.equal(afterLines[2], `Chênh lệch đối chiếu: ${n(0)}`);
    assert.equal(afterLines[3], `${STATEMENT_RECONCILIATION}: ${n(14684)}`);
  });

  it('g — closing derives from computePeriodSummary even when the snapshot drifts (drift stays visible, never refitted)', async (t) => {
    const fakeSelect = (() => ({
      from: () => ({ where: () => Promise.resolve([]) }),
    })) as unknown as typeof db.select;
    t.mock.method(db, 'select', fakeSelect);

    const rows = withReceivableProjectionBalances(qaRows());
    const summary = computePeriodSummary(rows, undefined, undefined, 'CUSTOMER');
    // Snapshot metrics drifted (unapplied claims 40.000 while the rows sum
    // to −35.316): the closing stays the row-sum metric and the drift stays
    // VISIBLE as the signed reconciling item (0 − 40.000 − (−4.684) =
    // −35.316) — round-1 doctrine, bridge form.
    const lines = customerStatementPdfHeaderLines({
      totalOutstanding: 0,
      unappliedCash: 40000,
      periodSummary: summary,
      ledgerRows: rows,
    });
    assert.equal(lines[2], `Chênh lệch đối chiếu: ${n(-4684)}`);
    assert.equal(lines[3], `${STATEMENT_RECONCILIATION}: ${n(-35316)}`);

    const scan = await xlsxScan(xlsxConfig(rows, summary.closingBalance, 0, 40000));
    assert.equal(scan.labels.get('CHÊNH LỆCH ĐỐI CHIẾU:'), -4684);
    const closingRow = scan.labels.get(`${STATEMENT_RECONCILIATION.toLocaleUpperCase('vi-VN')}:`);
    assert.equal(closingRow, -35316); // not the second source 0 − 40.000
  });

  it('g — absent period summary: PDF and XLSX fall back to the statement row metric, never the receivable snapshot', async (t) => {
    const fakeSelect = (() => ({
      from: () => ({ where: () => Promise.resolve([]) }),
    })) as unknown as typeof db.select;
    t.mock.method(db, 'select', fakeSelect);

    const rows = withReceivableProjectionBalances(qaRows());
    const lines = customerStatementPdfHeaderLines({
      totalOutstanding: 0,
      unappliedCash: 35316,
      periodSummary: undefined,
      ledgerRows: rows,
    });
    // The fallback law: the table's own final running balance (−35.316) —
    // same number the QA scenario's reconciliation identity happens to give.
    assert.equal(lines[2], `Chênh lệch đối chiếu: ${n(0)}`);
    assert.equal(lines[3], `${STATEMENT_RECONCILIATION}: ${n(-35316)}`);

    const scan = await xlsxScan(xlsxConfig(rows, undefined, 0, 35316));
    const closingRow = scan.labels.get(`${STATEMENT_RECONCILIATION.toLocaleUpperCase('vi-VN')}:`);
    assert.equal(closingRow, -35316);

    // Never parade the receivable snapshot as the ending total: debt on the
    // books with no statement rows stays 0 (round-1 law — PortalPages pin),
    // while the debt figure keeps its own labelled line and the snapshot/rows
    // gap surfaces as the reconciling item (obligations with no ledger rows).
    const emptyLines = customerStatementPdfHeaderLines({
      totalOutstanding: 1250000,
      unappliedCash: 0,
      periodSummary: undefined,
      ledgerRows: [],
    });
    assert.equal(emptyLines[0], `Dư nợ phải thu: ${n(1250000)}`);
    assert.equal(emptyLines[2], `Chênh lệch đối chiếu: ${n(1250000)}`);
    assert.equal(emptyLines[3], `${STATEMENT_RECONCILIATION}: ${n(0)}`);
  });

  it('h — Long Minh shape (QA #13177): the printed equation is true by construction — bridge carries the 12.775.000 ₫ gap', async (t) => {
    const fakeSelect = (() => ({
      from: () => ({ where: () => Promise.resolve([]) }),
    })) as unknown as typeof db.select;
    t.mock.method(db, 'select', fakeSelect);

    // QA's exact API numbers (staging ecb72b26, portal qacust01 → Long Minh,
    // full history): totalOutstanding 312.265.482, unappliedCash 2.673.000,
    // periodSummary closing 296.817.482 = debitTotal 335.384.357 −
    // creditTotal 38.566.875.
    const rows = withReceivableProjectionBalances([
      receiptRow({
        id: 1,
        timestamp: new Date('2026-11-02T09:00:00.000Z'),
        createdAt: new Date('2026-11-02T09:00:00.000Z'),
        txnType: TxnType.TRIP_REVENUE,
        receiptId: null,
        credit: '0',
        debit: '200000000',
        note: 'Doanh thu chuyến TRP-202610-0001',
      }),
      receiptRow({
        id: 2,
        timestamp: new Date('2026-11-10T09:00:00.000Z'),
        createdAt: new Date('2026-11-10T09:00:00.000Z'),
        txnType: TxnType.TRIP_REVENUE,
        receiptId: null,
        credit: '0',
        debit: '135384357',
        note: 'Doanh thu chuyến TRP-202610-0002',
      }),
      receiptRow({
        id: 3,
        timestamp: new Date('2026-11-15T09:00:00.000Z'),
        createdAt: new Date('2026-11-15T09:00:00.000Z'),
        receiptId: 'LM-PORTAL/000801',
        credit: '20000000',
        note: 'Thanh toán chuyến TRP-202610-0001',
      }),
      receiptRow({
        id: 4,
        timestamp: new Date('2026-11-20T09:00:00.000Z'),
        createdAt: new Date('2026-11-20T09:00:00.000Z'),
        receiptId: 'LM-PORTAL/000802',
        credit: '15000000',
        note: 'Thanh toán chuyến TRP-202610-0002',
      }),
      receiptRow({
        id: 5,
        timestamp: new Date('2026-11-25T09:00:00.000Z'),
        createdAt: new Date('2026-11-25T09:00:00.000Z'),
        receiptId: 'LM-PORTAL/000803',
        credit: '3566875',
        note: 'Thanh toán một phần — còn 12.775.000 ₫ ghi Có khác',
      }),
    ]);
    const summary = computePeriodSummary(rows, undefined, undefined, 'CUSTOMER');
    assert.equal(summary.debitTotal, 335384357);
    assert.equal(summary.creditTotal, 38566875);
    assert.equal(summary.closingBalance, 296817482);

    const debt = 312265482;
    const unapplied = 2673000;
    const lines = customerStatementPdfHeaderLines({
      totalOutstanding: debt,
      unappliedCash: unapplied,
      periodSummary: summary,
      ledgerRows: rows,
    });
    // The bridge QA demanded — every printed number real, the equation TRUE:
    // 312.265.482 − 2.673.000 − 12.775.000 = 296.817.482 (QA's "off by
    // 12.775.000 ₫" is now a labelled reconciling item, not a false sum).
    assert.equal(lines[2], `Chênh lệch đối chiếu: ${n(12775000)}`);
    assert.equal(lines[3], `${STATEMENT_RECONCILIATION}: ${n(296817482)}`);
    assert.equal(debt - unapplied - 12775000, 296817482);

    const scan = await xlsxScan(xlsxConfig(rows, summary.closingBalance, debt, unapplied));
    assert.equal(scan.labels.get('CHÊNH LỆCH ĐỐI CHIẾU:'), 12775000);
    assert.equal(scan.labels.get(`${STATEMENT_RECONCILIATION.toLocaleUpperCase('vi-VN')}:`), 296817482);

    const html = await buildStatementHtml(xlsxConfig(rows, summary.closingBalance, debt, unapplied), '30/11/2026');
    assert.ok(html.includes('Chênh lệch đối chiếu: 12.775.000 ₫'), 'reconciling item on the letter');
    assert.ok(html.includes('296.817.482 ₫'), 'closing metric on the letter');
  });
});

describe('SIL-1489 (PORTAL-01) QA-2 — follow-up rows never leak the internal trip code', () => {
  it('dòng unpaidTrips thiếu Bill/Booking rơi về nhãn trung lập, không mã chuyến (HTML + XLSX)', async () => {
    const config = xlsxConfig([], 0, 1000, 0);
    config.unpaidTrips = [{
      tripId: 1,
      tripCode: 'TRP-LEAK-0001',
      billNumber: null,
      date: '2026-12-01',
      issueTimestamp: '2026-12-01T00:00:00.000Z',
      outstanding: 1000,
      note: '',
      originalDueDate: null,
      processingDueDate: null,
      dueDateAdjusted: false,
    }];

    const html = await buildStatementHtml(config, '01/12/2026');
    assert.ok(html.includes('Chuyến chưa có mã'), 'thiếu Bill thì dùng nhãn trung lập');
    assert.ok(!html.includes('TRP-LEAK-0001'), 'mã chuyến nội bộ không được ra mặt khách (HTML)');

    const scan = await xlsxScan(config);
    assert.ok(scan.stringCells.some((cell) => cell.includes('Chuyến chưa có mã')));
    assert.ok(!scan.stringCells.some((cell) => cell.includes('TRP-LEAK-0001')), 'mã chuyến nội bộ không được ra mặt khách (XLSX)');

    // Có Bill/Booking thì Bill/Booking là nhãn — vẫn không mã chuyến.
    config.unpaidTrips = [{ ...config.unpaidTrips![0], billNumber: 'LM-BILL/001' }];
    const htmlWithBill = await buildStatementHtml(config, '01/12/2026');
    assert.ok(htmlWithBill.includes('LM-BILL/001'));
    assert.ok(!htmlWithBill.includes('TRP-LEAK-0001'));
  });
});
