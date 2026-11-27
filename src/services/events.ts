import type { ClientSession } from "mongodb";
import { getDb } from "@/adapters/mongo/client";
import { col, type DeliveryDoc, type EventDoc } from "@/adapters/mongo/collections";
import { newId } from "@/lib/ids";
import { subscribersFor } from "./consumers/subscriptions";

/**
 * Domain events and the transactional outbox.
 *
 * `publish` must be called with the same session as the state change that caused the events.
 * The event and one delivery row per subscribed consumer are written in that transaction, so
 * either the state change and its events are both stored or neither is. A separate dispatcher
 * (services/outbox.ts) delivers them at least once; consumers are idempotent.
 */

export type EventType =
  | "order.placed"
  | "order.rejected"
  | "order.picked"
  | "order.delivered"
  | "order.cancelled"
  | "order.expired"
  | "stock.reserved"
  | "stock.released"
  | "stock.committed"
  | "stock.received"
  | "stock.adjusted"
  | "stock.low"
  | "stock.depleted"
  | "reservation.expired"
  | "shipment.dispatched"
  | "shipment.received";

export const EVENT_TYPES: EventType[] = [
  "order.placed",
  "order.rejected",
  "order.picked",
  "order.delivered",
  "order.cancelled",
  "order.expired",
  "stock.reserved",
  "stock.released",
  "stock.committed",
  "stock.received",
  "stock.adjusted",
  "stock.low",
  "stock.depleted",
  "reservation.expired",
  "shipment.dispatched",
  "shipment.received",
];

export interface NewEvent {
  type: EventType;
  aggregate: { type: "order" | "stock" | "reservation" | "shipment"; id: string };
  payload: Record<string, unknown>;
}

export interface PublishContext {
  requestId?: string;
  now?: Date;
}

export async function publish(session: ClientSession, events: NewEvent[], ctx: PublishContext = {}): Promise<EventDoc[]> {
  if (events.length === 0) return [];
  const db = getDb();
  const now = ctx.now ?? new Date();
  const docs: EventDoc[] = events.map((e) => ({
    _id: newId("evt"),
    type: e.type,
    aggregate: e.aggregate,
    payload: e.payload,
    occurredAt: now,
    requestId: ctx.requestId,
    consumers: subscribersFor(e.type),
  }));
  const deliveries: DeliveryDoc[] = docs.flatMap((e) =>
    e.consumers.map((consumer) => ({
      _id: `${e._id}|${consumer}`,
      eventId: e._id,
      eventType: e.type,
      consumer,
      status: "pending" as const,
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
    })),
  );
  await col.events(db).insertMany(docs, { session });
  if (deliveries.length) await col.deliveries(db).insertMany(deliveries, { session });
  return docs;
}
