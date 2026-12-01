/**
 * SIL-1396 (SS29-004, QA 29/11) — the reimbursement employee population
 * forked across three surfaces: the Báo cáo hoàn ứng listed 5 staff with
 * activity (two of them at a zero balance — Trần Thiên Dương, QA UI qaops
 * 1128) while the 'Nhân viên được quyết toán' chooser and the 'Tồn tạm ứng'
 * KPI listed only 3, and a freshly-settled staff vanished from the chooser
 * mid-session although the phiếu posted and the report kept their row.
 *
 * Root cause: getSettlementEligibleStaffBalances — the ONE authority the
 * chooser and both KPIs read through /advance-balances?includeAll=true —
 * dropped rows whose four whole-book sums net to 0, while the report unions
 * the same activity footprints regardless of the netted balance.
 *
 * Law (Folio §6.4 applied to ALL THREE queries): the population is ACTIVITY —
 * any of the four footprints (RECORDED advance phiếu, confirmed OPS expense,
 * returned phiếu thu, settlement phiếu) — never a non-zero balance. A staff
 * whose sums net to 0 keeps their row; the chooser's eligibility step
 * explains the no-remaining-items case. Zero rows add zero, so the signed
 * KPI total still reconciles after posting.
 *
 * Pure laws + source scans only (BE unit-only owner ruling: no db/app boot).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalSignedBalance } from '../../services/advance-shared.service';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');
const advanceShared = read('../../services/advance-shared.service.ts');
const advancesRoutes = read('../../routes/financial/advances.routes.ts');
const reportService = read('../../services/ops-reconciliation-report.service.ts');

// Slice the function body (declaration → its column-0 closing brace). The
// first occurrence of the name IS the declaration — earlier mentions ride in
// `{@link …}` comments only.
const start = advanceShared.indexOf('export async function getSettlementEligibleStaffBalances');
assert.ok(start > 0, 'getSettlementEligibleStaffBalances phải còn trong advance-shared.service');
const fnBody = advanceShared.slice(start, start + advanceShared.slice(start).indexOf('\n}'));

describe('SIL-1396 — một luật dân số cho cả ba mặt (báo cáo, chooser, KPI)', () => {
  test('the QA repro nets to exactly 0 and still counts as activity', () => {
    // PT-2611-0028 shape: đã ứng 1.000.000 − ĐNTT 968.068 − tất toán qua phiếu
    // 31.932 = 0. The staff keeps their row at this balance.
    assert.equal(canonicalSignedBalance({ recorded: 1_000_000, dntt: 968_068, returned: 0, settled: 31_932, paidOut: 0 }), 0);
    // And the report's two zero-balance staff were exactly this shape —
    // canonicalSignedBalance returning 0 is the balance, not an exclusion.
    assert.equal(canonicalSignedBalance({ recorded: 0, dntt: 0, returned: 0, settled: 0, paidOut: 0 }), 0);
  });

  test('the settlement authority no longer drops zero-balance rows', () => {
    // The old defect: `.filter((row) => row.outstanding !== 0)` inside this
    // function silently shrank the chooser/KPI population against the report.
    // Line-anchored: the retirement comment quotes the old call mid-sentence
    // and is not a call site.
    assert.doesNotMatch(fnBody, /\n\s*\.filter\(\(row\)\s*=>\s*row\.outstanding/);
  });

  test('the population is the ACTIVITY union of all five footprints', () => {
    assert.match(fnBody, /const staffIds = new Set<number>\(\[/);
    assert.match(fnBody, /\.\.\.recordedByStaff\.keys\(\)/, '(a) RECORDED advance phiếu');
    assert.match(fnBody, /\.\.\.costsByStaff\.keys\(\)/, '(b) confirmed OPS expense');
    assert.match(fnBody, /\.\.\.returnedByStaff\.keys\(\)/, '(c) returned phiếu thu');
    assert.match(fnBody, /\.\.\.settledByStaff\.keys\(\)/, '(d) settlement phiếu');
    assert.match(fnBody, /\.\.\.paidOutByStaff\.keys\(\)/, '(e) cash-paid phiếu chi');
    // Zero rows add zero: the signed total the KPI reconciles on is Σ items.
    assert.match(fnBody, /totalOutstanding: round2dp\(items\.reduce/);
  });

  test('chooser + KPI and the report all read this ONE authority', () => {
    // /advance-balances?includeAll=true — the chooser's and the KPIs' feed.
    assert.match(advancesRoutes, /includeAll\s*\n\s*\?\s*await getSettlementEligibleStaffBalances\(\)/);
    // Báo cáo hoàn ứng unions the same footprints through the same items.
    assert.match(reportService, /getSettlementEligibleStaffBalances\(batchStaffId \?\? undefined\)/);
    assert.match(reportService, /for \(const key of canonicalSignedMap\.keys\(\)\) staffKeys\.add\(key\);/);
  });
});
