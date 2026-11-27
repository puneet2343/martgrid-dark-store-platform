"use client";

import { useState } from "react";
import { api, usePoll, uuid } from "./api";
import { Card, Empty, Pill, Sparkline, Stat, timeAgo } from "./ui";

interface Suggestion {
  storeId: string;
  storeName: string;
  sku: string;
  skuName: string;
  position: number;
  reorderPoint: number;
  orderUpTo: number;
  suggestedQty: number;
  hoursOfCover: number | null;
  meanDaily: number;
  reason: string;
}
interface Transfer {
  sku: string;
  skuName: string;
  fromStoreId: string;
  fromStoreName: string;
  toStoreId: string;
  toStoreName: string;
  qty: number;
  distanceKm: number;
  receiverHoursOfCover: number;
  hoursToNextDelivery: number;
  reason: string;
}
interface Plan {
  generatedAt: string;
  scenario: string;
  method: string;
  suggestions: Suggestion[];
  truckLoads: { dcId: string; storeId: string; trucks: number; units: number; urgencyHours: number | null; lines: Suggestion[] }[];
  transfers: Transfer[];
  summary: { linesBelowReorderPoint: number; unitsSuggested: number; trucks: number; transfers: number };
}
interface Forecast {
  skuName: string;
  history: { date: string; units: number }[];
  forecast: { daily: { date: string; units: number }[]; meanDaily: number; sigmaDaily: number; alpha: number; eventMultiplier: number; backtest: { wape: number | null; bias: number | null } };
  policy: { safetyStock: number; reorderPoint: number; orderUpTo: number };
  leadTimeHours: number;
  hoursToNextDelivery: number;
}
interface Shipment {
  id: string;
  kind: string;
  fromId: string;
  toStoreId: string;
  lines: { sku: string; qty: number }[];
  status: string;
  dispatchedAt: string;
  arriveAt: string;
}

