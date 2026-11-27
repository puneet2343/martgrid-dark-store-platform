import { describe, expect, it } from "vitest";
import { evaluateAlerts } from "@/domain/alerts";
import { syntheticHistory } from "@/domain/demand";
import { backtest, forecastDemand } from "@/domain/forecasting";
import { haversineKm, pointInPolygon } from "@/domain/geo";
import { SKUS, STORES } from "@/domain/network-data";
import { recommendTransfers, stockPolicy, suggestReplenishment } from "@/domain/replenishment";
import { isOpen } from "@/domain/time";
import { canonicalJson } from "@/services/idempotency";
import { BUCKETS_MS, bucketIndex, percentile } from "@/services/metrics";
import { backoffMs } from "@/services/outbox";
import { hoursToNextDelivery } from "@/services/planning";
import { sampleBasket, sampleCustomer } from "@/services/simulator";
import { mulberry32 } from "@/domain/random";

const now = new Date("2026-11-20T10:00:00Z");
const marina = STORES[0];
const milk = SKUS.find((s) => s.sku === "DAI-MILK-1L")!;

describe("geo and time", () => {
  it("haversine gives the expected straight-line distance", () => {
    // Dubai Marina store to Business Bay store: about 18 km in a straight line
    expect(haversineKm(STORES[0].location, STORES[3].location)).toBeGreaterThan(17.5);
    expect(haversineKm(STORES[0].location, STORES[3].location)).toBeLessThan(18.8);
  });
  it("store location is inside its own zone and far points are not", () => {
    for (const s of STORES) expect(pointInPolygon(s.location, s.zone)).toBe(true);
    expect(pointInPolygon({ lat: 24.0, lng: 53.0 }, marina.zone)).toBe(false);
  });
  it("handles opening windows that cross midnight (Gulf time)", () => {
    const h = { openMinute: 7 * 60, closeMinute: 2 * 60 };
    expect(isOpen(h, new Date("2026-11-20T21:30:00Z"))).toBe(true); // 01:30 GST
    expect(isOpen(h, new Date("2026-11-20T23:30:00Z"))).toBe(false); // 03:30 GST
  });
});

describe("forecasting", () => {
  it("is deterministic and backtests with a sane error", () => {
    const h1 = syntheticHistory(marina, milk, now, 28);
    const h2 = syntheticHistory(marina, milk, now, 28);
    expect(h1).toEqual(h2);
    const f = forecastDemand(h1);
    expect(f.daily).toHaveLength(7);
    expect(f.meanDaily).toBeGreaterThan(milk.baseDailyUnits * marina.demandWeight * 0.7);
    expect(f.meanDaily).toBeLessThan(milk.baseDailyUnits * marina.demandWeight * 1.4);
    expect(f.backtest.wape).not.toBeNull();
    expect(f.backtest.wape!).toBeLessThan(0.35);
  });
  it("applies the event multiplier (Ramadan) to every forecast day", () => {
    const h = syntheticHistory(marina, milk, now, 28);
    const base = forecastDemand(h);
    const ram = forecastDemand(h, { eventMultiplier: 2 });
    expect(ram.meanDaily).toBeCloseTo(base.meanDaily * 2, 0);
  });
  it("returns nulls for a too-short history instead of a fake accuracy", () => {
    expect(backtest([{ date: "2026-11-01", units: 3 }], 0.3, 7).wape).toBeNull();
  });
});

