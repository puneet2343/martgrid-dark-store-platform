# 04 · Data model

One MongoDB database (`martgrid`). Documents are plain data; invariants live in the services (`src/services`) and are enforced with guarded updates and transactions. Types are in `src/adapters/mongo/collections.ts`; indexes are created by `ensureIndexes()` on first request.

```mermaid
erDiagram
  STORES ||--o{ STOCK : "holds"
  SKUS ||--o{ STOCK : "is stocked as"
  STOCK ||--o{ STOCK_MOVEMENTS : "ledger"
  STORES ||--o{ RESERVATIONS : "holds"
  ORDERS ||--o{ RESERVATIONS : "one per assigned store"
  DISTRIBUTION_CENTRES ||--o{ STORES : "supplies"
  STORES ||--o{ SHIPMENTS : "receives"
  OUTBOX_EVENTS ||--o{ OUTBOX_DELIVERIES : "one per consumer"
  OUTBOX_EVENTS ||--o| AUDIT_LOG : "projected into"
  CONSUMER_INBOX }o--|| OUTBOX_EVENTS : "dedupes"
```

## Network

| Collection | Key | Notes |
|---|---|---|
| `stores` | store id, e.g. `DXB-MRN` | Location, zone polygon, opening hours (GST), `pickCapacityPerHour`, `maxConcurrentOrders`, `basePrepMinutes`, `status` (open/paused), `activeOrders` (orders allocated and not yet picked; changed only by conditional `$inc`), `version`. |
| `distribution_centres` | `DC-DXB-AQZ`, `DC-AUH-MSF` | Lead time in hours, truck capacity in units. |
| `skus` | SKU code | Category, price (AED), case pack, shelf capacity, perishable flag, base daily units, Ramadan uplift. 48 simulated SKUs + `LAB-RACE-001`. |

## Inventory

### `stock`: one row per store x SKU (539 rows)

```json
{
  "_id": "DXB-MRN:DAI-MILK-1L",
  "storeId": "DXB-MRN", "sku": "DAI-MILK-1L",
  "onHand": 61, "reserved": 4, "available": 57, "inTransit": 24,
  "reorderPoint": 38, "orderUpTo": 66,
  "version": 412, "updatedAt": "2026-11-27T13:40:02.114Z"
}
```

Invariants (checked live by `GET /api/v1/consistency`):

1. `available = onHand - reserved`, and no field is negative.
2. `reserved` equals the sum of active reservation lines for that row.
3. `inTransit` equals the sum of in-transit shipment lines to that row.
4. The row equals the `after` snapshot of its latest ledger entry.

`available` is stored, not computed, so the "is there enough?" check is a plain indexed filter inside the atomic update: `{ available: { $gte: qty } }`.

### `stock_movements`: the append-only ledger

```json
{
  "_id": "mov_mih2x1_8f3a0c1b2d",
  "storeId": "DXB-MRN", "sku": "DAI-MILK-1L",
  "type": "reserve", "qty": 2,
  "delta": { "onHand": 0, "reserved": 2, "available": -2, "inTransit": 0 },
  "after": { "onHand": 61, "reserved": 4, "available": 57, "inTransit": 24 },
  "version": 412,
  "ref": { "orderId": "ord_...", "reservationId": "ord_..._r1" },
  "requestId": "req_...", "at": "2026-11-27T13:40:02.114Z"
}
```

- Types: `receipt`, `reserve`, `release`, `commit`, `adjust`, `transfer_out`, `dispatch` (inbound in transit).
- `version` is the stock row's version after the change, so each row's ledger is a gap-free sequence 0, 1, 2, ... (a test checks this and replays the ledger to rebuild the row).
- Receipts carry `idempotencyKey` under a unique partial index: a duplicate receipt fails at the database, not in application code.
- Written in the same transaction as the stock row change.

### `reservations`

`{ _id, storeId, orderId?, lines[], status: active|committed|released|expired, expiresAt, closedReason }`. Order reservations have deterministic ids `<orderId>_r1`, `<orderId>_r2`. Index `{ status, expiresAt }` serves the expiry sweep.

### `shipments`

`{ _id, kind: dc|transfer, fromId, toStoreId, lines[], status: in_transit|received, dispatchedAt, arriveAt }`. Receiving claims the shipment with a conditional status update, so two workers cannot receive it twice.

## Orders

### `orders`

Stores the request, the outcome and the full explanation:

- `status`: `allocated → picked → delivered`, or `allocated → cancelled | expired`, or `rejected`.
- `decision`: the engine output (outcome, assignments, unfulfilled lines, ETA, reason, all candidate evaluations, engine version).
- `attempts`, `conflicts[]`: how many times the engine ran and why it had to re-run.
- `computeMs`: engine time; `valueAed`; `scenario`; `source` (`api` or `simulator`).
- `pickDueAt`, `etaAt`: used by the simulator to progress orders in event time.

Indexes: `{ createdAt: -1 }`, `{ status, pickDueAt }`, `{ status, etaAt }`, `{ "assignments.storeId", createdAt }`.

## Events

| Collection | Purpose |
|---|---|
| `outbox_events` | `{ _id, type, aggregate: { type, id }, payload, occurredAt, requestId, consumers[] }`, written in the business transaction. |
| `outbox_deliveries` | One row per event x consumer: `status` pending/in_flight/done/dead, `attempts`, `nextAttemptAt`, `leaseUntil`, `lastError`. Index `{ status, nextAttemptAt }`. |
| `consumer_inbox` | `_id = consumer|eventId`. Inserted in the consumer's own transaction; makes redelivery a no-op. |
| `audit_log` | Human-readable trail, one entry per event. |
| `stats_hourly`, `sales_daily` | Read models built by the `ops-projections` consumer (`$inc`, which is exactly why the inbox matters). |
| `partner_webhook_log` | What the simulated partner "received". |

## Platform

| Collection | Purpose |
|---|---|
| `idempotency_keys` | `_id = sha256(principal|route|key)`, body hash, status, stored response. TTL 24 h. |
| `rate_limits` | `subject|windowStart` counters. TTL. |
| `http_metrics` | Per-minute, per-route latency histograms. TTL 2 days. |
| `sim_state` | Scenario, `lastTickAt` (the global tick lease), failure-injection rate. |
| `meta` | Seed version. |

## Retention

The free cluster has 512 MB, so TTL indexes expire the ledger and orders after 14 days, events and deliveries after 7, the audit log after 30. A production system would archive the ledger (for example to object storage) instead of deleting it. The consistency check skips ledger-head comparison for rows whose ledger has fully expired.
