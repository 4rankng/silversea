import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { NextFunction, Request, Response } from 'express';
import { Role, SHIPMENT_INTAKE_MUTATION_ROLES, SHIPMENT_SITE_READ_ROLES } from '@tingting/shared';
import { initEnforcer } from '../../casbin/enforcer';
import { casbinAuthz, requireRoles } from '../../middleware/casbin';

/**
 * The lot review workspace (/shipments/:id) and the intake form fetch
 * GET /api/shipments/operational-sites regardless of role; a seat denied
 * there renders the lot with an empty NHÀ MÁY column behind a red fetch
 * banner. The read matrix must therefore reach every internal seat holding
 * `shipments read` (OPS included) at BOTH gates — the mount-level casbin
 * resource and the route/service role set — while every write on the surface
 * stays on SHIPMENT_INTAKE_MUTATION_ROLES. DRIVER/CUSTOMER keep out entirely.
 */

async function runMiddleware(
  middleware: (req: Request, res: Response, next: NextFunction) => unknown,
  role: Role,
  method: string,
  path: string,
): Promise<{ nextCalled: boolean; statusCode: number }> {
  let nextCalled = false;
  let statusCode = 200;
  const req = {
    method,
    path,
    user: {
      userId: 3,
      username: 'hoangnh',
      email: null,
      fullName: 'Nguyễn Huy Hoàng',
      role,
    },
  } as Request;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  await middleware(req, response, (() => { nextCalled = true; }) as NextFunction);
  return { nextCalled, statusCode };
}

describe('shipment operational-sites read matrix', () => {
  before(async () => {
    await initEnforcer();
  });

  it('admits OPS to the site read role set and keeps DRIVER/CUSTOMER out', () => {
    assert.ok(SHIPMENT_SITE_READ_ROLES.includes(Role.OPS));
    for (const role of [Role.DRIVER, Role.CUSTOMER]) {
      assert.ok(!SHIPMENT_SITE_READ_ROLES.includes(role), role);
    }
    // The existing seats are untouched by the addition.
    for (const role of [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS, Role.DISPATCHER]) {
      assert.ok(SHIPMENT_SITE_READ_ROLES.includes(role), role);
    }
  });

  it('keeps OPS out of the intake mutation roles (writes stay closed)', () => {
    assert.ok(!SHIPMENT_INTAKE_MUTATION_ROLES.includes(Role.OPS));
  });

  it('requireRoles admits OPS on the GET and denies DRIVER', async () => {
    const guard = requireRoles(...SHIPMENT_SITE_READ_ROLES);
    assert.deepEqual(
      await runMiddleware(guard, Role.OPS, 'GET', '/operational-sites'),
      { nextCalled: true, statusCode: 200 },
    );
    assert.deepEqual(
      await runMiddleware(guard, Role.DRIVER, 'GET', '/operational-sites'),
      { nextCalled: false, statusCode: 403 },
    );
  });

  it('the shipments casbin mount admits OPS read and denies OPS write on the surface', async () => {
    const authorize = casbinAuthz('shipments');
    assert.deepEqual(
      await runMiddleware(authorize, Role.OPS, 'GET', '/operational-sites'),
      { nextCalled: true, statusCode: 200 },
    );
    assert.deepEqual(
      await runMiddleware(authorize, Role.OPS, 'POST', '/operational-sites'),
      { nextCalled: false, statusCode: 403 },
    );
  });
});
