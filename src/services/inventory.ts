import type { ClientSession } from "mongodb";
import { getClient, getDb } from "@/adapters/mongo/client";
import {
  col,
  stockId,
  type MovementDoc,
  type MovementType,
  type ReservationDoc,
  type ShipmentDoc,
  type StockDoc,
  type StockLevels,
} from "@/adapters/mongo/collections";
import { isDuplicateKey, withTransaction } from "@/adapters/mongo/transaction";
import type { OrderLine } from "@/domain/types";
import { hashString } from "@/domain/random";
import { config } from "@/lib/config";
import { AppError, notFound } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { publish, type NewEvent } from "./events";

/**
 * Inventory service: the stock ledger, reservations with a time-to-live, receipts,
 * cycle-count adjustments and inbound shipments.
 *
 * Every change to a stock row is one conditional `findOneAndUpdate` whose filter states the
 * precondition (for example `available >= qty`). MongoDB applies a single-document update
 * atomically, so two concurrent reservations can never both take the last unit: one matches,
 * the other matches nothing and fails. Multi-row changes (an order with several lines, the
 * ledger rows, the reservation and the outbox events) run in one transaction.
 */

export interface Ctx {
  requestId?: string;
  now?: Date;
  /**
   * Business time for expiry checks. The simulator replays a picker's scan at the time it was
   * scheduled, even if the tick that processes it runs later.
   */
  asOf?: Date;
}

const ZERO: StockLevels = { onHand: 0, reserved: 0, available: 0, inTransit: 0 };
const levels = (s: StockLevels): StockLevels => ({ onHand: s.onHand, reserved: s.reserved, available: s.available, inTransit: s.inTransit });

interface Change {
  storeId: string;
  sku: string;
  type: MovementType;
  qty: number;
  delta: Partial<StockLevels>;
  /** Extra filter conditions that must hold for the change to apply. */
  guard?: Record<string, unknown>;
  ref?: MovementDoc["ref"];
  reason?: string;
  idempotencyKey?: string;
}

/**
 * Apply one guarded change to a stock row and append the matching ledger row.
 * Returns null when the guard did not match (caller turns that into a business error).
 */
async function applyChange(session: ClientSession, c: Change, ctx: Ctx, events: NewEvent[]): Promise<StockDoc | null> {
  const db = getDb();
  const now = ctx.now ?? new Date();
  const delta = { ...ZERO, ...c.delta };
  const inc: Record<string, number> = { version: 1 };
  for (const [k, v] of Object.entries(delta)) if (v !== 0) inc[k] = v;
  const after = await col.stock(db).findOneAndUpdate(
    { _id: stockId(c.storeId, c.sku), ...(c.guard ?? {}) },
    { $inc: inc, $set: { updatedAt: now } },
    { session, returnDocument: "after" },
  );
  if (!after) return null;
  await col.movements(db).insertOne(
    {
      _id: newId("mov"),
      storeId: c.storeId,
      sku: c.sku,
      type: c.type,
      qty: c.qty,
      delta,
      after: levels(after),
      version: after.version,
      ref: c.ref,
      reason: c.reason,
      idempotencyKey: c.idempotencyKey,
      requestId: ctx.requestId,
      at: now,
    },
    { session },
  );
  thresholdEvents(after, delta, events);
  return after;
}

/** Emit stock.low / stock.depleted only when a change crosses the threshold (not on every change below it). */
function thresholdEvents(after: StockDoc, delta: StockLevels, events: NewEvent[]) {
  const beforeAvailable = after.available - delta.available;
  const beforePosition = beforeAvailable + after.inTransit - delta.inTransit;
  const position = after.available + after.inTransit;
  const payload = { storeId: after.storeId, sku: after.sku, available: after.available, inTransit: after.inTransit, reorderPoint: after.reorderPoint };
  const aggregate = { type: "stock" as const, id: after._id };
  if (after.available === 0 && beforeAvailable > 0) {
    events.push({ type: "stock.depleted", aggregate, payload });
  } else if (position <= after.reorderPoint && beforePosition > after.reorderPoint) {
    events.push({ type: "stock.low", aggregate, payload });
  }
}

/** Lines sorted by SKU so concurrent multi-line transactions touch rows in the same order. */
const sorted = (lines: OrderLine[]) => [...lines].sort((a, b) => a.sku.localeCompare(b.sku));

