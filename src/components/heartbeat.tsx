"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

interface Tick {
  ran: boolean;
  placed?: number;
  scenario?: string;
}

/**
 * Keeps the simulated network moving while someone is looking at it. Each open tab asks for a
 * tick every 10 s; the server runs at most one tick per interval across all visitors.
 */
export function Heartbeat() {
  const [last, setLast] = useState<{ at: number; placed: number; ran: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let stopped = false;
    const beat = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await api<Tick>("/simulator/tick", { method: "POST" });
        if (!stopped && r.ok) setLast({ at: Date.now(), placed: r.data.placed ?? 0, ran: r.data.ran });
      } catch {
        /* offline: try again next beat */
      }
    };
    void beat();
    const id = setInterval(beat, 10_000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stopped = true;
      clearInterval(id);
      clearInterval(clock);
    };
  }, []);

  const age = last ? Math.round((now - last.at) / 1000) : null;
  return (
    <div className="hidden items-center gap-2 rounded-full border border-line bg-white px-3 py-1 text-xs text-muted sm:flex" title="Simulated order stream. Ticks are throttled server-side to one per 8 s across all visitors.">
      <span className={`h-2 w-2 rounded-full ${last ? "animate-pulse bg-good" : "bg-line"}`} />
      {last ? <span>Live · simulated · {age}s ago</span> : <span>Connecting…</span>}
    </div>
  );
}
