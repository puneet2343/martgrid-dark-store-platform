import { getDb } from "@/adapters/mongo/client";
import { col, type SimStateDoc } from "@/adapters/mongo/collections";
import { hourlyShare, scenarioVolumeFactor, skuScenarioFactor } from "@/domain/demand";
import { destination, haversineKm } from "@/domain/geo";
import { DISTRIBUTION_CENTRES, SKUS, STORES } from "@/domain/network-data";
import { poisson, weightedPick } from "@/domain/random";
import { gstHour } from "@/domain/time";
import type { LatLng, OrderLine, Scenario } from "@/domain/types";
import { config } from "@/lib/config";
import { logger } from "@/lib/logger";
import { dispatchShipment, receiveDueShipments } from "./inventory";
import { deliverOrder, pickOrder, placeOrder, sweepExpiredReservations } from "./orders";
import { dispatchDue } from "./outbox";
import { planReplenishment, policiesKey, syncPolicies } from "./planning";

/**
 * SIMULATED order stream that keeps the demo alive. A "tick" runs at most once every
 * `minTickIntervalMs` across all instances (claimed with an atomic conditional update), and
 * is triggered by open console tabs and by a daily Vercel cron. Each tick:
 *   1. picks and delivers simulator orders that are due (in event time),
 *   2. receives shipments that have arrived and expires stale reservations,
 *   3. places new orders (Poisson arrivals shaped by the hourly demand curve),
 *   4. every few minutes dispatches DC replenishment for the most urgent stores,
 *   5. drains part of the outbox.
 * Nothing here is real demand. Rates are chosen to stay inside free-tier database limits.
 */

export const BASE_ORDERS_PER_MIN = 5;
export const MIN_ORDERS_PER_MIN = 2.5;
/** DC lead times are compressed in the live demo (1 h of lead time -> 2 min) so restocks are visible. */
export const SIM_MINUTES_PER_LEAD_HOUR = 2;
const REPLENISH_EVERY_MS = 3 * 60_000;

export function ordersPerMinute(now: Date, scenario: Scenario): number {
  return Math.max(MIN_ORDERS_PER_MIN, BASE_ORDERS_PER_MIN * hourlyShare(gstHour(now), scenario) * 24 * scenarioVolumeFactor(scenario));
}

const zoneRadiusKm = new Map(STORES.map((s) => [s.id, Math.min(...s.zone.map((p) => haversineKm(p, s.location)))]));

export function sampleCustomer(rand: () => number): LatLng {
  const store = weightedPick(STORES, (s) => s.demandWeight, rand);
  if (rand() < 0.04) {
    // A small share of customers outside every zone, so the "no coverage" path is exercised.
    return destination(store.location, 9 + rand() * 6, rand() * 360);
  }
  const r = (zoneRadiusKm.get(store.id) ?? 3) * 0.95 * Math.sqrt(rand());
  return destination(store.location, r, rand() * 360);
}

export function sampleBasket(scenario: Scenario, rand: () => number): OrderLine[] {
  const size = weightedPick([1, 2, 3, 4, 5, 6], (n) => [18, 24, 22, 16, 12, 8][n - 1], rand);
  const lines = new Map<string, number>();
  for (let i = 0; i < size; i++) {
    const sku = weightedPick(SKUS, (s) => s.baseDailyUnits * skuScenarioFactor(s, scenario), rand);
    const qty = rand() < 0.75 ? 1 : rand() < 0.7 ? 2 : 3;
    lines.set(sku.sku, (lines.get(sku.sku) ?? 0) + qty);
  }
  return [...lines].map(([sku, qty]) => ({ sku, qty }));
}

export interface TickResult {
  ran: boolean;
  reason?: string;
  nextTickInMs?: number;
  scenario?: Scenario;
  placed?: number;
  outcomes?: Record<string, number>;
  picked?: number;
  delivered?: number;
  shipmentsReceived?: number;
  shipmentsDispatched?: number;
  expired?: { reservations: number; orders: number };
  outbox?: Awaited<ReturnType<typeof dispatchDue>>;
  durationMs?: number;
}

export async function getSimState(): Promise<SimStateDoc | null> {
  return col.sim(getDb()).findOne({ _id: "sim" });
}

