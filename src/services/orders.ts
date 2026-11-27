import { performance } from "node:perf_hooks";
import type { ClientSession } from "mongodb";
import { getDb } from "@/adapters/mongo/client";
import { col, type OrderDoc, type ReservationDoc } from "@/adapters/mongo/collections";
import { isDuplicateKey, withTransaction } from "@/adapters/mongo/transaction";
import { allocate, type AllocationDecision, type AllocationPolicy, type StoreSnapshot } from "@/domain/allocation";
import { SKUS } from "@/domain/network-data";
import { isOpen } from "@/domain/time";
import type { LatLng, OrderLine, Scenario } from "@/domain/types";
import { config } from "@/lib/config";
import { AppError, notFound } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { publish, type NewEvent } from "./events";
import { commitReservationInTxn, mergeLines, releaseReservationInTxn, reserveLines, type Ctx } from "./inventory";
import { LAB_SKU } from "./setup";

/**
 * Order placement: allocate with the pure engine, then make the decision real in one
 * transaction (store capacity + stock reservations + order + outbox events).
 *
 * The engine works on a snapshot that may be stale by the time we write. Every write is
 * guarded, so a stale decision cannot oversell: the transaction aborts with
 * INSUFFICIENT_STOCK or STORE_AT_CAPACITY, and we allocate again on a fresh snapshot
 * (optimistic concurrency at the aggregate level). After MAX_ATTEMPTS the order is rejected
 * with the conflicts listed in its decision record.
 */

export const MAX_ATTEMPTS = 3;
const PRICE = new Map<string, number>([...SKUS.map((s) => [s.sku, s.priceAed] as const), [LAB_SKU.sku, LAB_SKU.priceAed]]);

export interface PlaceOrderInput {
  customer: LatLng;
  lines: OrderLine[];
  promiseMinutes?: number;
  policy?: Partial<AllocationPolicy>;
  source?: "api" | "simulator";
  /** Deterministic id derived from the idempotency key: a retried request maps to the same order. */
  orderId?: string;
  scenario?: Scenario;
  reservationTtlSeconds?: number;
}

export interface PlaceOrderResult {
  order: OrderDoc;
  replayed: boolean;
}

export async function loadSnapshot(skus: string[], now: Date): Promise<StoreSnapshot[]> {
  const db = getDb();
  const [stores, stock] = await Promise.all([
    col.stores(db).find({}).toArray(),
    col.stock(db).find({ sku: { $in: skus } }, { projection: { storeId: 1, sku: 1, available: 1 } }).toArray(),
  ]);
  const byStore = new Map<string, Record<string, number>>();
  for (const s of stock) {
    const m = byStore.get(s.storeId) ?? {};
    m[s.sku] = s.available;
    byStore.set(s.storeId, m);
  }
  return stores.map((s) => ({
    id: s._id,
    name: s.name,
    location: s.location,
    zone: s.zone,
    open: s.status === "open" && isOpen(s.hours, now),
    activeOrders: s.activeOrders,
    maxConcurrentOrders: s.maxConcurrentOrders,
    pickCapacityPerHour: s.pickCapacityPerHour,
    basePrepMinutes: s.basePrepMinutes,
    stock: byStore.get(s._id) ?? {},
  }));
}

const valueOf = (lines: OrderLine[]) => Math.round(lines.reduce((s, l) => s + l.qty * (PRICE.get(l.sku) ?? 0), 0) * 100) / 100;

