/**
 * SIL-1455 (id 1929) — QA 30/11 repro trên build a795bca4: vai Kế toán (hoapt)
 * gọi GET /api/auth/users/roster → 200 với 76 bản ghi người dùng kèm họ tên,
 * email, số điện thoại, vai trò, đơn vị — lộ toàn bộ thông tin cá nhân.
 *
 * Luật KB §2.5.1 V26: phân quyền theo vai, máy chủ là nơi chốt quyền; Kế toán
 * không có quyền xem danh sách người dùng. Danh sách nhân sự là MANAGER+
 * (ADMIN wildcard) từ khi dòng `p, ACCOUNTANT, hr_roster, read` bị rút khỏi
 * policy.csv.
 *
 * Kim này đi qua middleware THẬT (casbinAuthz('hr_roster') — đúng gate treo
 * trên route /auth/users/roster) với enforcer thật nạp policy.csv: reinstating
 * dòng ACCOUNTANT làm case Kế toán đỏ ngay.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { Role } from '@tingting/shared';
import { initEnforcer } from '../casbin/enforcer';
import { casbinAuthz } from '../middleware/casbin';

function request(role: Role): Request {
  return {
    method: 'GET',
    path: '/api/auth/users/roster',
    user: {
      userId: 1,
      username: 'roster-authz',
      email: null,
      fullName: 'Roster Authz',
      role,
    },
  } as Request;
}

function fakeResponse() {
  const state = { statusCode: 200 };
  const response = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  return { response, state };
}

async function rosterAllows(role: Role) {
  let nextCalled = false;
  const { response, state } = fakeResponse();
  await casbinAuthz('hr_roster')(
    request(role),
    response,
    (() => { nextCalled = true; }) as NextFunction,
  );
  return { nextCalled, statusCode: state.statusCode };
}

describe('SIL-1455 — /auth/users/roster là MANAGER+, máy chủ chốt quyền', () => {
  before(async () => {
    await initEnforcer();
  });

  it('Kế toán bị từ chối 403 — repro SIL-1455', async () => {
    assert.deepEqual(await rosterAllows(Role.ACCOUNTANT), {
      nextCalled: false,
      statusCode: 403,
    });
  });

  it('MANAGER và ADMIN được đọc danh sách nhân sự', async () => {
    for (const role of [Role.MANAGER, Role.ADMIN]) {
      assert.deepEqual(await rosterAllows(role), {
        nextCalled: true,
        statusCode: 200,
      }, role);
    }
  });

  it('các vai không có ghế nhân sự vẫn bị từ chối như cũ', async () => {
    for (const role of [Role.OPS, Role.DISPATCHER, Role.DRIVER, Role.CUS]) {
      assert.deepEqual(await rosterAllows(role), {
        nextCalled: false,
        statusCode: 403,
      }, role);
    }
  });
});
