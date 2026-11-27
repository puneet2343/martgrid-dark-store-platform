# 09 · Runbook

How to run, check and fix MartGrid. Production: https://martgrid.vercel.app (Vercel project `martgrid`, functions in `bom1`, MongoDB Atlas free cluster in `ap-south-1` provisioned through the Vercel Marketplace).

## Run locally

Requirements: Node 20.9+ and npm. No local MongoDB install is needed.

```bash
npm ci
npm run db:local          # starts a throwaway MongoDB replica set on 127.0.0.1:27027
# in a second terminal:
MONGODB_URI="mongodb://127.0.0.1:27027/?replicaSet=rs0" ADMIN_API_KEY=dev-admin npm run dev
```

Open http://localhost:3000. The first API request creates indexes and seeds the simulated network. Keep a console tab open and the simulator starts placing orders.

To use the Atlas database instead, link the Vercel project and pull its variables: `npx vercel link` then `npx vercel env pull .env.local`.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | yes | Atlas connection string (set by the Marketplace integration). |
| `MONGODB_DB` | no | Database name, default `martgrid`. |
| `ADMIN_API_KEY` | yes in production | Admin endpoints and high rate limit. Secret. |
| `CRON_SECRET` | yes in production | Vercel Cron sends it as a bearer token to `GET /api/v1/simulator/tick`. Secret. |
| `OUTBOX_INLINE_DRAIN` | no | Outbox deliveries processed after each write request (default 3; 0 leaves it to ticks). See [07](07-load-test-results.md). |
| `RATE_LIMIT_DEMO_PER_MIN`, `RATE_LIMIT_ANON_PER_MIN` | no | Defaults 120 and 300. |
| `SIM_MIN_TICK_MS` | no | Minimum gap between simulator ticks, default 8000. |
| `LOG_LEVEL` | no | `silent` turns off logs (used by tests and load tests). |

`.env*` files are git-ignored. Never commit keys.

## Checks

```bash
npm run typecheck        # next typegen + tsc --noEmit (strict)
npm run lint
npm test                 # 54 tests; downloads a MongoDB binary on first run
BASE_URL=https://martgrid.vercel.app npm run race    # concurrency + idempotency check over HTTP
BASE_URL=http://localhost:3000 API_KEY=$ADMIN_API_KEY LABEL=local npm run loadtest
```

CI (`.github/workflows/ci.yml`) runs type-check, lint and tests on every push and pull request.

## Deploy

```bash
npx vercel deploy --prod --yes
```

Vercel builds on its side. The cron in `vercel.json` runs once a day (Hobby plan limit) to expire reservations, receive shipments and drain the outbox when nobody has the console open.

## Health and observability

| Question | Where |
|---|---|
| Is it up, can it reach the database? | `GET /api/v1/health` (includes `dbPingMs` and region) |
| Latency by route, error rate | `GET /api/v1/metrics?windowMinutes=60`, console page /metrics, or `GET /api/v1/metrics/prometheus` |
| Is stock consistent? | `GET /api/v1/consistency` |
| Are events flowing? | `GET /api/v1/events` (`outbox.pending`, `oldestPendingAgeSeconds`, `dead`) |
| What happened to order X? | `GET /api/v1/orders/X` (decision record), `GET /api/v1/audit?aggregateId=X` |
| Logs for one request | Every response has `X-Request-Id`; search it in Vercel logs (`npx vercel logs`). Log lines are JSON with `requestId`, `route`, `status`, `ms`. |

## Incidents

### Outbox backlog growing (`oldestPendingAgeSeconds` keeps rising)
1. Check `GET /api/v1/events/deliveries?status=pending` for `lastError`.
2. If a consumer is failing, fix it; deliveries retry on their own (5 s, 10 s, 20 s, 40 s).
3. To drain now: `POST /api/v1/events/dispatch` (repeat), or open the console (ticks drain 60 per tick).
4. If writes are heavy and nobody watches the console, consider a higher `OUTBOX_INLINE_DRAIN`; the trade-off is write latency (see [07](07-load-test-results.md)).

### Dead letters
1. `GET /api/v1/events/deliveries?status=dead` shows the consumer, attempts and last error.
2. Fix the cause, then `POST /api/v1/events/deliveries/{id}/replay`. Consumers are idempotent, so replaying is safe.
3. The simulated `partner-webhook` consumer fails on purpose: `PUT /api/v1/simulator/chaos {"webhookFailureRate":0}` turns that off. About 1 in 40 events is a deliberate "poison" message that always fails.

### Consistency check reports violations
This should not happen; treat it as a bug.
1. Note the `examples` in the report and the stock row ids.
2. `GET /api/v1/stores/{store}/stock/{sku}` shows the last 25 ledger entries with request ids; find them in the logs.
3. Pause the store if customers are affected: `PATCH /api/v1/stores/{id} {"status":"paused"}`.
4. Correct the row with a cycle count (`POST .../adjustments` with `expectedVersion`), which goes through the ledger.

### A store keeps rejecting orders
- `GET /api/v1/stores/{id}`: `activeOrders` at `maxConcurrentOrders` means it is full; orders reroute to neighbours or are rejected with "at capacity".
- If `activeOrders` looks stuck, check for allocated orders that are never picked; their reservations expire after 10 minutes and the sweep frees capacity.

### Rate-limited clients (429)
The demo key allows 120 requests per minute per IP. Use `Retry-After`. Load tests should use the admin key.

### Database full (free tier is 512 MB)
TTL indexes expire old data (ledger and orders 14 days, events 7, audit 30, metrics 2). For a clean slate: `POST /api/v1/admin/reset` with the admin key. This drops all collections and re-seeds.

## Rotating secrets
`npx vercel env rm ADMIN_API_KEY production`, then `npx vercel env add ADMIN_API_KEY production`, then redeploy. Same for `CRON_SECRET`. The Atlas password is managed by the Marketplace integration.
