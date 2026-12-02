// SIL-1514 (PORTAL-02) — queue read-law regression: the customer's delivery
// answer is a shipment-level fact. A CONFIRMED response must complete the lot
// ('Hoàn tất', source 'Khách đã xác nhận nhận hàng', both confirm buttons
// hidden) even when the lane selected a newer delivery attempt or the
// answered event's content version moved on — keying on (eventId,
// currentVersion) resurrected the confirm request after the customer had
// already answered. Unanswered lots keep their queue, wording and the two
// response buttons; a disputed answer never reads as plain 'Hoàn tất'.
// Pure unit: exercises classifyCustomerDeliveryQueue, the extracted
// classification seam behind customerWorkInbox (BE unit-only ruling).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyCustomerDeliveryQueue } from '../../services/work-inbox.service';

const COMPLETED = 'COMPLETED';
const CONFIRMED = 'CONFIRMED' as const;
const DISPUTED = 'DISPUTED' as const;

describe('classifyCustomerDeliveryQueue — confirmed answer is shipment-level', () => {
  test('a confirmed lot completes even when the lane selected a newer driver attempt', () => {
    // The ATT-SYNC defect class: driver re-reported after the customer had
    // already confirmed the first delivery event. No event/version pin may
    // resurrect the confirm request.
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: CONFIRMED,
      hasDelivery: true,
      publishedSource: false,
      acceptedPod: false,
    });
    assert.equal(result.done, true);
    assert.equal(result.state, 'DONE');
    assert.equal(result.needsResponse, false);
    assert.equal(result.deliveryResponseRequired, false);
    assert.equal(result.subtitle, 'Đã hoàn tất và đã xác nhận nhận hàng');
    assert.equal(result.deliveryTruth, 'CUSTOMER_CONFIRMED');
    assert.equal(result.priority, 0);
  });

  test('a confirmed lot stays completed with an accepted POD — never downgraded', () => {
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: CONFIRMED,
      hasDelivery: true,
      publishedSource: false,
      acceptedPod: true,
    });
    assert.equal(result.state, 'DONE');
    assert.equal(result.deliveryTruth, 'CUSTOMER_CONFIRMED');
    assert.equal(result.deliveryResponseRequired, false);
  });

  test('a confirmed lot completes from a published delivery source too', () => {
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: CONFIRMED,
      hasDelivery: true,
      publishedSource: true,
      acceptedPod: false,
    });
    assert.equal(result.state, 'DONE');
    assert.equal(result.deliveryTruth, 'CUSTOMER_CONFIRMED');
    assert.equal(result.needsResponse, false);
  });

  test('an incomplete lot with a confirmed answer is not DONE but is never re-asked', () => {
    const result = classifyCustomerDeliveryQueue({
      status: 'IN_TRANSIT',
      responseDecision: CONFIRMED,
      hasDelivery: true,
      publishedSource: false,
      acceptedPod: false,
    });
    assert.equal(result.done, false);
    assert.equal(result.state, 'WAITING');
    assert.equal(result.needsResponse, false);
    assert.equal(result.deliveryResponseRequired, false);
    assert.equal(result.subtitle, 'Đang theo dõi');
    assert.equal(result.deliveryTruth, 'CUSTOMER_CONFIRMED');
  });
});

describe('classifyCustomerDeliveryQueue — unanswered delivery keeps its queue and buttons', () => {
  test('driver-reported delivery: ACTION queue, driver source, response required', () => {
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: null,
      hasDelivery: true,
      publishedSource: false,
      acceptedPod: false,
    });
    assert.equal(result.state, 'ACTION');
    assert.equal(result.needsResponse, true);
    assert.equal(result.deliveryResponseRequired, true);
    assert.equal(result.subtitle, 'Tài xế đã báo giao; đang chờ phản hồi của khách hàng');
    assert.equal(result.deliveryTruth, 'DRIVER_REPORTED');
    assert.equal(result.priority, 100);
  });

  test('published delivery without a driver report: same ask, published wording', () => {
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: null,
      hasDelivery: true,
      publishedSource: true,
      acceptedPod: false,
    });
    assert.equal(result.state, 'ACTION');
    assert.equal(result.deliveryTruth, 'PUBLISHED_DELIVERY');
    assert.equal(result.subtitle, 'Đã giao hàng (xuất bản từ điều vận) — chờ khách hàng xác nhận nhận');
  });

  test('a lot without any delivery event never asks for confirmation', () => {
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: null,
      hasDelivery: false,
      publishedSource: false,
      acceptedPod: false,
    });
    assert.equal(result.state, 'WAITING');
    assert.equal(result.needsResponse, false);
    assert.equal(result.deliveryTruth, 'NO_REPORT');
    assert.equal(result.subtitle, 'Đang theo dõi');
  });

  test('an in-transit lot without delivery evidence claims transport', () => {
    const result = classifyCustomerDeliveryQueue({
      status: 'IN_TRANSIT',
      responseDecision: null,
      hasDelivery: false,
      publishedSource: false,
      acceptedPod: false,
    });
    assert.equal(result.state, 'WAITING');
    assert.equal(result.deliveryTruth, 'IN_TRANSIT');
  });
});

describe('classifyCustomerDeliveryQueue — disputed answer is answered-but-waiting', () => {
  test('a disputed lot is never plain Hoàn tất and is never re-asked', () => {
    const result = classifyCustomerDeliveryQueue({
      status: COMPLETED,
      responseDecision: DISPUTED,
      hasDelivery: true,
      publishedSource: false,
      acceptedPod: false,
    });
    assert.equal(result.done, false);
    assert.equal(result.state, 'WAITING');
    assert.equal(result.needsResponse, false);
    assert.equal(result.deliveryResponseRequired, false);
    assert.equal(result.disputed, true);
    assert.equal(result.subtitle, 'Đã báo sai lệch giao hàng — chờ Quản lý xem xét');
    assert.equal(result.priority, 80);
    assert.equal(result.deliveryTruth, 'DRIVER_REPORTED');
  });
});
