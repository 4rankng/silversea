import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCopiedTripValues } from '../../services/trip-mutations-shared.service';
import type { TripCompositeRow } from '../../services/trip-composite.service';

// SIL-1296 — `truckPlate` is a read-only display key on the composed trip row
// (notification bodies name the own-fleet biển số through it; it is a
// correlated probe over trucks, never a trips column). buildCopiedTripValues
// copies every source key its exclusion map does not name, so a copy that
// carried `truckPlate` into insertTripComposite would land in the trips
// insert and fail as an unknown column. The key must be excluded like the
// other non-column fields.

test('a copied trip never carries the truckPlate display key into its insert values', () => {
  const source = {
    id: 42,
    tripCode: 'TRP-202606-0042',
    status: 'CREATED',
    customerReference: 'P2-R85-B',
    truckId: 3,
    truckPlate: '51H-123.45',
    externalPlateNumber: null,
  } as unknown as TripCompositeRow;

  const values = buildCopiedTripValues(source, 'TRP-202606-0043', 99);

  assert.equal('truckPlate' in values, false, `truckPlate leaked into copy values: ${JSON.stringify(values)}`);
  // The business reference the body will name still copies verbatim.
  assert.equal(values.customerReference, 'P2-R85-B');
  assert.equal(values.truckId, 3);
});