export async function tick(opts: { trigger: "visit" | "cron" | "manual"; now?: Date; rand?: () => number; force?: boolean }): Promise<TickResult> {
  const db = getDb();
  const started = Date.now();
  const now = opts.now ?? new Date();
  const rand = opts.rand ?? Math.random;
  const minGap = config.simulator.minTickIntervalMs;

  // Claim the tick: only one instance wins per interval, however many tabs are open.
  const prev = await col.sim(db).findOneAndUpdate(
    opts.force ? { _id: "sim" } : { _id: "sim", lastTickAt: { $lte: new Date(now.getTime() - minGap) } },
    { $set: { lastTickAt: now }, $inc: { ticks: 1 } },
    { returnDocument: "before" },
  );
  if (!prev) {
    const s = await getSimState();
    return { ran: false, reason: "throttled", nextTickInMs: s ? Math.max(0, s.lastTickAt.getTime() + minGap - now.getTime()) : minGap };
  }
  const scenario = prev.scenario;
  const result: TickResult = { ran: true, scenario, placed: 0, outcomes: {}, picked: 0, delivered: 0, shipmentsDispatched: 0 };

  const key = policiesKey(now, scenario);
  if (prev.policiesKey !== key) {
    await syncPolicies(now, scenario);
    await col.sim(db).updateOne({ _id: "sim" }, { $set: { policiesKey: key } });
  }

  // 1. Progress existing simulator orders in event time.
  const duePicks = await col.orders(db).find({ source: "simulator", status: "allocated", pickDueAt: { $lte: now } }).sort({ pickDueAt: 1 }).limit(40).toArray();
  for (const o of duePicks) {
    try {
      await pickOrder(o._id, { now, asOf: o.pickDueAt, requestId: `sim-tick-${prev.ticks + 1}` });
      result.picked!++;
    } catch (err) {
      logger.warn("sim.pick_failed", { orderId: o._id, error: (err as Error).message });
    }
  }
  const dueDeliveries = await col.orders(db).find({ source: "simulator", status: "picked", etaAt: { $lte: now } }).sort({ etaAt: 1 }).limit(40).toArray();
  for (const o of dueDeliveries) {
    try {
      await deliverOrder(o._id, { now, asOf: o.etaAt });
      result.delivered!++;
    } catch (err) {
      logger.warn("sim.deliver_failed", { orderId: o._id, error: (err as Error).message });
    }
  }

  // 2. Inbound shipments and reservation expiry.
  result.shipmentsReceived = await receiveDueShipments({ now });
  result.expired = await sweepExpiredReservations({ now });

  // 3. New orders. Elapsed time is capped so a long idle gap never produces a burst.
  const elapsedSec = Math.min(30, Math.max(0, (now.getTime() - prev.lastTickAt.getTime()) / 1000));
  const n = Math.min(config.simulator.maxOrdersPerTick, poisson((ordersPerMinute(now, scenario) * elapsedSec) / 60, rand));
  for (let i = 0; i < n; i++) {
    const { order } = await placeOrder(
      {
        customer: sampleCustomer(rand),
        lines: sampleBasket(scenario, rand),
        promiseMinutes: 30,
        policy: { allowSplit: true, allowPartial: rand() < 0.3 },
        source: "simulator",
        scenario,
      },
      { now, requestId: `sim-tick-${prev.ticks + 1}` },
    );
    result.placed!++;
    result.outcomes![order.decision.outcome] = (result.outcomes![order.decision.outcome] ?? 0) + 1;
  }
  if (n > 0) await col.sim(db).updateOne({ _id: "sim" }, { $inc: { ordersGenerated: n } });

  // 4. Replenishment: act on the plan for the most urgent stores, like an ops planner would.
  if (now.getTime() - prev.lastReplenishAt.getTime() >= REPLENISH_EVERY_MS) {
    const claimed = await col.sim(db).updateOne(
      { _id: "sim", lastReplenishAt: prev.lastReplenishAt },
      { $set: { lastReplenishAt: now } },
    );
    if (claimed.modifiedCount === 1) {
      const plan = await planReplenishment(now, scenario);
      const bucket = Math.floor(now.getTime() / REPLENISH_EVERY_MS);
      for (const load of plan.truckLoads.slice(0, 4)) {
        const dc = DISTRIBUTION_CENTRES.find((d) => d.id === load.dcId)!;
        const lines = load.lines.map((l) => ({ sku: l.sku, qty: l.suggestedQty }));
        // Never dispatch more than one truck holds in one simulated run.
        let units = 0;
        const capped = lines.filter((l) => (units += l.qty) <= dc.truckCapacityUnits);
        if (capped.length === 0) continue;
        await dispatchShipment(
          {
            kind: "dc",
            fromId: dc.id,
            toStoreId: load.storeId,
            lines: capped,
            etaMinutes: dc.leadTimeHours * SIM_MINUTES_PER_LEAD_HOUR,
            reason: "simulated planner accepted the replenishment suggestion",
            idempotencyKey: `sim-po|${load.storeId}|${bucket}`,
          },
          { now },
        );
        result.shipmentsDispatched!++;
      }
    }
  }

  // 5. Deliver events.
  result.outbox = await dispatchDue({ limit: 60, budgetMs: 3_000 });
  result.durationMs = Date.now() - started;
  logger.info("sim.tick", { trigger: opts.trigger, ...result });
  return result;
}

export async function setScenario(scenario: Scenario, now = new Date()) {
  const db = getDb();
  await syncPolicies(now, scenario);
  await col.sim(db).updateOne({ _id: "sim" }, { $set: { scenario, policiesKey: policiesKey(now, scenario) } });
  return getSimState();
}

export async function setWebhookFailureRate(rate: number) {
  await col.sim(getDb()).updateOne({ _id: "sim" }, { $set: { webhookFailureRate: rate } });
  return getSimState();
}

export async function currentScenario(): Promise<Scenario> {
  const s = await col.sim(getDb()).findOne({ _id: "sim" }, { projection: { scenario: 1 } });
  return s?.scenario ?? "normal";
}
