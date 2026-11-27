"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, LayerGroup } from "leaflet";
import "leaflet/dist/leaflet.css";
import { api, usePoll } from "./api";
import { Card, Pill } from "./ui";

export interface StoreRow {
  id: string;
  name: string;
  city: string;
  area: string;
  location: { lat: number; lng: number };
  zone: { lat: number; lng: number }[];
  status: "open" | "paused";
  openNow: boolean;
  activeOrders: number;
  maxConcurrentOrders: number;
  loadRatio: number;
  pickCapacityPerHour: number;
  version: number;
  dcId: string;
  stock: { availableUnits: number; inTransitUnits: number; skusOutOfStock: number; skusBelowReorderPoint: number; skus: number };
}

interface Dc {
  id: string;
  name: string;
  location: { lat: number; lng: number };
  leadTimeHours: number;
}

const loadColor = (r: number, open: boolean) => (!open ? "#8e8e93" : r >= 0.85 ? "#d70015" : r >= 0.6 ? "#c77700" : "#1f9d55");

export function NetworkView() {
  const { data, reload } = usePoll<{ data: StoreRow[] }>("/stores", 6000);
  const { data: dcs } = usePoll<{ data: Dc[] }>("/distribution-centres", 0);
  const [selected, setSelected] = useState<string>("DXB-MRN");
  const [city, setCity] = useState<"Dubai" | "Abu Dhabi">("Dubai");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const layer = useRef<LayerGroup | null>(null);
  const L = useRef<typeof import("leaflet") | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const leaflet = await import("leaflet");
      if (cancelled || !mapEl.current || map.current) return;
      L.current = leaflet;
      map.current = leaflet.map(mapEl.current, { zoomControl: true, scrollWheelZoom: false }).setView([25.15, 55.27], 11);
      leaflet
        .tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
          maxZoom: 19,
        })
        .addTo(map.current);
      layer.current = leaflet.layerGroup().addTo(map.current);
    })();
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!map.current) return;
    map.current.setView(city === "Dubai" ? [25.15, 55.27] : [24.45, 54.47], 11);
  }, [city]);

  useEffect(() => {
    const leaflet = L.current;
    if (!leaflet || !layer.current || !data) return;
    layer.current.clearLayers();
    for (const s of data.data) {
      const color = loadColor(s.loadRatio, s.openNow);
      leaflet
        .polygon(s.zone.map((p) => [p.lat, p.lng] as [number, number]), { color, weight: selected === s.id ? 2.5 : 1, fillOpacity: selected === s.id ? 0.16 : 0.07 })
        .on("click", () => setSelected(s.id))
        .addTo(layer.current);
      leaflet
        .circleMarker([s.location.lat, s.location.lng], { radius: 8, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1 })
        .bindTooltip(`${s.name} · ${s.activeOrders}/${s.maxConcurrentOrders} open orders`)
        .on("click", () => setSelected(s.id))
        .addTo(layer.current);
    }
    for (const d of dcs?.data ?? []) {
      leaflet
        .marker([d.location.lat, d.location.lng], {
          icon: leaflet.divIcon({ className: "", iconSize: [30, 18], iconAnchor: [15, 9], html: '<div style="background:#1d1d1f;color:#fff;font:600 10px Inter,sans-serif;padding:3px 6px;border-radius:6px;white-space:nowrap">DC</div>' }),
        })
        .bindTooltip(`${d.name} · lead time ${d.leadTimeHours} h`)
        .addTo(layer.current);
    }
  }, [data, dcs, selected]);

  const stores = data?.data ?? [];
  const s = stores.find((x) => x.id === selected);

  async function toggle(store: StoreRow) {
    setBusy(true);
    setMsg(null);
    const r = await api<StoreRow & { title?: string }>(`/stores/${store.id}`, {
      method: "PATCH",
      body: { status: store.status === "open" ? "paused" : "open" },
      headers: { "if-match": `"${store.version}"` },
    });
    setBusy(false);
    setMsg(r.ok ? `${store.name} is now ${r.data.status} (version ${r.data.version}).` : `${r.status}: ${r.data.title}`);
    void reload();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
      <div className="card relative self-start overflow-hidden p-0">
        <div className="absolute right-3 top-3 z-[500] flex gap-1 rounded-full border border-line bg-white/90 p-1 backdrop-blur">
          {(["Dubai", "Abu Dhabi"] as const).map((c) => (
            <button key={c} onClick={() => setCity(c)} className={`rounded-full px-3 py-1 text-xs font-medium ${city === c ? "bg-ink text-white" : "text-muted hover:text-ink"}`}>
              {c}
            </button>
          ))}
        </div>
        <div ref={mapEl} className="h-[420px] w-full sm:h-[560px]" />
        <div className="flex flex-wrap gap-3 border-t border-line px-4 py-2 text-xs text-muted">
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-good" /> under 60% load</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-warn" /> 60-85%</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-bad" /> over 85%</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-[#8e8e93]" /> closed or paused</span>
        </div>
      </div>
      <div className="space-y-4">
        {s && (
          <Card title={s.name} action={<Pill value={s.openNow ? "open" : s.status === "paused" ? "paused" : "closed"} />}>
            <dl className="grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-muted">Store id</dt><dd className="font-mono text-xs">{s.id}</dd>
              <dt className="text-muted">Area</dt><dd>{s.area}, {s.city}</dd>
              <dt className="text-muted">Open orders</dt><dd className="tabular-nums">{s.activeOrders} / {s.maxConcurrentOrders}</dd>
              <dt className="text-muted">Pick capacity</dt><dd className="tabular-nums">{s.pickCapacityPerHour} orders/h</dd>
              <dt className="text-muted">Units available</dt><dd className="tabular-nums">{s.stock.availableUnits}</dd>
              <dt className="text-muted">In transit</dt><dd className="tabular-nums">{s.stock.inTransitUnits}</dd>
              <dt className="text-muted">SKUs out</dt><dd className="tabular-nums">{s.stock.skusOutOfStock} of {s.stock.skus}</dd>
              <dt className="text-muted">Below reorder pt</dt><dd className="tabular-nums">{s.stock.skusBelowReorderPoint}</dd>
              <dt className="text-muted">Version</dt><dd className="tabular-nums">{s.version}</dd>
            </dl>
            <button disabled={busy} onClick={() => toggle(s)} className="btn btn-ghost mt-4 w-full justify-center">
              {s.status === "open" ? "Pause store (new orders reroute)" : "Resume store"}
            </button>
            <p className="mt-2 text-xs text-muted">Sent with <code>If-Match: &quot;{s.version}&quot;</code>. A stale version gets 409 VERSION_CONFLICT.</p>
            {msg && <p className="mt-2 text-xs">{msg}</p>}
          </Card>
        )}
        <Card title="All stores">
          <ul className="-mx-2 max-h-[300px] overflow-y-auto">
            {stores.map((x) => (
              <li key={x.id}>
                <button onClick={() => setSelected(x.id)} className={`row-hover flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-left text-sm ${x.id === selected ? "bg-[#f2f2f5]" : ""}`}>
                  <span className="flex items-center gap-2">
                    <i className="h-2 w-2 rounded-full" style={{ background: loadColor(x.loadRatio, x.openNow) }} />
                    {x.name}
                  </span>
                  <span className="tabular-nums text-xs text-muted">{Math.round(x.loadRatio * 100)}%</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
