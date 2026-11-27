# 05 · Allocation algorithm

Code: `src/domain/allocation.ts` (pure, about 250 lines). Version string: `alloc-v1.2`, stored on every decision.

## Problem

Given a customer location, a basket and a delivery promise (default 30 minutes), pick the store, or two stores, that can deliver the basket within the promise at the lowest operational cost, and say why. The network is simulated: 11 stores, each with a delivery-zone polygon, opening hours, a picking capacity, a limit on open orders and live stock.

## Step 1: evaluate every store

For each store the engine computes:

| Quantity | Formula | Default constants |
|---|---|---|
| Distance | great-circle (haversine) km from store to customer | |
| In zone | ray-casting point-in-polygon on the store's zone | |
| Load ratio | `activeOrders / maxConcurrentOrders` | |
| Prep minutes | `basePrepMinutes + activeOrders / pickCapacityPerHour x 60` (base time plus the queue ahead) | base 6-7 min |
| Travel minutes | `riderAssign + distance x roadFactor / riderSpeed x 60` | 3 min, 1.35, 24 km/h |
| ETA | `prep + travel` | |
| Fill rate | units the store can supply / units requested | |

A store is **eligible** only if: the customer is inside its zone, it is open (status and hours in Gulf time), it is below its open-order limit, its ETA is within the promise, and it has at least one requested unit. Every failed rule is recorded as a rejection reason in plain English.

Eligible stores get a **score** (lower is better):

```
score = 0.60 x (ETA / promise) + 0.25 x loadRatio + 0.15 x (distance / 6 km)
```

- ETA dominates because the promise is what the customer sees.
- Load spreads work away from stores that are filling up, before they hit the hard limit.
- Distance is a proxy for rider cost.
- Ties are broken by store id, so the result is deterministic.

## Step 2: choose

1. **Single store.** The best-scoring eligible store that has every line in full.
2. **Split** (if the policy allows). Try every ordered pair of eligible stores: the first supplies what it can, the second must cover the rest. The pair's ETA is the slower of the two plus 4 minutes of handover, and must still meet the promise. Pair score = worse of the two scores + 0.2 penalty, so a split only wins when no single store can do it.
3. **Partial** (if the customer accepts removals). The eligible store with the best fill rate, if it covers at least 60% of the units. Missing lines are listed in `unfulfilled`.
4. **Reject**, with a summary of why: no coverage, all covering stores closed, all at capacity, none within the promise, or not enough stock even with a split.

Complexity is O(S) for evaluation and O(S² x L) for the split search (S stores in range, L lines). With 11 stores this is microseconds: the engine took **0.04 ms at the median and 0.07 ms at p95** across 500 orders in the load test (`computeMs` on each order). The cost of an order is the database work around the engine, not the engine.

## Step 3: make it real, safely

The engine runs on a snapshot read without locks. `services/orders.ts` then applies the decision in one transaction:

1. insert the order (a duplicate id means an idempotent retry: return the existing order),
2. for each assigned store: conditional `$inc` of `activeOrders` (only if still below the limit and open),
3. insert a reservation and reserve every line with a guarded update (`available >= qty`),
4. write ledger rows and outbox events.

If a guard fails because another request took the stock or the last capacity slot first, the transaction aborts, nothing is written, and the engine runs again on a fresh snapshot (up to 3 attempts). Each conflict is recorded in `order.conflicts`, so a reviewer can see when and why a decision changed.

## Worked examples

These are produced by the real engine with `npx tsx scripts/allocation-examples.ts`. Loads and stock are set by hand; locations and zones are the simulated network. The customer is in Al Sufouh, a point covered by the Dubai Marina, JVC and Al Barsha zones. Only stores within 8 km are shown; the decision record lists all 11.


### Example 1: the nearest store has everything

Request: customer (25.082, 55.17), basket 2 x DAI-MILK-1L, promise 30 min, split allowed, partial not allowed.

| Store | km | In zone | Load | Prep | Travel | ETA | Fill | Score | Rejections |
|---|---|---|---|---|---|---|---|---|---|
| DXB-MRN | 3 | yes | 11% | 8.5 | 13.1 | 21.6 | 100% | 0.535 | – |
| DXB-BRS | 4.5 | yes | 13% | 9 | 18.1 | 27.1 | 100% | 0.687 | – |
| DXB-JVC | 4.5 | yes | 13% | 9 | 18.2 | 27.2 | 100% | 0.689 | – |

**Outcome: single.** Dubai Marina has every item, ETA 21.6 min, score 0.535.
Assignments: DXB-MRN gets 2 x DAI-MILK-1L.

### Example 2: the nearest store is busy, so a quieter neighbour wins on score

