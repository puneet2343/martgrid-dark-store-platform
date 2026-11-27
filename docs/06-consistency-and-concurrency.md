# 06 · Consistency and concurrency

What the system guarantees, how, and the tests that show it. Full test output: [`docs/evidence/test-run.txt`](https://github.com/puneet2343/martgrid-dark-store-platform/blob/main/docs/evidence/test-run.txt) (54 tests, all passing, run against a real MongoDB 8 replica set started by `mongodb-memory-server`, because transactions need a replica set).

## Guarantees

| # | Guarantee | Mechanism |
|---|---|---|
| G1 | Stock is never oversold, whatever the concurrency. | Each reservation line is one atomic `findOneAndUpdate` with the filter `available >= qty`. |
| G2 | A basket is reserved all-or-nothing. | All lines, the reservation, ledger rows and events in one transaction. One short line aborts everything. |
| G3 | Stock rows always satisfy `available = onHand - reserved` and nothing goes negative. | Every change goes through one function (`applyChange`) that applies deltas with guards; there is no other write path. |
| G4 | Every stock change is in the ledger, in order. | The ledger row is written in the same transaction; it carries the row's new `version`, a gap-free sequence. |
| G5 | Retries never duplicate work. | `Idempotency-Key` records + deterministic resource ids + unique indexes (orders, reservations, receipts, shipments). |
| G6 | Concurrent edits do not overwrite each other silently. | Optimistic concurrency on `version` for cycle counts and store status (`expectedVersion`, `If-Match`). |
| G7 | State changes and their events are never out of step. | Transactional outbox: events and their deliveries are inserted in the business transaction. |
| G8 | Each consumer applies each event once. | Inbox row per `(consumer, eventId)` in the consumer's own transaction. |
| G9 | Held stock comes back. | Reservations have a TTL; a transactional sweep releases expired holds and expires their orders. |
| G10 | Allocation decisions never act on stale stock. | Optimistic allocation: guarded writes, abort and re-allocate on conflict (max 3 attempts). |

## Why not read-check-write?

```ts
// Race: two requests both read available = 1, both pass the check, both write 0.
const row = await stock.findOne({ _id });
if (row.available >= qty) await stock.updateOne({ _id }, { $set: { available: row.available - qty } });
```

```ts
// MartGrid: the check is part of the write. The second request matches nothing.
const after = await stock.findOneAndUpdate(
  { _id, available: { $gte: qty } },
  { $inc: { reserved: qty, available: -qty, version: 1 }, $set: { updatedAt: now } },
  { session, returnDocument: "after" },
);
if (!after) throw new AppError("INSUFFICIENT_STOCK", ...);
```

MongoDB applies a single-document update atomically, so the filter and the increment cannot interleave with another writer. Inside a transaction, a concurrent writer to the same row gets a write conflict, and the driver retries the whole transaction with fresh reads (`withTransaction`). Lines are reserved in SKU order so concurrent multi-line baskets touch rows in the same order, which reduces conflicts.

## Evidence

### G1: 200 concurrent reservations for 50 units

`test/integration/inventory-concurrency.test.ts`

```
✓ 200 concurrent reservations for 50 units: exactly 50 succeed
    succeeded: 50, INSUFFICIENT_STOCK: 150
    row after: onHand 50, reserved 50, available 0
    ledger: exactly 50 "reserve" movements
✓ multi-unit requests racing for the last units never go negative
✓ concurrent orders competing for a scarce SKU: allocated units never exceed stock,
  and the losers re-allocate or reject
```

The same property over real HTTP, in the route-handler test and against production (see [07](07-load-test-results.md)):

```
✓ concurrent HTTP reservations for the last units: 409s, never an oversell   (20 requests, 5 units: 5 x 201, 15 x 409)
```

And in the load test: 10 connections hammered one stock row for 20 s (about 3,000 requests). Exactly 300 of 300 units were reserved, the rest got 409, and the consistency report was clean afterwards.

### G2, G3, G4: all-or-nothing, invariants, ledger

```
✓ a whole basket is all-or-nothing: one short line aborts every line
    (the in-stock line's row keeps its version; no outbox rows exist for the aborted transaction)
✓ the consistency report finds no violations after all of the above
✓ the stock row equals a full replay of its ledger
    (sum of deltas == row; versions are exactly 0, 1, 2, ... n)
✓ transfers move stock out of the donor and into transit atomically, then receive it
```

`GET /api/v1/consistency` runs the same checks on the live database from a single snapshot (a MongoDB snapshot session, so the always-running simulator cannot cause false alarms):

```json
{ "ok": true, "stockRows": 539, "checks": [
  { "name": "available = onHand - reserved, and nothing is negative", "violations": 0 },
  { "name": "reserved = sum of active reservation lines", "violations": 0 },
  { "name": "inTransit = sum of in-transit shipment lines", "violations": 0 },
  { "name": "every stock row equals the latest ledger entry", "violations": 0 } ] }
```

### G5: idempotency

```
✓ placing an order twice with the same deterministic id returns the first order
✓ concurrent duplicates of the same order (same key) create exactly one order
    8 concurrent requests -> 1 order, 1 reservation, 1 order.placed event
✓ a receipt retried 10 times concurrently adds stock once
✓ the same receipt key with a different quantity is refused (IDEMPOTENCY_KEY_REUSED)
✓ HTTP idempotency records replay the stored response, reject a changed body,
  and remember business errors (a 409 is replayed as the same 409)
✓ a key whose first attempt is still running gets IDEMPOTENCY_IN_PROGRESS
✓ replays the original response for a retried request and rejects a changed body   (HTTP level)
```

The subtle case is a crash between "the order transaction committed" and "the response was saved on the idempotency record". The retry then finds an `in_progress` record whose lock has expired and runs the handler again, but the order id is derived from the key, so the insert hits the unique `_id` and the existing order is returned. Nothing is reserved twice.

### G6: optimistic concurrency

```
✓ optimistic concurrency: two cycle counts from the same version, one wins
    (the other gets VERSION_CONFLICT and changes nothing)
```

### G7, G8: outbox and consumers

```
✓ an order writes its events and one delivery per subscribed consumer in the same transaction
✓ delivers at least once; redelivery does not double-count projections
    (all ops-projections deliveries reset to pending and dispatched again:
     every one is reported as a duplicate, hourly order counts unchanged)
✓ a consumer that keeps failing is retried with back-off, then dead-lettered, then replayed
    (5 attempts, lastError recorded; other consumers of the same event were not blocked)
```

### G9: reservation expiry

```
✓ reservations expire after their TTL and give stock back
    (commit after expiry is refused even before the sweep runs)
✓ an order whose reservation expires is marked expired and frees store capacity
```

### G10: optimistic allocation

Each order records `attempts` and `conflicts`. In the scarce-SKU test, orders that lost a race show entries such as `attempt 1: Only 0 of LAB-RACE-001 available at DXB-BBY; 1 requested.` and either succeed on a fresh snapshot or are rejected with that history.

## What is not guaranteed

- **Event ordering.** Deliveries are processed roughly in creation order but may interleave across consumers and retries. Consumers here do not depend on order; a consumer that did would need per-aggregate sequencing.
- **Cross-region consistency.** One primary, one region.
- **Physical accuracy.** The system is consistent with itself; whether the shelf matches is what cycle counts (`adjustments`) and drift alerts are for.
- **Exactly-once side effects outside the database.** The simulated partner webhook deduplicates on the event id, which is what a real partner integration would need to do.
