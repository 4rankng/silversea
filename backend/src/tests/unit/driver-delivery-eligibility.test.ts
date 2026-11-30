// DSP-01 (SS29) — "Admin shows a driver link that Dispatch rejects": Admin
// showed 'Đang liên kết' from the profile join alone while the plan chip read
// `drivers.userId` alone and only the issue guard checked the full tuple.
// ONE law now feeds all three surfaces: every failing shape names the broken
// relationship and the surface that repairs it, and the short `label` is what
// a chip may print.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { driverDeliveryEligibility, resolveDriverDeliveryLink, type SameNameLinkedCandidate } from '../../services/driver-delivery-eligibility';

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

// SIL-1366 (QA 29/11 bounce) — the duplicate-profile trap: the vehicle sits on
// a same-name record with NO account link while the person receives orders
// through another, linked record. Admin claimed "Đang liên kết", Dispatch
// refused — the determination now resolves the PERSON, and the refusal names
// the dupe situation when identity cannot be settled.
describe('resolveDriverDeliveryLink — the same-name linked profile receives the orders', () => {
  const unlinkedDupe = { deletedAt: null, status: 'ACTIVE', userId: null, name: 'QA UI paydriver 1128', phone: null };
  const linkedTwin: SameNameLinkedCandidate = {
    driverId: 43, name: 'QA UI paydriver 1128', phone: '0987 278 910', code: 'QAPAY1128',
    deletedAt: null, status: 'ACTIVE', userId: 1128,
    user: { deletedAt: null, status: 'ACTIVE', role: 'DRIVER' },
  };

  test('exactly one same-name linked profile is the person — its account receives the orders', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(unlinkedDupe, null, [linkedTwin]);
    assert.deepEqual(verdict, { ok: true });
    assert.equal(resolvedUserId, 1128);
  });

  test('phone evidence: a missing phone on either record still identifies the person', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(
      { ...unlinkedDupe, phone: '0912 000 111' }, null,
      [{ ...linkedTwin, phone: null }],
    );
    assert.deepEqual(verdict, { ok: true });
    assert.equal(resolvedUserId, 1128);
  });

  test('different phones on both records = different people — the refusal names the dupe situation', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(
      { ...unlinkedDupe, phone: '0912 000 111' }, null,
      [{ ...linkedTwin, phone: '0987 278 910' }],
    );
    assert.equal(verdict.ok, false);
    assert.equal(resolvedUserId, null);
    assert.match(verdict.ok === false ? verdict.message : '', /trùng tên/);
    assert.match(verdict.ok === false ? verdict.message : '', /Danh mục Tài xế/);
  });

  // SIL-1403 — the QA 29/11 shape: profile 42 carries the truck and matches
  // its linked twin (profile 43, userId 74) on the driver code while the
  // phones are absent. Mã lái xe is the identifier the /users link matches
  // on — the linked twin's account must receive the orders, and the issue
  // path must bind the trip to the twin's record (QA 30/11: the trip keyed
  // on the raw unlinked record reached no inbox).
  test('matching driver codes identify the person even with no phones (the SIL-1403 shape)', () => {
    const assigned = { ...unlinkedDupe, code: 'QAPAY1128', id: 42 };
    const { verdict, resolvedUserId, resolvedDriverId } = resolveDriverDeliveryLink(
      assigned, null,
      [{ ...linkedTwin, userId: 74, phone: null, code: 'QAPAY1128' }],
    );
    assert.deepEqual(verdict, { ok: true });
    assert.equal(resolvedUserId, 74);
    assert.equal(resolvedDriverId, 43);
  });

  test('matching codes outrank contradicting phones', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(
      { ...unlinkedDupe, code: 'QAPAY1128', phone: '0911 111 111' }, null,
      [{ ...linkedTwin, userId: 74, phone: '0922 222 222', code: 'QAPAY1128' }],
    );
    assert.deepEqual(verdict, { ok: true });
    assert.equal(resolvedUserId, 74);
  });

  test('contradicting phones with different codes still refuse — the refusal names both evidence kinds', () => {
    const { verdict, resolvedUserId, resolvedDriverId } = resolveDriverDeliveryLink(
      { ...unlinkedDupe, code: 'QAPAY1128', phone: '0911 111 111' }, null,
      [{ ...linkedTwin, userId: 74, phone: '0922 222 222', code: 'OTHER-777' }],
    );
    assert.equal(verdict.ok, false);
    assert.equal(resolvedUserId, null);
    assert.equal(resolvedDriverId, null);
    assert.match(verdict.ok === false ? verdict.message : '', /đối chiếu số điện thoại\/mã lái xe/);
  });

  test('two same-name linked profiles stay ambiguous and say so', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(unlinkedDupe, null, [
      linkedTwin,
      { ...linkedTwin, driverId: 44, userId: 1129 },
    ]);
    assert.equal(verdict.ok, false);
    assert.equal(resolvedUserId, null);
    assert.match(verdict.ok === false ? verdict.message : '', /2 hồ sơ trùng tên/);
  });

  test("the one same-person record's broken account names ITS repair, never a generic refusal", () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(unlinkedDupe, null, [
      { ...linkedTwin, user: { ...linkedTwin.user, status: 'INACTIVE' } },
    ]);
    assert.equal(verdict.ok, false);
    assert.equal(resolvedUserId, null);
    assert.match(verdict.ok === false ? verdict.message : '', /vô hiệu hóa/);
    assert.doesNotMatch(verdict.ok === false ? verdict.message : '', /trùng tên/);
  });

  test('no linked record keeps the pinned unlinked message unchanged', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(unlinkedDupe, null, []);
    assert.equal(verdict.ok, false);
    assert.equal(resolvedUserId, null);
    assert.equal(verdict.ok === false ? verdict.label : null, 'Tài xế chưa liên kết');
    assert.match(verdict.ok === false ? verdict.message : '', /Quản trị người dùng/);
  });

  test('a record that HAS a link never opens the fallback — its account state decides', () => {
    const { verdict, resolvedUserId } = resolveDriverDeliveryLink(
      { ...linkedDriver, name: linkedTwin.name, phone: null },
      { ...linkedUser, role: 'OPS' },
      [linkedTwin],
    );
    assert.equal(verdict.ok, false);
    assert.equal(resolvedUserId, null);
    assert.match(verdict.ok === false ? verdict.message : '', /vai trò Lái xe/);
    assert.doesNotMatch(verdict.ok === false ? verdict.message : '', /trùng tên/);
  });

  test('a healthy own link resolves to its own account and record regardless of same-name records', () => {
    const { verdict, resolvedUserId, resolvedDriverId } = resolveDriverDeliveryLink(
      { ...linkedDriver, name: linkedTwin.name, id: 42 },
      linkedUser,
      [linkedTwin],
    );
    assert.deepEqual(verdict, { ok: true });
    assert.equal(resolvedUserId, linkedDriver.userId);
    assert.equal(resolvedDriverId, 42);
  });
});
