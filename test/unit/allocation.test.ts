import { describe, expect, it } from "vitest";
import { allocate, evaluateCandidate, type AllocationRequest, type StoreSnapshot } from "@/domain/allocation";
import { destination } from "@/domain/geo";

const centre = { lat: 25.08, lng: 55.14 };
const ring = (c: { lat: number; lng: number }, km: number) => Array.from({ length: 12 }, (_, i) => destination(c, km, i * 30));

function store(id: string, offsetKm: number, overrides: Partial<StoreSnapshot> = {}): StoreSnapshot {
  const location = destination(centre, offsetKm, 90);
  return {
    id,
    name: id,
    location,
    zone: ring(location, 6),
    open: true,
    activeOrders: 0,
    maxConcurrentOrders: 15,
    pickCapacityPerHour: 40,
    basePrepMinutes: 6,
    stock: { MILK: 10, BREAD: 10 },
    ...overrides,
  };
}

const req = (o: Partial<AllocationRequest> = {}): AllocationRequest => ({
  customer: centre,
  lines: [
    { sku: "MILK", qty: 2 },
    { sku: "BREAD", qty: 1 },
  ],
  promiseMinutes: 30,
  policy: { allowSplit: true, allowPartial: false },
  ...o,
});

describe("allocation engine", () => {
  it("picks the nearest store that has everything", () => {
    const d = allocate([store("FAR", 3), store("NEAR", 0.5)], req());
    expect(d.outcome).toBe("single");
    expect(d.assignments).toEqual([{ storeId: "NEAR", lines: req().lines, etaMinutes: expect.any(Number) }]);
    expect(d.candidates[0].storeId).toBe("NEAR");
  });

  it("prefers a less loaded store when distance is similar", () => {
    const busy = store("BUSY", 0.5, { activeOrders: 12 });
    const quiet = store("QUIET", 0.8, { activeOrders: 0 });
    const d = allocate([busy, quiet], req());
    expect(d.assignments[0].storeId).toBe("QUIET");
    const b = d.candidates.find((c) => c.storeId === "BUSY")!;
    expect(b.prepMinutes).toBeGreaterThan(6); // queue adds prep time
  });

  it("rejects stores outside the zone, closed, at capacity or too slow, with reasons", () => {
    const outside = store("OUT", 0.2, { zone: ring(destination(centre, 30, 0), 2) });
    const closed = store("CLOSED", 0.3, { open: false });
    const full = store("FULL", 0.4, { activeOrders: 15 });
    const slow = store("SLOW", 0.6, { basePrepMinutes: 40 });
    const d = allocate([outside, closed, full, slow], req());
    expect(d.outcome).toBe("rejected");
    const reasons = Object.fromEntries(d.candidates.map((c) => [c.storeId, c.rejections.join("; ")]));
    expect(reasons.OUT).toMatch(/outside/);
    expect(reasons.CLOSED).toMatch(/closed/);
    expect(reasons.FULL).toMatch(/capacity/);
    expect(reasons.SLOW).toMatch(/exceeds the 30 min promise/);
  });

  it("splits across two stores when no single store has the basket", () => {
    const a = store("A", 0.5, { stock: { MILK: 2, BREAD: 0 } });
    const b = store("B", 1.0, { stock: { MILK: 0, BREAD: 5 } });
    const d = allocate([a, b], req());
    expect(d.outcome).toBe("split");
    expect(d.assignments.map((x) => x.storeId).sort()).toEqual(["A", "B"]);
    const units = d.assignments.flatMap((x) => x.lines).reduce((s, l) => s + l.qty, 0);
    expect(units).toBe(3);
    expect(d.etaMinutes).toBeGreaterThan(Math.max(...d.assignments.map((x) => x.etaMinutes)));
  });

  it("does not split when the policy forbids it, and falls back to partial when allowed", () => {
    const a = store("A", 0.5, { stock: { MILK: 2, BREAD: 0 } });
    const b = store("B", 1.0, { stock: { MILK: 0, BREAD: 5 } });
    expect(allocate([a, b], req({ policy: { allowSplit: false, allowPartial: false } })).outcome).toBe("rejected");
    const partial = allocate([a, b], req({ policy: { allowSplit: false, allowPartial: true } }));
    expect(partial.outcome).toBe("partial");
    expect(partial.unfulfilled).toEqual([{ sku: "BREAD", qty: 1 }]);
  });

  it("refuses partial fulfilment below the minimum fill rate", () => {
    const a = store("A", 0.5, { stock: { MILK: 0, BREAD: 1 } });
    const d = allocate([a], req({ policy: { allowSplit: false, allowPartial: true } }));
    expect(d.outcome).toBe("rejected"); // 1 of 3 units = 33% < 60%
  });

  it("is deterministic on ties (store id breaks the tie)", () => {
    const s1 = store("S2", 1);
    const s2 = store("S1", 1);
    expect(allocate([s1, s2], req()).assignments[0].storeId).toBe("S1");
    expect(allocate([s2, s1], req()).assignments[0].storeId).toBe("S1");
  });

  it("computes ETA = prep (base + queue) + rider assign + travel", () => {
    const c = evaluateCandidate(store("X", 2.4, { activeOrders: 4 }), req());
    // queue: 4 orders / 40 per hour = 6 min; travel: 2.4 km * 1.35 / 24 km/h = 8.1 min + 3 min assign
    expect(c.prepMinutes).toBeCloseTo(12, 0);
    expect(c.travelMinutes).toBeCloseTo(11.1, 0);
    expect(c.etaMinutes).toBeCloseTo(23.1, 0);
  });
});
