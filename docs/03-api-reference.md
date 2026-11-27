# 03 · API reference

- **Base URL:** `https://martgrid.vercel.app/api/v1`
- **Interactive reference:** [martgrid.vercel.app/docs/api](https://martgrid.vercel.app/docs/api) (Scalar, try requests in the browser)
- **Machine-readable:** [`/api/v1/openapi.json`](https://martgrid.vercel.app/api/v1/openapi.json), OpenAPI 3.1, generated at runtime from the same zod schemas that validate requests (`src/adapters/http/schemas.ts`), so the spec cannot drift from the code.

All data behind the API is simulated.

## Conventions

| Topic | Rule |
|---|---|
| Authentication | `X-API-Key` header (or `Authorization: Bearer <key>`). Reads are public. Writes need a key. The public demo key is `mg_demo_2026_public`. An admin key (secret, in Vercel env) unlocks `/admin/*` and higher limits. |
| Rate limits | Demo key: 120 requests/min per IP. Anonymous: 300/min per IP. Every response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; a 429 also carries `Retry-After`. |
| Idempotency | Every endpoint that creates something requires `Idempotency-Key` (8-128 chars, e.g. a UUID). Same key + same body: the stored response is returned with `Idempotent-Replayed: true`. Same key + different body: 422. Same key while the first request is still running: 409. Records are kept 24 h. |
| Optimistic concurrency | Stock rows and stores have a `version`. Cycle counts send `expectedVersion`; `PATCH /stores/{id}` accepts `If-Match: "<version>"`. A stale version returns 409 `VERSION_CONFLICT` and changes nothing. GETs return the version in `ETag`. |
| Request IDs | Send `X-Request-Id` or one is generated. It is echoed in the response, written to every log line, and stored on the domain events the request caused. |
| Errors | RFC 9457 problem documents with `Content-Type: application/problem+json` and a stable `code`. |
| Time | ISO 8601 UTC in payloads. Store hours and demand curves use Gulf Standard Time (UTC+4). |

### Error format

```json
{
  "type": "/docs/03-api-reference#validation-failed",
  "title": "The request body is invalid.",
  "status": 400,
  "code": "VALIDATION_FAILED",
  "requestId": "req_d9c11e069f9e4eaa",
  "errors": [{ "path": "body.lines", "message": "Too small: expected array to have >=1 items" }]
}
```

<a id="error-codes"></a>

### Error codes

| Code | HTTP | Meaning |
|---|---|---|
| <a id="validation-failed"></a>`VALIDATION_FAILED` | 400 | Body, query or header failed validation. `errors[]` lists each field. |
| <a id="idempotency-key-required"></a>`IDEMPOTENCY_KEY_REQUIRED` | 400 | A create endpoint was called without `Idempotency-Key`. |
| <a id="unauthorized"></a>`UNAUTHORIZED` | 401 | Missing or unknown API key. |
| <a id="forbidden"></a>`FORBIDDEN` | 403 | The key is valid but not allowed here (admin endpoints). |
| <a id="not-found"></a>`NOT_FOUND` | 404 | Unknown store, SKU, order, reservation or delivery. |
| <a id="insufficient-stock"></a>`INSUFFICIENT_STOCK` | 409 | A reservation or transfer asked for more than is available. `details` has `requested` and `available`. |
| <a id="store-at-capacity"></a>`STORE_AT_CAPACITY` | 409 | Internal retry signal; surfaces only if every allocation attempt lost the race. |
| <a id="version-conflict"></a>`VERSION_CONFLICT` | 409 | Optimistic concurrency check failed. Re-read and retry. |
| <a id="reservation-not-active"></a>`RESERVATION_NOT_ACTIVE` | 409 | Commit or release of a reservation that is expired, committed or released. |
| <a id="conflict"></a>`CONFLICT` | 409 | Invalid state transition (e.g. picking a cancelled order). |
| <a id="idempotency-in-progress"></a>`IDEMPOTENCY_IN_PROGRESS` | 409 | The first request with this key is still running. |
| <a id="idempotency-key-reused"></a>`IDEMPOTENCY_KEY_REUSED` | 422 | The key was used with a different body. |
| <a id="rate-limited"></a>`RATE_LIMITED` | 429 | See `Retry-After`. |
| <a id="service-unavailable"></a>`SERVICE_UNAVAILABLE` | 503 | Database not reachable or not configured. |
| <a id="internal"></a>`INTERNAL` | 500 | Unexpected error; the `requestId` finds it in the logs. |

## Endpoints

### Orders and allocation

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/orders` | key, idempotent | Allocate and reserve in one transaction. 201 when allocated, 200 when the engine rejects the order (the rejection is a valid, stored outcome with reasons). |
| GET | `/orders?limit&status&storeId&source` | public | Newest first. |
| GET | `/orders/{orderId}` | public | Includes the full decision record. |
| POST | `/orders/{orderId}/pick` | key | Commits the reservations: units leave the shelf, store load drops. |
| POST | `/orders/{orderId}/cancel` | key | Releases the reservations. |
| POST | `/allocations/preview` | public | Runs the engine on live data without writing anything. |

Place an order:

```bash
curl -X POST https://martgrid.vercel.app/api/v1/orders \
  -H "X-API-Key: mg_demo_2026_public" \
  -H "Idempotency-Key: 7f0c2a9e-2d0b-4a59-9b1e-0b3f4a1c2d3e" \
  -H "Content-Type: application/json" \
  -d '{
        "customer": { "lat": 25.0772, "lng": 55.1391 },
        "lines": [ { "sku": "DAI-MILK-1L", "qty": 2 }, { "sku": "BAK-ARABIC-6", "qty": 1 } ],
        "promiseMinutes": 30,
        "policy": { "allowSplit": true, "allowPartial": false }
      }'
```

The response is the order, including `decision` (outcome `single | split | partial | rejected`, assignments, ETA, a one-sentence reason and every candidate store with its score or rejection reasons), `reservationIds`, `attempts` and `conflicts` (non-empty when the engine had to re-run because stock or capacity changed during the request), and `computeMs` (engine time only).

### Inventory and reservations

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/stores/{storeId}/stock` | public | All stock rows of a store. |
| GET | `/stores/{storeId}/stock/{sku}` | public | One row and its last 25 ledger entries. `ETag` = version. |
| POST | `/stores/{storeId}/stock/{sku}/receipts` | key, idempotent | `{ qty, reason? }`. The key is stored on the ledger row under a unique index. |
| POST | `/stores/{storeId}/stock/{sku}/adjustments` | key | Cycle count: `{ onHand, expectedVersion, reason }`. Cannot go below `reserved`. |
| POST | `/reservations` | key, idempotent | `{ storeId, lines, ttlSeconds }` (5-3600 s). 409 `INSUFFICIENT_STOCK` rather than overselling. |
| GET | `/reservations/{id}` | public | |
| POST | `/reservations/{id}/commit` | key | Only for standalone reservations; order reservations are committed by picking the order. |
| POST | `/reservations/{id}/release` | key | Same rule. |
| GET | `/inventory/heatmap` | public | Store x category stock health. |
| GET | `/consistency` | public | Runs four invariant checks over the whole database from one snapshot. |

Use the SKU `LAB-RACE-001` for experiments: the simulator never sells it.

### Network, replenishment and transfers

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/stores` | public | Stores with live load and a stock summary. |
| GET | `/stores/{storeId}` | public | `ETag` = version. |
| PATCH | `/stores/{storeId}` | key | `{ status: "open" \| "paused" }`, `If-Match` supported. A paused store gets no new orders. |
| GET | `/distribution-centres` | public | |
| GET | `/catalogue` | public | 48 simulated SKUs plus the lab SKU. |
| GET | `/replenishment/plan` | public | Reorder suggestions, DC truck loads (most urgent first) and transfer recommendations, each with a reason. |
| GET | `/forecast?storeId&sku` | public | 28 days of simulated history, 7-day forecast, backtest error and the resulting stock policy. |
| POST | `/shipments/dc` | key, idempotent | DC replenishment run. Arrival time uses the compressed demo lead time. |
| POST | `/shipments/transfers` | key, idempotent | Store-to-store, same city. Donor stock leaves at once; the receiver sees it in transit. |
| GET | `/shipments` | public | |

### Events

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/events?type&limit` | public | Outbox events, newest first, plus delivery stats. |
| GET | `/events/deliveries?status` | public | `status=dead` is the dead-letter queue. |
| POST | `/events/deliveries/{id}/replay` | key | Dead letter back to pending with a new attempt budget. |
| POST | `/events/dispatch` | key | Run the dispatcher once. |
| GET | `/audit?aggregateId` | public | Audit trail built by a consumer. |

Event types: `order.placed`, `order.rejected`, `order.picked`, `order.delivered`, `order.cancelled`, `order.expired`, `stock.reserved`, `stock.released`, `stock.committed`, `stock.received`, `stock.adjusted`, `stock.low`, `stock.depleted`, `reservation.expired`, `shipment.dispatched`, `shipment.received`.

### Observability, simulator and admin

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health` | public | Database ping and region. Not rate limited. |
| GET | `/metrics?windowMinutes` | public | Latency p50/p95/p99 per route, allocation outcomes, stock-outs, outbox lag, engine compute time. |
| GET | `/metrics/prometheus` | public | Same numbers in Prometheus text format. |
| GET | `/alerts` | public | Stock-out, projected stock-out, demand spike, store overload, allocation failure rate, dead letters. |
| GET | `/simulator` | public | Scenario, tick count, current order rate. |
| POST | `/simulator/tick` | key | Globally throttled (one tick per 8 s). Console tabs call it every 10 s. |
| GET | `/simulator/tick` | cron | Vercel Cron, `Authorization: Bearer $CRON_SECRET`. |
| PUT | `/simulator/scenario` | key | `normal`, `weekend_peak`, `ramadan`. Recomputes stock policies. |
| PUT | `/simulator/chaos` | key | Failure rate of the simulated partner webhook (0-0.9). |
| POST | `/admin/reset` | admin | Drop and re-seed the demo database. |
