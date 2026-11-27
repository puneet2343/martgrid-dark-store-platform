import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { SKUS, STORES } from "@/domain/network-data";
import { outboxStats } from "./outbox";

/**
 * Request metrics as per-minute histograms (Prometheus-style fixed buckets) stored in MongoDB,
 * so percentiles can be computed across all serverless instances. One upsert per request,
 * written after the response has been sent.
 */

export const BUCKETS_MS = [5, 10, 25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 2000, 5000, Infinity];

export function bucketIndex(ms: number): number {
  return BUCKETS_MS.findIndex((b) => ms <= b);
}

export async function recordRequest(route: string, status: number, ms: number, now = new Date()) {
  const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const i = bucketIndex(ms);
  await col.httpMetrics(getDb()).updateOne(
    { _id: `${minute.toISOString()}|${route}` },
    {
      $setOnInsert: { route, minute },
      $inc: { count: 1, errors: status >= 500 ? 1 : 0, sumMs: Math.round(ms * 100) / 100, [`buckets.${i}`]: 1 },
    },
    { upsert: true },
  );
}

/** Percentile from bucket counts, interpolating linearly inside the bucket. */
export function percentile(buckets: number[], q: number): number | null {
  const total = buckets.reduce((s, n) => s + (n ?? 0), 0);
  if (total === 0) return null;
  const target = q * total;
  let seen = 0;
  for (let i = 0; i < BUCKETS_MS.length; i++) {
    const n = buckets[i] ?? 0;
    if (seen + n >= target && n > 0) {
      const lower = i === 0 ? 0 : BUCKETS_MS[i - 1];
      const upper = Number.isFinite(BUCKETS_MS[i]) ? BUCKETS_MS[i] : lower * 2;
      return Math.round((lower + ((target - seen) / n) * (upper - lower)) * 10) / 10;
    }
    seen += n;
  }
  return null;
}

/** Buckets are stored as a map {"<bucket index>": count} because $inc on "buckets.N" creates object keys. */
const sumBuckets = (rows: { buckets?: Record<string, number> }[]) => {
  const out = new Array(BUCKETS_MS.length).fill(0);
  for (const r of rows) for (const [i, n] of Object.entries(r.buckets ?? {})) out[Number(i)] += n ?? 0;
  return out;
};

export async function httpSummary(windowMinutes = 60, now = new Date()) {
  const since = new Date(now.getTime() - windowMinutes * 60_000);
  const rows = await col.httpMetrics(getDb()).find({ minute: { $gte: since } }).toArray();
  const byRoute = new Map<string, typeof rows>();
  for (const r of rows) byRoute.set(r.route, [...(byRoute.get(r.route) ?? []), r]);
  const routes = [...byRoute].map(([route, rs]) => {
    const b = sumBuckets(rs);
    const count = rs.reduce((s, r) => s + r.count, 0);
    return {
      route,
      count,
      errors: rs.reduce((s, r) => s + r.errors, 0),
      meanMs: count ? Math.round((rs.reduce((s, r) => s + r.sumMs, 0) / count) * 10) / 10 : null,
      p50Ms: percentile(b, 0.5),
      p95Ms: percentile(b, 0.95),
      p99Ms: percentile(b, 0.99),
    };
  });
  routes.sort((a, b) => b.count - a.count);
  const all = sumBuckets(rows);
  const perMinute = new Map<number, typeof rows>();
  for (const r of rows) perMinute.set(r.minute.getTime(), [...(perMinute.get(r.minute.getTime()) ?? []), r]);
  const series = [...perMinute]
    .sort(([a], [b]) => a - b)
    .map(([t, rs]) => ({ minute: new Date(t).toISOString(), requests: rs.reduce((s, r) => s + r.count, 0), p95Ms: percentile(sumBuckets(rs), 0.95) }));
  return {
    windowMinutes,
    requests: rows.reduce((s, r) => s + r.count, 0),
    errors5xx: rows.reduce((s, r) => s + r.errors, 0),
    p50Ms: percentile(all, 0.5),
    p95Ms: percentile(all, 0.95),
    p99Ms: percentile(all, 0.99),
    bucketsMs: BUCKETS_MS.map((b) => (Number.isFinite(b) ? b : "+Inf")),
    routes,
    series,
  };
}

