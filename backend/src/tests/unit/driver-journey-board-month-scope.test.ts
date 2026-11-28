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

// SIL-1320 (QA Tháng 11/2026 board shipping a 30/10 Lệnh mới and a 22/01/2027
// Đã nhận card) — the query predicate and its month key are pinned on the
// source (db-bound rule): every status EXCEPT IN_TRANSIT scopes by month, and
// the key mirrors the wire's historyAt chain (completedAt ?? plannedStartAt ??
// departureDate) so the server scope and the FE skew-safe belt agree row by
// row. IN_TRANSIT staying unscoped is the SIL-822 stranding law, not a leak:
// a physically running trip must stay reachable on the only surface that can
// complete it ('Đã nhận' = RUNNING = IN_TRANSIT by the accept flip).
test('SIL-1320 — the scope predicate exempts IN_TRANSIT and keys on the historyAt chain', () => {
  assert.match(
    board,
    /coalesce\(\s*\$\{s\.trips\.completedAt\} at time zone 'UTC' at time zone 'Asia\/Ho_Chi_Minh',\s*\$\{s\.trips\.plannedStartAt\} at time zone 'UTC' at time zone 'Asia\/Ho_Chi_Minh',\s*\$\{s\.trips\.departureDate\}\s*\), 'YYYY-MM'/,
  );
  assert.match(
    board,
    /scopeMonth \? \[or\(\s*eq\(s\.trips\.status, 'IN_TRANSIT'\),\s*sql`\$\{tripMonthSql\} = \$\{scopeMonth\}`/,
  );
});