export async function placeOrder(input: PlaceOrderInput, ctx: Ctx = {}): Promise<PlaceOrderResult> {
  const db = getDb();
  const orderId = input.orderId ?? newId("ord");
  if (input.orderId) {
    const existing = await col.orders(db).findOne({ _id: orderId });
    if (existing) return { order: existing, replayed: true };
  }
  const lines = mergeLines(input.lines);
  const unknown = lines.filter((l) => !PRICE.has(l.sku)).map((l) => l.sku);
  if (unknown.length) throw new AppError("VALIDATION_FAILED", `Unknown SKU(s): ${unknown.join(", ")}.`, { unknownSkus: unknown });

  const policy: AllocationPolicy = { allowSplit: input.policy?.allowSplit ?? true, allowPartial: input.policy?.allowPartial ?? false };
  const promiseMinutes = input.promiseMinutes ?? 30;
  const conflicts: string[] = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const now = ctx.now ?? new Date();
    const snapshot = await loadSnapshot(lines.map((l) => l.sku), now);
    const t0 = performance.now();
    const decision = allocate(snapshot, { customer: input.customer, lines, promiseMinutes, policy });
    const computeMs = Math.round((performance.now() - t0) * 1000) / 1000;
    const base = { orderId, input, lines, policy, promiseMinutes, decision, computeMs, attempt, conflicts, now };
    try {
      const order = await withTransaction((session) => writeOrder(session, base, ctx));
      return { order, replayed: false };
    } catch (err) {
      if (isDuplicateKey(err)) {
        const existing = await col.orders(db).findOne({ _id: orderId });
        if (existing) return { order: existing, replayed: true };
      }
      if (err instanceof AppError && (err.code === "INSUFFICIENT_STOCK" || err.code === "STORE_AT_CAPACITY")) {
        conflicts.push(`attempt ${attempt}: ${err.message}`);
        continue;
      }
      throw err;
    }
  }

  // Every attempt lost a race. Record a rejection that explains why.
  const now = ctx.now ?? new Date();
  const snapshot = await loadSnapshot(lines.map((l) => l.sku), now);
  const decision = allocate(snapshot, { customer: input.customer, lines, promiseMinutes, policy });
  const rejected: AllocationDecision = {
    ...decision,
    outcome: "rejected",
    assignments: [],
    unfulfilled: lines,
    etaMinutes: null,
    reason: `Stock or capacity changed concurrently on ${MAX_ATTEMPTS} attempts; the order was not placed to avoid overselling.`,
  };
  try {
    const order = await withTransaction((session) =>
      writeOrder(session, { orderId, input, lines, policy, promiseMinutes, decision: rejected, computeMs: 0, attempt: MAX_ATTEMPTS, conflicts, now }, ctx),
    );
    return { order, replayed: false };
  } catch (err) {
    if (isDuplicateKey(err)) {
      const existing = await col.orders(db).findOne({ _id: orderId });
      if (existing) return { order: existing, replayed: true };
    }
    throw err;
  }
}

interface WriteArgs {
  orderId: string;
  input: PlaceOrderInput;
  lines: OrderLine[];
  policy: AllocationPolicy;
  promiseMinutes: number;
  decision: AllocationDecision;
  computeMs: number;
  attempt: number;
  conflicts: string[];
  now: Date;
}