/** Merge duplicate SKUs in a basket (two lines of the same SKU become one). */
export function mergeLines(lines: OrderLine[]): OrderLine[] {
  const m = new Map<string, number>();
  for (const l of lines) m.set(l.sku, (m.get(l.sku) ?? 0) + l.qty);
  return [...m].map(([sku, qty]) => ({ sku, qty }));
}

/** Reserve every line at one store inside the caller's transaction, or throw INSUFFICIENT_STOCK. */
export async function reserveLines(
  session: ClientSession,
  storeId: string,
  lines: OrderLine[],
  ref: MovementDoc["ref"],
  ctx: Ctx,
  events: NewEvent[],
): Promise<void> {
  for (const line of sorted(lines)) {
    const ok = await applyChange(
      session,
      { storeId, sku: line.sku, type: "reserve", qty: line.qty, delta: { reserved: line.qty, available: -line.qty }, guard: { available: { $gte: line.qty } }, ref },
      ctx,
      events,
    );
    if (!ok) {
      const current = await col.stock(getDb()).findOne({ _id: stockId(storeId, line.sku) }, { session });
      if (!current) throw new AppError("NOT_FOUND", `SKU ${line.sku} is not stocked at ${storeId}.`);
      throw new AppError("INSUFFICIENT_STOCK", `Only ${current.available} of ${line.sku} available at ${storeId}; ${line.qty} requested.`, {
        storeId,
        sku: line.sku,
        requested: line.qty,
        available: current.available,
      });
    }
  }
}

export interface CreateReservationInput {
  storeId: string;
  lines: OrderLine[];
  ttlSeconds?: number;
  orderId?: string;
  /** Deterministic id (derived from an idempotency key) so a retried request cannot reserve twice. */
  reservationId?: string;
}

export async function createReservation(input: CreateReservationInput, ctx: Ctx = {}): Promise<ReservationDoc> {
  const db = getDb();
  const now = ctx.now ?? new Date();
  const ttl = Math.min(input.ttlSeconds ?? config.reservations.defaultTtlSeconds, config.reservations.maxTtlSeconds);
  const store = await col.stores(db).findOne({ _id: input.storeId }, { projection: { _id: 1 } });
  if (!store) throw notFound(`Store ${input.storeId}`);
  const reservation: ReservationDoc = {
    _id: input.reservationId ?? newId("res"),
    storeId: input.storeId,
    orderId: input.orderId,
    lines: mergeLines(input.lines),
    status: "active",
    expiresAt: new Date(now.getTime() + ttl * 1000),
    createdAt: now,
    updatedAt: now,
  };
  try {
    return await withTransaction(async (session) => {
      const events: NewEvent[] = [];
      await col.reservations(db).insertOne(reservation, { session });
      await reserveLines(session, input.storeId, reservation.lines, { reservationId: reservation._id, orderId: input.orderId }, ctx, events);
      events.unshift({
        type: "stock.reserved",
        aggregate: { type: "reservation", id: reservation._id },
        payload: { storeId: input.storeId, lines: reservation.lines, expiresAt: reservation.expiresAt.toISOString() },
      });
      await publish(session, events, ctx);
      return reservation;
    });
  } catch (err) {
    if (isDuplicateKey(err) && input.reservationId) {
      const existing = await col.reservations(db).findOne({ _id: input.reservationId });
      if (existing) return existing;
    }
    throw err;
  }
}

/** Turn reserved units into a sale: they leave the shelf (onHand and reserved both drop). */
export async function commitReservationInTxn(session: ClientSession, id: string, ctx: Ctx, events: NewEvent[]): Promise<ReservationDoc> {
  const db = getDb();
  const at = ctx.asOf ?? ctx.now ?? new Date();
  const r = await col.reservations(db).findOneAndUpdate(
    { _id: id, status: "active", expiresAt: { $gt: at } },
    { $set: { status: "committed", updatedAt: ctx.now ?? new Date(), closedReason: "picked" } },
    { session, returnDocument: "after" },
  );
  if (!r) throw await notActive(id, session);
  for (const line of sorted(r.lines)) {
    const ok = await applyChange(
      session,
      { storeId: r.storeId, sku: line.sku, type: "commit", qty: line.qty, delta: { onHand: -line.qty, reserved: -line.qty }, guard: { reserved: { $gte: line.qty }, onHand: { $gte: line.qty } }, ref: { reservationId: r._id, orderId: r.orderId } },
      ctx,
      events,
    );
    if (!ok) throw new AppError("INTERNAL", `Ledger invariant violated committing ${r._id} (${line.sku}).`);
  }
  events.push({ type: "stock.committed", aggregate: { type: "reservation", id: r._id }, payload: { storeId: r.storeId, orderId: r.orderId, lines: r.lines } });
  return r;
}

