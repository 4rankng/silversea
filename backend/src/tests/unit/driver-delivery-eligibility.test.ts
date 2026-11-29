// DSP-01 (SS29) — "Admin shows a driver link that Dispatch rejects": Admin
// showed 'Đang liên kết' from the profile join alone while the plan chip read
// `drivers.userId` alone and only the issue guard checked the full tuple.
// ONE law now feeds all three surfaces: every failing shape names the broken
// relationship and the surface that repairs it, and the short `label` is what
// a chip may print.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { driverDeliveryEligibility } from '../../services/driver-delivery-eligibility';

const linkedDriver = { deletedAt: null, status: 'ACTIVE', userId: 7 };
const linkedUser = { deletedAt: null, status: 'ACTIVE', role: 'DRIVER' };

describe('driverDeliveryEligibility — one verdict for Admin, Dispatch and the issue guard', () => {
  test('a healthy profile + account receives orders', () => {
    assert.deepEqual(driverDeliveryEligibility(linkedDriver, linkedUser), { ok: true });
  });
  test('missing / deleted profile names Danh mục Tài xế', () => {
    for (const driver of [undefined, { ...linkedDriver, deletedAt: new Date() }]) {
      const verdict = driverDeliveryEligibility(driver, linkedUser);
      assert.equal(verdict.ok, false);
      assert.match(verdict.ok === false ? verdict.message : '', /Danh mục Tài xế/);
    }
  });
  test('inactive profile names the profile status + Danh mục Tài xế', () => {
    const verdict = driverDeliveryEligibility({ ...linkedDriver, status: 'INACTIVE' }, linkedUser);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.ok === false ? verdict.label : null, 'Hồ sơ ngừng hoạt động');
    assert.match(verdict.ok === false ? verdict.message : '', /Ngừng hoạt động/);
  });
  test('unlinked profile names Quản trị người dùng (the QA 5/5 shape)', () => {
    const verdict = driverDeliveryEligibility({ ...linkedDriver, userId: null }, null);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.ok === false ? verdict.label : null, 'Tài xế chưa liên kết');
    assert.match(verdict.ok === false ? verdict.message : '', /Quản trị người dùng/);
  });
  test('linked-but-deleted account, disabled account and wrong role each name their repair', () => {
    const gone = driverDeliveryEligibility(linkedDriver, { ...linkedUser, deletedAt: new Date() });
    assert.match(gone.ok === false ? gone.message : '', /liên kết lại tài khoản/);
    const disabled = driverDeliveryEligibility(linkedDriver, { ...linkedUser, status: 'INACTIVE' });
    assert.match(disabled.ok === false ? disabled.message : '', /vô hiệu hóa/);
    const wrongRole = driverDeliveryEligibility(linkedDriver, { ...linkedUser, role: 'OPS' });
    assert.match(wrongRole.ok === false ? wrongRole.message : '', /vai trò Lái xe/);
  });
  test('the label is always the short chip-safe state', () => {
    for (const verdict of [
      driverDeliveryEligibility({ ...linkedDriver, userId: null }, null),
      driverDeliveryEligibility(linkedDriver, { ...linkedUser, role: 'OPS' }),
    ]) {
      assert.equal(verdict.ok, false);
      if (verdict.ok === false) {
        assert.ok(verdict.label.length > 0 && verdict.label.length <= 30, `short label, got "${verdict.label}"`);
        assert.ok(verdict.message.length > verdict.label.length, 'message carries the repair detail');
      }
    }
  });
});
