// Per-card GHI CHÚ (QA-R13): a note naming one container's code must never
// land on a sibling card of the same lot. Two write-side and read-side laws
// hold it:
//   • the plan-row note write lands on THIS row's shipment_containers.notes
//     (the lot note keeps the latest write for the lot-level screens);
//   • the driver board resolves the card's OWN container note first and only
//     falls back to the lot note when the lot carries a single container (or
//     none — LCL), where the lot note IS the card's note.
// Db-free unit tree (the board query and the plan save are db-bound): the
// laws are pinned on the source — same pattern as
// driver-journey-board-containers.test.ts.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const board = readFileSync(join(here, '../../services/driver-journey-board.service.ts'), 'utf8');
const planSave = readFileSync(join(here, '../../services/dispatch-planning-detail-plan.service.ts'), 'utf8');

test('the journey board selects the container note + lot container count beside the lot note', () => {
  assert.match(board, /containerNotes: s\.shipmentContainers\.notes,/,
    'the card row must carry its own container note');
  assert.match(board, /lotContainerCount: sql<number>`\(select count\(\*\)::int from /,
    'the fallback law needs the lot container count');
});

test('the card resolves the container note first; the lot note is a single-container fallback only', () => {
  assert.match(
    board,
    /operationalNotes: row\.containerNotes \?\? \(row\.lotContainerCount <= 1 \? row\.operationalNotes : null\),/,
    'a multi-container card without its own note reads empty — never a sibling lot note',
  );
});

test('the plan-row note write lands on the row container and still feeds the lot note', () => {
  const containerWrite = planSave.match(
    /if \(notesChanged && fulfillment\.shipmentContainerId != null\) \{[\s\S]{0,400}?tx\.update\(s\.shipmentContainers\)\.set\(\{\s*\n\s*notes: nextNote === '' \? null : nextNote,/,
  );
  assert.ok(containerWrite, 'the note write must hit shipment_containers.notes for the row container');
  const lotWriteIdx = planSave.indexOf('...(notesChanged ? { operationalNotes: nextNote } : {})');
  assert.ok(lotWriteIdx > 0, 'the lot note keeps the latest write for the lot-level screens');
  assert.ok(planSave.indexOf('tx.update(s.shipmentContainers)') > lotWriteIdx,
    'the container write rides the same save');
});
