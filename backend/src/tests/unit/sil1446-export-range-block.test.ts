// SIL-1446 (id 1919) round 3 — QA #13095: the export APIs answered HTTP 200
// with a file for an INVERTED range (Từ 30/11/2026 → Đến 01/11/2026) instead
// of blocking — "Expected: blocked (the fix claim 'chặn date-range không hợp
// lệ')". The portal UI already disables the XLSX/PDF buttons on an invalid
// draft (4afc046d), but the export endpoints are reachable directly. Every
// statement export route now rejects `dateFrom > dateTo` with a business 400
// naming the range and the recovery rule BEFORE any data read.
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling);
// the route pins invoke the REAL registered handlers with fake req/res, and
// the assert fires before any statement read, so no database is touched.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Response } from 'express';
import { assertValidStatementRange } from '../../services/statement.service';
import { ApiError } from '../../errors';
import ledgerRoutes from '../../routes/financial/ledger.routes';
import portalRoutes from '../../routes/portal/index';
import paymentRoutes from '../../routes/financial/payments.routes';

// QA's exact repro pair.
const INVERTED_FROM = '2026-11-30';
const INVERTED_TO = '2026-11-01';

function expectBlocked(fn: () => void): ApiError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiError, `expected ApiError, got ${String(error)}`);
    assert.equal(error.statusCode, 400);
    return error;
  }
  assert.fail('inverted range must be blocked');
}

// The last registered handler of an express route (the asyncHandler-wrapped
// business handler, after any middleware like requireRoles). Express Router
// internals are the only handle on that handler without booting a server
// (2026-10-19 ruling).
type Layer = { route?: { path: string; stack: Array<{ handle: (...args: unknown[]) => unknown }> } };
function routeHandler(router: unknown, path: string): (...args: unknown[]) => unknown {
  const candidate = router as { stack?: Layer[] };
  const stack = candidate.stack;
  assert.ok(Array.isArray(stack), 'express router must expose its layer stack');
  const layer = stack.find((entry) => entry.route?.path === path);
  assert.ok(layer, `route ${path} must be registered`);
  const route = layer.route;
  assert.ok(route, `route ${path} must be registered`);
  return route.stack[route.stack.length - 1].handle;
}

// Drives the real handler; resolves with the error the route's asyncHandler
// forwarded to next(), or null when the handler answered a response instead.
// The fake res is a named stub — the assert fires before any body is written.
function invoke(
  handler: (...args: unknown[]) => unknown,
  req: unknown,
): Promise<ApiError | null> {
  const { promise, resolve } = Promise.withResolvers<ApiError | null>();
  const res = {
    setHeader() {},
    send() {},
    json() {},
    status() { return this; },
  } as unknown as Response;
  handler(req, res, (error?: unknown) => {
    resolve(error instanceof ApiError ? error : null);
  });
  return promise;
}

describe('SIL-1446 assertValidStatementRange — the law', () => {
  it('inverted range (QA #13095 pair) is a business 400 naming the range and the rule', () => {
    const error = expectBlocked(() => assertValidStatementRange(INVERTED_FROM, INVERTED_TO));
    assert.ok(error.message.includes('30/11/2026'), error.message);
    assert.ok(error.message.includes('01/11/2026'), error.message);
    assert.ok(error.message.includes('ngày bắt đầu phải trước hoặc bằng ngày kết thúc'), error.message);
  });

  it('equal bounds stay valid (kỳ hợp lệ 29–29/11)', () => {
    assertValidStatementRange('2026-11-29', '2026-11-29');
  });

  it('open-ended and absent bounds stay valid', () => {
    assertValidStatementRange('2026-11-30', undefined);
    assertValidStatementRange(undefined, '2026-11-01');
    assertValidStatementRange(undefined, undefined);
    assertValidStatementRange(null, null);
  });
});

describe('SIL-1446 statement export routes block inverted ranges (QA #13095 repro URLs)', () => {
  it('GET /ledger/customers/:id/statement/export answers 400, never a file', async () => {
    const handler = routeHandler(ledgerRoutes, '/ledger/customers/:id/statement/export');
    const error = await invoke(handler, {
      params: { id: '76' },
      query: { dateFrom: INVERTED_FROM, dateTo: INVERTED_TO, format: 'xlsx' },
    });
    assert.ok(error, 'the route must reject through next(ApiError)');
    assert.equal(error!.statusCode, 400);
  });

  it('GET /portal/statement/export answers 400, never a file', async () => {
    const handler = routeHandler(portalRoutes, '/statement/export');
    const error = await invoke(handler, {
      query: { dateFrom: INVERTED_FROM, dateTo: INVERTED_TO, format: 'pdf' },
    });
    assert.ok(error, 'the route must reject through next(ApiError)');
    assert.equal(error!.statusCode, 400);
  });

  it('GET /ledger/suppliers/:id/statement/export answers 400, never a file', async () => {
    const handler = routeHandler(paymentRoutes, '/ledger/suppliers/:id/statement/export');
    const error = await invoke(handler, {
      params: { id: '5' },
      query: { dateFrom: INVERTED_FROM, dateTo: INVERTED_TO, format: 'xlsx' },
    });
    assert.ok(error, 'the route must reject through next(ApiError)');
    assert.equal(error!.statusCode, 400);
  });

  it('a VALID range passes the block (the handler proceeds past the assert)', async () => {
    const handler = routeHandler(ledgerRoutes, '/ledger/customers/:id/statement/export');
    const error = await invoke(handler, {
      params: { id: '76' },
      query: { dateFrom: '2026-11-29', dateTo: '2026-11-29', format: 'xlsx' },
    });
    // The assert no longer fires: the handler moves on to the data read and
    // whatever it answers then is out of this pin's scope.
    assert.ok(!(error && error.statusCode === 400 && error.message.includes('Khoảng ngày không hợp lệ')));
  });
});
