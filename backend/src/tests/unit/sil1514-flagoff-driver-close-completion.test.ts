// SIL-1514 (PORTAL-02) / SIL-1495 (UX-09) — CR12-05 flag-off driver closes
// must propagate shipment completion. With require_epod_on_complete OFF the
// driver full-close records NO tripPodSubmissions row (photos optional
// server-side), so the recompute's completedViaDriver predicate demanded an
// evidence row that can never exist: the lot froze in Đang xử lý /
// Đã phát lệnh forever while its flag-ON twin reached Hoàn tất (QA 01/12
// comparison on QA-DEC01-ATT-SYNC2 vs QA-DEC01-EPOD-ON-LCL).
//
// House convention (sil751-shipment-status-sync.test.ts): the DB path is
// integration territory owned by qa/scripts; this file pins the LAW in the
// source — the no-submission branch must exist and gate on the trip's own
// internal driver (external trips stay on the EXTERNAL operational branch).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const servicesDir = path.resolve(process.cwd(), 'src/services');
const read = (file: string) => readFileSync(path.join(servicesDir, file), 'utf8');

test('completedViaDriver accepts a COMPLETED internal-driver trip with no submission row', () => {
  const transitions = read('shipment-status-transitions.service.ts');
  const body = transitions.slice(
    transitions.indexOf('const completedViaDriver'),
    transitions.indexOf('const allCompletedViaDriverClose'),
  );
  // The evidence-row branch stays (flag-ON law: SUBMITTED/ACCEPTED counts).
  assert.match(body, /latestSubmissionStatus === TripPodStatus\.SUBMITTED/);
  assert.match(body, /latestSubmissionStatus === TripPodStatus\.ACCEPTED/);
  // The no-submission branch gates on the trip's own internal driver —
  // external trips (driverId null) remain on allCompletedOperationally.
  assert.match(body, /: trip\.driverId != null/);
});

test('the external-carrier operational branch is untouched (external closes still complete)', () => {
  const transitions = read('shipment-status-transitions.service.ts');
  assert.match(
    transitions,
    /trip\.carrierType === 'EXTERNAL'[\s\S]*?trip\.driverId == null/,
    'allCompletedOperationally keeps the external close law',
  );
});
