import { getDb } from "@/adapters/mongo/client";
import { col, type DeliveryDoc } from "@/adapters/mongo/collections";
import { config } from "@/lib/config";
import { AppError, notFound } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { HANDLERS } from "./consumers/handlers";

/**
 * Outbox dispatcher. Claims due deliveries one at a time with an atomic findOneAndUpdate
 * (status pending -> in_flight with a lease), runs the consumer, then marks the delivery
 * done, schedules a retry with exponential back-off, or moves it to the dead-letter state
 * after `maxAttempts`. A delivery whose lease expired (the worker died) is claimed again.
 *
 * Any number of dispatchers can run at once (one per serverless instance): the claim is
 * atomic, so two workers never hold the same delivery.
 */

export interface DispatchResult {
  claimed: number;
  delivered: number;
  duplicates: number;
  retried: number;
  dead: number;
}

export function backoffMs(attempt: number, rand = Math.random): number {
  const base = config.outbox.baseBackoffMs * 2 ** Math.max(0, attempt - 1);
  return Math.round(base * (0.8 + rand() * 0.4));
}

async function claim(now: Date): Promise<DeliveryDoc | null> {
  const db = getDb();
  return col.deliveries(db).findOneAndUpdate(
    {
      $or: [
        { status: "pending", nextAttemptAt: { $lte: now } },
        { status: "in_flight", leaseUntil: { $lt: now } },
      ],
    },
    { $set: { status: "in_flight", leaseUntil: new Date(now.getTime() + config.outbox.leaseMs) }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
  );
}

export async function dispatchDue(opts: { limit?: number; budgetMs?: number } = {}): Promise<DispatchResult> {
  const db = getDb();
  const limit = opts.limit ?? 50;
  const deadline = Date.now() + (opts.budgetMs ?? 4_000);
  const result: DispatchResult = { claimed: 0, delivered: 0, duplicates: 0, retried: 0, dead: 0 };

  while (result.claimed < limit && Date.now() < deadline) {
    const now = new Date();
    const d = await claim(now);
    if (!d) break;
    result.claimed++;
    const event = await col.events(db).findOne({ _id: d.eventId });
    const handler = HANDLERS[d.consumer];
    try {
      if (!event) throw new Error("event not found (expired from the outbox)");
      if (!handler) throw new Error(`no handler registered for consumer ${d.consumer}`);
      const outcome = await handler(event, d.attempts);
      await col.deliveries(db).updateOne(
        { _id: d._id, status: "in_flight" },
        { $set: { status: "done", doneAt: new Date() }, $unset: { leaseUntil: "", lastError: "" } },
      );
      if (outcome === "duplicate") result.duplicates++;
      else result.delivered++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (d.attempts >= config.outbox.maxAttempts) {
        await col.deliveries(db).updateOne(
          { _id: d._id, status: "in_flight" },
          { $set: { status: "dead", deadAt: new Date(), lastError: message }, $unset: { leaseUntil: "" } },
        );
        result.dead++;
        logger.warn("outbox.dead_letter", { deliveryId: d._id, consumer: d.consumer, eventType: d.eventType, attempts: d.attempts, error: message });
      } else {
        await col.deliveries(db).updateOne(
          { _id: d._id, status: "in_flight" },
          {
            $set: { status: "pending", nextAttemptAt: new Date(Date.now() + backoffMs(d.attempts)), lastError: message },
            $unset: { leaseUntil: "" },
          },
        );
        result.retried++;
      }
    }
  }
  return result;
}

/** Move a dead-lettered delivery back to pending with a fresh attempt budget. */
export async function replayDeadLetter(deliveryId: string): Promise<DeliveryDoc> {
  const db = getDb();
  const updated = await col.deliveries(db).findOneAndUpdate(
    { _id: deliveryId, status: "dead" },
    { $set: { status: "pending", attempts: 0, nextAttemptAt: new Date() }, $inc: { replays: 1 }, $unset: { deadAt: "" } },
    { returnDocument: "after" },
  );
  if (updated) return updated;
  const existing = await col.deliveries(db).findOne({ _id: deliveryId });
  if (!existing) throw notFound(`Delivery ${deliveryId}`);
  throw new AppError("CONFLICT", `Delivery ${deliveryId} is ${existing.status}, not dead; only dead letters can be replayed.`);
}

export async function outboxStats(now = new Date()) {
  const db = getDb();
  const [byStatus, oldestPending] = await Promise.all([
    col.deliveries(db).aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
    col.deliveries(db).find({ status: { $in: ["pending", "in_flight"] } }).sort({ createdAt: 1 }).limit(1).project<{ createdAt: Date }>({ createdAt: 1 }).toArray(),
  ]);
  const counts = Object.fromEntries(byStatus.map((s) => [s._id, s.n])) as Record<string, number>;
  return {
    pending: (counts.pending ?? 0) + (counts.in_flight ?? 0),
    done: counts.done ?? 0,
    dead: counts.dead ?? 0,
    oldestPendingAgeSeconds: oldestPending[0] ? Math.round((now.getTime() - oldestPending[0].createdAt.getTime()) / 1000) : 0,
  };
}
