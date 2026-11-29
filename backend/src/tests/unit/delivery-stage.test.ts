import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../../errors';
import {
  assertOrderAcceptDirection,
  readSnapshotDeliverySiteAddress,
  readSnapshotDeliverySiteName,
  readSnapshotPickupWarehouseName,
  resolveDeliveryStage,
} from '../../services/delivery-stage';

// Ruling 2026-09-18 (MasterDataNhaMay §2.2): the HẠ label on a driver card is
// ALWAYS a port/drop point — the factory has its own card block and never
// takes this label, in ANY direction. The dispatcher's free-text drop
// override still carries when no port is recorded. Port and free text
// agree → single row; the distinct-place Trả-rỗng row is dead (when HẠ is
// the port, a second row naming the same place is the redundancy the user
// already rejected).
//
// Card 171026205400 (FB-020, R21 verify-fail 2026-10-17) amends the terminal
// case: when neither port nor dispatcher override is recorded, the
// fulfillment snapshot's deliverySite — the job's own delivery-point record
// (dữ liệu điều vận), not a borrowed catalog factory — closes the chain
// ("khi hai điểm là cùng một nơi thì hai hàng cùng tên", PRD ManHinhLaiXe
// §2.3). It never outranks a recorded port/free-text, and EXPORT stays
// port-only (an export drops at the port, never the stuffing factory).
test('import: the drop label is the port, never a snapshot that outranks it', () => {
  assert.deepEqual(
    resolveDeliveryStage('NEWEB-1', null, 'Bãi JJ LOGISTICS', 'IMPORT'),
    { deliveryName: 'Bãi JJ LOGISTICS', returnDepotName: null },
    'the factory snapshot must not take the HẠ label on an import',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB-1', 'Bãi Đồng Nhất', null, 'IMPORT'),
    { deliveryName: 'Bãi Đồng Nhất', returnDepotName: null },
    'no structured port → the dispatcher free text still carries the drop',
  );
});

test('FB-020 (card 171026205400): a portless import closes the chain with the delivery-site record', () => {
  assert.deepEqual(
    resolveDeliveryStage('LM Võ Cường', null, null, 'IMPORT'),
    { deliveryName: 'LM Võ Cường', returnDepotName: null },
    'no port, no override → the job\'s delivery-site record IS the discharge point (PRD §2.3 same-name clause), never "Chưa có cảng hạ" beside a delivery row naming the same place',
  );
  assert.deepEqual(
    resolveDeliveryStage('  LM Võ Cường  ', null, null, 'IMPORT'),
    { deliveryName: 'LM Võ Cường', returnDepotName: null },
    'the closing name is trimmed like every other link',
  );
  assert.deepEqual(
    resolveDeliveryStage('   ', null, null, 'IMPORT'),
    { deliveryName: null, returnDepotName: null },
    'a blank snapshot is missing data → the named empty state, not a phantom drop',
  );
});

test('SIL-1399 (DRI-06): a snapshot-closed Cảng hạ renders the stored return-point name AND address', () => {
  // QA repro: return point NEWEB + address 'KCN ĐỒNG VĂN, HÀ NAM', no
  // discharge port — the bare short name used to hide the stored address.
  assert.deepEqual(
    resolveDeliveryStage('NEWEB', null, null, 'IMPORT', 'KCN ĐỒNG VĂN, HÀ NAM'),
    { deliveryName: 'NEWEB, KCN ĐỒNG VĂN, HÀ NAM', returnDepotName: null },
    'stage 3 composes name, address so the stored location renders in full',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB', null, null, 'IMPORT', '   '),
    { deliveryName: 'NEWEB', returnDepotName: null },
    'a blank stored address degrades to the bare name, never a dangling comma',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB', null, null, 'IMPORT', null),
    { deliveryName: 'NEWEB', returnDepotName: null },
    'no stored address → unchanged bare-name behavior',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB', null, 'Bãi JJ LOGISTICS', 'IMPORT', 'KCN ĐỒNG VĂN, HÀ NAM'),
    { deliveryName: 'Bãi JJ LOGISTICS', returnDepotName: null },
    'a recorded port keeps its exact value — the snapshot address never leaks onto it',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB', 'Bãi Đồng Nhất', null, 'IMPORT', 'KCN ĐỒNG VĂN, HÀ NAM'),
    { deliveryName: 'Bãi Đồng Nhất', returnDepotName: null },
    'a dispatcher free-text override keeps its exact value — the snapshot address never leaks onto it',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB', null, null, 'EXPORT', 'KCN ĐỒNG VĂN, HÀ NAM'),
    { deliveryName: null, returnDepotName: null },
    'EXPORT stays port-only: the documented export rule never borrows the snapshot or its address',
  );
});

