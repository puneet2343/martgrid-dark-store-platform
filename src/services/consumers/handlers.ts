import type { ClientSession } from "mongodb";
import { getDb } from "@/adapters/mongo/client";
import { col, type EventDoc } from "@/adapters/mongo/collections";
import { isDuplicateKey, withTransaction } from "@/adapters/mongo/transaction";
import { hashString } from "@/domain/random";
import { gstDateKey } from "@/domain/time";

export type ConsumerResult = "applied" | "duplicate";
export type ConsumerHandler = (event: EventDoc, attempt: number) => Promise<ConsumerResult>;

/**
 * Idempotent-consumer pattern: the inbox row (consumer + event id) and the consumer's own
 * writes commit in one transaction. A redelivered event finds its inbox row and is skipped,
 * so at-least-once delivery produces exactly-once effects.
 */
export async function once(consumer: string, event: EventDoc, fn: (session: ClientSession) => Promise<void>): Promise<ConsumerResult> {
  const db = getDb();
  try {
    return await withTransaction(async (session) => {
      const seen = await col.inbox(db).findOne({ _id: `${consumer}|${event._id}` }, { session });
      if (seen) return "duplicate" as const;
      await col.inbox(db).insertOne({ _id: `${consumer}|${event._id}`, consumer, eventId: event._id, processedAt: new Date() }, { session });
      await fn(session);
      return "applied" as const;
    });
  } catch (err) {
    if (isDuplicateKey(err)) return "duplicate";
    throw err;
  }
}

function summarise(e: EventDoc): string {
  const p = e.payload as Record<string, unknown>;
  switch (e.type) {
    case "order.placed":
      return `Order ${e.aggregate.id} allocated (${p.outcome}) to ${(p.storeIds as string[] | undefined)?.join(" + ")}, ETA ${p.etaMinutes} min`;
    case "order.rejected":
      return `Order ${e.aggregate.id} rejected: ${p.reason}`;
    case "stock.low":
      return `${p.sku} at ${p.storeId} fell to ${p.available} (reorder point ${p.reorderPoint})`;
    case "stock.depleted":
      return `${p.sku} at ${p.storeId} is out of stock`;
    case "stock.adjusted":
      return `${p.sku} at ${p.storeId} counted at ${p.onHand} (was ${p.previousOnHand}): ${p.reason}`;
    case "shipment.dispatched":
      return `Shipment ${e.aggregate.id} (${p.kind}) from ${p.fromId} to ${p.toStoreId}, ${p.units} units`;
    case "shipment.received":
      return `Shipment ${e.aggregate.id} received at ${p.toStoreId}`;
    default:
      return `${e.type} ${e.aggregate.type} ${e.aggregate.id}`;
  }
}

const auditTrail: ConsumerHandler = (event) =>
  once("audit-trail", event, async (session) => {
    await col.audit(getDb()).insertOne(
      { _id: event._id, eventType: event.type, aggregate: event.aggregate, summary: summarise(event), requestId: event.requestId, at: event.occurredAt },
      { session },
    );
  });

const hourKey = (d: Date) => new Date(Math.floor(d.getTime() / 3_600_000) * 3_600_000);

const opsProjections: ConsumerHandler = (event) =>
  once("ops-projections", event, async (session) => {
    const db = getDb();
    const p = event.payload as Record<string, unknown>;
    const hour = hourKey(event.occurredAt);
    if (event.type === "order.placed" || event.type === "order.rejected") {
      const outcome = (p.outcome as string) ?? "rejected";
      const storeIds = (p.storeIds as string[] | undefined) ?? [];
      const targets = ["_network", ...storeIds];
      for (const storeId of targets) {
        await col.statsHourly(db).updateOne(
          { _id: `${hour.toISOString()}|${storeId}` },
          {
            $setOnInsert: { hour, storeId },
            $inc: {
              orders: 1,
              [outcome]: 1,
              units: storeId === "_network" ? Number(p.units ?? 0) : 0,
              valueAed: storeId === "_network" ? Number(p.valueAed ?? 0) : 0,
            },
          },
          { upsert: true, session },
        );
      }
    } else if (event.type === "stock.committed") {
      const date = gstDateKey(event.occurredAt);
      const storeId = p.storeId as string;
      for (const line of (p.lines as { sku: string; qty: number }[]) ?? []) {
        await col.salesDaily(db).updateOne(
          { _id: `${date}|${storeId}|${line.sku}` },
          { $setOnInsert: { date, storeId, sku: line.sku }, $inc: { units: line.qty } },
          { upsert: true, session },
        );
      }
    }
  });

let failureRateCache: { value: number; at: number } | null = null;
async function webhookFailureRate(): Promise<number> {
  if (failureRateCache && Date.now() - failureRateCache.at < 10_000) return failureRateCache.value;
  const sim = await col.sim(getDb()).findOne({ _id: "sim" }, { projection: { webhookFailureRate: 1 } });
  failureRateCache = { value: sim?.webhookFailureRate ?? 0.2, at: Date.now() };
  return failureRateCache.value;
}

/** Test hook. */
export function resetConsumerCaches() {
  failureRateCache = null;
}

const partnerWebhook: ConsumerHandler = async (event, attempt) => {
  // SIMULATED partner. Nothing leaves the system; we only record what would have been sent.
  if (hashString(event._id) % 40 === 0) throw new Error("partner rejected payload: HTTP 422 (simulated poison message)");
  if (Math.random() < (await webhookFailureRate())) throw new Error("partner unavailable: HTTP 503 (simulated)");
  try {
    await col.webhookLog(getDb()).insertOne({ _id: event._id, eventType: event.type, deliveredAt: new Date(), attempt });
    return "applied";
  } catch (err) {
    // Already delivered on an earlier attempt: the partner deduplicates on the event id.
    if (isDuplicateKey(err)) return "duplicate";
    throw err;
  }
};

export const HANDLERS: Record<string, ConsumerHandler> = {
  "audit-trail": auditTrail,
  "ops-projections": opsProjections,
  "partner-webhook": partnerWebhook,
};