export function ReplenishmentView() {
  const { data: plan, reload } = usePoll<Plan>("/replenishment/plan", 20000);
  const { data: shipments, reload: reloadShipments } = usePoll<{ data: Shipment[] }>("/shipments?limit=15", 10000);
  const { data: sim, reload: reloadSim } = usePoll<{ scenario: string; ordersPerMinuteNow: number }>("/simulator", 15000);
  const [pick, setPick] = useState<{ storeId: string; sku: string } | null>(null);
  const { data: fc } = usePoll<Forecast>(pick ? `/forecast?storeId=${pick.storeId}&sku=${pick.sku}` : null, 0);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function execute(t: Transfer) {
    setBusy(true);
    const r = await api<Shipment & { title?: string }>("/shipments/transfers", {
      method: "POST",
      idempotencyKey: uuid(),
      body: { fromStoreId: t.fromStoreId, toStoreId: t.toStoreId, lines: [{ sku: t.sku, qty: t.qty }], reason: "accepted transfer recommendation" },
    });
    setBusy(false);
    setMsg(r.ok ? `Transfer ${r.data.id} dispatched: ${t.qty} x ${t.sku}, arrives ${new Date(r.data.arriveAt).toLocaleTimeString()}.` : `${r.status}: ${r.data.title}`);
    void reload();
    void reloadShipments();
  }

  async function setScenario(s: string) {
    setBusy(true);
    await api("/simulator/scenario", { method: "PUT", body: { scenario: s } });
    setBusy(false);
    void reloadSim();
    void reload();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Demand scenario:</span>
        {["normal", "weekend_peak", "ramadan"].map((s) => (
          <button key={s} disabled={busy} onClick={() => setScenario(s)} className={`btn ${sim?.scenario === s ? "btn-primary" : "btn-ghost"}`}>
            {s.replace("_", " ")}
          </button>
        ))}
        {sim && <span className="text-xs text-muted">Simulator: ~{sim.ordersPerMinuteNow} orders/min right now.</span>}
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Rows at/below reorder point" value={plan?.summary.linesBelowReorderPoint ?? "–"} />
        <Stat label="Units suggested" value={plan?.summary.unitsSuggested ?? "–"} />
        <Stat label="Truck runs" value={plan?.summary.trucks ?? "–"} hint="from 2 DCs" />
        <Stat label="Transfer recommendations" value={plan?.summary.transfers ?? "–"} />
      </div>
      {msg && <p className="rounded-xl bg-white px-4 py-2 text-sm">{msg}</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Transfer recommendations">
          {plan && plan.transfers.length === 0 && <Empty>No store will run out before its next DC delivery right now.</Empty>}
          <ul className="space-y-3">
            {(plan?.transfers ?? []).slice(0, 12).map((t) => (
              <li key={`${t.sku}|${t.fromStoreId}|${t.toStoreId}`} className="rounded-xl border border-line p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm">
                    <b>{t.qty} x {t.skuName}</b>
                    <div className="text-xs text-muted">{t.fromStoreName} → {t.toStoreName} · {t.distanceKm} km</div>
                  </div>
                  <button disabled={busy} onClick={() => execute(t)} className="btn btn-ghost shrink-0">Dispatch</button>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-muted">{t.reason}</p>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="DC truck loads (most urgent first)">
          <ul className="-mx-2 max-h-[420px] overflow-y-auto">
            {(plan?.truckLoads ?? []).map((l) => (
              <li key={l.storeId} className="flex items-center justify-between rounded-xl px-2 py-2 text-sm">
                <div>
                  <b>{l.storeId}</b> <span className="text-xs text-muted">from {l.dcId}</span>
                  <div className="text-xs text-muted">{l.lines.length} SKUs · {l.units} units · {l.trucks} truck{l.trucks > 1 ? "s" : ""}</div>
                </div>
                <span className={`text-xs tabular-nums ${l.urgencyHours != null && l.urgencyHours < 6 ? "text-bad" : "text-muted"}`}>
                  {l.urgencyHours != null ? `${l.urgencyHours} h cover` : "–"}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-muted">The simulator accepts the top four loads every few minutes. Lead time is compressed in the demo (1 h → 2 min).</p>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_400px]">
        <Card title="Reorder suggestions">
          <div className="-mx-4 max-h-[460px] overflow-auto sm:mx-0">
            <table className="w-full min-w-[620px] text-left text-xs">
              <thead className="sticky top-0 bg-white text-muted">
                <tr className="border-b border-line">
                  <th className="px-2 py-1.5 font-medium">Store</th>
                  <th className="px-2 py-1.5 font-medium">SKU</th>
                  <th className="px-2 py-1.5 text-right font-medium">Position</th>
                  <th className="px-2 py-1.5 text-right font-medium">ROP</th>
                  <th className="px-2 py-1.5 text-right font-medium">Order-up-to</th>
                  <th className="px-2 py-1.5 text-right font-medium">Suggest</th>
                  <th className="px-2 py-1.5 text-right font-medium">Cover</th>
                </tr>
              </thead>
              <tbody>
                {(plan?.suggestions ?? []).slice(0, 120).map((s) => (
                  <tr key={`${s.storeId}|${s.sku}`} onClick={() => setPick({ storeId: s.storeId, sku: s.sku })} title={s.reason} className={`row-hover cursor-pointer border-b border-line/60 ${pick?.sku === s.sku && pick.storeId === s.storeId ? "bg-[#e8f3ff]" : ""}`}>
                    <td className="px-2 py-1.5">{s.storeId}</td>
                    <td className="px-2 py-1.5">{s.skuName}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{s.position}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{s.reorderPoint}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{s.orderUpTo}</td>
                    <td className="px-2 py-1.5 text-right font-medium tabular-nums">{s.suggestedQty}</td>
                    <td className={`px-2 py-1.5 text-right tabular-nums ${s.hoursOfCover != null && s.hoursOfCover < 6 ? "text-bad" : ""}`}>{s.hoursOfCover != null ? `${s.hoursOfCover} h` : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <div className="space-y-4">
          <Card title={fc ? `Forecast · ${fc.skuName}` : "Forecast"}>
            {!pick && <Empty>Click a suggestion to see the forecast and the policy behind it.</Empty>}
            {fc && pick && (
              <div className="space-y-3 text-sm">
                <Sparkline values={[...fc.history.map((h) => h.units), ...fc.forecast.daily.map((d) => d.units)]} height={80} />
                <p className="text-[11px] text-muted">28 days of simulated sales, then the 7-day forecast (right end).</p>
                <dl className="grid grid-cols-2 gap-y-1 text-xs">
                  <dt className="text-muted">Mean / day</dt><dd className="tabular-nums">{fc.forecast.meanDaily}</dd>
                  <dt className="text-muted">Sigma / day</dt><dd className="tabular-nums">{fc.forecast.sigmaDaily}</dd>
                  <dt className="text-muted">Scenario multiplier</dt><dd className="tabular-nums">x{Math.round(fc.forecast.eventMultiplier * 100) / 100}</dd>
                  <dt className="text-muted">Backtest WAPE</dt><dd className="tabular-nums">{fc.forecast.backtest.wape != null ? `${Math.round(fc.forecast.backtest.wape * 100)}%` : "–"}</dd>
                  <dt className="text-muted">Safety stock</dt><dd className="tabular-nums">{fc.policy.safetyStock}</dd>
                  <dt className="text-muted">Reorder point</dt><dd className="tabular-nums">{fc.policy.reorderPoint}</dd>
                  <dt className="text-muted">Order-up-to</dt><dd className="tabular-nums">{fc.policy.orderUpTo}</dd>
                  <dt className="text-muted">Next DC delivery</dt><dd className="tabular-nums">~{fc.hoursToNextDelivery} h</dd>
                </dl>
              </div>
            )}
          </Card>
          <Card title="Recent shipments">
            <ul className="max-h-[260px] space-y-2 overflow-y-auto text-xs">
              {(shipments?.data ?? []).map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2">
                  <span>
                    <Pill value={s.status} /> <b>{s.kind === "dc" ? "DC" : "Transfer"}</b> {s.fromId} → {s.toStoreId} · {s.lines.reduce((a, l) => a + l.qty, 0)} units
                  </span>
                  <span className="shrink-0 text-muted">{timeAgo(s.dispatchedAt)}</span>
                </li>
              ))}
              {shipments && shipments.data.length === 0 && <li className="text-muted">None yet.</li>}
            </ul>
          </Card>
        </div>
      </div>
      {plan && <p className="text-xs text-muted">{plan.method}</p>}
    </div>
  );
}
