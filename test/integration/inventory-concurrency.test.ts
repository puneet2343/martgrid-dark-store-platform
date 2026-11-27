import { describe, expect, it } from "vitest";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { AppError } from "@/lib/errors";
import { adjustStock, consistencyReport, createReservation, dispatchShipment, getStock, receiveDueShipments } from "@/services/inventory";
import { placeOrder } from "@/services/orders";
import { LAB_SKU } from "@/services/setup";
import { key, setLabStock, withSeededDatabase } from "../helpers";

withSeededDatabase("concurrency");

const settle = <T>(ps: Promise<T>[]) => Promise.allSettled(ps);
const codeOf = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" && r.reason instanceof AppError ? r.reason.code : r.status);

describe("no overselling under concurrency", () => {
  it("200 concurrent reservations for 50 units: exactly 50 succeed", async () => {
    await setLabStock("DXB-MRN", 50);
    const results = await settle(
      Array.from({ length: 200 }, () => createReservation({ storeId: "DXB-MRN", lines: [{ sku: LAB_SKU.sku, qty: 1 }], ttlSeconds: 600 })),
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const insufficient = results.filter((r) => codeOf(r) === "INSUFFICIENT_STOCK").length;
    expect(ok).toBe(50);
    expect(insufficient).toBe(150);
    const row = await getStock("DXB-MRN", LAB_SKU.sku);
    expect(row).toMatchObject({ onHand: 50, reserved: 50, available: 0 });
    const ledgerReserves = await col.movements(getDb()).countDocuments({ storeId: "DXB-MRN", sku: LAB_SKU.sku, type: "reserve" });
    expect(ledgerReserves).toBe(50);
  });

  it("multi-unit requests racing for the last units never go negative", async () => {
    await setLabStock("DXB-JVC", 10);
    const results = await settle(
      Array.from({ length: 30 }, (_, i) => createReservation({ storeId: "DXB-JVC", lines: [{ sku: LAB_SKU.sku, qty: (i % 3) + 1 }] })),
    );
    const reserved = results.reduce((s, r, i) => s + (r.status === "fulfilled" ? (i % 3) + 1 : 0), 0);
    const row = await getStock("DXB-JVC", LAB_SKU.sku);
    expect(reserved).toBeLessThanOrEqual(10);
    expect(row.reserved).toBe(reserved);
    expect(row.available).toBe(10 - reserved);
    expect(row.available).toBeGreaterThanOrEqual(0);
  });

  it("concurrent orders competing for a scarce SKU: allocated units never exceed stock, and the losers re-allocate or reject", async () => {
    await setLabStock("DXB-BRS", 0);
    await setLabStock("DXB-MRN", 0); // already 50 reserved above, 0 free
    await setLabStock("DXB-BBY", 6);
    // Marina is out of the lab SKU, so the engine must look elsewhere (split/partial disabled -> only stores covering everything).
    const results = await settle(
      Array.from({ length: 12 }, () =>
        placeOrder({ customer: { lat: 25.186, lng: 55.278 }, lines: [{ sku: LAB_SKU.sku, qty: 1 }], policy: { allowSplit: false, allowPartial: false } }),
      ),
    );
    const orders = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof placeOrder>>>).value.order);
    expect(orders).toHaveLength(12); // every request gets an answer (allocated or rejected), none throws
    const allocated = orders.filter((o) => o.status === "allocated");
    expect(allocated.length).toBeLessThanOrEqual(6);
    const bby = await getStock("DXB-BBY", LAB_SKU.sku);
    expect(bby.reserved).toBe(allocated.length);
    expect(bby.available).toBeGreaterThanOrEqual(0);
    const retried = orders.filter((o) => o.attempts > 1 || o.conflicts.length > 0);
    // Under contention at least one order usually loses a race and re-runs the engine on fresh data.
    expect(retried.every((o) => o.conflicts.every((c) => /attempt \d/.test(c)))).toBe(true);
  });

  it("a whole basket is all-or-nothing: one short line aborts every line", async () => {
    const before = await getStock("DXB-MRN", "DAI-MILK-1L");
    await expect(
      createReservation({ storeId: "DXB-MRN", lines: [{ sku: "DAI-MILK-1L", qty: 1 }, { sku: LAB_SKU.sku, qty: 999 }] }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    const after = await getStock("DXB-MRN", "DAI-MILK-1L");
    expect(after.reserved).toBe(before.reserved);
    expect(after.version).toBe(before.version);
    const events = await col.events(getDb()).countDocuments({ "payload.lines.sku": LAB_SKU.sku, "payload.lines.qty": 999 });
    expect(events).toBe(0); // no outbox rows for an aborted transaction
  });

  it("optimistic concurrency: two cycle counts from the same version, one wins", async () => {
    const row = await getStock("DXB-DRA", "WAT-500-12");
    const results = await settle([
      adjustStock({ storeId: "DXB-DRA", sku: "WAT-500-12", onHand: row.reserved + 20, expectedVersion: row.version, reason: "count A" }),
      adjustStock({ storeId: "DXB-DRA", sku: "WAT-500-12", onHand: row.reserved + 25, expectedVersion: row.version, reason: "count B" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => codeOf(r) === "VERSION_CONFLICT")).toHaveLength(1);
  });

  it("transfers move stock out of the donor and into transit atomically, then receive it", async () => {
    await setLabStock("DXB-DRA", 8);
    const now = new Date();
    const { shipment } = await dispatchShipment({ kind: "transfer", fromId: "DXB-DRA", toStoreId: "DXB-MRF", lines: [{ sku: LAB_SKU.sku, qty: 5 }], etaMinutes: 20, reason: "test", idempotencyKey: key("tr") }, { now });
    expect((await getStock("DXB-DRA", LAB_SKU.sku)).available).toBe(3);
    expect((await getStock("DXB-MRF", LAB_SKU.sku)).inTransit).toBe(5);
    expect(await receiveDueShipments({ now: new Date(now.getTime() + 21 * 60_000) })).toBeGreaterThanOrEqual(1);
    const recv = await getStock("DXB-MRF", LAB_SKU.sku);
    expect(recv).toMatchObject({ inTransit: 0, onHand: 5, available: 5 });
    expect((await col.shipments(getDb()).findOne({ _id: shipment._id }))?.status).toBe("received");
  });

  it("the consistency report finds no violations after all of the above", async () => {
    const report = await consistencyReport();
    expect(report.checks.map((c) => [c.name, c.violations])).toEqual(report.checks.map((c) => [c.name, 0]));
    expect(report.ok).toBe(true);
  });

  it("the stock row equals a full replay of its ledger", async () => {
    const id = { storeId: "DXB-MRN", sku: LAB_SKU.sku };
    const moves = await col.movements(getDb()).find(id).sort({ version: 1 }).toArray();
    const replay = moves.reduce((s, m) => ({ onHand: s.onHand + m.delta.onHand, reserved: s.reserved + m.delta.reserved, available: s.available + m.delta.available, inTransit: s.inTransit + m.delta.inTransit }), { onHand: 0, reserved: 0, available: 0, inTransit: 0 });
    const row = await getStock(id.storeId, id.sku);
    expect(replay).toEqual({ onHand: row.onHand, reserved: row.reserved, available: row.available, inTransit: row.inTransit });
    // versions form a gap-free sequence
    expect(moves.map((m) => m.version)).toEqual(moves.map((_, i) => i));
  });

});
