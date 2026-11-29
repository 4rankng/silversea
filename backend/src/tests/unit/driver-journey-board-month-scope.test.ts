// SIL-1346 (audit 28/11) — the Tháng chip scopes the journey board
// server-side. The wire contract: absent params keep the unscooped board
// (backward compatibility), a valid month/year pair parses, and anything
// else is a 400 the driver app surfaces as an error state — never a silently
// unscoped board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDriverJourneyMonthScope } from '../../services/driver-journey-board.service.js';

const here = dirname(fileURLToPath(import.meta.url));
const board = readFileSync(join(here, '../../services/driver-journey-board.service.ts'), 'utf8');

test('absent params keep the board unscooped', () => {
  assert.equal(parseDriverJourneyMonthScope(undefined, undefined), null);
});

test('a valid month/year pair parses to the scope', () => {
  assert.deepEqual(parseDriverJourneyMonthScope('11', '2026'), { month: 11, year: 2026 });
});

test('out-of-range or non-numeric params are rejected', () => {
  assert.throws(() => parseDriverJourneyMonthScope('0', '2026'));
  assert.throws(() => parseDriverJourneyMonthScope('13', '2026'));
  assert.throws(() => parseDriverJourneyMonthScope('11', '1999'));
  assert.throws(() => parseDriverJourneyMonthScope('11', '2101'));
  assert.throws(() => parseDriverJourneyMonthScope('eleven', '2026'));
  assert.throws(() => parseDriverJourneyMonthScope('11', undefined));
  assert.throws(() => parseDriverJourneyMonthScope(undefined, '2026'));
});

// SIL-1320 (QA fail 29/11: the Tháng 11/2026 board still shipped a 22/01/2027
// Đã nhận card under an IN_TRANSIT exemption) — the query predicate and its
// month key are pinned on the source (db-bound rule): EVERY status scopes by
// month (an earlier `or(status = 'IN_TRANSIT', …)` exemption cited "SIL-822",
// which QA verified is an unrelated /shipments-detail word-break bug — no
// rule keeps running trips out of month scope), and the key mirrors the
// wire's historyAt chain (completedAt ?? plannedStartAt ?? departureDate) so
// the server scope and the FE skew-safe belt agree row by row.
test('SIL-1320 — the scope predicate covers every status and keys on the historyAt chain', () => {
  assert.match(
    board,
    /coalesce\(\s*\$\{s\.trips\.completedAt\} at time zone 'UTC' at time zone 'Asia\/Ho_Chi_Minh',\s*\$\{s\.trips\.plannedStartAt\} at time zone 'UTC' at time zone 'Asia\/Ho_Chi_Minh',\s*\$\{s\.trips\.departureDate\}\s*\), 'YYYY-MM'/,
  );
  assert.match(
    board,
    /scopeMonth \? \[sql`\$\{tripMonthSql\} = \$\{scopeMonth\}`\] : \[\]/,
  );
  assert.doesNotMatch(
    board,
    /eq\(s\.trips\.status, 'IN_TRANSIT'\),\s*sql`\$\{tripMonthSql\}/,
    'no status may dodge the month scope',
  );
});
