"use client";

import Link from "next/link";
import { usePoll } from "./api";
import { Card, Pill, Sparkline, Stat } from "./ui";

export interface MetricsPayload {
  http: { requests: number; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; errors5xx: number; series: { minute: string; requests: number; p95Ms: number | null }[]; routes: { route: string; count: number; errors: number; meanMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[] };
  business: {
    orders: number;
    outcomes: Record<string, number>;
    statuses: Record<string, number>;
    allocationSuccessRate: number | null;
    avgPromisedEtaMinutes: number | null;
    engineComputeMs: { p50: number | null; p95: number | null; samples: number };
    stockouts: { rows: number; ofRows: number };
    activeReservations: number;
    shipmentsInTransit: number;
    outbox: { pending: number; done: number; dead: number; oldestPendingAgeSeconds: number };
    ordersPerMinute: { minute: string; total: number; rejected: number }[];
  };
}

interface AlertsPayload {
  alerts: { key: string; severity: string; title: string; detail: string }[];
}

export const pct = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v * 1000) / 10}%`);
export const ms = (v: number | null | undefined) => (v == null ? "–" : `${v} ms`);

export function LiveKpis() {
  const { data: m } = usePoll<MetricsPayload>("/metrics?windowMinutes=60", 8000);
  const { data: a } = usePoll<AlertsPayload>("/alerts", 15000);
  const b = m?.business;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold tracking-tight">Live, last 60 minutes</h2>
        <Link href="/metrics" className="text-sm text-accent hover:underline">All metrics →</Link>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Orders" value={b?.orders ?? "–"} hint="simulated + API" />
        <Stat label="Allocated" value={pct(b?.allocationSuccessRate)} tone={b?.allocationSuccessRate != null && b.allocationSuccessRate < 0.9 ? "warn" : "good"} hint={b ? `${b.outcomes.split ?? 0} split · ${b.outcomes.rejected ?? 0} rejected` : undefined} />
        <Stat label="Promised ETA" value={b?.avgPromisedEtaMinutes != null ? `${b.avgPromisedEtaMinutes} min` : "–"} hint="average, accepted orders" />
        <Stat label="API p95" value={ms(m?.http.p95Ms)} hint={`p50 ${ms(m?.http.p50Ms)} · server-side`} />
        <Stat label="Stock-outs" value={b ? b.stockouts.rows : "–"} tone={b && b.stockouts.rows > 20 ? "warn" : undefined} hint={b ? `of ${b.stockouts.ofRows} store x SKU rows` : undefined} />
        <Stat label="Outbox" value={b ? b.outbox.pending : "–"} hint={b ? `pending · ${b.outbox.dead} dead letters` : undefined} tone={b && b.outbox.dead > 0 ? "warn" : undefined} />
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card title="Orders per minute" className="lg:col-span-2">
          <Sparkline values={(b?.ordersPerMinute ?? []).map((p) => p.total)} height={90} />
        </Card>
        <Card title="Open alerts" action={<Link href="/inventory" className="text-sm text-accent hover:underline">Inventory →</Link>}>
          <ul className="max-h-[150px] space-y-2 overflow-y-auto text-sm">
            {(a?.alerts ?? []).slice(0, 8).map((al) => (
              <li key={al.key} className="flex items-start gap-2">
                <Pill value={al.severity} />
                <span className="leading-snug">{al.title}</span>
              </li>
            ))}
            {a && a.alerts.length === 0 && <li className="text-muted">No alerts right now.</li>}
          </ul>
        </Card>
      </div>
    </section>
  );
}