Request: customer (25.082, 55.17), basket 2 x DAI-MILK-1L, promise 30 min, split allowed, partial not allowed.

| Store | km | In zone | Load | Prep | Travel | ETA | Fill | Score | Rejections |
|---|---|---|---|---|---|---|---|---|---|
| DXB-BRS | 4.5 | yes | 13% | 9 | 18.1 | 27.1 | 100% | 0.687 | – |
| DXB-JVC | 4.5 | yes | 13% | 9 | 18.2 | 27.2 | 100% | 0.689 | – |
| DXB-MRN | 3 | yes | 44% | 16 | 13.1 | 29.1 | 100% | 0.768 | – |

**Outcome: single.** Al Barsha has every item, ETA 27.1 min, score 0.687.
Assignments: DXB-BRS gets 2 x DAI-MILK-1L.

### Example 3: no single store has the basket, so it is split

Request: customer (25.082, 55.17), basket 2 x DAI-MILK-1L, 1 x RAM-DATE-1KG, promise 35 min, split allowed, partial not allowed.

| Store | km | In zone | Load | Prep | Travel | ETA | Fill | Score | Rejections |
|---|---|---|---|---|---|---|---|---|---|
| DXB-MRN | 3 | yes | 11% | 8.5 | 13.1 | 21.6 | 33% | 0.473 | – |
| DXB-BRS | 4.5 | yes | 13% | 9 | 18.1 | 27.1 | 67% | 0.609 | – |
| DXB-JVC | 4.5 | yes | 13% | 9 | 18.2 | 27.2 | 67% | 0.612 | – |

**Outcome: split.** No single store has every item. Dubai Marina and Al Barsha together cover the basket; combined ETA 31.1 min including handover, score 0.809.
Assignments: DXB-MRN gets 1 x RAM-DATE-1KG; DXB-BRS gets 2 x DAI-MILK-1L.

### Example 4: split not allowed, partial allowed

Request: customer (25.082, 55.17), basket 2 x DAI-MILK-1L, 1 x RAM-DATE-1KG, promise 35 min, split not allowed, partial allowed.

| Store | km | In zone | Load | Prep | Travel | ETA | Fill | Score | Rejections |
|---|---|---|---|---|---|---|---|---|---|
| DXB-MRN | 3 | yes | 11% | 8.5 | 13.1 | 21.6 | 33% | 0.473 | – |
| DXB-BRS | 4.5 | yes | 13% | 9 | 18.1 | 27.1 | 67% | 0.609 | – |
| DXB-JVC | 4.5 | yes | 13% | 9 | 18.2 | 27.2 | 67% | 0.612 | – |

**Outcome: partial.** No store or pair of stores covers the full basket. Al Barsha supplies 67% of units; the rest is removed.
Assignments: DXB-BRS gets 2 x DAI-MILK-1L.
Removed from the basket: 1 x RAM-DATE-1KG.

### Example 5: outside every delivery zone

Request: customer (24.9, 55.6), basket 1 x DAI-MILK-1L, promise 30 min, split allowed, partial not allowed.

No store is within 8 km. All 11 candidates carry the rejection "customer is outside the store's delivery zone".

**Outcome: rejected.** No store delivers to this location.
Removed from the basket: 1 x DAI-MILK-1L.

## Reading the examples

- **Example 1 vs 2.** The same customer and basket. With Marina at 2 of 18 open orders it wins on ETA. At 8 of 18 its queue adds about 10 minutes of prep, the ETA becomes 29.1 minutes (still within the promise) but the score rises to 0.768, so Al Barsha (0.687) takes the order. At 15 of 18 Marina would be rejected outright because its ETA would exceed the promise.
- **Example 3.** Marina has the dates but no milk; Al Barsha and JVC have milk but no dates. The split pairs Marina with Al Barsha (better score than JVC) and the combined ETA includes 4 minutes for the handover.
- **Example 4.** The same stock, but the customer does not accept a split. Al Barsha can supply 2 of 3 units (67%, above the 60% minimum), so the order goes out without the dates.
- **Example 5.** No zone contains the point, so every store is rejected with "outside the store's delivery zone" and the summary says so.

## Limits and next steps

- Travel time is a straight line times a road factor at an average speed. Real ETAs need road-network travel times and live rider supply.
- The weights are hand-set. With history, they should be tuned against outcomes (late deliveries, cancellations, picker idle time), and the score should include stock-out risk at the chosen store after the order.
- Split search is pairwise only. Three-way splits are possible but rarely worth the extra rider.
- The same function is a natural candidate for a Go service; see [08](08-dmarts-mapping-and-next-steps.md).
