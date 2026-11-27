import { describe, expect, it } from "vitest";
import { businessSummary, httpSummary, recordRequest, toPrometheus } from "@/services/metrics";
import { placeOrder } from "@/services/orders";
import { MARINA_CUSTOMER, withSeededDatabase } from "../helpers";

withSeededDatabase("metrics");

describe("metrics", () => {
  it("aggregates latency histograms written by many requests into percentiles", async () => {
    const now = new Date();
    for (let i = 0; i < 90; i++) await recordRequest("GET /x", 200, 8, now);
    for (let i = 0; i < 10; i++) await recordRequest("GET /x", 500, 180, now);
    const s = await httpSummary(5, now);
    const x = s.routes.find((r) => r.route === "GET /x")!;
    expect(x.count).toBe(100);
    expect(x.errors).toBe(10);
    expect(x.p50Ms).toBeGreaterThan(5);
    expect(x.p50Ms).toBeLessThanOrEqual(10);
    expect(x.p95Ms).toBeGreaterThan(150);
    expect(x.p95Ms).toBeLessThanOrEqual(200);
  });

  it("reports allocation outcomes and exposes Prometheus text", async () => {
    await placeOrder({ customer: MARINA_CUSTOMER, lines: [{ sku: "DAI-MILK-1L", qty: 1 }] });
    await placeOrder({ customer: { lat: 24.9, lng: 55.6 }, lines: [{ sku: "DAI-MILK-1L", qty: 1 }] });
    const b = await businessSummary(60);
    expect(b.orders).toBe(2);
    expect(b.outcomes.rejected).toBe(1);
    expect(b.allocationSuccessRate).toBe(0.5);
    const text = toPrometheus(await httpSummary(60), b);
    expect(text).toMatch(/martgrid_allocation_success_ratio 0.5/);
  });
});
