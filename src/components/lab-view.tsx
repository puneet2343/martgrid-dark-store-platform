"use client";

import { useState } from "react";
import { api, uuid } from "./api";
import { Card } from "./ui";

const LAB = "LAB-RACE-001";
const STORES = ["DXB-MRN", "DXB-JVC", "DXB-BRS", "DXB-BBY", "DXB-DRA", "AUH-RIM"];

interface Row {
  onHand: number;
  reserved: number;
  available: number;
  version: number;
}
interface Check {
  name: string;
  ok: boolean;
  violations: number;
}

export function LabView() {
  const [store, setStore] = useState("DXB-MRN");
  const [stock, setStock] = useState(5);
  const [requests, setRequests] = useState(25);
  const [race, setRace] = useState<{ ok: number; conflict: number; other: number; ms: number; before: Row; after: Row; ids: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [idem, setIdem] = useState<string[]>([]);
  const [report, setReport] = useState<{ ok: boolean; stockRows: number; checks: Check[]; checkedAt: string } | null>(null);

  const say = (s: string) => setLog((l) => [...l.slice(-12), s]);

  async function runRace() {
    setBusy(true);
    setRace(null);
    setLog([]);
    try {
      const cur = await api<{ stock: Row }>(`/stores/${store}/stock/${LAB}`);
      if (!cur.ok) throw new Error("could not read the lab row");
      say(`Read ${store}/${LAB}: on hand ${cur.data.stock.onHand}, reserved ${cur.data.stock.reserved}, version ${cur.data.stock.version}.`);
      const adj = await api<Row & { title?: string }>(`/stores/${store}/stock/${LAB}/adjustments`, {
        method: "POST",
        body: { onHand: cur.data.stock.reserved + stock, expectedVersion: cur.data.stock.version, reason: "consistency lab setup" },
      });
      if (!adj.ok) throw new Error(`setup failed: ${adj.status} ${adj.data.title} (someone else may be running the lab; try again)`);
      say(`Cycle count with expectedVersion=${cur.data.stock.version}: available is now exactly ${adj.data.available} (version ${adj.data.version}).`);
      say(`Firing ${requests} reservations of 1 unit at the same time…`);
      const t0 = performance.now();
      const results = await Promise.all(
        Array.from({ length: requests }, () =>
          api<{ id?: string; code?: string }>("/reservations", { method: "POST", idempotencyKey: uuid(), body: { storeId: store, lines: [{ sku: LAB, qty: 1 }], ttlSeconds: 120 } }),
        ),
      );
      const took = Math.round(performance.now() - t0);
      const after = await api<{ stock: Row }>(`/stores/${store}/stock/${LAB}`);
      const ok = results.filter((r) => r.status === 201);
      const conflict = results.filter((r) => r.status === 409).length;
      setRace({ ok: ok.length, conflict, other: results.length - ok.length - conflict, ms: took, before: adj.data, after: after.data.stock, ids: ok.map((r) => r.data.id!).filter(Boolean) });
      say(`${ok.length} succeeded, ${conflict} got 409 INSUFFICIENT_STOCK, in ${took} ms.`);
    } catch (e) {
      say(`Error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function releaseAll() {
    if (!race) return;
    setBusy(true);
    await Promise.all(race.ids.map((id) => api(`/reservations/${id}/release`, { method: "POST" })));
    const after = await api<{ stock: Row }>(`/stores/${store}/stock/${LAB}`);
    setRace({ ...race, after: after.data.stock, ids: [] });
    say(`Released ${race.ids.length} reservations: available back to ${after.data.stock.available}.`);
    setBusy(false);
  }

  async function runIdempotency() {
    setBusy(true);
    const k = `lab-${uuid()}`;
    const body = { customer: { lat: 25.0772, lng: 55.1391 }, lines: [{ sku: "SNK-CHOC-100", qty: 1 }] };
    const out: string[] = [`Idempotency-Key: ${k}`];
    const a = await api<{ id: string; status: string }>("/orders", { method: "POST", idempotencyKey: k, body });
    out.push(`1st POST → ${a.status}, order ${a.data.id} (${a.data.status}), Idempotent-Replayed: ${a.headers.get("idempotent-replayed") ?? "no"}`);
    const b = await api<{ id: string }>("/orders", { method: "POST", idempotencyKey: k, body });
    out.push(`2nd POST, same key and body → ${b.status}, order ${b.data.id}, Idempotent-Replayed: ${b.headers.get("idempotent-replayed") ?? "no"}`);
    const c = await api<{ code: string }>("/orders", { method: "POST", idempotencyKey: k, body: { ...body, lines: [{ sku: "SNK-CHOC-100", qty: 2 }] } });
    out.push(`3rd POST, same key, different body → ${c.status} ${c.data.code}`);
    const cancel = await api<{ status: string }>(`/orders/${a.data.id}/cancel`, { method: "POST" });
    out.push(`Cleanup: cancel → ${cancel.status === 200 ? "released the reservation" : cancel.status}`);
    setIdem(out);
    setBusy(false);
  }

  async function runReport() {
    setBusy(true);
    const r = await api<typeof report>("/consistency");
    if (r.ok) setReport(r.data);
    setBusy(false);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="1 · Race for the last units" className="lg:row-span-2">
        <div className="grid grid-cols-3 gap-2 text-sm">
          <label>
            <span className="text-xs text-muted">Store</span>
            <select value={store} onChange={(e) => setStore(e.target.value)} className="mt-1 w-full rounded-xl border border-line bg-white px-2 py-2">
              {STORES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label>
            <span className="text-xs text-muted">Units in stock</span>
            <input type="number" min={0} max={50} value={stock} onChange={(e) => setStock(Math.max(0, Math.min(50, Number(e.target.value))))} className="mt-1 w-full rounded-xl border border-line px-2 py-2" />
          </label>
          <label>
            <span className="text-xs text-muted">Parallel requests</span>
            <input type="number" min={1} max={60} value={requests} onChange={(e) => setRequests(Math.max(1, Math.min(60, Number(e.target.value))))} className="mt-1 w-full rounded-xl border border-line px-2 py-2" />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button disabled={busy} onClick={runRace} className="btn btn-primary">Run the race</button>
          {race && race.ids.length > 0 && <button disabled={busy} onClick={releaseAll} className="btn btn-ghost">Release the {race.ids.length} reservations</button>}
        </div>
        {race && (
          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-[#eef7f0] p-3"><div className="text-2xl font-semibold tabular-nums text-good">{race.ok}</div><div className="text-xs text-muted">201 reserved</div></div>
            <div className="rounded-2xl bg-[#ffe9eb] p-3"><div className="text-2xl font-semibold tabular-nums text-bad">{race.conflict}</div><div className="text-xs text-muted">409 insufficient</div></div>
            <div className="rounded-2xl bg-[#f5f5f7] p-3"><div className="text-2xl font-semibold tabular-nums">{race.after.available}</div><div className="text-xs text-muted">available after</div></div>
          </div>
        )}
        {race && (
          <p className={`mt-3 text-sm font-medium ${race.ok <= stock && race.after.available >= 0 ? "text-good" : "text-bad"}`}>
            {race.ok <= stock && race.after.available >= 0 ? `No oversell: ${race.ok} of ${requests} requests got a unit, with ${stock} units in stock.` : "Unexpected result: please report it."}
            {race.other > 0 && <span className="text-warn"> ({race.other} other responses, e.g. rate limited)</span>}
          </p>
        )}
        <ol className="mt-3 space-y-1 text-xs text-muted">{log.map((l, i) => <li key={i}>{l}</li>)}</ol>
        <p className="mt-3 text-[11px] text-muted">
          Each reservation is a conditional update <code>{"{ available: { $gte: qty } }"}</code> inside a transaction that also writes the ledger row and the outbox event. Reservations expire after 120 s if you do not release them.
        </p>
      </Card>
      <Card title="2 · Idempotent retry">
        <button disabled={busy} onClick={runIdempotency} className="btn btn-primary">Send the same order three times</button>
        <ul className="mt-3 space-y-1.5 font-mono text-[11px] leading-relaxed">{idem.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </Card>
      <Card title="3 · Invariant check over the whole database">
        <button disabled={busy} onClick={runReport} className="btn btn-primary">Run GET /api/v1/consistency</button>
        {report && (
          <div className="mt-3 text-sm">
            <p className={`font-medium ${report.ok ? "text-good" : "text-bad"}`}>{report.ok ? "All invariants hold" : "Violations found"} across {report.stockRows} stock rows.</p>
            <ul className="mt-2 space-y-1 text-xs">
              {report.checks.map((c) => <li key={c.name}>{c.ok ? "✓" : "✗"} {c.name} <span className="text-muted">({c.violations} violations)</span></li>)}
            </ul>
          </div>
        )}
      </Card>
    </div>
  );
}
