# 02 · Architecture and decisions

MartGrid is one deployable service: a Next.js 16 app on Vercel whose `/api/v1` route handlers are the backend, plus a small ops console. MongoDB Atlas (free tier, Mumbai region, next to the Vercel functions in `bom1`) is the only datastore. Everything a production system would split into separate services is split into separate modules with clear boundaries, so the seams are visible even though it ships as one unit.

## Layers

```mermaid
flowchart LR
  subgraph Clients
    C1[Ops console<br/>browser]
    C2[API clients<br/>curl, scripts, load test]
    C3[Vercel Cron<br/>daily]
  end
  subgraph Vercel["Vercel functions (bom1)"]
    H[HTTP adapter<br/>route wrapper: auth, rate limit,<br/>zod validation, idempotency,<br/>problem+json, request id, logs, metrics]
    S[Services<br/>orders, inventory, planning,<br/>outbox, simulator, metrics]
    D[Domain<br/>pure TypeScript:<br/>allocation, forecasting,<br/>replenishment, alerts, geo]
  end
  M[(MongoDB Atlas<br/>replica set, ap-south-1)]
  C1 --> H
  C2 --> H
  C3 --> H
  H --> S
  S --> D
  S --> M
```

| Layer | Folder | Rules |
|---|---|---|
| Domain | `src/domain` | Pure functions and types. No I/O, no clock, no randomness unless a seeded generator is passed in. Easy to unit-test and to port (for example to Go). |
| Services | `src/services` | Use cases. Own transactions and invariants. Call the domain for decisions and MongoDB for state. |
| Adapters | `src/adapters/mongo`, `src/adapters/http` | MongoDB client, collections, indexes, transaction helper; the HTTP route wrapper, zod schemas and the OpenAPI generator. |
| Delivery | `src/app/api/v1/**/route.ts` | Thin: each route declares auth, schemas and idempotency, then calls one service function. |
| Console | `src/app/*/page.tsx`, `src/components` | Client components that poll the public API. No privileged access. |

## Request path

```mermaid
sequenceDiagram
  participant Client
  participant Route as Route wrapper
  participant Svc as orders.placeOrder
  participant Engine as domain/allocation
  participant DB as MongoDB
  Client->>Route: POST /api/v1/orders (X-API-Key, Idempotency-Key)
  Route->>DB: rate-limit counter ($inc, fixed window)
  Route->>Route: zod validation
  Route->>DB: insert idempotency record (unique _id)
  Route->>Svc: placeOrder(orderId derived from the key)
  Svc->>DB: read snapshot (stores + stock for the basket)
  Svc->>Engine: allocate(snapshot, request)
  Engine-->>Svc: decision + explanation
  Svc->>DB: transaction: order, store capacity, reservations, ledger rows, outbox events
  Note over Svc,DB: guard fails (stock or capacity changed)?<br/>abort, re-read, re-allocate (max 3 attempts)
  Svc-->>Route: order
  Route->>DB: store response on the idempotency record
  Route-->>Client: 201 + X-Request-Id + rate-limit headers
  Route->>DB: after response: latency histogram, drain 3 outbox deliveries
```

## Architecture decision records

Each record is short: the context, the decision, and what it costs.

### ADR-1: One deployable, modular inside

- **Context.** A case study that must run on free tiers, be easy to review, and still show service boundaries.
- **Decision.** One Next.js app. Bounded contexts (network, inventory, orders, planning, events) are modules that talk through function calls and domain events, not shared mutable state.
- **Consequences.** No network hops between "services", so latency numbers are optimistic compared with a microservice split. The outbox and event types are the contract that would become a topic schema if the modules were split (see ADR-6).

### ADR-2: MongoDB with multi-document transactions

- **Context.** I needed atomic multi-row changes (an order touches several stock rows, a reservation, a store counter and the outbox) on a free managed database reachable from Vercel. The Vercel Marketplace offers a free Atlas cluster.
- **Decision.** MongoDB 8 replica set, every multi-document change inside `session.withTransaction` with snapshot read concern and majority writes. Single-document invariants use guarded `findOneAndUpdate` (see ADR-3).
- **Consequences.** Transactions on MongoDB are slower than single-document writes and give up some throughput under contention (write conflicts are retried by the driver). A relational database (PostgreSQL with `SELECT ... FOR UPDATE` or `UPDATE ... WHERE available >= $1`) would work the same way; the patterns carry over unchanged.

### ADR-3: Guarded atomic updates instead of read-modify-write

- **Context.** The classic overselling bug is "read stock, check it, write stock" with two requests interleaving.
- **Decision.** Every stock change is a single `findOneAndUpdate` whose filter states the precondition, for example `{ _id, available: { $gte: qty } }` with `$inc: { reserved: qty, available: -qty, version: 1 }`. If the filter matches nothing, the business rule failed. No locks, no read-then-write.
- **Consequences.** Correct under any concurrency without application locks. The proof is in [06 · Consistency and concurrency](06-consistency-and-concurrency.md): 200 concurrent reservations against 50 units yield exactly 50.

### ADR-4: Optimistic allocation with re-validation