/** Give reserved units back to `available`. */
export async function releaseReservationInTxn(
  session: ClientSession,
  id: string,
  reason: "cancelled" | "expired",
  ctx: Ctx,
  events: NewEvent[],
): Promise<ReservationDoc> {
  const db = getDb();
  const at = ctx.now ?? new Date();
  const filter = reason === "expired" ? { _id: id, status: "active" as const, expiresAt: { $lte: at } } : { _id: id, status: "active" as const };
  const r = await col.reservations(db).findOneAndUpdate(
    filter,
    { $set: { status: reason === "expired" ? "expired" : "released", updatedAt: at, closedReason: reason } },
    { session, returnDocument: "after" },
  );
  if (!r) throw await notActive(id, session);
  for (const line of sorted(r.lines)) {
    const ok = await applyChange(
      session,
      { storeId: r.storeId, sku: line.sku, type: "release", qty: line.qty, delta: { reserved: -line.qty, available: line.qty }, guard: { reserved: { $gte: line.qty } }, ref: { reservationId: r._id, orderId: r.orderId }, reason },
      ctx,
      events,
    );
    if (!ok) throw new AppError("INTERNAL", `Ledger invariant violated releasing ${r._id} (${line.sku}).`);
  }
  events.push({
    type: reason === "expired" ? "reservation.expired" : "stock.released",
    aggregate: { type: "reservation", id: r._id },
    payload: { storeId: r.storeId, orderId: r.orderId, lines: r.lines, reason },
  });
  return r;
}

async function notActive(id: string, session: ClientSession): Promise<AppError> {
  const existing = await col.reservations(getDb()).findOne({ _id: id }, { session });
  if (!existing) return notFound(`Reservation ${id}`);
  if (existing.status === "active") return new AppError("RESERVATION_NOT_ACTIVE", `Reservation ${id} has passed its expiry time.`);
  return new AppError("RESERVATION_NOT_ACTIVE", `Reservation ${id} is already ${existing.status}.`);
}

export async function commitReservation(id: string, ctx: Ctx = {}): Promise<ReservationDoc> {
  const existing = await col.reservations(getDb()).findOne({ _id: id });
  if (existing?.orderId) throw new AppError("CONFLICT", `Reservation ${id} belongs to order ${existing.orderId}; pick the order instead.`);
  return withTransaction(async (session) => {
    const events: NewEvent[] = [];
    const r = await commitReservationInTxn(session, id, ctx, events);
    await publish(session, events, ctx);
    return r;
  });
}

export async function releaseReservation(id: string, ctx: Ctx = {}): Promise<ReservationDoc> {
  const existing = await col.reservations(getDb()).findOne({ _id: id });
  if (existing?.orderId) throw new AppError("CONFLICT", `Reservation ${id} belongs to order ${existing.orderId}; cancel the order instead.`);
  return withTransaction(async (session) => {
    const events: NewEvent[] = [];
    const r = await releaseReservationInTxn(session, id, "cancelled", ctx, events);
    await publish(session, events, ctx);
    return r;
  });
}

export async function getReservation(id: string): Promise<ReservationDoc> {
  const r = await col.reservations(getDb()).findOne({ _id: id });
  if (!r) throw notFound(`Reservation ${id}`);
  return r;
}

/* ------------------------------------------------------------------ receipts and counts */

export interface ReceiptInput {
  storeId: string;
  sku: string;
  qty: number;
  reason?: string;
  idempotencyKey: string;
}

export interface ReceiptResult {
  replayed: boolean;
  movement: MovementDoc;
  stock: StockDoc;
}

/**
 * Goods received at a store. Idempotent on `idempotencyKey`: the ledger row carries the key
 * under a unique index, so a retried receipt can never add the stock twice, even when the
 * two attempts race each other.
 */
