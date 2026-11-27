/**
 * Load test with autocannon. Runs four scenarios one after another against BASE_URL and
 * writes a JSON summary to loadtest/results/<label>.json.
 *
 *   BASE_URL=http://localhost:3000 API_KEY=<admin key> LABEL=local npm run loadtest
 *
 * Scenarios:
 *   read-stores      GET  /api/v1/stores                      (aggregation over 528 stock rows)
 *   allocate-preview POST /api/v1/allocations/preview         (engine only, no writes)
 *   place-orders     POST /api/v1/orders                      (allocation + reservation transaction,
 *                                                              unique Idempotency-Key per request)
 *   hot-sku-race     POST /api/v1/reservations                (everyone fights over one lab SKU row;
 *                                                              afterwards we check nothing was oversold)
 */
import autocannon, { type Result } from "autocannon";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const KEY = process.env.API_KEY ?? "mg_demo_2026_public";
const LABEL = process.env.LABEL ?? "local";
const DURATION = Number(process.env.DURATION ?? 20);
const CONNECTIONS = Number(process.env.CONNECTIONS ?? 10);
const RACE_STOCK = Number(process.env.RACE_STOCK ?? 300);

const headers = { "content-type": "application/json", "x-api-key": KEY };

// Customers spread over Dubai neighbourhoods covered by the simulated stores.
const SPOTS = [
  { lat: 25.0772, lng: 55.1391 },
  { lat: 25.058, lng: 55.21 },
  { lat: 25.112, lng: 55.198 },
  { lat: 25.188, lng: 55.272 },
  { lat: 25.268, lng: 55.317 },
  { lat: 25.221, lng: 55.42 },
];
const SKUS = ["DAI-MILK-1L", "BAK-ARABIC-6", "WAT-500-12", "FRV-BAN-1KG", "SNK-CHOC-100", "BEV-COLA-6", "DAI-LABAN-1L", "FRV-TOM-1KG"];
let n = 0;
function orderBody() {
  n++;
  const spot = SPOTS[n % SPOTS.length];
  return JSON.stringify({
    customer: { lat: spot.lat + ((n % 7) - 3) * 0.002, lng: spot.lng + ((n % 5) - 2) * 0.002 },
    lines: [
      { sku: SKUS[n % SKUS.length], qty: 1 },
      { sku: SKUS[(n * 3 + 1) % SKUS.length], qty: 1 },
    ],
    reservationTtlSeconds: 60,
  });
}

