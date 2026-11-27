import { describe, expect, it } from "vitest";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { AppError } from "@/lib/errors";
import { commitReservation, createReservation, getReservation, getStock, receiveStock } from "@/services/inventory";
import { withIdempotency } from "@/services/idempotency";
import { cancelOrder, deliverOrder, pickOrder, placeOrder, sweepExpiredReservations } from "@/services/orders";
import { LAB_SKU } from "@/services/setup";
import { MARINA_CUSTOMER, key, setLabStock, withSeededDatabase } from "../helpers";

withSeededDatabase("orders");

describe("order lifecycle", () => {
  it("place -> pick -> deliver moves stock and store load correctly", async () => {
    const before = await getStock("DXB-MRN", "DAI-MILK-1L");
    const { order } = await placeOrder({ customer: MARINA_CUSTOMER, lines: [{ sku: "DAI-MILK-1L", qty: 2 }] });
    expect(order.status).toBe("allocated");
    expect(order.decision.outcome).toBe("single");
    expect(order.assignments[0].storeId).toBe("DXB-MRN");
    expect(order.decision.candidates.length).toBe(11); // every store explained
    expect((await col.stores(getDb()).findOne({ _id: "DXB-MRN" }))!.activeOrders).toBe(1);
    expect((await getStock("DXB-MRN", "DAI-MILK-1L")).reserved).toBe(before.reserved + 2);

    await pickOrder(order._id);
    const picked = await getStock("DXB-MRN", "DAI-MILK-1L");
    expect(picked.onHand).toBe(before.onHand - 2);
    expect(picked.reserved).toBe(before.reserved);
    expect((await col.stores(getDb()).findOne({ _id: "DXB-MRN" }))!.activeOrders).toBe(0);
    const delivered = await deliverOrder(order._id);
    expect(delivered.status).toBe("delivered");
    await expect(pickOrder(order._id)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("cancel releases every reservation of a split order", async () => {
    await setLabStock("DXB-MRN", 0);
    await setLabStock("DXB-JVC", 0);
    await setLabStock("DXB-BRS", 3);
    // Customer between Marina and Al Barsha; Marina has milk but no lab item.
    const { order } = await placeOrder({ customer: { lat: 25.095, lng: 55.17 }, lines: [{ sku: "DAI-MILK-1L", qty: 1 }, { sku: LAB_SKU.sku, qty: 2 }], promiseMinutes: 45 });
    expect(["single", "split"]).toContain(order.decision.outcome);
    await cancelOrder(order._id);
    for (const id of order.reservationIds) expect((await getReservation(id)).status).toBe("released");
    expect((await getStock("DXB-BRS", LAB_SKU.sku)).available).toBe(3);
  });

  it("reservations expire after their TTL and give stock back", async () => {
    await setLabStock("DXB-BBY", 4);
    const now = new Date();
    const r = await createReservation({ storeId: "DXB-BBY", lines: [{ sku: LAB_SKU.sku, qty: 4 }], ttlSeconds: 30 }, { now });
    expect((await getStock("DXB-BBY", LAB_SKU.sku)).available).toBe(0);
    const later = new Date(now.getTime() + 31_000);
    await expect(commitReservation(r._id, { now: later })).rejects.toMatchObject({ code: "RESERVATION_NOT_ACTIVE" });
    const swept = await sweepExpiredReservations({ now: later });
    expect(swept.reservations).toBeGreaterThanOrEqual(1);
    expect((await getReservation(r._id)).status).toBe("expired");
    expect((await getStock("DXB-BBY", LAB_SKU.sku)).available).toBe(4);
  });

  it("an order whose reservation expires is marked expired and frees store capacity", async () => {
    const now = new Date();
    const { order } = await placeOrder({ customer: MARINA_CUSTOMER, lines: [{ sku: "BAK-ARABIC-6", qty: 1 }], reservationTtlSeconds: 10 }, { now });
    const load = (await col.stores(getDb()).findOne({ _id: order.assignments[0].storeId }))!.activeOrders;
    await sweepExpiredReservations({ now: new Date(now.getTime() + 11_000) });
    const after = await col.orders(getDb()).findOne({ _id: order._id });
    expect(after?.status).toBe("expired");
    expect((await col.stores(getDb()).findOne({ _id: order.assignments[0].storeId }))!.activeOrders).toBe(load - 1);
  });

  it("rejects an order outside every delivery zone and records why", async () => {
    const { order } = await placeOrder({ customer: { lat: 24.9, lng: 55.6 }, lines: [{ sku: "DAI-MILK-1L", qty: 1 }] });
    expect(order.status).toBe("rejected");
    expect(order.decision.reason).toMatch(/No store delivers/);
    expect(order.reservationIds).toEqual([]);
  });
});

describe("idempotency", () => {
  it("placing an order twice with the same deterministic id returns the first order", async () => {
    const orderId = `ord_${key("idem")}`;
    const a = await placeOrder({ orderId, customer: MARINA_CUSTOMER, lines: [{ sku: "SNK-CHOC-100", qty: 1 }] });
    const b = await placeOrder({ orderId, customer: MARINA_CUSTOMER, lines: [{ sku: "SNK-CHOC-100", qty: 1 }] });
    expect(a.replayed).toBe(false);
    expect(b.replayed).toBe(true);
    expect(b.order._id).toBe(a.order._id);
    expect(await col.orders(getDb()).countDocuments({ _id: orderId })).toBe(1);
    expect(await col.reservations(getDb()).countDocuments({ orderId })).toBe(1);
  });

  it("concurrent duplicates of the same order (same key) create exactly one order", async () => {
    const orderId = `ord_${key("race")}`;
    const results = await Promise.all(Array.from({ length: 8 }, () => placeOrder({ orderId, customer: MARINA_CUSTOMER, lines: [{ sku: "SNK-CHIP-170", qty: 1 }] })));
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await col.reservations(getDb()).countDocuments({ orderId })).toBe(1);
    expect(await col.events(getDb()).countDocuments({ type: "order.placed", "aggregate.id": orderId })).toBe(1);
  });

  it("a receipt retried 10 times concurrently adds stock once", async () => {
    const before = await getStock("AUH-RIM", LAB_SKU.sku);
    const k = key("rcpt");
    const results = await Promise.all(Array.from({ length: 10 }, () => receiveStock({ storeId: "AUH-RIM", sku: LAB_SKU.sku, qty: 7, idempotencyKey: k })));
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect((await getStock("AUH-RIM", LAB_SKU.sku)).onHand).toBe(before.onHand + 7);
    expect(await col.movements(getDb()).countDocuments({ idempotencyKey: k })).toBe(1);
  });

  it("the same receipt key with a different quantity is refused", async () => {
    const k = key("rcpt2");
    await receiveStock({ storeId: "AUH-RIM", sku: LAB_SKU.sku, qty: 1, idempotencyKey: k });
    await expect(receiveStock({ storeId: "AUH-RIM", sku: LAB_SKU.sku, qty: 2, idempotencyKey: k })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("HTTP idempotency records replay the stored response, reject a changed body, and remember business errors", async () => {
    let runs = 0;
    const work = async () => {
      runs++;
      return { status: 201, body: { id: "x1" } };
    };
    const k = key("http");
    const first = await withIdempotency({ principal: "p", scope: "POST /x", key: k, body: { a: 1, b: 2 } }, work);
    const second = await withIdempotency({ principal: "p", scope: "POST /x", key: k, body: { b: 2, a: 1 } }, work);
    expect(first.replayed).toBe(false);
    expect(second).toMatchObject({ replayed: true, status: 201, body: { id: "x1" } });
    expect(runs).toBe(1);
    await expect(withIdempotency({ principal: "p", scope: "POST /x", key: k, body: { a: 2 } }, work)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });

    const k2 = key("http409");
    const failing = async (): Promise<never> => {
      throw new AppError("INSUFFICIENT_STOCK", "none left");
    };
    await expect(withIdempotency({ principal: "p", scope: "POST /x", key: k2, body: {} }, failing)).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    const replay = await withIdempotency({ principal: "p", scope: "POST /x", key: k2, body: {} }, work);
    expect(replay).toMatchObject({ replayed: true, status: 409 });
  });

  it("a key whose first attempt is still running gets IDEMPOTENCY_IN_PROGRESS", async () => {
    const k = key("slow");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = withIdempotency({ principal: "p", scope: "POST /y", key: k, body: {} }, async () => {
      await gate;
      return { status: 200, body: {} };
    });
    await new Promise((r) => setTimeout(r, 50));
    await expect(withIdempotency({ principal: "p", scope: "POST /y", key: k, body: {} }, async () => ({ status: 200, body: {} }))).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS" });
    release();
    await slow;
  });
});