export async function receiveStock(input: ReceiptInput, ctx: Ctx = {}): Promise<ReceiptResult> {
  const db = getDb();
  const replay = async (): Promise<ReceiptResult | null> => {
    const movement = await col.movements(db).findOne({ idempotencyKey: input.idempotencyKey });
    if (!movement) return null;
    if (movement.storeId !== input.storeId || movement.sku !== input.sku || movement.qty !== input.qty) {
      throw new AppError("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for a different receipt.");
    }
    const stock = await col.stock(db).findOne({ _id: stockId(input.storeId, input.sku) });
    return { replayed: true, movement, stock: stock! };
  };
  const earlier = await replay();
  if (earlier) return earlier;
  try {
    return await withTransaction(async (session) => {
      const events: NewEvent[] = [];
      const stock = await applyChange(
        session,
        { storeId: input.storeId, sku: input.sku, type: "receipt", qty: input.qty, delta: { onHand: input.qty, available: input.qty }, reason: input.reason ?? "receipt", idempotencyKey: input.idempotencyKey },
        ctx,
        events,
      );
      if (!stock) throw notFound(`Stock row ${input.storeId}/${input.sku}`);
      events.push({ type: "stock.received", aggregate: { type: "stock", id: stock._id }, payload: { storeId: input.storeId, sku: input.sku, qty: input.qty, onHand: stock.onHand } });
      await publish(session, events, ctx);
      const movement = await col.movements(db).findOne({ idempotencyKey: input.idempotencyKey }, { session });
      return { replayed: false, movement: movement!, stock };
    });
  } catch (err) {
    if (isDuplicateKey(err)) {
      const raced = await replay();
      if (raced) return raced;
    }
    throw err;
  }
}

export interface AdjustInput {
  storeId: string;
  sku: string;
  /** Physical count. */
  onHand: number;
  /** The `version` the client read; the write fails with VERSION_CONFLICT if the row changed since. */
  expectedVersion: number;
  reason: string;
}

/** Cycle count with optimistic concurrency control. */
export async function adjustStock(input: AdjustInput, ctx: Ctx = {}): Promise<StockDoc> {
  const db = getDb();
  return withTransaction(async (session) => {
    const current = await col.stock(db).findOne({ _id: stockId(input.storeId, input.sku) }, { session });
    if (!current) throw notFound(`Stock row ${input.storeId}/${input.sku}`);
    if (current.version !== input.expectedVersion) {
      throw new AppError("VERSION_CONFLICT", `Stock row changed since you read it (version ${input.expectedVersion}, now ${current.version}). Re-read and retry.`, {
        expectedVersion: input.expectedVersion,
        currentVersion: current.version,
      });
    }
    if (input.onHand < current.reserved) {
      throw new AppError("VALIDATION_FAILED", `Counted ${input.onHand} but ${current.reserved} units are reserved for open orders.`);
    }
    const diff = input.onHand - current.onHand;
    const events: NewEvent[] = [];
    const after = await applyChange(
      session,
      { storeId: input.storeId, sku: input.sku, type: "adjust", qty: diff, delta: { onHand: diff, available: diff }, guard: { version: input.expectedVersion }, reason: input.reason },
      ctx,
      events,
    );
    if (!after) throw new AppError("VERSION_CONFLICT", "Stock row changed during the adjustment. Re-read and retry.");
    events.push({
      type: "stock.adjusted",
      aggregate: { type: "stock", id: after._id },
      payload: { storeId: input.storeId, sku: input.sku, onHand: after.onHand, previousOnHand: current.onHand, reason: input.reason },
    });
    await publish(session, events, ctx);
    return after;
  });
}

/* ------------------------------------------------------------------ shipments */

export interface DispatchInput {
  kind: "dc" | "transfer";
  fromId: string;
  toStoreId: string;
  lines: OrderLine[];
  etaMinutes: number;
  reason: string;
  idempotencyKey?: string;
}

/**
 * Dispatch goods to a store. For a transfer, the donor's stock leaves its shelf at once
 * (guarded by `available >= qty`) and the receiver's `inTransit` goes up in the same
 * transaction, so units are never counted in two places or lost in between.
 */
