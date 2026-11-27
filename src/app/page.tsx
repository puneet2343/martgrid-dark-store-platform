import Link from "next/link";
import { LiveKpis } from "@/components/live-kpis";
import { SITE } from "@/lib/site";
import { DEMO_API_KEY } from "@/lib/config";

const FEATURES = [
  { href: "/orders", title: "Order allocation", text: "Scores every store on ETA, load and distance; splits or falls back to partial fulfilment; stores an explainable decision record per order." },
  { href: "/lab", title: "Inventory without overselling", text: "Stock ledger with guarded atomic updates, reservations with a time-to-live, transactions and idempotency keys. Proven with concurrent tests." },
  { href: "/replenishment", title: "Replenishment and transfers", text: "Forecast per store x SKU, (R, s, S) reorder policy, truck loads from the DC and inter-store transfer recommendations, each with its reason." },
  { href: "/events", title: "Event-driven core", text: "Transactional outbox, at-least-once delivery, idempotent consumers, retries with back-off, a dead-letter queue with replay, and an audit trail." },
  { href: "/metrics", title: "Observability", text: "Request IDs, structured logs, latency histograms (p50/p95/p99) shared across instances, allocation success rate, stock-outs, outbox lag." },
  { href: "/docs/api", title: "REST API", text: "/api/v1 with an OpenAPI 3.1 spec generated from the zod validators, RFC 9457 errors, API keys and rate limiting." },
];

export default function Home() {
  return (
    <div className="space-y-8">
      <section className="card overflow-hidden p-6 sm:p-10">
        <p className="text-sm font-medium text-accent">Case study · backend engineering</p>
        <h1 className="mt-2 max-w-3xl text-3xl font-semibold tracking-tight sm:text-5xl">MartGrid: a dark-store network platform</h1>
        <p className="mt-4 max-w-3xl text-[15px] leading-relaxed text-muted sm:text-lg">
          A case study built for talabat&apos;s DMarts Network Management team. It models eleven dark stores and two distribution centres in Dubai and Abu
          Dhabi, allocates a live stream of simulated orders, keeps stock consistent under concurrency, and plans replenishment. The console is a window
          onto the backend; the interesting parts are the API, the data model and the tests.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link href="/docs/api" className="btn btn-primary">Open the API reference</Link>
          <Link href="/docs/02-architecture" className="btn btn-ghost">Architecture and decisions</Link>
          <Link href="/lab" className="btn btn-ghost">Run the concurrency test</Link>
          <a href={SITE.repo} className="btn btn-ghost" target="_blank" rel="noreferrer">Source on GitHub</a>
        </div>
        <p className="mt-5 text-xs text-muted">Stores, catalogue, demand and orders are simulated. Store locations sit in real neighbourhoods so the map reads naturally.</p>
      </section>

      <LiveKpis />

      <section>
        <h2 className="mb-3 text-lg font-semibold tracking-tight">What the backend does</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <Link key={f.href} href={f.href} className="card group p-5 transition-shadow hover:shadow-[0_6px_24px_rgba(0,0,0,0.06)]">
              <h3 className="font-semibold tracking-tight group-hover:text-accent">{f.title} →</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{f.text}</p>
            </Link>
          ))}
        </div>
      </section>

      <section className="card p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight">Try the API</h2>
        <p className="mt-1 text-sm text-muted">The demo key is public and rate limited per IP. Send the same request twice: the second response carries <code>Idempotent-Replayed: true</code> and the same order id.</p>
        <pre className="mt-3 overflow-x-auto rounded-2xl bg-ink p-4 text-[12.5px] leading-relaxed text-white">{`curl -X POST https://martgrid.vercel.app/api/v1/orders \\
  -H "X-API-Key: ${DEMO_API_KEY}" \\
  -H "Idempotency-Key: my-first-order-0001" \\
  -H "Content-Type: application/json" \\
  -d '{"customer":{"lat":25.0772,"lng":55.1391},"lines":[{"sku":"DAI-MILK-1L","qty":2}]}'`}</pre>
      </section>
    </div>
  );
}
