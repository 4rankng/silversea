import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  assertCanMakeGovernanceAction,
  assertDispatcherTripFigureScope,
  DISPATCHER_RESTRICTED_TRIP_FIGURE_KEYS,
  DISPATCHER_TRIP_FIGURE_SCOPE_MESSAGE,
} from '../../services/governance-policy';

// SIL-1532 — điều vận keeps editing a completed trip's cước đầu vào – đầu ra
// through the governed TRIP_FINANCIAL_CHANGE path, scoped to the freight +
// transport surface. Cost-side figures and structural facts stay forbidden.

const CURRENT = {
  customerId: 7,
  fuelMode: 'TIER',
  fuelLitersOverride: null,
  tollsDiscount: 0,
  driverSalary: 5_000_000,
  customerCommission: 250_000,
  routeId: 3,
  vatRate: 0.1,
};

describe('assertDispatcherTripFigureScope', () => {
  it('lets a freight-only change through', () => {
    assert.doesNotThrow(() => assertDispatcherTripFigureScope(
      { revenue: 9_000_000, externalFreightCost: 4_000_000, legs: [], fuelMode: 'TIER' },
      CURRENT,
    ));
  });

  it('lets the always-present form payload through when restricted fields are unchanged', () => {
    assert.doesNotThrow(() => assertDispatcherTripFigureScope(
      { customerId: 7, fuelMode: 'TIER', fuelLitersOverride: null, tollsDiscount: 0, revenue: 1 },
      CURRENT,
    ));
  });

  it('compares by value against real row shapes: pg-numeric strings and Date timestamps', () => {
    // Drizzle returns `numeric` columns as strings and `timestamp` as Date;
    // the payload arrives as numbers and ISO strings. An unchanged echo of
    // that shape must pass (Review finding: Object.is 403'd every save).
    assert.doesNotThrow(() => assertDispatcherTripFigureScope(
      {
        customerId: 7,
        fuelMode: 'TIER',
        fuelLitersOverride: null,
        tollsDiscount: 0,
        driverSalary: 5_000_000,
        vatRate: 0.1,
        completedAt: '2026-12-08T10:00:00.000Z',
      },
      {
        ...CURRENT,
        driverSalary: '5000000',
        tollsDiscount: '0',
        vatRate: '0.1',
        completedAt: new Date('2026-12-08T10:00:00.000Z'),
      },
    ));
    // A real change through the same shape still refuses.
    assert.throws(
      () => assertDispatcherTripFigureScope(
        { driverSalary: 6_000_000, vatRate: 0.1 },
        { ...CURRENT, driverSalary: '5000000', vatRate: '0.1' },
      ),
      { message: DISPATCHER_TRIP_FIGURE_SCOPE_MESSAGE },
    );
  });

  it('refuses a changed cost-side figure with the scope message', () => {
    assert.throws(
      () => assertDispatcherTripFigureScope({ revenue: 9_000_000, driverSalary: 6_000_000 }, CURRENT),
      { message: DISPATCHER_TRIP_FIGURE_SCOPE_MESSAGE },
    );
  });

  it('refuses a cleared restricted figure that currently holds a value', () => {
    assert.throws(
      () => assertDispatcherTripFigureScope({ customerCommission: null, revenue: 1 }, CURRENT),
      { message: DISPATCHER_TRIP_FIGURE_SCOPE_MESSAGE },
    );
  });

  it('refuses a structural fact change (customer, route, date)', () => {
    for (const payload of [
      { customerId: 8, revenue: 1 },
      { routeId: 9, revenue: 1 },
      { completedAt: '2026-12-01T00:00:00.000Z', revenue: 1 },
    ]) {
      assert.throws(
        () => assertDispatcherTripFigureScope(payload, CURRENT),
        { message: DISPATCHER_TRIP_FIGURE_SCOPE_MESSAGE },
      );
    }
  });

  it('keeps the restricted-key list aligned with the freight surface', () => {
    // The freight/transport surface is NOT in the restricted list.
    for (const key of ['revenue', 'revenueEmptyReturn', 'revenueCombine', 'externalFreightCost', 'legs', 'notes', 'carrierType', 'externalCarrierId']) {
      assert.ok(!DISPATCHER_RESTRICTED_TRIP_FIGURE_KEYS.includes(key as never), `${key} must stay allowed`);
    }
    // Cost-side money is.
    for (const key of ['driverSalary', 'customerCommission', 'tollsAddition', 'roadAllowanceOverride', 'vatRate']) {
      assert.ok(DISPATCHER_RESTRICTED_TRIP_FIGURE_KEYS.includes(key as never), `${key} must be restricted`);
    }
  });

  it('admits DISPATCHER to the governed trip financial change path', () => {
    assert.doesNotThrow(() => assertCanMakeGovernanceAction('TRIP_FINANCIAL_CHANGE', 'DISPATCHER'));
    // Neighbours keep their old law.
    assert.throws(() => assertCanMakeGovernanceAction('TRIP_FINANCIAL_CHANGE', 'DRIVER'));
    assert.throws(() => assertCanMakeGovernanceAction('PAYMENT_RECEIPT', 'DISPATCHER'));
  });
});