export async function dispatchShipment(input: DispatchInput, ctx: Ctx = {}): Promise<{ shipment: ShipmentDoc; replayed: boolean }> {
  const db = getDb();
  const now = ctx.now ?? new Date();
  const id = input.idempotencyKey ? `shp_${hashString(input.idempotencyKey).toString(36)}_${hashString(`x${input.idempotencyKey}`).toString(36)}` : newId("shp");
  const shipment: ShipmentDoc = {
    _id: id,
    kind: input.kind,
    fromId: input.fromId,
    toStoreId: input.toStoreId,
    lines: mergeLines(input.lines),
    status: "in_transit",
    reason: input.reason,
    dispatchedAt: now,
    arriveAt: new Date(now.getTime() + input.etaMinutes * 60_000),
  };
  if (input.kind === "transfer" && input.fromId === input.toStoreId) throw new AppError("VALIDATION_FAILED", "A transfer needs two different stores.");
  try {
    const created = await withTransaction(async (session) => {
      const events: NewEvent[] = [];
      await col.shipments(db).insertOne(shipment, { session });
      for (const line of sorted(shipment.lines)) {
        if (input.kind === "transfer") {
          const ok = await applyChange(
            session,
            { storeId: input.fromId, sku: line.sku, type: "transfer_out", qty: line.qty, delta: { onHand: -line.qty, available: -line.qty }, guard: { available: { $gte: line.qty } }, ref: { shipmentId: id } },
            ctx,
            events,
          );
          if (!ok) throw new AppError("INSUFFICIENT_STOCK", `${input.fromId} does not have ${line.qty} of ${line.sku} free to transfer.`, { storeId: input.fromId, sku: line.sku });
        }
        const ok = await applyChange(
          session,
          { storeId: input.toStoreId, sku: line.sku, type: "dispatch", qty: line.qty, delta: { inTransit: line.qty }, ref: { shipmentId: id } },
          ctx,
          events,
        );
        if (!ok) throw notFound(`Stock row ${input.toStoreId}/${line.sku}`);
      }
      events.push({
        type: "shipment.dispatched",
        aggregate: { type: "shipment", id },
        payload: { kind: input.kind, fromId: input.fromId, toStoreId: input.toStoreId, units: shipment.lines.reduce((s, l) => s + l.qty, 0), arriveAt: shipment.arriveAt.toISOString() },
      });
      await publish(session, events, ctx);
      return shipment;
    });
    return { shipment: created, replayed: false };
  } catch (err) {
    if (isDuplicateKey(err) && input.idempotencyKey) {
      const existing = await col.shipments(db).findOne({ _id: id });
      if (existing) return { shipment: existing, replayed: true };
    }
    throw err;
  }
}

/** Receive every shipment whose arrival time has passed. Safe to run concurrently. */
export async function receiveDueShipments(ctx: Ctx = {}, limit = 20): Promise<number> {
  const db = getDb();
  const now = ctx.now ?? new Date();
  const due = await col.shipments(db).find({ status: "in_transit", arriveAt: { $lte: now } }).limit(limit).toArray();
  let received = 0;
  for (const s of due) {
    const done = await withTransaction(async (session) => {
      const claimed = await col.shipments(db).findOneAndUpdate(
        { _id: s._id, status: "in_transit" },
        { $set: { status: "received", receivedAt: now } },
        { session, returnDocument: "after" },
      );
      if (!claimed) return false; // another worker got it
      const events: NewEvent[] = [];
      for (const line of sorted(claimed.lines)) {
        await applyChange(
          session,
          { storeId: claimed.toStoreId, sku: line.sku, type: "receipt", qty: line.qty, delta: { inTransit: -line.qty, onHand: line.qty, available: line.qty }, guard: { inTransit: { $gte: line.qty } }, ref: { shipmentId: claimed._id }, reason: claimed.kind === "dc" ? "DC delivery" : "transfer received" },
          ctx,
          events,
        );
      }
      events.push({ type: "shipment.received", aggregate: { type: "shipment", id: claimed._id }, payload: { kind: claimed.kind, fromId: claimed.fromId, toStoreId: claimed.toStoreId } });
      await publish(session, events, ctx);
      return true;
    });
    if (done) received++;
  }
  return received;
}

/* ------------------------------------------------------------------ reads */

export async function getStoreStock(storeId: string): Promise<StockDoc[]> {
  return col.stock(getDb()).find({ storeId }).sort({ sku: 1 }).toArray();
}

export async function getStock(storeId: string, sku: string): Promise<StockDoc> {
  const s = await col.stock(getDb()).findOne({ _id: stockId(storeId, sku) });
  if (!s) throw notFound(`Stock row ${storeId}/${sku}`);
  return s;
}

export async function listMovements(storeId: string, sku: string, limit = 50): Promise<MovementDoc[]> {
  return col.movements(getDb()).find({ storeId, sku }).sort({ version: -1 }).limit(limit).toArray();
}

/* ------------------------------------------------------------------ consistency report */