- **Context.** The engine needs a consistent view of 11 stores to compare them, but locking all of them for every order would serialise the network.
- **Decision.** Allocate on a snapshot without locks, then apply the decision with guarded writes in one transaction. If a guard fails (another order took the stock or the last capacity slot), abort, re-read and re-run the engine, up to three times. Conflicts are recorded on the order.
- **Consequences.** Fast in the common case; under heavy contention for one store, some orders need a second pass. A rejected-after-retries order explains why.

### ADR-5: Idempotency at two levels

- **Context.** Mobile clients and services retry. A retry must not create a second order or add a receipt twice, even if the first attempt crashed halfway.
- **Decision.** (1) An `Idempotency-Key` header is required on every create endpoint; the first request stores a hash of the body and, when done, the response. Retries get the stored response; a different body with the same key is a 422. (2) The key also derives the id of the created resource (order id, reservation id, ledger row key), so if the process dies after the business transaction commits but before the response is saved, the retry hits a unique index and returns the existing resource.
- **Consequences.** Clients must generate keys. Records expire after 24 hours (TTL index).

### ADR-6: Transactional outbox, at-least-once delivery, idempotent consumers

- **Context.** State changes must produce events reliably ("dual write" to a database and a broker can lose or invent events), and talabat describes its own architecture as event-first with choreography.
- **Decision.** Events and one delivery row per subscribed consumer are inserted in the same transaction as the state change. A dispatcher claims due deliveries with an atomic lease, runs the consumer, and on failure schedules a retry with exponential back-off and jitter (5 s, 10 s, 20 s, 40 s) and dead-letters after 5 attempts. Consumers record `(consumer, eventId)` in an inbox collection in the same transaction as their own writes, so redelivery has no effect.
- **Consequences.** Delivery is at-least-once, effects are exactly-once per consumer. Ordering is per-delivery best effort, not guaranteed. On Vercel there is no always-on worker, so the dispatcher runs after write requests (3 deliveries), on each simulator tick and from the daily cron. With Kafka or SQS, a relay would publish from the outbox instead and the consumers would stay the same.

### ADR-7: Reservations expire through an explicit sweep, not a TTL index

- **Context.** A reservation that is never picked must give its stock back.
- **Decision.** Reservations carry `expiresAt`. A sweeper (simulator tick and cron) releases expired ones in a transaction that also updates the stock row, the ledger and, for orders, the order status and store capacity. Commit checks `expiresAt` so an expired hold cannot be used even before the sweep.
- **Consequences.** A MongoDB TTL index would delete the document but not return the units; the sweep costs one query per tick.

### ADR-8: Explainable heuristics before models

- **Context.** Operations teams must trust and override allocation and replenishment decisions.
- **Decision.** A weighted score for allocation, exponential smoothing with a day-of-week index for the forecast, and an (R, s, S) policy for replenishment. Every decision carries its inputs and a sentence explaining it.
- **Consequences.** Easy to audit and test, and a baseline to beat. The research notes ([01](01-market-and-business-research.md)) list where better models would pay off.

### ADR-9: Metrics as shared histograms in the database

- **Context.** Serverless instances come and go; in-memory metrics would be per instance.
- **Decision.** Each request upserts a per-minute, per-route histogram (fixed buckets, Prometheus style) after the response is sent. Percentiles are interpolated within buckets. The same data is exposed as JSON and Prometheus text.
- **Consequences.** One extra write per request, outside the response path. With a real metrics backend (Prometheus, Datadog, OpenTelemetry) this module would be replaced by an exporter.

### ADR-10: Rate limiting in the same datastore

- **Context.** Limits must hold across instances without adding a second datastore.
- **Decision.** Fixed one-minute windows, one atomic upsert per request, TTL-expired counters. The public demo key is limited per IP (120 requests per minute); anonymous reads 300 per minute per IP.
- **Consequences.** Fixed windows allow bursts at window edges. Redis with a token bucket would be the production choice.

### ADR-11: A simulator that only runs when someone is looking

- **Context.** The demo should look alive without paying for an always-on worker or exceeding free-tier limits. Vercel Hobby cron runs at most once a day.
- **Decision.** Open console tabs ask for a tick every 10 s; the server runs at most one tick per 8 s across all visitors (claimed with a conditional update on `lastTickAt`). A tick progresses due orders in event time, receives shipments, expires reservations, places a few Poisson-distributed orders shaped by the hourly demand curve, dispatches replenishment every 3 minutes and drains the outbox. Elapsed time is capped so a long idle gap never produces a burst.
- **Consequences.** The network is quiet when nobody watches. Lead times are compressed in the demo (1 hour of DC lead time becomes 2 minutes) so restocks are visible; the planning maths uses real hours.

### Not built (deliberately)

- Authentication beyond API keys, multi-tenant markets, currency and VAT rules.
- Rider dispatch and routing (the engine uses a road factor and an average speed).
- A Go port of the scoring function. I did not have a Go toolchain on the machine used for this build and did not want to ship code I could not test; see [08](08-dmarts-mapping-and-next-steps.md).