async function call(path: string, init: RequestInit = {}) {
  const r = await fetch(`${BASE}/api/v1${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
}

function run(name: string, opts: autocannon.Options): Promise<Result> {
  return new Promise((resolve, reject) => {
    console.log(`\n▶ ${name}: ${opts.connections} connections, ${opts.duration}s`);
    const inst = autocannon({ ...opts, url: `${BASE}${opts.url ?? ""}` }, (err, res) => (err ? reject(err) : resolve(res)));
    autocannon.track(inst, { renderProgressBar: false, renderResultsTable: false, renderLatencyTable: false });
  });
}

function summarise(name: string, r: Result, extra: Record<string, unknown> = {}) {
  const codes = Object.fromEntries(Object.entries(r).filter(([k]) => /^\dxx$/.test(k)).map(([k, v]) => [k, v]));
  const s = {
    scenario: name,
    durationSeconds: r.duration,
    connections: r.connections,
    requests: r.requests.total,
    throughputRps: Math.round(r.requests.average * 10) / 10,
    latencyMs: { p50: r.latency.p50, p90: r.latency.p90, p97_5: r.latency.p97_5, p99: r.latency.p99, max: r.latency.max, mean: Math.round(r.latency.mean * 10) / 10 },
    statusClasses: codes,
    non2xx: r.non2xx,
    errors: r.errors,
    timeouts: r.timeouts,
    ...extra,
  };
  console.log(JSON.stringify(s, null, 2));
  return s;
}

async function main() {
  const health = await fetch(`${BASE}/api/v1/health`).then((r) => r.json());
  console.log("health:", health);
  const results: unknown[] = [];

  results.push(summarise("read-stores", await run("read-stores", { url: "/api/v1/stores", connections: CONNECTIONS, duration: DURATION, headers })));

  results.push(
    summarise(
      "allocate-preview",
      await run("allocate-preview", { url: "/api/v1/allocations/preview", method: "POST", connections: CONNECTIONS, duration: DURATION, headers,
        requests: [{ method: "POST", setupRequest: (req) => ({ ...req, body: orderBody() }) }] }),
    ),
  );

  const before = await call("/metrics?windowMinutes=5");
  // Simulated pickers: while orders are being placed, pick allocated API orders so store
  // capacity is freed the way it would be in a real store. Without this every store hits its
  // open-order limit after ~100 orders and the rest are (correctly) rejected as "at capacity".
  let picking = true;
  let picked = 0;
  const picker = (async () => {
    while (picking) {
      const list = (await call("/orders?status=allocated&source=api&limit=40")).body as { data?: { id: string }[] } | null;
      const rs = await Promise.all((list?.data ?? []).map((o) => call(`/orders/${o.id}/pick`, { method: "POST" })));
      picked += rs.filter((r) => r.status === 200).length;
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  const placeResult = await run("place-orders", {
    url: "/api/v1/orders",
    connections: CONNECTIONS,
    duration: DURATION,
    headers,
    requests: [{ method: "POST", setupRequest: (req) => ({ ...req, headers: { ...headers, "idempotency-key": `lt-${randomUUID()}` }, body: orderBody() }) }],
  });
  picking = false;
  await picker;
  const placed = (await call("/metrics?windowMinutes=5")).body as { business?: { outcomes?: Record<string, number> } } | null;
  results.push(
    summarise("place-orders", placeResult, {
      pickedDuringRun: picked,
      outcomesLast5Min: placed?.business?.outcomes,
      note: "201 = allocated, 200 = valid order rejected by the engine (no capacity/stock in range), 409 = lost a race on every retry. A background picker picks allocated orders during the run.",
    }),
  );

  // Hot row: reset the lab SKU at one store to RACE_STOCK free units, then hammer it.
  const store = "DXB-MRN";
  const row = (await call(`/stores/${store}/stock/LAB-RACE-001`)).body as { stock: { reserved: number; version: number } };
  await call(`/stores/${store}/stock/LAB-RACE-001/adjustments`, { method: "POST", body: JSON.stringify({ onHand: row.stock.reserved + RACE_STOCK, expectedVersion: row.stock.version, reason: "load test setup" }) });
  const raceResult = await run("hot-sku-race", {
    url: "/api/v1/reservations",
    connections: CONNECTIONS,
    duration: DURATION,
    headers,
    requests: [{ method: "POST", setupRequest: (req) => ({ ...req, headers: { ...headers, "idempotency-key": `lt-${randomUUID()}` }, body: JSON.stringify({ storeId: store, lines: [{ sku: "LAB-RACE-001", qty: 1 }], ttlSeconds: 3600 }) }) }],
  });
  const after = (await call(`/stores/${store}/stock/LAB-RACE-001`)).body as { stock: { onHand: number; reserved: number; available: number } };
  const consistency = (await call("/consistency")).body as { ok: boolean; checks: { name: string; violations: number }[] };
  results.push(
    summarise("hot-sku-race", raceResult, {
      stockOffered: RACE_STOCK,
      reservedAfter: after.stock.reserved - row.stock.reserved,
      availableAfter: after.stock.available,
      oversold: after.stock.available < 0 || after.stock.reserved - row.stock.reserved > RACE_STOCK,
      consistencyOk: consistency.ok,
      note: "201 = got a unit, 409 = INSUFFICIENT_STOCK once the row is empty",
    }),
  );

  const metrics = (await call("/metrics?windowMinutes=15")).body as { http: unknown; business: unknown };
  const out = { label: LABEL, baseUrl: BASE, at: new Date().toISOString(), node: process.version, durationPerScenarioSeconds: DURATION, connections: CONNECTIONS, results, serverSideMetricsAfter: metrics, metricsBefore: before.body };
  await mkdir("loadtest/results", { recursive: true });
  await writeFile(`loadtest/results/${LABEL}.json`, JSON.stringify(out, null, 2));
  console.log(`\nSaved loadtest/results/${LABEL}.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