test('SIL-1399: the deliverySite address reader applies the same object-shape rule as the name reader', () => {
  assert.equal(readSnapshotDeliverySiteAddress({ deliverySite: { name: 'NEWEB', address: 'KCN ĐỒNG VĂN, HÀ NAM' } }), 'KCN ĐỒNG VĂN, HÀ NAM');
  assert.equal(readSnapshotDeliverySiteAddress({ deliverySite: { name: 'NEWEB', address: '  Trimmed  ' } }), 'Trimmed');
  assert.equal(readSnapshotDeliverySiteAddress({ deliverySite: { name: 'NEWEB', address: '' } }), null, 'blank address is missing');
  assert.equal(readSnapshotDeliverySiteAddress({ deliverySite: { name: 'NEWEB' } }), null, 'no address key is missing');
  assert.equal(readSnapshotDeliverySiteAddress({ deliverySite: { address: 42 } }), null, 'a non-string address is not a location');
  assert.equal(readSnapshotDeliverySiteAddress({ deliverySite: 'NEWEB' }), null, 'string site is not an object');
  assert.equal(readSnapshotDeliverySiteAddress({}), null);
  assert.equal(readSnapshotDeliverySiteAddress(null), null);
  assert.equal(readSnapshotDeliverySiteAddress(undefined), null);
});

test('unknown direction renders port-safely under the same rule', () => {
  assert.deepEqual(
    resolveDeliveryStage('Kho Snapshot', 'Điểm điều vận', 'Bãi Port'),
    { deliveryName: 'Bãi Port', returnDepotName: null },
    'port beats the dispatcher free text and the snapshot',
  );
  assert.deepEqual(
    resolveDeliveryStage('Kho Snapshot', null, 'Bãi Port'),
    { deliveryName: 'Bãi Port', returnDepotName: null },
  );
  assert.deepEqual(
    resolveDeliveryStage('Kho Snapshot', 'Bãi Đồng Nhất', null),
    { deliveryName: 'Bãi Đồng Nhất', returnDepotName: null },
    'no port → free text carries; snapshot still never outranks it',
  );
  assert.deepEqual(
    resolveDeliveryStage('Kho Snapshot', null, null),
    { deliveryName: 'Kho Snapshot', returnDepotName: null },
    'no port or free text → the delivery-site record closes (FB-020), matching the IMPORT branch',
  );
});

test('export: the drop is the port and there is no empty-return row', () => {
  assert.deepEqual(
    resolveDeliveryStage('NEWEB-1', null, 'Cảng TIL', 'EXPORT'),
    { deliveryName: 'Cảng TIL', returnDepotName: null },
    'factory snapshot must not outrank the port on an export',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB-1', 'NEWEB-1', 'Cảng TIL', 'EXPORT'),
    { deliveryName: 'Cảng TIL', returnDepotName: null },
    'a factory-shaped free text must not outrank the port either',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB-1', 'Cảng Nam Hải', null, 'EXPORT'),
    { deliveryName: 'Cảng Nam Hải', returnDepotName: null },
    'no structured port → the dispatcher free text still carries the drop',
  );
  assert.deepEqual(
    resolveDeliveryStage('NEWEB-1', null, null, 'EXPORT'),
    { deliveryName: null, returnDepotName: null },
    'no port at all → report missing rather than borrow the factory',
  );
});

test('snapshot deliverySite name extraction trusts only an object with a non-blank string name', () => {
  assert.equal(readSnapshotDeliverySiteName({ deliverySite: { name: 'Kho NEWEB-1' } }), 'Kho NEWEB-1');
  assert.equal(readSnapshotDeliverySiteName({ deliverySite: { name: '  Trimmed  ' } }), 'Trimmed');
  assert.equal(readSnapshotDeliverySiteName({ deliverySite: { name: '' } }), null, 'blank name is missing');
  assert.equal(readSnapshotDeliverySiteName({ deliverySite: 'Kho NEWEB-1' }), null, 'string site is not an object');
  assert.equal(readSnapshotDeliverySiteName({}), null);
  assert.equal(readSnapshotDeliverySiteName(null), null);
  assert.equal(readSnapshotDeliverySiteName(undefined), null);
});

test('SIL-1319: the pickupWarehouse reader applies the same object-shape rule as the deliverySite reader', () => {
  assert.equal(readSnapshotPickupWarehouseName({ pickupWarehouse: { name: 'Kho Bắc Ninh' } }), 'Kho Bắc Ninh');
  assert.equal(readSnapshotPickupWarehouseName({ pickupWarehouse: { name: '  Trimmed  ' } }), 'Trimmed');
  assert.equal(readSnapshotPickupWarehouseName({ pickupWarehouse: { name: '   ' } }), null, 'blank name is missing');
  assert.equal(readSnapshotPickupWarehouseName({ pickupWarehouse: 'Kho Bắc Ninh' }), null, 'string site is not an object');
  assert.equal(readSnapshotPickupWarehouseName({}), null);
  assert.equal(readSnapshotPickupWarehouseName(null), null);
  assert.equal(readSnapshotPickupWarehouseName(undefined), null);
});

test('SIL-1319: the accept write refuses an order whose chiều chuyến is undetermined', () => {
  assert.doesNotThrow(() => assertOrderAcceptDirection('IMPORT'));
  assert.doesNotThrow(() => assertOrderAcceptDirection('EXPORT'));
  for (const direction of [null, undefined, '', 'OTHER', 'import']) {
    assert.throws(
      () => assertOrderAcceptDirection(direction),
      (error: unknown) => {
        assert.ok(error instanceof ApiError, 'business refusal is an ApiError');
        assert.equal(error.statusCode, 409);
        assert.match(error.message, /Chưa xác định chiều chuyến/);
        assert.match(error.message, /liên hệ điều phối viên/, 'the refusal names the recovery path');
        return true;
      },
      `direction ${JSON.stringify(direction)} must refuse`,
    );
  }
});
