# MartGrid: a dark-store network platform

**A case study built for talabat's DMarts Network Management team** by Puneet Shukla. It is not affiliated with talabat, and every store, SKU, stock level and order in it is simulated.

- **Live:** https://martgrid.vercel.app
- **API reference (interactive):** https://martgrid.vercel.app/docs/api
- **One-page summary:** [docs/case-study.pdf](docs/case-study.pdf)

MartGrid is the backend of a quick-commerce dark-store network: eleven simulated stores and two distribution centres in Dubai and Abu Dhabi. It allocates a live stream of orders to stores, keeps stock correct under concurrent load, forecasts demand, plans replenishment and transfers, and publishes every change as a domain event. The ops console shows it running; the API, data model, tests and load-test results are the point.

## What it does

| Capability | How |
|---|---|
| **Order allocation** | Scores every store on ETA (prep queue + travel), load and distance against the delivery promise; falls back to a two-store split or partial fulfilment; stores an explainable decision record per order (every store's score or rejection reasons). |
| **Inventory without overselling** | Append-only stock ledger; reservations with a time-to-live; guarded atomic updates (`available >= qty`) inside multi-document transactions; optimistic concurrency on versions; idempotency keys on every create. Proven by concurrent tests and a load test. |
| **Replenishment and transfers** | Per store x SKU forecast (exponential smoothing x day-of-week x Ramadan/weekend multiplier, backtested), (R, s, S) reorder policy, DC truck loads by urgency, inter-store transfer recommendations, transactional dispatch and receipt. |
| **Event-driven core** | Transactional outbox, at-least-once delivery with leases, idempotent consumers (inbox), exponential back-off, dead-letter queue with replay, audit trail, failure injection. |
| **API** | `/api/v1`, OpenAPI 3.1 generated from the zod validators, RFC 9457 errors with stable codes, API keys, distributed rate limiting, request ids, structured JSON logs. |
| **Observability** | Latency histograms shared across serverless instances (p50/p95/p99 per route), allocation success rate, stock-outs, outbox lag, a live invariant check, Prometheus output, alert rules. |
| **Simulator** | Poisson order arrivals shaped by Gulf hourly demand curves (including a Ramadan iftar peak), driven by open console tabs and a daily cron, globally throttled to stay inside free tiers. |

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    UI[Ops console]
    API[API clients / load test]
    CRON[Vercel Cron]
  end
  subgraph App["Next.js 16 on Vercel functions (bom1)"]
    HTTP[HTTP adapter<br/>auth · rate limit · zod · idempotency<br/>problem+json · request id · metrics]
    SVC[Services<br/>orders · inventory · planning<br/>outbox · simulator · metrics]
    DOM[Domain, pure TS<br/>allocation · forecasting<br/>replenishment · alerts]
    DISP[Outbox dispatcher<br/>leases · retries · DLQ]
  end
  DB[(MongoDB Atlas<br/>replica set)]
  UI --> HTTP
  API --> HTTP
  CRON --> HTTP
  HTTP --> SVC --> DOM
  SVC -->|transactions| DB
  DISP -->|claim deliveries| DB
  DISP --> C1[audit-trail]
  DISP --> C2[ops-projections]
  DISP --> C3[partner-webhook<br/>simulated, flaky]
```

Details and the decision records: [docs/02-architecture.md](docs/02-architecture.md).

## Results

- **Tests:** 54 passing (unit, integration on a real MongoDB replica set, and HTTP through the route handlers). Evidence: [docs/evidence/test-run.txt](docs/evidence/test-run.txt).
- **Concurrency:** 200 concurrent reservations for 50 units produce exactly 50 successes and 150 `409 INSUFFICIENT_STOCK`; the ledger replays to the stock row; duplicate requests with the same idempotency key create one order.
- **Load test** (autocannon, 10 connections, 20 s per scenario, one laptop running client, server and database): allocation preview 518 req/s (p99 29 ms); order placement 38 req/s with events delivered in the request path, 174 req/s (p99 211 ms) with delivery moved out of it; 300 of 300 units reserved on one contended stock row with zero oversell. The engine itself takes 0.04 ms per order. Details and the bottleneck this found: [docs/07-load-test-results.md](docs/07-load-test-results.md).

## Run it

```bash
npm ci
npm run db:local                       # throwaway MongoDB replica set, no install needed
MONGODB_URI="mongodb://127.0.0.1:27027/?replicaSet=rs0" ADMIN_API_KEY=dev-admin npm run dev
npm test                               # 54 tests
```

Try the API (the demo key is public and rate limited):

```bash
curl -X POST https://martgrid.vercel.app/api/v1/orders \
  -H "X-API-Key: mg_demo_2026_public" -H "Idempotency-Key: my-first-order-0001" \
  -H "Content-Type: application/json" \
  -d '{"customer":{"lat":25.0772,"lng":55.1391},"lines":[{"sku":"DAI-MILK-1L","qty":2}]}'
```

Send it twice: the second response has `Idempotent-Replayed: true` and the same order id.

## Documentation

| Document | What is in it |
|---|---|
| [01 · Market and business research](docs/01-market-and-business-research.md) | talabat's disclosed numbers, the DMart network, and the engineering problems of dark stores. |
| [02 · Architecture and decisions](docs/02-architecture.md) | Layers, request path, 11 ADRs. |
| [03 · API reference](docs/03-api-reference.md) | Conventions, error codes, every endpoint. |
| [04 · Data model](docs/04-data-model.md) | Collections, invariants, indexes, retention. |
| [05 · Allocation algorithm](docs/05-allocation-algorithm.md) | Scoring, split and partial logic, worked examples from the real engine. |
| [06 · Consistency and concurrency](docs/06-consistency-and-concurrency.md) | Ten guarantees and the tests that prove them. |
| [07 · Load-test results](docs/07-load-test-results.md) | Throughput and latency per scenario, and what profiling changed. |
| [08 · Mapping to DMarts needs, what I would build next](docs/08-dmarts-mapping-and-next-steps.md) | The role's themes and qualifications against this repository. |
| [09 · Runbook](docs/09-runbook.md) | Run, deploy, observe, handle incidents. |

The same files are rendered at https://martgrid.vercel.app/docs.

## Stack

TypeScript (strict), Next.js 16 route handlers, MongoDB 8 (Atlas, via the Vercel Marketplace), zod 4, Vitest with mongodb-memory-server, autocannon, Leaflet, Tailwind CSS 4. Deployed on Vercel; CI on GitHub Actions.

## About the data

Stores sit in real neighbourhoods (Dubai Marina, JVC, Al Barsha, Business Bay, Jumeirah, Deira, Mirdif, Silicon Oasis, Al Reem Island, Al Khalidiyah, Khalifa City) so the map reads naturally, but the stores, zones, capacities, catalogue, prices, demand and orders are invented. Market figures in doc 01 come from talabat's public investor materials and are cited there.
