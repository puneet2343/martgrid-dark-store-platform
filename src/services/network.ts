import { getDb } from "@/adapters/mongo/client";
import { col, type StoreDoc } from "@/adapters/mongo/collections";
import { CATEGORIES, DISTRIBUTION_CENTRES, SKUS } from "@/domain/network-data";
import { isOpen } from "@/domain/time";
import type { StoreStatus } from "@/domain/types";
import { AppError, notFound } from "@/lib/errors";

/** Read models for the network (stores, DCs, catalogue) and store status changes. */

const REAL_SKUS = SKUS.map((s) => s.sku);

export function storeView(s: StoreDoc, now: Date) {
  const { _id, ...rest } = s;
  return {
    ...rest,
    id: _id,
    openNow: s.status === "open" && isOpen(s.hours, now),
    loadRatio: s.maxConcurrentOrders ? Math.round((s.activeOrders / s.maxConcurrentOrders) * 1000) / 1000 : 1,
  };
}

export async function listStores(now = new Date()) {
  const db = getDb();
  const [stores, stockSummary] = await Promise.all([
    col.stores(db).find({}).sort({ city: 1, _id: 1 }).toArray(),
    col.stock(db).aggregate<{ _id: string; units: number; outOfStock: number; belowReorder: number; inTransit: number }>([
      { $match: { sku: { $in: REAL_SKUS } } },
      {
        $group: {
          _id: "$storeId",
          units: { $sum: "$available" },
          inTransit: { $sum: "$inTransit" },
          outOfStock: { $sum: { $cond: [{ $lte: ["$available", 0] }, 1, 0] } },
          belowReorder: { $sum: { $cond: [{ $lte: [{ $add: ["$available", "$inTransit"] }, "$reorderPoint"] }, 1, 0] } },
        },
      },
    ]).toArray(),
  ]);
  const byStore = new Map(stockSummary.map((s) => [s._id, s]));
  return stores.map((s) => {
    const sum = byStore.get(s._id);
    return { ...storeView(s, now), stock: { availableUnits: sum?.units ?? 0, inTransitUnits: sum?.inTransit ?? 0, skusOutOfStock: sum?.outOfStock ?? 0, skusBelowReorderPoint: sum?.belowReorder ?? 0, skus: REAL_SKUS.length } };
  });
}

export async function getStore(id: string, now = new Date()) {
  const s = await col.stores(getDb()).findOne({ _id: id });
  if (!s) throw notFound(`Store ${id}`);
  return storeView(s, now);
}

/** Pause or resume a store. Optimistic concurrency: the caller sends the version it read (If-Match). */
export async function setStoreStatus(id: string, status: StoreStatus, expectedVersion?: number, now = new Date()) {
  const db = getDb();
  const filter: Record<string, unknown> = { _id: id };
  if (expectedVersion !== undefined) filter.version = expectedVersion;
  const updated = await col.stores(db).findOneAndUpdate(filter, { $set: { status, updatedAt: now }, $inc: { version: 1 } }, { returnDocument: "after" });
  if (updated) return storeView(updated, now);
  const current = await col.stores(db).findOne({ _id: id });
  if (!current) throw notFound(`Store ${id}`);
  throw new AppError("VERSION_CONFLICT", `Store ${id} is at version ${current.version}, not ${expectedVersion}. Re-read and retry.`, { currentVersion: current.version });
}

export function distributionCentres() {
  return DISTRIBUTION_CENTRES;
}

export async function catalogue() {
  return col.skus(getDb()).find({}, { projection: { _id: 0 } }).sort({ category: 1, sku: 1 }).toArray();
}

/** Store x category matrix of stock health (available as a share of the order-up-to level). */
export async function inventoryHeatmap() {
  const db = getDb();
  const rows = await col.stock(db).find({ sku: { $in: REAL_SKUS } }, { projection: { storeId: 1, sku: 1, available: 1, inTransit: 1, orderUpTo: 1, reorderPoint: 1 } }).toArray();
  const category = new Map(SKUS.map((s) => [s.sku, s.category]));
  const cells = new Map<string, { fill: number; n: number; out: number; low: number }>();
  for (const r of rows) {
    const k = `${r.storeId}|${category.get(r.sku)}`;
    const c = cells.get(k) ?? { fill: 0, n: 0, out: 0, low: 0 };
    c.fill += Math.min(1.5, r.available / Math.max(1, r.orderUpTo));
    c.n += 1;
    if (r.available <= 0) c.out += 1;
    else if (r.available + r.inTransit <= r.reorderPoint) c.low += 1;
    cells.set(k, c);
  }
  const stores = [...new Set(rows.map((r) => r.storeId))].sort();
  return {
    metric: "mean of available / order-up-to level per category (1.0 = fully stocked)",
    stores,
    categories: CATEGORIES,
    cells: stores.flatMap((storeId) =>
      CATEGORIES.map((cat) => {
        const c = cells.get(`${storeId}|${cat}`);
        return { storeId, category: cat, fill: c ? Math.round((c.fill / c.n) * 100) / 100 : null, skus: c?.n ?? 0, outOfStock: c?.out ?? 0, belowReorderPoint: c?.low ?? 0 };
      }),
    ),
  };
}
