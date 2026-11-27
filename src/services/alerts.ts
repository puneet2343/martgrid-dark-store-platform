import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { evaluateAlerts, type Alert, type NetworkSignals } from "@/domain/alerts";
import { hourlyCurve } from "@/domain/demand";
import { SKUS, STORES } from "@/domain/network-data";
import { gstDateKey, gstMinuteOfDay } from "@/domain/time";
import type { Scenario } from "@/domain/types";
import { forecastFor, hoursToNextDelivery } from "./planning";
import { DISTRIBUTION_CENTRES } from "@/domain/network-data";

/** Gather live signals and run the pure alert rules over them. */
export async function currentAlerts(now: Date, scenario: Scenario): Promise<{ generatedAt: string; alerts: Alert[] }> {
  const db = getDb();
  const since = new Date(now.getTime() - 30 * 60_000);
  const [stock, stores, sales, recent, dead] = await Promise.all([
    col.stock(db).find({ sku: { $in: SKUS.map((s) => s.sku) } }).toArray(),
    col.stores(db).find({}).toArray(),
    col.salesDaily(db).find({ date: gstDateKey(now) }).toArray(),
    col.orders(db).aggregate<{ _id: null; total: number; rejected: number }>([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: null, total: { $sum: 1 }, rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } } } },
    ]).toArray(),
    col.deliveries(db).countDocuments({ status: "dead" }),
  ]);
  const soldBy = new Map(sales.map((s) => [`${s.storeId}:${s.sku}`, s.units]));
  const skuById = new Map(SKUS.map((s) => [s.sku, s]));
  const storeById = new Map(STORES.map((s) => [s.id, s]));
  const dcById = new Map(DISTRIBUTION_CENTRES.map((d) => [d.id, d]));
  const curve = hourlyCurve(scenario);
  const minute = gstMinuteOfDay(now);
  const shareSoFar = curve.slice(0, Math.floor(minute / 60)).reduce((a, b) => a + b, 0) + curve[Math.floor(minute / 60)] * ((minute % 60) / 60);

  const signals: NetworkSignals = {
    stock: stock.flatMap((row) => {
      const store = storeById.get(row.storeId);
      const sku = skuById.get(row.sku);
      if (!store || !sku) return [];
      const { forecast } = forecastFor(store, sku, now, scenario);
      return [
        {
          storeId: row.storeId,
          storeName: store.name,
          sku: row.sku,
          skuName: sku.name,
          available: row.available,
          inTransit: row.inTransit,
          meanDaily: forecast.meanDaily,
          hoursToNextDelivery: hoursToNextDelivery(dcById.get(store.dcId)!.leadTimeHours, now),
          soldToday: soldBy.get(row._id) ?? 0,
          expectedSoFar: forecast.meanDaily * shareSoFar,
        },
      ];
    }),
    stores: stores.map((s) => ({ storeId: s._id, storeName: s.name, activeOrders: s.activeOrders, maxConcurrentOrders: s.maxConcurrentOrders, open: s.status === "open" })),
    recentAllocations: { total: recent[0]?.total ?? 0, rejected: recent[0]?.rejected ?? 0, windowMinutes: 30 },
    deadLetters: dead,
  };
  const order = { critical: 0, warning: 1, info: 2 } as const;
  const alerts = evaluateAlerts(signals).sort((a, b) => order[a.severity] - order[b.severity]);
  return { generatedAt: now.toISOString(), alerts };
}
