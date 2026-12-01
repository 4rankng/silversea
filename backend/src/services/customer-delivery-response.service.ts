import { and, desc, eq } from 'drizzle-orm';
import { Role, type CustomerDeliveryResponseInput } from '@tingting/shared';
import * as s from '../db/schema';
import { db } from '../db';
import { ApiError } from '../errors';
import type { AuthUser } from '../middleware/auth';
import { assertActorCanAccessShipment, createCustomerVisibleEvent, isPublishedDeliveryEvent } from './shipment-coordination.service';
import { IDEMPOTENCY_ENDPOINTS, runIdempotent } from './idempotency.service';

function responseDto(row: typeof s.customerDeliveryResponses.$inferSelect) {
  return { id: row.id, deliveryAttemptId: row.deliveryAttemptId, eventId: row.customerVisibleEventId, eventVersion: row.eventVersion, decision: row.decision, reason: row.reason, evidenceRefs: row.evidenceRefs, respondedAt: row.respondedAt.toISOString() };
}

export interface ShipmentDeliveryResponseView {
  eventId: number;
  decision: 'CONFIRMED' | 'DISPUTED';
  reason: string | null;
  respondedAt: string;
  reviewStatus: 'NOT_REQUIRED' | 'PENDING_REVIEW';
}

/** The customer's latest delivery response for a shipment — the reason and
 *  review state the portal detail must keep visible after reload. */
export async function getShipmentDeliveryResponse(shipmentId: number): Promise<ShipmentDeliveryResponseView | null> {
  const [row] = await db.select({
    eventId: s.customerDeliveryResponses.customerVisibleEventId,
    decision: s.customerDeliveryResponses.decision,
    reason: s.customerDeliveryResponses.reason,
    respondedAt: s.customerDeliveryResponses.respondedAt,
  }).from(s.customerDeliveryResponses)
    .innerJoin(s.customerVisibleEvents, eq(s.customerDeliveryResponses.customerVisibleEventId, s.customerVisibleEvents.id))
    .where(eq(s.customerVisibleEvents.shipmentId, shipmentId))
    .orderBy(desc(s.customerDeliveryResponses.respondedAt), desc(s.customerDeliveryResponses.id))
    .limit(1);
  if (!row) return null;
  return {
    eventId: row.eventId,
    decision: row.decision,
    reason: row.reason,
    respondedAt: row.respondedAt.toISOString(),
    reviewStatus: row.decision === 'DISPUTED' ? 'PENDING_REVIEW' : 'NOT_REQUIRED',
  };
}

export async function submitCustomerDeliveryResponse(args: {
  shipmentId: number; eventId: number; selectedCustomerId: number; actor: AuthUser;
  input: CustomerDeliveryResponseInput; idempotencyKey: string;
}): Promise<{ response: ReturnType<typeof responseDto>; replayed: boolean }> {
  if (args.actor.role !== Role.CUSTOMER) throw new ApiError(403, 'Chỉ khách hàng mới có thể phản hồi giao hàng');
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PORTAL_DELIVERY_RESPONSE,
    idempotencyKey: args.idempotencyKey,
    payload: { shipmentId: args.shipmentId, eventId: args.eventId, selectedCustomerId: args.selectedCustomerId, actorId: args.actor.userId, ...args.input },
    createdBy: args.actor.userId,
    entityType: 'customer_delivery_response',
    create: async (tx) => {
      const shipment = await assertActorCanAccessShipment(tx, args.shipmentId, args.actor, { expectedCustomerId: args.selectedCustomerId, write: true });
      // Ad-hoc shipments have no customer-visible events to respond to (the
      // access assert already rejects portal actors; this narrows the type).
      if (shipment.customerId == null) throw new ApiError(404, 'Không tìm thấy sự kiện giao hàng');
      const [event] = await tx.select().from(s.customerVisibleEvents).where(and(eq(s.customerVisibleEvents.id, args.eventId), eq(s.customerVisibleEvents.shipmentId, shipment.id), eq(s.customerVisibleEvents.customerId, shipment.customerId))).limit(1).for('update');
      if (!event) throw new ApiError(404, 'Không tìm thấy sự kiện giao hàng');
      if (event.contentVersion !== args.input.expectedVersion) throw new ApiError(409, 'Sự kiện đã có phiên bản mới. Vui lòng tải lại.');
      const [supersedingEvent] = await tx.select({ id: s.customerVisibleEvents.id }).from(s.customerVisibleEvents).where(and(eq(s.customerVisibleEvents.supersedesEventId, event.id), eq(s.customerVisibleEvents.shipmentId, shipment.id), eq(s.customerVisibleEvents.customerId, shipment.customerId))).limit(1).for('update');
      if (supersedingEvent) throw new ApiError(409, 'Sự kiện đã được thay thế. Vui lòng tải lại.');
      const [attempt] = await tx.select().from(s.deliveryAttempts).where(and(eq(s.deliveryAttempts.customerVisibleEventId, event.id), eq(s.deliveryAttempts.shipmentId, shipment.id))).limit(1).for('update');
      // A published delivery event is respondable on its own: staff/external
      // completion publishes "Đã giao hàng" without any driver report behind
      // it, and the customer-confirm rule applies to that event all the same.
      if (!attempt && !isPublishedDeliveryEvent(event)) {
        throw new ApiError(409, 'Sự kiện không phải báo cáo giao hàng có thể phản hồi');
      }
      const [existing] = await tx.select().from(s.customerDeliveryResponses).where(and(eq(s.customerDeliveryResponses.customerVisibleEventId, event.id), eq(s.customerDeliveryResponses.eventVersion, event.contentVersion), eq(s.customerDeliveryResponses.customerId, shipment.customerId))).limit(1);
      if (existing) {
        throw new ApiError(409, 'Sự kiện đã có phản hồi của khách hàng');
      }
      const [inserted] = await tx.insert(s.customerDeliveryResponses).values({ deliveryAttemptId: attempt?.id ?? null, customerVisibleEventId: event.id, eventVersion: event.contentVersion, customerId: shipment.customerId, decision: args.input.decision, reason: args.input.reason?.trim() || null, evidenceRefs: args.input.evidenceRefs ?? [], respondedBy: args.actor.userId, idempotencyKey: args.idempotencyKey }).returning();
      if (!inserted) throw new ApiError(409, 'Không thể lưu phản hồi giao hàng');
      // SIL-1514 (PORTAL-02) — hồ sơ + notice + lịch sử cùng queue: xác nhận
      // của khách là sự kiện customer-visible mới nhất của lô — timeline/hồ sơ
      // ghi nhận sự kiện xác nhận và hết treo notice "chưa phải xác nhận chấp
      // nhận giao hàng cuối cùng". Append-only: không supersedes sự kiện giao
      // hàng (vốn là dữ kiện lịch sử và là nguồn của hàng chờ).
      if (inserted.decision === 'CONFIRMED') {
        await createCustomerVisibleEvent({
          shipmentId: shipment.id,
          eventKey: `delivery-confirm:${inserted.id}`,
          eventType: 'MILESTONE',
          title: 'Khách đã xác nhận nhận hàng',
          message: `Khách hàng đã xác nhận nhận hàng lúc ${new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(inserted.respondedAt)}.`,
          occurredAt: inserted.respondedAt,
          createdBy: args.actor.userId,
        }, undefined, tx);
      }
      return responseDto(inserted);
    },
    getEntityId: (result) => result.id,
  });
  return { response: result, replayed };
}

