"use client";

import { useState } from "react";
import { api, usePoll, uuid } from "./api";
import { Card, Empty, Pill, timeAgo } from "./ui";

interface Candidate {
  storeId: string;
  storeName: string;
  distanceKm: number;
  inZone: boolean;
  open: boolean;
  loadRatio: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
  fillRate: number;
  coversAll: boolean;
  score: number | null;
  eligible: boolean;
  rejections: string[];
}

export interface Decision {
  outcome: string;
  assignments: { storeId: string; lines: { sku: string; qty: number }[]; etaMinutes: number }[];
  unfulfilled: { sku: string; qty: number }[];
  etaMinutes: number | null;
  reason: string;
  candidates: Candidate[];
  engineVersion: string;
}

interface Order {
  id: string;
  status: string;
  source: string;
  lines: { sku: string; qty: number }[];
  decision: Decision;
  attempts: number;
  conflicts: string[];
  computeMs: number;
  valueAed: number;
  createdAt: string;
  customer: { lat: number; lng: number };
}

const PLACES = [
  { label: "Dubai Marina", lat: 25.0772, lng: 55.1391 },
  { label: "JVC", lat: 25.058, lng: 55.21 },
  { label: "Business Bay", lat: 25.188, lng: 55.272 },
  { label: "Between Marina and Al Barsha", lat: 25.095, lng: 55.17 },
  { label: "Deira", lat: 25.268, lng: 55.317 },
  { label: "Al Reem Island", lat: 24.497, lng: 54.403 },
  { label: "Outside coverage (desert road)", lat: 24.9, lng: 55.6 },
];

const BASKETS = [
  { label: "Breakfast (milk, bread, eggs)", lines: [{ sku: "DAI-MILK-1L", qty: 2 }, { sku: "BAK-ARABIC-6", qty: 1 }, { sku: "DAI-EGG-30", qty: 1 }] },
  { label: "Iftar (dates, laban, sambousek)", lines: [{ sku: "RAM-DATE-1KG", qty: 1 }, { sku: "DAI-LABAN-1L", qty: 2 }, { sku: "FRZ-SAMB-20", qty: 1 }] },
  { label: "Big shop (8 items)", lines: [{ sku: "WAT-1.5-6", qty: 2 }, { sku: "PAN-RICE-5KG", qty: 1 }, { sku: "PAN-OIL-1.5", qty: 1 }, { sku: "FRV-TOM-1KG", qty: 2 }, { sku: "FRV-ONI-1KG", qty: 1 }, { sku: "HOU-TISS-10", qty: 1 }, { sku: "BAB-DIAP-4", qty: 1 }, { sku: "SNK-NUTS-300", qty: 1 }] },
];

