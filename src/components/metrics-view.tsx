"use client";

import { useState } from "react";
import { usePoll } from "./api";
import { ms, pct, type MetricsPayload } from "./live-kpis";
import { Card, Sparkline, Stat } from "./ui";

export function MetricsView() {
  const [win, setWin] = useState(60);
  const { data: m } = usePoll<MetricsPayload>(`/metrics?windowMinutes=${win}`, 8000);
  const b = m?.business;
  const outcomes = b ? Object.entries(b.outcomes) : [];
  const total = outcomes.reduce((s, [, n]) => s + n, 0);
  const colors: Record<string, string> = { single: "#0071e3", split: "#6e3fd8", partial: "#c77700", rejected: "#d70015" };
  return (
    <div className="space-y-4">
      <div className="flex gap-1">
        {[15, 60, 360, 1440].map((w) => (
          <button key={w} onClick={() => setWin(w)} className={`btn ${w === win ? "btn-primary" : "btn-ghost"}`}>{w < 60 ? `${w} min` : `${w / 60} h`}</button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
        <Stat label="Requests" value={m?.http.requests ?? "–"} hint={m ? `${m.http.errors5xx} 5xx` : undefined} />
        <Stat label="p50" value={ms(m?.http.p50Ms)} />
        <Stat label="p95" value={ms(m?.http.p95Ms)} />
        <Stat label="p99" value={ms(m?.http.p99Ms)} />
        <Stat label="Allocation success" value={pct(b?.allocationSuccessRate)} />
        <Stat label="Engine compute p95" value={b?.engineComputeMs.p95 != null ? `${b.engineComputeMs.p95} ms` : "–"} hint={b ? `p50 ${b.engineComputeMs.p50 ?? "–"} ms · ${b.engineComputeMs.samples} orders` : undefined} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Requests per minute">
          <Sparkline values={(m?.http.series ?? []).map((s) => s.requests)} height={100} />
        </Card>
        <Card title="p95 latency per minute (ms)">
          <Sparkline values={(m?.http.series ?? []).map((s) => s.p95Ms)} height={100} color="#c77700" />
        </Card>
        <Card title="Allocation outcomes">
          <div className="flex h-4 w-full overflow-hidden rounded-full bg-[#f2f2f5]">
            {outcomes.map(([k, n]) => (total ? <div key={k} style={{ width: `${(n / total) * 100}%`, background: colors[k] }} title={`${k}: ${n}`} /> : null))}
          </div>
          <ul className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            {outcomes.map(([k, n]) => (
              <li key={k} className="flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full" style={{ background: colors[k] }} />{k} <b className="tabular-nums">{n}</b></li>
            ))}
          </ul>
        </Card>
        <Card title="Inventory and pipeline">
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-muted">Stock-out rows</dt><dd className="tabular-nums">{b ? `${b.stockouts.rows} of ${b.stockouts.ofRows}` : "–"}</dd>
            <dt className="text-muted">Active reservations</dt><dd className="tabular-nums">{b?.activeReservations ?? "–"}</dd>
            <dt className="text-muted">Shipments in transit</dt><dd className="tabular-nums">{b?.shipmentsInTransit ?? "–"}</dd>
            <dt className="text-muted">Outbox pending</dt><dd className="tabular-nums">{b?.outbox.pending ?? "–"}</dd>
            <dt className="text-muted">Oldest pending</dt><dd className="tabular-nums">{b ? `${b.outbox.oldestPendingAgeSeconds}s` : "–"}</dd>
            <dt className="text-muted">Dead letters</dt><dd className="tabular-nums">{b?.outbox.dead ?? "–"}</dd>
          </dl>
        </Card>
      </div>
      <Card title="Latency by route (server-side, includes database time)">
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="text-muted">
              <tr className="border-b border-line">
                <th className="px-2 py-1.5 font-medium">Route</th>
                <th className="px-2 py-1.5 text-right font-medium">Count</th>
                <th className="px-2 py-1.5 text-right font-medium">5xx</th>
                <th className="px-2 py-1.5 text-right font-medium">Mean</th>
                <th className="px-2 py-1.5 text-right font-medium">p50</th>
                <th className="px-2 py-1.5 text-right font-medium">p95</th>
                <th className="px-2 py-1.5 text-right font-medium">p99</th>
              </tr>
            </thead>
            <tbody>
              {(m?.http.routes ?? []).map((r) => (
                <tr key={r.route} className="border-b border-line/60">
                  <td className="px-2 py-1.5 font-mono text-[11px]">{r.route}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.count}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.errors}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.meanMs ?? "–"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.p50Ms ?? "–"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.p95Ms ?? "–"}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.p99Ms ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-muted">Percentiles are interpolated inside fixed histogram buckets (5, 10, 25, 50, 75, 100, 150, 200, 300, 500 ms...), so they are estimates with bucket-sized error.</p>
      </Card>
    </div>
  );
}
