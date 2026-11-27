"use client";

import { useState } from "react";
import { usePoll } from "./api";
import { Card, Empty, Pill, timeAgo } from "./ui";

interface Heatmap {
  metric: string;
  stores: string[];
  categories: string[];
  cells: { storeId: string; category: string; fill: number | null; skus: number; outOfStock: number; belowReorderPoint: number }[];
}
interface StockRow {
  id: string;
  sku: string;
  onHand: number;
  reserved: number;
  available: number;
  inTransit: number;
  reorderPoint: number;
  orderUpTo: number;
  version: number;
}
interface Movement {
  id: string;
  type: string;
  qty: number;
  after: { onHand: number; reserved: number; available: number; inTransit: number };
  version: number;
  reason?: string;
  ref?: { orderId?: string; reservationId?: string; shipmentId?: string };
  at: string;
}
interface Alerts {
  alerts: { key: string; severity: string; title: string; detail: string; type: string }[];
}

function cellColor(fill: number | null) {
  if (fill == null) return "#f2f2f5";
  if (fill < 0.25) return "#ffd6d9";
  if (fill < 0.5) return "#ffe8c2";
  if (fill < 0.8) return "#e3f1e7";
  return "#bfe3c9";
}

export function InventoryView() {
  const { data: heat } = usePoll<Heatmap>("/inventory/heatmap", 10000);
  const { data: alerts } = usePoll<Alerts>("/alerts", 12000);
  const [store, setStore] = useState("DXB-MRN");
  const [sku, setSku] = useState<string | null>(null);
  const { data: stock } = usePoll<{ data: StockRow[] }>(`/stores/${store}/stock`, 8000);
  const { data: detail } = usePoll<{ stock: StockRow; movements: Movement[] }>(sku ? `/stores/${store}/stock/${sku}` : null, 8000);

  return (
    <div className="space-y-4">
      <Card title="Stock health heatmap" action={<span className="hidden text-xs text-muted sm:inline">available / order-up-to level, mean per category</span>}>
        {heat ? (
          <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[820px] border-separate border-spacing-1 text-xs">
              <thead>
                <tr>
                  <th className="sticky left-0 bg-white text-left font-medium text-muted">Store</th>
                  {heat.categories.map((c) => <th key={c} className="px-1 text-center font-medium text-muted">{c}</th>)}
                </tr>
              </thead>
              <tbody>
                {heat.stores.map((s) => (
                  <tr key={s}>
                    <td className="sticky left-0 bg-white pr-2 font-mono text-[11px]">
                      <button onClick={() => { setStore(s); setSku(null); }} className={`rounded px-1 hover:text-accent ${s === store ? "font-bold text-accent" : ""}`}>{s}</button>
                    </td>
                    {heat.categories.map((c) => {
                      const cell = heat.cells.find((x) => x.storeId === s && x.category === c)!;
                      return (
                        <td key={c}>
                          <button
                            onClick={() => { setStore(s); setSku(null); }}
                            title={`${s} · ${c}: ${cell.fill != null ? Math.round(cell.fill * 100) : "–"}% · ${cell.outOfStock} out of stock · ${cell.belowReorderPoint} below reorder point`}
                            className="h-8 w-full rounded-md text-[11px] tabular-nums transition-transform hover:scale-[1.06]"
                            style={{ background: cellColor(cell.fill) }}
                          >
                            {cell.fill != null ? Math.round(cell.fill * 100) : "–"}
                            {cell.outOfStock > 0 && <span className="ml-0.5 text-bad">•</span>}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-muted">Red dot: at least one SKU in that category is out of stock. Click a store to see its rows.</p>
          </div>
        ) : (
          <Empty>Loading…</Empty>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
        <Card title={`Stock rows · ${store}`}>
          <div className="-mx-4 max-h-[520px] overflow-auto sm:mx-0">
            <table className="w-full min-w-[560px] text-left text-xs">
              <thead className="sticky top-0 bg-white text-muted">
                <tr className="border-b border-line">
                  <th className="px-2 py-1.5 font-medium">SKU</th>
                  <th className="px-2 py-1.5 text-right font-medium">On hand</th>
                  <th className="px-2 py-1.5 text-right font-medium">Reserved</th>
                  <th className="px-2 py-1.5 text-right font-medium">Available</th>
                  <th className="px-2 py-1.5 text-right font-medium">In transit</th>
                  <th className="px-2 py-1.5 text-right font-medium">Reorder pt</th>
                  <th className="px-2 py-1.5 text-right font-medium">v</th>
                </tr>
              </thead>
              <tbody>
                {(stock?.data ?? []).map((r) => (
                  <tr key={r.id} onClick={() => setSku(r.sku)} className={`row-hover cursor-pointer border-b border-line/60 ${sku === r.sku ? "bg-[#e8f3ff]" : ""}`}>
                    <td className="px-2 py-1.5 font-mono text-[11px]">{r.sku}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{r.onHand}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{r.reserved}</td>
                    <td className={`px-2 py-1.5 text-right font-medium tabular-nums ${r.available <= 0 ? "text-bad" : r.available + r.inTransit <= r.reorderPoint ? "text-warn" : ""}`}>{r.available}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{r.inTransit}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-muted">{r.reorderPoint}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-muted">{r.version}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <div className="space-y-4">
          <Card title={sku ? `Ledger · ${sku}` : "Ledger"}>
            {!sku && <Empty>Click a stock row to see its append-only ledger.</Empty>}
            {detail && sku && (
              <ul className="max-h-[300px] space-y-1.5 overflow-y-auto text-xs">
                {detail.movements.map((m) => (
                  <li key={m.id} className="flex items-start justify-between gap-2 border-b border-line/60 pb-1.5">
                    <div>
                      <span className="font-medium">v{m.version} {m.type}</span> <span className="tabular-nums">{m.qty > 0 && m.type !== "adjust" ? m.qty : m.qty}</span>
                      <div className="text-muted">
                        after: on hand {m.after.onHand} · reserved {m.after.reserved} · available {m.after.available}
                        {m.after.inTransit ? ` · in transit ${m.after.inTransit}` : ""}
                      </div>
                      {(m.ref?.orderId || m.reason) && <div className="truncate text-muted">{m.ref?.orderId ?? m.reason}</div>}
                    </div>
                    <span className="shrink-0 text-muted">{timeAgo(m.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Alerts">
            <ul className="max-h-[260px] space-y-2 overflow-y-auto text-sm">
              {(alerts?.alerts ?? []).slice(0, 30).map((a) => (
                <li key={a.key}>
                  <div className="flex items-start gap-2"><Pill value={a.severity} /><span className="leading-snug">{a.title}</span></div>
                  <p className="ml-1 mt-0.5 text-xs text-muted">{a.detail}</p>
                </li>
              ))}
              {alerts && alerts.alerts.length === 0 && <li className="text-muted">No alerts.</li>}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
