import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 max-w-3xl text-sm text-muted sm:text-[15px]">{subtitle}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export function Card({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-4 sm:p-5 ${className}`}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "good" | "warn" | "bad" }) {
  const color = tone === "good" ? "text-good" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "text-ink";
  return (
    <div className="card p-4">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tracking-tight tabular-nums ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

const PILL: Record<string, string> = {
  single: "bg-[#e8f3ff] text-accent",
  split: "bg-[#f1ebff] text-[#6e3fd8]",
  partial: "bg-[#fff4e0] text-warn",
  rejected: "bg-[#ffe9eb] text-bad",
  allocated: "bg-[#e8f3ff] text-accent",
  picked: "bg-[#eef7f0] text-good",
  delivered: "bg-[#eef7f0] text-good",
  cancelled: "bg-[#f2f2f5] text-muted",
  expired: "bg-[#fff4e0] text-warn",
  critical: "bg-[#ffe9eb] text-bad",
  warning: "bg-[#fff4e0] text-warn",
  info: "bg-[#e8f3ff] text-accent",
  done: "bg-[#eef7f0] text-good",
  pending: "bg-[#fff4e0] text-warn",
  in_flight: "bg-[#e8f3ff] text-accent",
  dead: "bg-[#ffe9eb] text-bad",
  in_transit: "bg-[#e8f3ff] text-accent",
  received: "bg-[#eef7f0] text-good",
  open: "bg-[#eef7f0] text-good",
  paused: "bg-[#fff4e0] text-warn",
  closed: "bg-[#f2f2f5] text-muted",
};

export function Pill({ value }: { value: string }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${PILL[value] ?? "bg-[#f2f2f5] text-muted"}`}>{value.replace(/_/g, " ")}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">{children}</div>;
}

export function SimulatedNote() {
  return <span className="rounded-full bg-[#fff4e0] px-2 py-0.5 text-[11px] font-medium text-warn">Simulated data</span>;
}

/** Tiny dependency-free line/area chart. */
export function Sparkline({ values, height = 56, color = "var(--accent)" }: { values: (number | null)[]; height?: number; color?: string }) {
  const pts = values.map((v) => v ?? 0);
  if (pts.length < 2) return <div style={{ height }} className="grid place-items-center text-xs text-muted">Collecting data…</div>;
  const max = Math.max(1, ...pts);
  const w = 300;
  const step = w / (pts.length - 1);
  const line = pts.map((v, i) => `${(i * step).toFixed(1)},${(height - 4 - (v / max) * (height - 8)).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img" aria-label="trend">
      <polygon points={`0,${height} ${line} ${w},${height}`} fill={color} opacity={0.08} />
      <polyline points={line} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function timeAgo(iso: string | Date, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}
