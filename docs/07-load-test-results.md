# 07 · Load-test results

Script: `scripts/loadtest.ts` (autocannon). Raw results: [`loadtest/results/`](https://github.com/puneet2343/martgrid-dark-store-platform/tree/main/loadtest/results). Re-run with:

```bash
npm run db:local
MONGODB_URI="mongodb://127.0.0.1:27027/?replicaSet=rs0" ADMIN_API_KEY=dev-admin npm run build && npm start
BASE_URL=http://localhost:3000 API_KEY=dev-admin LABEL=my-run npm run loadtest
```

## Setup and caveats

- **Where:** one Windows laptop (12 logical cores, 17 GB RAM) running everything at once: `next start` (one Node process), a single-node MongoDB 8 replica set (`mongodb-memory-server`, WiredTiger, journaled majority commits), and autocannon. Client, server and database compete for the same CPU, so these numbers are a floor for the code, not a capacity estimate for production.
- **Load:** 10 concurrent connections, 20 seconds per scenario, scenarios run one after another on a freshly seeded database. The admin key is used so the rate limiter counts but does not reject.
- **Latency** below is end-to-end as seen by the client. Server-side percentiles from the app's own histograms are listed separately.
- **Data** is the simulated network. Customers are spread over six Dubai neighbourhoods.

## Scenarios

| Scenario | What one request does |
|---|---|
| `read-stores` | `GET /stores`: rate-limit upsert, store list, aggregation over 539 stock rows, metrics upsert after the response. |
| `allocate-preview` | `POST /allocations/preview`: snapshot read and the allocation engine, no writes. |
| `place-orders` | `POST /orders` with a fresh `Idempotency-Key`: idempotency record, snapshot, engine, transaction (order, store capacity, reservations, ledger rows, outbox events), stored response. A background "picker" in the script picks allocated orders during the run so store capacity is freed. |
| `hot-sku-race` | `POST /reservations` for 1 unit of the same SKU at the same store from every connection: worst-case contention on one stock row. 300 units are offered; afterwards the script checks for overselling and runs the consistency report. |

## Results (final code, default configuration)

`OUTBOX_INLINE_DRAIN=3`: after each write request, the same function instance delivers up to 3 outbox events.

| Scenario | Requests | Req/s | p50 ms | p90 ms | p99 ms | Max ms | Responses |
|---|---|---|---|---|---|---|---|
| read-stores | 7,173 | 358.7 | 25 | 37 | 48 | 229 | all 2xx |
| allocate-preview | 10,368 | 518.4 | 18 | 22 | 29 | 75 | all 2xx |
| place-orders | 765 | 38.3 | 192 | 429 | 1,297 | 2,382 | all 2xx (271 allocated, 503 rejected by the engine) |
| hot-sku-race | 1,372 | 68.6 | 31 | 90 | 3,219 | 8,023 | 299 x 201, 1,073 x 409 |

- **Oversold:** no. 300 of 300 units reserved, `available` ended at 0, consistency report clean. (One 201 was still in flight when autocannon stopped the clock, which is why the client counted 299.)
- **Engine time** (`computeMs` on 500 orders): **p50 0.036 ms, p95 0.062 ms**. The engine is not the cost; the database work around it is.
- **5xx:** none in any scenario.

## The bottleneck the load test found

The first run showed `place-orders` at about 34 req/s with a p50 near 290 ms, even for orders the engine rejected, which do much less work. The common factor was the outbox drain I had put after every write request: up to 10 deliveries, each one its own consumer transaction, running in the same process and competing for the same database. I made the drain size configurable and measured both settings on the same code:

| Scenario | Inline drain = 3 (default) | Inline drain = 0 | Change |
|---|---|---|---|
| place-orders req/s | 38.3 | **173.9** | 4.5x |
| place-orders p50 / p99 | 192 / 1,297 ms | **40 / 211 ms** | |
| hot-sku-race req/s | 68.6 | **269.6** | 3.9x |
| hot-sku-race p99 | 3,219 ms | **87 ms** | |
| Outbox backlog after the run | 12 pending | **10,236 pending** | |
| read-stores, allocate-preview | unchanged | unchanged | reads do not drain |

Raw files: `loadtest/results/local-laptop.json` and `loadtest/results/local-laptop-inline-drain-off.json`.

**Reading it.** Without the inline drain the write path is 4-5 times faster, but nothing delivers events while the burst lasts, so the backlog grows by about 3 events per order. With the drain, events keep up (12 pending at the end) and writes pay for it. On Vercel there is no always-on worker to take that job, so the default stays at 3 for the live demo, whose real traffic is a few orders per minute. In production the answer is to move delivery out of the request path entirely: a dedicated consumer process (or a Kafka relay) reading the outbox, scaled separately. That is the first infrastructure item in [08](08-dmarts-mapping-and-next-steps.md).

## Why most load-test orders were rejected

Each simulated store accepts 10-18 open orders. Ten connections firing orders as fast as they can at six Dubai neighbourhoods fill those slots within seconds. The script's picker frees slots, but picks are themselves transactions on the same hot rows (p50 1.25 s under this load), so it falls behind. The engine then correctly answers "every store that covers this location is at capacity" or "no store can deliver within the promised time" (the queue pushes prep time past the 30-minute promise). These are valid, stored outcomes with reasons, returned as 200. A real network would add picking capacity or widen promises at peak; the alert rules flag the overload.

## Server-side view

The app's own histograms (written after each response) for the default run:

| Route | Count | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|
| POST /allocations/preview | 10,378 | 17.5 | 24.4 | 25.0 |
| GET /stores | 7,183 | 19.8 | 44.8 | 49.1 |
| POST /reservations | 1,383 | 35.8 | 442.8 | 3,531.9 |
| POST /orders | 775 | 195.6 | 661.0 | 1,604.2 |

Percentiles are interpolated inside fixed buckets (5, 10, 25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 2000, 5000 ms), so they carry bucket-sized error.

## What I would change for higher write throughput

1. Deliver events outside the request path (see above).
2. Shard the hot `activeOrders` counter per store (or keep it in Redis with a reconciliation job): every order and pick at a store writes the same document, so transactions on one store serialise.
3. Batch the consumer inbox and projection writes (one transaction per batch of events instead of per event).
4. Keep `GET /stores` stock summaries in a read model updated by events instead of aggregating 539 rows per request.

## Production

The live deployment runs on free tiers (Vercel Hobby functions in `bom1`, MongoDB Atlas M0 with its shared-cluster throughput limits), so it was not load-tested hard. A light functional check over the internet is recorded below.

Run on 27 November 2026 from a laptop in India against https://martgrid.vercel.app (`loadtest/results/production-vercel-bom1-light.json`): **4 connections, 10 s per scenario**, admin key.

| Scenario | Requests | Req/s | p50 ms | p90 ms | p99 ms | Responses |
|---|---|---|---|---|---|---|
| read-stores | 252 | 25.2 | 42 | 754 | 809 | all 2xx |
| allocate-preview | 249 | 24.9 | 40 | 765 | 818 | all 2xx |
| place-orders | 18 | 1.8 | 1,977 | 3,971 | 3,984 | all 2xx |
| hot-sku-race | 32 | 3.2 | 1,011 | 1,977 | 2,021 | all 2xx; 33 of 100 units reserved; consistency clean |

Server-side medians from the app's own histograms: **GET /stores 9.1 ms, allocation preview 8.1 ms**, POST /orders 1,500 ms, POST /reservations 1,667 ms. The database ping from the function is about 1.4 ms (same AWS region).

What this says:

- **Reads are fast** (single-digit milliseconds on the server). The client p90 of about 750 ms is the internet path plus new function instances starting while the load ramped up.
- **Uncontended writes are fast too.** Sent one at a time, a reservation takes 120-140 ms and an order 150-400 ms end to end from the same laptop, most of it network.
- **Concurrent writes to the same rows are slow on the free cluster.** With only 4 writers, orders and reservations queue on the same store and stock documents. Each transaction holds its writes for several round trips to a 3-node replica set with majority commits, so a conflicting transaction is aborted and retried by the driver, and the retries compound. On the laptop, with the database next to the server, the same conflicts resolve in milliseconds. It is the hot-row effect described above, amplified by distance; the fixes are the same (shorter transactions, sharded counters, event delivery outside the request path) plus a dedicated cluster.

Functional check over real HTTP against production (`npm run race`):

```
Concurrent reservations at DXB-JVC: 40 requests for 5 units in 5939 ms
  201 reserved: 5   409 insufficient: 35   other: 0 (201,409)
  row after: on hand 5, reserved 5, available 0
  PASS: exactly the available units were reserved, nothing oversold
  released 5 reservations
Idempotent retry: first 201 res_d8d4ba739a7d99fab546, retry 201 res_d8d4ba739a7d99fab546, Idempotent-Replayed=true
Consistency report: all invariants hold
```