describe("replenishment", () => {
  it("computes safety stock, reorder point and order-up-to level", () => {
    const p = stockPolicy({ meanDaily: 40, sigmaDaily: 8, leadTimeDays: 0.5, reviewDays: 0.5, shelfCapacity: 200 });
    // SS = ceil(1.65 * 8 * sqrt(1)) = 14; ROP = ceil(40*0.5 + 14) = 34; S = ceil(40*1 + 14) = 54
    expect(p).toEqual({ safetyStock: 14, reorderPoint: 34, orderUpTo: 54 });
  });
  it("suggests whole cases and never more than the shelf can hold", () => {
    const line = suggestReplenishment(
      { storeId: "S", sku: milk.sku, onHand: 10, reserved: 0, available: 10, inTransit: 0 },
      milk,
      { safetyStock: 14, reorderPoint: 34, orderUpTo: 200 },
      40,
    )!;
    expect(line.suggestedQty % milk.casePack).toBe(0);
    expect(line.suggestedQty).toBeLessThanOrEqual(milk.shelfCapacity - 10);
  });
  it("recommends a transfer from an overstocked neighbour to a store that runs out before the DC arrives", () => {
    const [a, b] = [STORES[0], STORES[1]];
    const policy = { safetyStock: 10, reorderPoint: 30, orderUpTo: 60 };
    const recs = recommendTransfers(milk, [
      { store: a, stock: { storeId: a.id, sku: milk.sku, onHand: 2, reserved: 0, available: 2, inTransit: 0 }, policy, meanDaily: 40, hoursToNextDelivery: 12 },
      { store: b, stock: { storeId: b.id, sku: milk.sku, onHand: 120, reserved: 0, available: 120, inTransit: 0 }, policy, meanDaily: 40, hoursToNextDelivery: 12 },
    ]);
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ fromStoreId: b.id, toStoreId: a.id, qty: 28 });
  });
  it("next delivery = time to next DC wave (06:00/18:00 GST) + lead time", () => {
    // 10:00Z = 14:00 GST -> next wave 18:00 = 4 h, + 10 h lead time
    expect(hoursToNextDelivery(10, now)).toBeCloseTo(14, 5);
  });
});

describe("alerts", () => {
  it("raises stock-out, overload and dead-letter alerts with stable keys", () => {
    const alerts = evaluateAlerts({
      stock: [{ storeId: "S", storeName: "S", sku: "X", skuName: "X", available: 0, inTransit: 0, meanDaily: 10, hoursToNextDelivery: 8, soldToday: 0, expectedSoFar: 0 }],
      stores: [{ storeId: "S", storeName: "S", activeOrders: 15, maxConcurrentOrders: 15, open: true }],
      recentAllocations: { total: 30, rejected: 10, windowMinutes: 30 },
      deadLetters: 2,
    });
    expect(alerts.map((a) => a.key).sort()).toEqual(["allocation_failure_rate", "dead_letters", "stockout|S|X", "store_overload|S"]);
  });
});

describe("infrastructure helpers", () => {
  it("canonical JSON ignores key order, so equal bodies hash equally", () => {
    expect(canonicalJson({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(canonicalJson({ a: [{ x: 1, y: 2 }], b: 1 }));
  });
  it("histogram percentiles interpolate inside buckets", () => {
    const b = new Array(BUCKETS_MS.length).fill(0);
    b[bucketIndex(8)] = 50; // 50 samples in (5,10]
    b[bucketIndex(180)] = 50; // 50 samples in (150,200]
    expect(percentile(b, 0.5)).toBe(10);
    expect(percentile(b, 0.95)).toBe(195);
  });
  it("retry back-off grows exponentially with jitter", () => {
    expect(backoffMs(1, () => 0.5)).toBe(5_000);
    expect(backoffMs(3, () => 0.5)).toBe(20_000);
  });
  it("simulated customers and baskets are plausible", () => {
    const rand = mulberry32(7);
    const covered = Array.from({ length: 400 }, () => sampleCustomer(rand)).filter((p) => STORES.some((s) => pointInPolygon(p, s.zone))).length;
    expect(covered / 400).toBeGreaterThan(0.9);
    const basket = sampleBasket("ramadan", rand);
    expect(basket.length).toBeGreaterThan(0);
    expect(new Set(basket.map((l) => l.sku)).size).toBe(basket.length);
  });
});
