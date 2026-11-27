import { getDb } from "@/adapters/mongo/client";
import { col, ensureIndexes, stockId, type MovementDoc, type SkuDoc, type StockDoc } from "@/adapters/mongo/collections";
import { DISTRIBUTION_CENTRES, SKUS, STORES } from "@/domain/network-data";
import { hashString, mulberry32 } from "@/domain/random";
import { logger } from "@/lib/logger";
import { newId } from "@/lib/ids";
import { policiesKey, policyFor } from "./planning";

/**
 * Seeding and readiness. Seeding is idempotent (upserts with $setOnInsert), so several cold
 * serverless instances may run it at the same time without harm.
 */

export const SEED_VERSION = 4;

/** A SKU the simulator never sells, used by the consistency lab and the race tests. */
export const LAB_SKU: SkuDoc = {
  _id: "LAB-RACE-001",
  sku: "LAB-RACE-001",
  name: "Lab item for concurrency tests (not sold by the simulator)",
  category: "Household",
  priceAed: 1,
  casePack: 1,
  shelfCapacity: 1000,
  perishable: false,
  baseDailyUnits: 0,
  ramadanUplift: 1,
  lab: true,
};

export async function seed(now = new Date()): Promise<{ seeded: boolean }> {
  const db = getDb();
  const meta = await col.meta(db).findOne({ _id: "seed" });
  if (meta && meta.version >= SEED_VERSION) return { seeded: false };

  await ensureIndexes(db);

  await col.stores(db).bulkWrite(
    STORES.map((s) => {
      const { status, ...fields } = s;
      return {
        updateOne: {
          filter: { _id: s.id },
          update: { $set: { ...fields, updatedAt: now }, $setOnInsert: { status, activeOrders: 0, version: 0 } },
          upsert: true,
        },
      };
    }),
  );
  await col.skus(db).bulkWrite(
    [...SKUS.map((s) => ({ ...s, _id: s.sku })), LAB_SKU].map((s) => ({ replaceOne: { filter: { _id: s._id }, replacement: s, upsert: true } })),
  );
  await col.dcs(db).bulkWrite(DISTRIBUTION_CENTRES.map((d) => ({ replaceOne: { filter: { _id: d.id }, replacement: { ...d, _id: d.id }, upsert: true } })));

  // Opening stock: somewhere between 45% and 110% of the order-up-to level, with ~8% of rows
  // deliberately low so the alerting and replenishment screens have something to show.
  const rows: StockDoc[] = [];
  for (const store of STORES) {
    for (const sku of SKUS) {
      const p = policyFor(store, sku, now, "normal");
      const rand = mulberry32(hashString(`open|${store.id}|${sku.sku}`));
      const factor = rand() < 0.08 ? 0.1 + rand() * 0.2 : 0.45 + rand() * 0.65;
      const onHand = Math.min(sku.shelfCapacity, Math.max(0, Math.round(p.orderUpTo * factor)));
      rows.push({ _id: stockId(store.id, sku.sku), storeId: store.id, sku: sku.sku, onHand, reserved: 0, available: onHand, inTransit: 0, reorderPoint: p.reorderPoint, orderUpTo: p.orderUpTo, version: 0, updatedAt: now });
    }
    rows.push({ _id: stockId(store.id, LAB_SKU.sku), storeId: store.id, sku: LAB_SKU.sku, onHand: 0, reserved: 0, available: 0, inTransit: 0, reorderPoint: 0, orderUpTo: 0, version: 0, updatedAt: now });
  }
  const res = await col.stock(db).bulkWrite(
    rows.map((r) => ({ updateOne: { filter: { _id: r._id }, update: { $setOnInsert: r }, upsert: true } })),
    { ordered: false },
  );
  const inserted = new Set(Object.values(res.upsertedIds).map(String));
  const opening: MovementDoc[] = rows
    .filter((r) => inserted.has(r._id))
    .map((r) => ({
      _id: newId("mov"),
      storeId: r.storeId,
      sku: r.sku,
      type: "receipt",
      qty: r.onHand,
      delta: { onHand: r.onHand, reserved: 0, available: r.onHand, inTransit: 0 },
      after: { onHand: r.onHand, reserved: 0, available: r.onHand, inTransit: 0 },
      version: 0,
      reason: "opening balance (seed)",
      at: now,
    }));
  if (opening.length) await col.movements(db).insertMany(opening, { ordered: false });

  await col.sim(db).updateOne(
    { _id: "sim" },
    {
      $setOnInsert: {
        scenario: "normal",
        lastTickAt: new Date(0),
        lastReplenishAt: new Date(0),
        policiesKey: policiesKey(now, "normal"),
        ticks: 0,
        ordersGenerated: 0,
        webhookFailureRate: 0.2,
      },
    },
    { upsert: true },
  );
  await col.meta(db).updateOne({ _id: "seed" }, { $set: { version: SEED_VERSION, at: now } }, { upsert: true });
  logger.info("seed.completed", { stockRowsInserted: inserted.size });
  return { seeded: true };
}

const g = globalThis as typeof globalThis & { __martgridReady?: Promise<void> };

/** Called at the start of every API request; does real work only once per process. */
export function ensureReady(): Promise<void> {
  g.__martgridReady ??= seed()
    .then(() => undefined)
    .catch((err) => {
      g.__martgridReady = undefined;
      throw err;
    });
  return g.__martgridReady;
}

/** Drop every collection and seed again. Admin only. */
export async function resetDatabase(): Promise<void> {
  const db = getDb();
  const existing = await db.listCollections({}, { nameOnly: true }).toArray();
  await Promise.all(existing.map((c) => db.collection(c.name).drop().catch(() => undefined)));
  g.__martgridReady = undefined;
  await seed();
}

export function resetReadyFlag() {
  g.__martgridReady = undefined;
}
