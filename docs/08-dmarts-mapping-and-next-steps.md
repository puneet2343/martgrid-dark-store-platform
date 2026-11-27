# 08 · Mapping to the DMarts Network Management role, and what I would build next

The job post describes a new domain in the Dubai tech hub that brings "intelligence to how that network operates: predicting demand, optimising stock movement, and catching problems before they surface", across 860+ dark stores and 31 distribution centres. This page maps that sentence, and the qualifications listed, to what MartGrid does. It is a case study on simulated data; nothing here claims to know how talabat's systems work internally.

## The team's three themes

| Theme from the post | In MartGrid | Where |
|---|---|---|
| **Predicting demand** | Per store x SKU daily forecast: exponential smoothing on a de-seasonalised series, day-of-week index, scenario multiplier for Ramadan and weekend peaks. Every forecast is backtested (WAPE and bias on the last 7 days). Hourly demand curves for normal days and Ramadan (pre-iftar peak, suhoor tail). | `domain/forecasting.ts`, `domain/demand.ts`, `GET /forecast` |
| **Optimising stock movement** | (R, s, S) policy per store x SKU with safety stock from forecast error and DC lead time; suggestions rounded to case packs and capped by shelf space; per-store truck loads ordered by urgency; inter-store transfer recommendations when a store will run out before the next DC delivery and a neighbour in the same city is overstocked. Transfers and DC runs are executed through idempotent, transactional APIs that keep "in transit" exact. | `domain/replenishment.ts`, `services/planning.ts`, `GET /replenishment/plan`, `POST /shipments/*` |
| **Catching problems before they surface** | Alert rules for stock-outs, projected stock-outs (hours of cover vs time to next delivery), demand spikes vs the hourly curve, store overload, allocation failure rate and dead letters. A live invariant check over the whole stock ledger. Latency and outbox-lag metrics. | `domain/alerts.ts`, `GET /alerts`, `GET /consistency`, `GET /metrics` |

And underneath all three: an **order-to-store allocation engine** that decides which store serves each order using ETA, load, distance and stock, and records why. Allocation is where forecasting and stock movement meet the customer promise.

## The qualifications

| Asked for | Evidence in this repository |
|---|---|
| Foundational software engineering | Layered design: pure domain, services that own invariants, thin adapters. Strict TypeScript, ESLint, typed persistence model. [02](02-architecture.md) |
| Automated testing, end-to-end quality | 54 tests: unit tests for the engine and planning maths, integration tests on a real MongoDB replica set (concurrency, idempotency, outbox, expiry), HTTP tests through the real route handlers. CI runs type-check, lint and tests on every push. A load test with committed results. [06](06-consistency-and-concurrency.md), [07](07-load-test-results.md) |
| Distributed systems basics: event-driven | Transactional outbox, at-least-once delivery with leases, idempotent consumers, exponential back-off, dead-letter queue with replay, audit trail, failure injection. |
| Distributed systems basics: RESTful services | Versioned `/api/v1`, OpenAPI 3.1 generated from validators, RFC 9457 errors with stable codes, idempotency keys, ETags and `If-Match`, rate limits with standard headers, request ids. [03](03-api-reference.md) |
| Distributed systems basics: microservices | Bounded contexts as modules with an event contract between them; ADR-1 explains why they ship as one unit here and what would change if split. |
| Relational and non-relational databases | MongoDB with multi-document ACID transactions, guarded atomic updates, optimistic concurrency, unique and TTL indexes, snapshot reads. The same patterns map one-to-one to PostgreSQL (`UPDATE ... WHERE available >= $1`, `SELECT ... FOR UPDATE`, unique constraints). |
| Cloud platforms | Deployed on Vercel functions (Mumbai) with MongoDB Atlas, provisioned through the Vercel Marketplace; secrets in environment variables; scheduled job via Vercel Cron. My day job adds AWS Lambda, DynamoDB, S3, SES and EventBridge. |
| .NET, Go or C# preferred | Written in TypeScript, which I use daily. The engine is a pure function with no dependencies, written to be ported; a Go port is first on the list below. I also work in Python and some Java. |
| Product-minded engineer | The research notes ([01](01-market-and-business-research.md)) start from talabat's published numbers and the operational problems of a dark-store network; every decision in the system carries a human-readable reason that an operations user could act on. |

## What I would build next

In order of value for a real DMarts network, not of effort:

1. **Go allocation service.** Port `domain/allocation.ts` to Go behind the same request/response contract, and run both implementations against a shared fixture set in CI until they agree on every decision. I did not do it in this build because I had no Go toolchain on the machine and did not want to ship code I could not test.
2. **Real message broker.** Replace the in-database dispatcher with a relay that publishes the outbox to Kafka (or SQS/SNS), keyed by aggregate id for per-order ordering, with a schema registry for event versions. Consumers and the inbox pattern stay as they are.
3. **Hourly forecasts and better models.** Forecast per store x SKU x hour, add calendar features (Ramadan by date, Eid, paydays, school terms, heat), measure WAPE per category, and only then try gradient-boosted or hierarchical models against the baseline.
4. **Expiry and FEFO.** Batch and expiry date on receipts, first-expired-first-out reservations, markdown and write-off events, waste as a first-class metric.
5. **Stock accuracy loop.** Cycle-count scheduling driven by risk (high velocity, recent adjustments), drift alerts when counted stock differs from system stock, shrinkage reporting per store.
6. **Allocation that learns.** Road-network travel times, live rider supply, and weights tuned on outcomes (late deliveries, cancellations, picker idle time); include post-order stock-out risk in the score.
7. **Network design tools.** "What if" runs over history: add a store, move a zone boundary, change a DC wave, and see coverage, ETA and stock-out impact before doing it for real.
8. **Multi-market configuration.** Currency, VAT-inclusive pricing, catalogue language and regulatory rules (such as fee caps) as per-market configuration.
9. **Production hardening.** OpenTelemetry tracing across request, transaction and consumer; Redis token-bucket rate limits; per-client API keys with scopes; archival of the ledger instead of TTL deletion; contract tests for the event schemas.