export function DecisionTable({ d }: { d: Decision }) {
  return (
    <div className="-mx-4 overflow-x-auto sm:mx-0">
      <table className="w-full min-w-[640px] text-left text-xs">
        <thead className="text-muted">
          <tr className="border-b border-line">
            <th className="px-2 py-1.5 font-medium">Store</th>
            <th className="px-2 py-1.5 font-medium">km</th>
            <th className="px-2 py-1.5 font-medium">Load</th>
            <th className="px-2 py-1.5 font-medium">Prep</th>
            <th className="px-2 py-1.5 font-medium">Travel</th>
            <th className="px-2 py-1.5 font-medium">ETA</th>
            <th className="px-2 py-1.5 font-medium">Fill</th>
            <th className="px-2 py-1.5 font-medium">Score</th>
            <th className="px-2 py-1.5 font-medium">Why not</th>
          </tr>
        </thead>
        <tbody>
          {d.candidates.map((c) => {
            const chosen = d.assignments.some((a) => a.storeId === c.storeId);
            return (
              <tr key={c.storeId} className={`border-b border-line/70 ${chosen ? "bg-[#e8f3ff]" : ""}`}>
                <td className="px-2 py-1.5 font-medium">{c.storeName}{chosen && <span className="ml-1 text-accent">✓</span>}</td>
                <td className="px-2 py-1.5 tabular-nums">{c.distanceKm}</td>
                <td className="px-2 py-1.5 tabular-nums">{Math.round(c.loadRatio * 100)}%</td>
                <td className="px-2 py-1.5 tabular-nums">{c.prepMinutes}</td>
                <td className="px-2 py-1.5 tabular-nums">{c.travelMinutes}</td>
                <td className="px-2 py-1.5 tabular-nums">{c.etaMinutes}</td>
                <td className="px-2 py-1.5 tabular-nums">{Math.round(c.fillRate * 100)}%</td>
                <td className="px-2 py-1.5 tabular-nums">{c.score ?? "–"}</td>
                <td className="px-2 py-1.5 text-muted">{c.rejections.join("; ") || (c.eligible && !c.coversAll ? "does not cover every line" : "")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 px-4 text-[11px] text-muted sm:px-0">Score = 0.60 x ETA/promise + 0.25 x load + 0.15 x distance/6 km (lower is better). Engine {d.engineVersion}.</p>
    </div>
  );
}

export function OrdersView() {
  const [filter, setFilter] = useState<string>("");
  const { data, reload } = usePoll<{ data: Order[] }>(`/orders?limit=40${filter ? `&status=${filter}` : ""}`, 4000);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** The latest copy returned by one of our own writes (newer than the polled list for a few seconds). */
  const [fresh, setFresh] = useState<Order | null>(null);
  const [place, setPlace] = useState(0);
  const [basket, setBasket] = useState(0);
  const [allowSplit, setAllowSplit] = useState(true);
  const [allowPartial, setAllowPartial] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const orders = data?.data ?? [];
  const effectiveId = selectedId ?? orders[0]?.id ?? null;
  const selected = (fresh && fresh.id === effectiveId ? fresh : null) ?? orders.find((o) => o.id === effectiveId) ?? null;
  const setSelected = (o: Order) => setFresh(o);

  async function placeOrder() {
    setBusy(true);
    setMsg(null);
    const p = PLACES[place];
    const r = await api<Order & { title?: string }>("/orders", {
      method: "POST",
      idempotencyKey: uuid(),
      body: { customer: { lat: p.lat, lng: p.lng }, lines: BASKETS[basket].lines, promiseMinutes: 30, policy: { allowSplit, allowPartial } },
    });
    setBusy(false);
    if (r.ok) {
      setSelectedId(r.data.id);
      setSelected(r.data);
      setMsg(`Order ${r.data.id}: ${r.data.decision.outcome}. ${r.data.decision.reason}`);
      void reload();
    } else setMsg(`${r.status}: ${r.data.title}`);
  }

  async function act(action: "pick" | "cancel") {
    if (!selected) return;
    setBusy(true);
    const r = await api<Order & { title?: string }>(`/orders/${selected.id}/${action}`, { method: "POST" });
    setBusy(false);
    if (r.ok) setSelected(r.data);
    setMsg(r.ok ? `Order ${action === "pick" ? "picked: stock committed" : "cancelled: stock released"}.` : `${r.status}: ${r.data.title}`);
    void reload();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
      <div className="space-y-4">
        <Card title="Place a test order">
          <div className="space-y-3 text-sm">
            <label className="block">
              <span className="text-xs text-muted">Customer location</span>
              <select value={place} onChange={(e) => setPlace(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-line bg-white px-3 py-2">
                {PLACES.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-muted">Basket</span>
              <select value={basket} onChange={(e) => setBasket(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-line bg-white px-3 py-2">
                {BASKETS.map((b, i) => <option key={b.label} value={i}>{b.label}</option>)}
              </select>
            </label>
            <div className="flex gap-4 text-xs">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={allowSplit} onChange={(e) => setAllowSplit(e.target.checked)} /> allow split</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={allowPartial} onChange={(e) => setAllowPartial(e.target.checked)} /> allow partial</label>
            </div>
            <button disabled={busy} onClick={placeOrder} className="btn btn-primary w-full justify-center">Place order</button>
            {msg && <p className="text-xs leading-relaxed">{msg}</p>}
            <p className="text-[11px] text-muted">Sends POST /api/v1/orders with a fresh Idempotency-Key. Stock is reserved for 10 minutes; pick or cancel it below, or let it expire.</p>
          </div>
        </Card>
        <Card
          title="Recent orders"
          action={
            <select value={filter} onChange={(e) => setFilter(e.target.value)} className="rounded-full border border-line bg-white px-2 py-1 text-xs">
              <option value="">all</option>
              {["allocated", "picked", "delivered", "rejected", "expired", "cancelled"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          }
        >
          <ul className="-mx-2 max-h-[520px] overflow-y-auto">
            {orders.map((o) => (
              <li key={o.id}>
                <button onClick={() => setSelectedId(o.id)} className={`row-hover w-full rounded-xl px-2 py-2 text-left ${o.id === effectiveId ? "bg-[#f2f2f5]" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] text-muted">{o.id}</span>
                    <span className="shrink-0 text-[11px] text-muted">{timeAgo(o.createdAt)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm">
                    <Pill value={o.decision.outcome} />
                    <Pill value={o.status} />
                    <span className="text-xs text-muted">{o.decision.assignments.map((a) => a.storeId).join(" + ") || "no store"}</span>
                    {o.decision.etaMinutes != null && <span className="text-xs tabular-nums text-muted">· {o.decision.etaMinutes} min</span>}
                    {o.source === "api" && <span className="text-[11px] text-accent">· API</span>}
                  </div>
                </button>
              </li>
            ))}
            {data && orders.length === 0 && <Empty>No orders yet. Keep this tab open: the simulator places a few every minute.</Empty>}
          </ul>
        </Card>
      </div>
      <div>
        {selected ? (
          <Card
            title={<span className="font-mono text-sm">{selected.id}</span>}
            action={
              selected.status === "allocated" && selected.source === "api" ? (
                <div className="flex gap-2">
                  <button disabled={busy} onClick={() => act("pick")} className="btn btn-ghost">Pick</button>
                  <button disabled={busy} onClick={() => act("cancel")} className="btn btn-ghost">Cancel</button>
                </div>
              ) : (
                <Pill value={selected.status} />
              )
            }
          >
            <div className="mb-4 rounded-2xl bg-[#f5f5f7] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Pill value={selected.decision.outcome} />
                {selected.decision.etaMinutes != null && <span className="text-sm font-medium">ETA {selected.decision.etaMinutes} min</span>}
                <span className="text-xs text-muted">· {selected.valueAed.toFixed(2)} AED · engine {selected.computeMs} ms · attempt {selected.attempts}</span>
              </div>
              <p className="mt-2 text-sm leading-relaxed">{selected.decision.reason}</p>
              {selected.conflicts.length > 0 && (
                <div className="mt-2 text-xs text-warn">
                  Re-allocated after a concurrent change: {selected.conflicts.join(" · ")}
                </div>
              )}
            </div>
            <div className="mb-4 grid gap-3 sm:grid-cols-2">
              <div>
                <h3 className="mb-1 text-xs font-semibold text-muted">Basket</h3>
                <ul className="text-sm">{selected.lines.map((l) => <li key={l.sku} className="font-mono text-xs">{l.qty} x {l.sku}</li>)}</ul>
              </div>
              <div>
                <h3 className="mb-1 text-xs font-semibold text-muted">Assignments</h3>
                <ul className="text-sm">
                  {selected.decision.assignments.map((a) => (
                    <li key={a.storeId} className="text-xs"><b>{a.storeId}</b>: {a.lines.map((l) => `${l.qty} x ${l.sku}`).join(", ")}</li>
                  ))}
                  {selected.decision.unfulfilled.length > 0 && <li className="text-xs text-warn">Removed: {selected.decision.unfulfilled.map((l) => `${l.qty} x ${l.sku}`).join(", ")}</li>}
                  {selected.decision.assignments.length === 0 && <li className="text-xs text-muted">None</li>}
                </ul>
              </div>
            </div>
            <DecisionTable d={selected.decision} />
          </Card>
        ) : (
          <Empty>Select an order.</Empty>
        )}
      </div>
    </div>
  );
}