async function writeOrder(session: ClientSession, a: WriteArgs, ctx: Ctx): Promise<OrderDoc> {
  const db = getDb();
  const { decision, now } = a;
  const events: NewEvent[] = [];
  const accepted = decision.outcome !== "rejected";
  const assignedLines = decision.assignments.flatMap((x) => x.lines);
  const slowestPrep = Math.max(
    0,
    ...decision.assignments.map((x) => decision.candidates.find((c) => c.storeId === x.storeId)?.prepMinutes ?? 0),
  );
  const order: OrderDoc = {
    _id: a.orderId,
    status: accepted ? "allocated" : "rejected",
    source: a.input.source ?? "api",
    customer: a.input.customer,
    lines: a.lines,
    promiseMinutes: a.promiseMinutes,
    policy: a.policy,
    decision,
    assignments: decision.assignments,
    reservationIds: decision.assignments.map((_, i) => `${a.orderId}_r${i + 1}`),
    attempts: a.attempt,
    conflicts: [...a.conflicts],
    computeMs: a.computeMs,
    scenario: a.input.scenario ?? "normal",
    valueAed: valueOf(assignedLines),
    createdAt: now,
    updatedAt: now,
    ...(accepted
      ? {
          pickDueAt: new Date(now.getTime() + slowestPrep * 60_000),
          etaAt: new Date(now.getTime() + (decision.etaMinutes ?? 0) * 60_000),
        }
      : { closedAt: now }),
  };
  // Insert first: a duplicate id (idempotent retry that raced) aborts before any stock moves.
  await col.orders(db).insertOne(order, { session });

  if (accepted) {
    const ttl = Math.min(a.input.reservationTtlSeconds ?? config.reservations.defaultTtlSeconds, config.reservations.maxTtlSeconds);
    for (const [i, asg] of decision.assignments.entries()) {
      const store = await col.stores(db).findOneAndUpdate(
        { _id: asg.storeId, status: "open", $expr: { $lt: ["$activeOrders", "$maxConcurrentOrders"] } },
        { $inc: { activeOrders: 1, version: 1 }, $set: { updatedAt: now } },
        { session },
      );
      if (!store) throw new AppError("STORE_AT_CAPACITY", `${asg.storeId} reached its open-order limit.`);
      const reservation: ReservationDoc = {
        _id: order.reservationIds[i],
        storeId: asg.storeId,
        orderId: order._id,
        lines: asg.lines,
        status: "active",
        expiresAt: new Date(now.getTime() + ttl * 1000),
        createdAt: now,
        updatedAt: now,
      };
      await col.reservations(db).insertOne(reservation, { session });
      await reserveLines(session, asg.storeId, asg.lines, { orderId: order._id, reservationId: reservation._id }, ctx, events);
      events.push({ type: "stock.reserved", aggregate: { type: "reservation", id: reservation._id }, payload: { storeId: asg.storeId, orderId: order._id, lines: asg.lines } });
    }
  }

  events.unshift({
    type: accepted ? "order.placed" : "order.rejected",
    aggregate: { type: "order", id: order._id },
    payload: {
      outcome: decision.outcome,
      reason: decision.reason,
      storeIds: decision.assignments.map((x) => x.storeId),
      etaMinutes: decision.etaMinutes,
      units: assignedLines.reduce((s, l) => s + l.qty, 0),
      valueAed: order.valueAed,
      attempts: a.attempt,
      source: order.source,
    },
  });
  await publish(session, events, ctx);
  return order;
}

async function transition(
  orderId: string,
  from: OrderDoc["status"],
  ctx: Ctx,
  body: (session: ClientSession, order: OrderDoc, events: NewEvent[]) => Promise<Partial<OrderDoc>>,
): Promise<OrderDoc> {
  const db = getDb();
  return withTransaction(async (session) => {
    const order = await col.orders(db).findOne({ _id: orderId }, { session });
    if (!order) throw notFound(`Order ${orderId}`);
    if (order.status !== from) throw new AppError("CONFLICT", `Order ${orderId} is ${order.status}; expected ${from}.`);
    const events: NewEvent[] = [];
    const changes = await body(session, order, events);
    const now = ctx.now ?? new Date();
    const updated = await col.orders(db).findOneAndUpdate(
      { _id: orderId, status: from },
      { $set: { ...changes, updatedAt: now } },
      { session, returnDocument: "after" },
    );
    if (!updated) throw new AppError("CONFLICT", `Order ${orderId} changed concurrently.`);
    await publish(session, events, ctx);
    return updated;
  });
}

async function freeCapacity(session: ClientSession, order: OrderDoc, now: Date) {
  for (const asg of order.assignments) {
    await col.stores(getDb()).updateOne(
      { _id: asg.storeId, activeOrders: { $gte: 1 } },
      { $inc: { activeOrders: -1, version: 1 }, $set: { updatedAt: now } },
      { session },
    );
  }
}

/** The picker has scanned every item: reserved stock leaves the shelf and the store queue shrinks. */
export function pickOrder(orderId: string, ctx: Ctx = {}): Promise<OrderDoc> {
  return transition(orderId, "allocated", ctx, async (session, order, events) => {
    const now = ctx.now ?? new Date();
    for (const id of order.reservationIds) await commitReservationInTxn(session, id, ctx, events);
    await freeCapacity(session, order, now);
    events.push({ type: "order.picked", aggregate: { type: "order", id: order._id }, payload: { storeIds: order.assignments.map((a) => a.storeId) } });
    return { status: "picked", pickedAt: ctx.asOf ?? now };
  });
}

