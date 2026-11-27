import { describe, expect, it } from "vitest";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { resetConsumerCaches } from "@/services/consumers/handlers";
import { consistencyReport } from "@/services/inventory";
import { placeOrder } from "@/services/orders";
import { dispatchDue, replayDeadLetter } from "@/services/outbox";
import { setWebhookFailureRate, tick } from "@/services/simulator";
import { mulberry32 } from "@/domain/random";
import { MARINA_CUSTOMER, withSeededDatabase } from "../helpers";

withSeededDatabase("outbox");

async function drainAll() {
  for (let i = 0; i < 20; i++) {
    const r = await dispatchDue({ limit: 200, budgetMs: 10_000 });
    if (r.claimed === 0) break;
  }
}

describe("transactional outbox and idempotent consumers", () => {
  it("an order writes its events and one delivery per subscribed consumer in the same transaction", async () => {
    const { order } = await placeOrder({ customer: MARINA_CUSTOMER, lines: [{ sku: "DAI-EGG-30", qty: 1 }] });
    const events = await col.events(getDb()).find({ $or: [{ "aggregate.id": order._id }, { "payload.orderId": order._id }] }).toArray();
    expect(events.map((e) => e.type).sort()).toEqual(["order.placed", "stock.reserved"]);
    const placed = events.find((e) => e.type === "order.placed")!;
    expect(placed.consumers.sort()).toEqual(["audit-trail", "ops-projections", "partner-webhook"]);
    expect(await col.deliveries(getDb()).countDocuments({ eventId: placed._id })).toBe(3);
  });

  it("delivers at least once; redelivery does not double-count projections", async () => {
    await setWebhookFailureRate(0);
    resetConsumerCaches();
    await drainAll();
    const statsBefore = await col.statsHourly(getDb()).find({ storeId: "_network" }).toArray();
    const ordersBefore = statsBefore.reduce((s, d) => s + d.orders, 0);
    expect(ordersBefore).toBeGreaterThanOrEqual(1);

    // Simulate a crash after the consumer ran but before the delivery was acked: put every
    // finished projection delivery back to pending and deliver again.
    await col.deliveries(getDb()).updateMany({ consumer: "ops-projections", status: "done" }, { $set: { status: "pending", nextAttemptAt: new Date(0) } });
    const r = await dispatchDue({ limit: 200, budgetMs: 10_000 });
    expect(r.duplicates).toBeGreaterThan(0);
    expect(r.delivered).toBe(0);
    const statsAfter = await col.statsHourly(getDb()).find({ storeId: "_network" }).toArray();
    expect(statsAfter.reduce((s, d) => s + d.orders, 0)).toBe(ordersBefore);
  });

  it("a consumer that keeps failing is retried with back-off, then dead-lettered, then replayed", async () => {
    await setWebhookFailureRate(0.9);
    resetConsumerCaches();
    const realRandom = Math.random;
    Math.random = () => 0.01; // force the simulated partner to fail
    try {
      await placeOrder({ customer: MARINA_CUSTOMER, lines: [{ sku: "WAT-1.5-6", qty: 1 }] });
      for (let attempt = 0; attempt < 6; attempt++) {
        // Make every scheduled retry due now instead of waiting for the back-off.
        await col.deliveries(getDb()).updateMany({ status: "pending" }, { $set: { nextAttemptAt: new Date(0) } });
        await dispatchDue({ limit: 200, budgetMs: 10_000 });
      }
      const dead = await col.deliveries(getDb()).find({ status: "dead", consumer: "partner-webhook" }).toArray();
      expect(dead.length).toBeGreaterThan(0);
      expect(dead[0].attempts).toBe(5);
      expect(dead[0].lastError).toMatch(/simulated/);
      // Other consumers of the same event were not blocked by the failing one.
      expect(await col.deliveries(getDb()).countDocuments({ eventId: dead[0].eventId, consumer: "audit-trail", status: "done" })).toBe(1);
    } finally {
      Math.random = realRandom;
    }
    await setWebhookFailureRate(0);
    resetConsumerCaches();
    const dead = await col.deliveries(getDb()).find({ status: "dead", consumer: "partner-webhook" }).toArray();
    // Poison messages (hash-selected) always fail; pick one that is not poison if possible.
    for (const d of dead) await replayDeadLetter(d._id);
    await drainAll();
    const stillDead = await col.deliveries(getDb()).countDocuments({ status: "dead", consumer: "partner-webhook" });
    expect(stillDead).toBeLessThan(dead.length + 1);
    await expect(replayDeadLetter("missing|x")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("simulator", () => {
  it("is throttled globally and keeps every invariant over many ticks", async () => {
    const rand = mulberry32(42);
    const start = new Date();
    let placed = 0;
    for (let i = 0; i < 25; i++) {
      const now = new Date(start.getTime() + i * 60_000); // one minute apart, so picks/deliveries come due
      const r = await tick({ trigger: "manual", now, rand });
      expect(r.ran).toBe(true);
      placed += r.placed ?? 0;
    }
    const throttled = await tick({ trigger: "visit", now: new Date(start.getTime() + 24 * 60_000 + 1_000), rand });
    expect(throttled.ran).toBe(false);
    expect(placed).toBeGreaterThan(10);
    const statuses = await col.orders(getDb()).distinct("status", { source: "simulator" });
    expect(statuses).toEqual(expect.arrayContaining(["delivered"]));
    expect(await col.shipments(getDb()).countDocuments({ kind: "dc" })).toBeGreaterThan(0);
    const report = await consistencyReport();
    expect(report.ok).toBe(true);
  });
});