export async function businessSummary(windowMinutes = 60, now = new Date()) {
  const db = getDb();
  const since = new Date(now.getTime() - windowMinutes * 60_000);
  const realSkus = SKUS.map((s) => s.sku);
  const [outcomes, perMinute, compute, stockouts, activeReservations, outbox, inTransit, statusCounts] = await Promise.all([
    col.orders(db).aggregate<{ _id: string; n: number; eta: number | null }>([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: "$decision.outcome", n: { $sum: 1 }, eta: { $avg: "$decision.etaMinutes" } } },
    ]).toArray(),
    col.orders(db).aggregate<{ _id: Date; total: number; rejected: number }>([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { $dateTrunc: { date: "$createdAt", unit: "minute" } }, total: { $sum: 1 }, rejected: { $sum: { $cond: [{ $eq: ["$decision.outcome", "rejected"] }, 1, 0] } } } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    col.orders(db).find({ computeMs: { $gt: 0 } }, { projection: { computeMs: 1 } }).sort({ createdAt: -1 }).limit(500).toArray(),
    col.stock(db).countDocuments({ sku: { $in: realSkus }, available: { $lte: 0 } }),
    col.reservations(db).countDocuments({ status: "active" }),
    outboxStats(now),
    col.shipments(db).countDocuments({ status: "in_transit" }),
    col.orders(db).aggregate<{ _id: string; n: number }>([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
  ]);
  const counts = Object.fromEntries(outcomes.map((o) => [o._id, o.n])) as Record<string, number>;
  const total = outcomes.reduce((s, o) => s + o.n, 0);
  const accepted = total - (counts.rejected ?? 0);
  const etaWeighted = outcomes.filter((o) => o._id !== "rejected" && o.eta != null).reduce((s, o) => s + (o.eta ?? 0) * o.n, 0);
  const ms = compute.map((c) => c.computeMs).sort((a, b) => a - b);
  const q = (p: number) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] : null);
  return {
    windowMinutes,
    orders: total,
    outcomes: { single: counts.single ?? 0, split: counts.split ?? 0, partial: counts.partial ?? 0, rejected: counts.rejected ?? 0 },
    statuses: Object.fromEntries(statusCounts.map((s) => [s._id, s.n])),
    allocationSuccessRate: total ? Math.round((accepted / total) * 1000) / 1000 : null,
    avgPromisedEtaMinutes: accepted ? Math.round((etaWeighted / accepted) * 10) / 10 : null,
    engineComputeMs: { p50: q(0.5), p95: q(0.95), samples: ms.length },
    stockouts: { rows: stockouts, ofRows: realSkus.length * STORES.length },
    activeReservations,
    shipmentsInTransit: inTransit,
    outbox,
    ordersPerMinute: perMinute.map((p) => ({ minute: p._id.toISOString(), total: p.total, rejected: p.rejected })),
  };
}

/** Prometheus text exposition of the headline numbers (scrape-friendly). */
export function toPrometheus(http: Awaited<ReturnType<typeof httpSummary>>, biz: Awaited<ReturnType<typeof businessSummary>>): string {
  const lines: string[] = [];
  const g = (name: string, help: string, value: number | null, labels = "") => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name}${labels} ${value ?? "NaN"}`);
  };
  g("martgrid_http_requests_window", `HTTP requests in the last ${http.windowMinutes} minutes`, http.requests);
  g("martgrid_http_5xx_window", "HTTP 5xx responses in the window", http.errors5xx);
  g("martgrid_http_latency_p50_ms", "Server-side latency p50 (ms)", http.p50Ms);
  g("martgrid_http_latency_p95_ms", "Server-side latency p95 (ms)", http.p95Ms);
  g("martgrid_http_latency_p99_ms", "Server-side latency p99 (ms)", http.p99Ms);
  g("martgrid_orders_window", "Orders received in the window", biz.orders);
  g("martgrid_allocation_success_ratio", "Share of orders allocated (single, split or partial)", biz.allocationSuccessRate);
  g("martgrid_stockout_rows", "Store x SKU rows with zero available stock", biz.stockouts.rows);
  g("martgrid_reservations_active", "Active stock reservations", biz.activeReservations);
  g("martgrid_outbox_pending", "Outbox deliveries waiting", biz.outbox.pending);
  g("martgrid_outbox_dead", "Outbox deliveries in the dead-letter state", biz.outbox.dead);
  g("martgrid_outbox_oldest_pending_seconds", "Age of the oldest pending delivery", biz.outbox.oldestPendingAgeSeconds);
  return lines.join("\n") + "\n";
}