export function deliverOrder(orderId: string, ctx: Ctx = {}): Promise<OrderDoc> {
  return transition(orderId, "picked", ctx, async (_session, order, events) => {
    const now = ctx.asOf ?? ctx.now ?? new Date();
    const onTime = order.etaAt ? now.getTime() <= order.createdAt.getTime() + order.promiseMinutes * 60_000 : null;
    events.push({ type: "order.delivered", aggregate: { type: "order", id: order._id }, payload: { onTime } });
    return { status: "delivered", deliveredAt: now, closedAt: now };
  });
}

export function cancelOrder(orderId: string, ctx: Ctx = {}): Promise<OrderDoc> {
  return transition(orderId, "allocated", ctx, async (session, order, events) => {
    const now = ctx.now ?? new Date();
    for (const id of order.reservationIds) await releaseReservationInTxn(session, id, "cancelled", ctx, events);
    await freeCapacity(session, order, now);
    events.push({ type: "order.cancelled", aggregate: { type: "order", id: order._id }, payload: { storeIds: order.assignments.map((a) => a.storeId) } });
    return { status: "cancelled", closedAt: now };
  });
}

/**
 * Release reservations whose time-to-live has passed. Orders whose reservation expired are
 * moved to `expired` and every reservation of that order is released together.
 * A MongoDB TTL index is not enough here: it would delete the reservation without giving
 * the units back, so expiry is an explicit, transactional sweep.
 */
export async function sweepExpiredReservations(ctx: Ctx = {}, limit = 50): Promise<{ reservations: number; orders: number }> {
  const db = getDb();
  const now = ctx.now ?? new Date();
  const due = await col.reservations(db).find({ status: "active", expiresAt: { $lte: now } }).sort({ expiresAt: 1 }).limit(limit).toArray();
  const result = { reservations: 0, orders: 0 };
  const seenOrders = new Set<string>();
  for (const r of due) {
    try {
      if (r.orderId) {
        if (seenOrders.has(r.orderId)) continue;
        seenOrders.add(r.orderId);
        await transition(r.orderId, "allocated", { ...ctx, now }, async (session, order, events) => {
          for (const id of order.reservationIds) {
            const res = await col.reservations(db).findOne({ _id: id }, { session });
            if (res?.status === "active") {
              await releaseReservationInTxn(session, id, res.expiresAt <= now ? "expired" : "cancelled", { ...ctx, now }, events);
              result.reservations++;
            }
          }
          await freeCapacity(session, order, now);
          events.push({ type: "order.expired", aggregate: { type: "order", id: order._id }, payload: { reason: "reservation time-to-live passed before the order was picked" } });
          return { status: "expired", closedAt: now };
        });
        result.orders++;
      } else {
        await withTransaction(async (session) => {
          const events: NewEvent[] = [];
          await releaseReservationInTxn(session, r._id, "expired", { ...ctx, now }, events);
          await publish(session, events, ctx);
        });
        result.reservations++;
      }
    } catch (err) {
      // Someone else committed, released or expired it first: nothing to do.
      if (err instanceof AppError && (err.code === "RESERVATION_NOT_ACTIVE" || err.code === "CONFLICT")) continue;
      throw err;
    }
  }
  return result;
}

export async function getOrder(id: string): Promise<OrderDoc> {
  const o = await col.orders(getDb()).findOne({ _id: id });
  if (!o) throw notFound(`Order ${id}`);
  return o;
}

export async function listOrders(q: { limit?: number; status?: OrderDoc["status"]; storeId?: string; source?: OrderDoc["source"] }): Promise<OrderDoc[]> {
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.storeId) filter["assignments.storeId"] = q.storeId;
  if (q.source) filter.source = q.source;
  return col.orders(getDb()).find(filter).sort({ createdAt: -1 }).limit(Math.min(q.limit ?? 50, 200)).toArray();
}
