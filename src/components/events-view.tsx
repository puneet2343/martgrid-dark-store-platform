"use client";

import { useState } from "react";
import { api, usePoll } from "./api";
import { Card, Empty, Pill, Stat, timeAgo } from "./ui";

interface EventRow {
  id: string;
  type: string;
  aggregate: { type: string; id: string };
  payload: Record<string, unknown>;
  occurredAt: string;
  requestId?: string;
  consumers: string[];
}
interface Delivery {
  id: string;
  eventId: string;
  eventType: string;
  consumer: string;
  status: string;
  attempts: number;
  lastError?: string;
  createdAt: string;
  deadAt?: string;
  replays?: number;
}
interface Audit {
  id: string;
  eventType: string;
  summary: string;
  at: string;
}

export function EventsView() {
  const [type, setType] = useState("");
  const { data: ev } = usePoll<{ data: EventRow[]; outbox: { pending: number; done: number; dead: number; oldestPendingAgeSeconds: number } }>(`/events?limit=40${type ? `&type=${type}` : ""}`, 4000);
  const { data: dead, reload: reloadDead } = usePoll<{ data: Delivery[] }>("/events/deliveries?status=dead&limit=30", 6000);
  const { data: retrying } = usePoll<{ data: Delivery[] }>("/events/deliveries?status=pending&limit=15", 6000);
  const { data: audit } = usePoll<{ data: Audit[] }>("/audit?limit=25", 6000);
  const { data: sim, reload: reloadSim } = usePoll<{ webhookFailureRate: number }>("/simulator", 0);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function replay(id: string) {
    const r = await api<{ title?: string }>(`/events/deliveries/${encodeURIComponent(id)}/replay`, { method: "POST" });
    setMsg(r.ok ? "Moved back to pending with a fresh attempt budget; the dispatcher will retry it." : `${r.status}: ${r.data.title}`);
    void reloadDead();
  }

  async function setRate(rate: number) {
    await api("/simulator/chaos", { method: "PUT", body: { webhookFailureRate: rate } });
    void reloadSim();
  }

  const o = ev?.outbox;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Pending deliveries" value={o?.pending ?? "–"} hint={o ? `oldest ${o.oldestPendingAgeSeconds}s` : undefined} />
        <Stat label="Delivered" value={o?.done ?? "–"} tone="good" hint="last 7 days (retention)" />
        <Stat label="Dead letters" value={o?.dead ?? "–"} tone={o && o.dead > 0 ? "warn" : undefined} />
        <div className="card p-4">
          <div className="text-xs font-medium text-muted">Partner-webhook failure injection</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">{sim ? `${Math.round(sim.webhookFailureRate * 100)}%` : "–"}</div>
          <div className="mt-1 flex gap-1">
            {[0, 0.2, 0.5].map((r) => (
              <button key={r} onClick={() => setRate(r)} className={`rounded-full px-2 py-0.5 text-[11px] ${sim?.webhookFailureRate === r ? "bg-ink text-white" : "bg-[#f2f2f5] hover:bg-[#e8e8ed]"}`}>{r * 100}%</button>
            ))}
          </div>
        </div>
      </div>
      {msg && <p className="rounded-xl bg-white px-4 py-2 text-sm">{msg}</p>}
      <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
        <Card
          title="Event stream (outbox)"
          action={
            <select value={type} onChange={(e) => setType(e.target.value)} className="rounded-full border border-line bg-white px-2 py-1 text-xs">
              <option value="">all types</option>
              {["order.placed", "order.rejected", "order.picked", "order.delivered", "order.expired", "stock.reserved", "stock.committed", "stock.low", "stock.depleted", "shipment.dispatched", "shipment.received", "reservation.expired"].map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          }
        >
          <ul className="-mx-2 max-h-[560px] overflow-y-auto">
            {(ev?.data ?? []).map((e) => (
              <li key={e.id}>
                <button onClick={() => setOpen(open === e.id ? null : e.id)} className="row-hover w-full rounded-xl px-2 py-1.5 text-left">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span><span className="font-medium">{e.type}</span> <span className="font-mono text-[11px] text-muted">{e.aggregate.id}</span></span>
                    <span className="shrink-0 text-[11px] text-muted">{timeAgo(e.occurredAt)}</span>
                  </div>
                  {open === e.id && (
                    <pre className="mt-2 overflow-x-auto rounded-xl bg-[#f5f5f7] p-3 text-[11px] leading-relaxed">{JSON.stringify({ id: e.id, requestId: e.requestId, consumers: e.consumers, payload: e.payload }, null, 2)}</pre>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card title="Dead-letter queue">
            {dead && dead.data.length === 0 && <Empty>Empty. Raise the failure rate to see retries and dead letters.</Empty>}
            <ul className="max-h-[300px] space-y-2 overflow-y-auto">
              {(dead?.data ?? []).map((d) => (
                <li key={d.id} className="rounded-xl border border-line p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span><b>{d.eventType}</b> → {d.consumer}</span>
                    <button onClick={() => replay(d.id)} className="btn btn-ghost px-2.5 py-1 text-xs">Replay</button>
                  </div>
                  <div className="mt-1 text-muted">{d.attempts} attempts · {d.lastError}</div>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Waiting for retry">
            <ul className="max-h-[200px] space-y-1.5 overflow-y-auto text-xs">
              {(retrying?.data ?? []).filter((d) => d.attempts > 0).map((d) => (
                <li key={d.id} className="flex justify-between gap-2"><span>{d.eventType} → {d.consumer}</span><span className="text-muted"><Pill value="pending" /> attempt {d.attempts}</span></li>
              ))}
              {retrying && retrying.data.filter((d) => d.attempts > 0).length === 0 && <li className="text-muted">Nothing is being retried.</li>}
            </ul>
          </Card>
          <Card title="Audit trail">
            <ul className="max-h-[300px] space-y-1.5 overflow-y-auto text-xs">
              {(audit?.data ?? []).map((a) => (
                <li key={a.id} className="border-b border-line/60 pb-1.5"><span className="text-muted">{timeAgo(a.at)} · </span>{a.summary}</li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
