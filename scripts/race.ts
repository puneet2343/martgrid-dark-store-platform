/**
 * Concurrency check against any deployment, over real HTTP:
 * set the lab SKU at one store to STOCK free units, fire REQUESTS reservations at once,
 * and verify that exactly STOCK succeed and nothing is oversold. Then release them.
 * Also checks an idempotent retry.
 *
 *   BASE_URL=https://<deployment> STOCK=5 REQUESTS=40 npm run race
 */
import { randomUUID } from "node:crypto";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const KEY = process.env.API_KEY ?? "mg_demo_2026_public";
const STOCK = Number(process.env.STOCK ?? 5);
const REQUESTS = Number(process.env.REQUESTS ?? 40);
const STORE = process.env.STORE ?? "DXB-JVC";
const SKU = "LAB-RACE-001";

async function call<T>(path: string, init: { method?: string; body?: unknown; key?: string } = {}) {
  const r = await fetch(`${BASE}/api/v1${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", "x-api-key": KEY, ...(init.key ? { "idempotency-key": init.key } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: r.status, headers: r.headers, body: (await r.json()) as T };
}

async function main() {
  type Row = { onHand: number; reserved: number; available: number; version: number };
  const cur = await call<{ stock: Row }>(`/stores/${STORE}/stock/${SKU}`);
  await call(`/stores/${STORE}/stock/${SKU}/adjustments`, { method: "POST", body: { onHand: cur.body.stock.reserved + STOCK, expectedVersion: cur.body.stock.version, reason: "race script setup" } });
  const t0 = Date.now();
  const res = await Promise.all(
    Array.from({ length: REQUESTS }, () => call<{ id?: string; code?: string }>("/reservations", { method: "POST", key: randomUUID(), body: { storeId: STORE, lines: [{ sku: SKU, qty: 1 }], ttlSeconds: 120 } })),
  );
  const ms = Date.now() - t0;
  const ok = res.filter((r) => r.status === 201);
  const conflicts = res.filter((r) => r.status === 409);
  const after = await call<{ stock: Row }>(`/stores/${STORE}/stock/${SKU}`);
  console.log(`Concurrent reservations at ${STORE}: ${REQUESTS} requests for ${STOCK} units in ${ms} ms`);
  console.log(`  201 reserved: ${ok.length}   409 insufficient: ${conflicts.length}   other: ${res.length - ok.length - conflicts.length} (${[...new Set(res.map((r) => r.status))].join(",")})`);
  console.log(`  row after: on hand ${after.body.stock.onHand}, reserved ${after.body.stock.reserved}, available ${after.body.stock.available}`);
  const pass = ok.length === STOCK && after.body.stock.available === 0;
  console.log(pass ? "  PASS: exactly the available units were reserved, nothing oversold" : "  CHECK: see numbers above");
  await Promise.all(ok.map((r) => call(`/reservations/${r.body.id}/release`, { method: "POST" })));
  console.log(`  released ${ok.length} reservations`);

  const key = `race-script-${randomUUID()}`;
  const body = { storeId: STORE, lines: [{ sku: "DAI-MILK-1L", qty: 1 }], ttlSeconds: 30 };
  const a = await call<{ id: string }>("/reservations", { method: "POST", key, body });
  const b = await call<{ id: string }>("/reservations", { method: "POST", key, body });
  console.log(`Idempotent retry: first ${a.status} ${a.body.id}, retry ${b.status} ${b.body.id}, Idempotent-Replayed=${b.headers.get("idempotent-replayed")}`);
  if (a.status === 201) await call(`/reservations/${a.body.id}/release`, { method: "POST" });
  const c = await call<{ ok: boolean }>("/consistency");
  console.log(`Consistency report: ${c.body.ok ? "all invariants hold" : "VIOLATIONS"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