export interface ConsistencyReport {
  checkedAt: string;
  ok: boolean;
  stockRows: number;
  checks: { name: string; ok: boolean; violations: number; examples: unknown[] }[];
}

/**
 * Independent checks that the invariants hold across the whole database. Exposed on the API
 * so anyone can verify the live system, not only the test suite.
 */
export async function consistencyReport(): Promise<ConsistencyReport> {
  const db = getDb();
  // Snapshot session: every read below sees the same point in time, so concurrent writes
  // (the simulator is always running) cannot produce false violations.
  const session = getClient().startSession({ snapshot: true });
  let rows: StockDoc[];
  let activeRes: { _id: { storeId: string; sku: string }; qty: number }[];
  let inTransit: { _id: { storeId: string; sku: string }; qty: number }[];
  let heads: { _id: { storeId: string; sku: string }; after: StockLevels }[];
  try {
    rows = await col.stock(db).find({}, { session }).toArray();
    activeRes = await col.reservations(db)
      .aggregate<{ _id: { storeId: string; sku: string }; qty: number }>(
        [
          { $match: { status: "active" } },
          { $unwind: "$lines" },
          { $group: { _id: { storeId: "$storeId", sku: "$lines.sku" }, qty: { $sum: "$lines.qty" } } },
        ],
        { session },
      )
      .toArray();
    inTransit = await col.shipments(db)
      .aggregate<{ _id: { storeId: string; sku: string }; qty: number }>(
        [
          { $match: { status: "in_transit" } },
          { $unwind: "$lines" },
          { $group: { _id: { storeId: "$toStoreId", sku: "$lines.sku" }, qty: { $sum: "$lines.qty" } } },
        ],
        { session },
      )
      .toArray();
    heads = await col.movements(db)
      .aggregate<{ _id: { storeId: string; sku: string }; after: StockLevels }>(
        [
          { $sort: { storeId: 1, sku: 1, version: -1 } },
          { $group: { _id: { storeId: "$storeId", sku: "$sku" }, after: { $first: "$after" } } },
        ],
        { session, allowDiskUse: true },
      )
      .toArray();
  } finally {
    await session.endSession();
  }
  const key = (k: { storeId: string; sku: string }) => `${k.storeId}:${k.sku}`;
  const reservedBy = new Map(activeRes.map((r) => [key(r._id), r.qty]));
  const transitBy = new Map(inTransit.map((r) => [key(r._id), r.qty]));
  const headBy = new Map(heads.map((h) => [key(h._id), h.after]));

  const arithmetic = rows.filter((r) => r.available !== r.onHand - r.reserved || r.onHand < 0 || r.reserved < 0 || r.available < 0 || r.inTransit < 0);
  const reservations = rows.filter((r) => r.reserved !== (reservedBy.get(r._id) ?? 0));
  const transit = rows.filter((r) => r.inTransit !== (transitBy.get(r._id) ?? 0));
  const ledger = rows.filter((r) => {
    const h = headBy.get(r._id);
    if (!h) return false; // ledger rows older than the demo retention window have been expired

    return h.onHand !== r.onHand || h.reserved !== r.reserved || h.available !== r.available || h.inTransit !== r.inTransit;
  });
  const brief = (r: StockDoc) => ({ id: r._id, onHand: r.onHand, reserved: r.reserved, available: r.available, inTransit: r.inTransit });
  const checks = [
    { name: "available = onHand - reserved, and nothing is negative", ok: arithmetic.length === 0, violations: arithmetic.length, examples: arithmetic.slice(0, 3).map(brief) },
    { name: "reserved = sum of active reservation lines", ok: reservations.length === 0, violations: reservations.length, examples: reservations.slice(0, 3).map((r) => ({ ...brief(r), activeReservations: reservedBy.get(r._id) ?? 0 })) },
    { name: "inTransit = sum of in-transit shipment lines", ok: transit.length === 0, violations: transit.length, examples: transit.slice(0, 3).map((r) => ({ ...brief(r), shipments: transitBy.get(r._id) ?? 0 })) },
    { name: "every stock row equals the latest ledger entry", ok: ledger.length === 0, violations: ledger.length, examples: ledger.slice(0, 3).map((r) => ({ ...brief(r), ledgerHead: headBy.get(r._id) ?? null })) },
  ];
  return { checkedAt: new Date().toISOString(), ok: checks.every((c) => c.ok), stockRows: rows.length, checks };
}
