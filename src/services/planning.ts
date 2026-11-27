import { getDb } from "@/adapters/mongo/client";
import { col, type DcDoc, type StockDoc, type StoreDoc } from "@/adapters/mongo/collections";
import { scenarioVolumeFactor, skuScenarioFactor, syntheticHistory, type DailyPoint } from "@/domain/demand";
import { forecastDemand, type ForecastResult } from "@/domain/forecasting";
import {
  planTruckLoads,
  recommendTransfers,
  stockPolicy,
  suggestReplenishment,
  type ReplenishmentLine,
  type StockPolicy,
  type TransferCandidate,
  type TransferRecommendation,
  type TruckLoad,
} from "@/domain/replenishment";
import { gstDateKey, gstMinuteOfDay } from "@/domain/time";
import type { DarkStore, Scenario, Sku } from "@/domain/types";
import { DISTRIBUTION_CENTRES, SKUS, STORES } from "@/domain/network-data";
import { notFound } from "@/lib/errors";

/**
 * Forecasts, stock policies, replenishment and transfer planning.
 * Forecasts are deterministic for a (local date, scenario), so they are cached per process.
 */

const SKU_BY_ID = new Map(SKUS.map((s) => [s.sku, s]));
const STORE_BY_ID = new Map(STORES.map((s) => [s.id, s]));
const DC_BY_ID = new Map(DISTRIBUTION_CENTRES.map((d) => [d.id, d]));

/** The DC sends a dispatch wave at 06:00 and 18:00 local time (simulated). */
export const DISPATCH_WAVES_GST = [6 * 60, 18 * 60];

export function hoursToNextDelivery(leadTimeHours: number, now: Date): number {
  const m = gstMinuteOfDay(now);
  const next = DISPATCH_WAVES_GST.find((w) => w > m) ?? DISPATCH_WAVES_GST[0] + 24 * 60;
  return (next - m) / 60 + leadTimeHours;
}

const forecastCache = new Map<string, { history: DailyPoint[]; forecast: ForecastResult }>();

export function eventMultiplier(sku: Sku, scenario: Scenario): number {
  return skuScenarioFactor(sku, scenario) * scenarioVolumeFactor(scenario);
}

export function forecastFor(store: DarkStore, sku: Sku, now: Date, scenario: Scenario) {
  const key = `${gstDateKey(now)}|${scenario}|${store.id}|${sku.sku}`;
  let hit = forecastCache.get(key);
  if (!hit) {
    if (forecastCache.size > 5_000) forecastCache.clear();
    const history = syntheticHistory(store, sku, now, 28);
    hit = { history, forecast: forecastDemand(history, { eventMultiplier: eventMultiplier(sku, scenario), horizonDays: 7 }) };
    forecastCache.set(key, hit);
  }
  return hit;
}

export function policyFor(store: DarkStore, sku: Sku, now: Date, scenario: Scenario): StockPolicy {
  const dc = DC_BY_ID.get(store.dcId)!;
  const { forecast } = forecastFor(store, sku, now, scenario);
  return stockPolicy({ meanDaily: forecast.meanDaily, sigmaDaily: forecast.sigmaDaily, leadTimeDays: dc.leadTimeHours / 24, shelfCapacity: sku.shelfCapacity });
}

export function policiesKey(now: Date, scenario: Scenario) {
  return `${gstDateKey(now)}|${scenario}`;
}

/** Write today's reorder point / order-up-to level onto every stock row (used for stock.low events). */
export async function syncPolicies(now: Date, scenario: Scenario): Promise<number> {
  const db = getDb();
  const ops = [];
  for (const store of STORES) {
    for (const sku of SKUS) {
      const p = policyFor(store, sku, now, scenario);
      ops.push({ updateOne: { filter: { _id: `${store.id}:${sku.sku}` }, update: { $set: { reorderPoint: p.reorderPoint, orderUpTo: p.orderUpTo } } } });
    }
  }
  const res = await col.stock(db).bulkWrite(ops, { ordered: false });
  return res.modifiedCount;
}

export interface ForecastView {
  storeId: string;
  sku: string;
  skuName: string;
  scenario: Scenario;
  history: DailyPoint[];
  forecast: ForecastResult;
  policy: StockPolicy;
  leadTimeHours: number;
  hoursToNextDelivery: number;
}

export function forecastView(storeId: string, skuId: string, now: Date, scenario: Scenario): ForecastView {
  const store = STORE_BY_ID.get(storeId);
  if (!store) throw notFound(`Store ${storeId}`);
  const sku = SKU_BY_ID.get(skuId);
  if (!sku) throw notFound(`SKU ${skuId}`);
  const dc = DC_BY_ID.get(store.dcId)!;
  const { history, forecast } = forecastFor(store, sku, now, scenario);
  return {
    storeId,
    sku: skuId,
    skuName: sku.name,
    scenario,
    history,
    forecast,
    policy: policyFor(store, sku, now, scenario),
    leadTimeHours: dc.leadTimeHours,
    hoursToNextDelivery: Math.round(hoursToNextDelivery(dc.leadTimeHours, now) * 10) / 10,
  };
}

export interface ReplenishmentPlan {
  generatedAt: string;
  scenario: Scenario;
  method: string;
  suggestions: (ReplenishmentLine & { storeName: string; skuName: string; meanDaily: number })[];
  truckLoads: TruckLoad[];
  transfers: (TransferRecommendation & { skuName: string; fromStoreName: string; toStoreName: string })[];
  summary: { linesBelowReorderPoint: number; unitsSuggested: number; trucks: number; transfers: number };
}

export async function planReplenishment(now: Date, scenario: Scenario): Promise<ReplenishmentPlan> {
  const db = getDb();
  const [stockRows, storeDocs] = await Promise.all([
    col.stock(db).find({ sku: { $in: SKUS.map((s) => s.sku) } }).toArray(),
    col.stores(db).find({}).toArray(),
  ]);
  const storeById = new Map<string, StoreDoc>(storeDocs.map((s) => [s._id, s]));
  const suggestions: ReplenishmentPlan["suggestions"] = [];
  const bySku = new Map<string, TransferCandidate[]>();

  for (const row of stockRows) {
    const store = storeById.get(row.storeId);
    const sku = SKU_BY_ID.get(row.sku);
    if (!store || !sku) continue;
    const dc = DC_BY_ID.get(store.dcId)!;
    const { forecast } = forecastFor(store, sku, now, scenario);
    const policy = policyFor(store, sku, now, scenario);
    const line = suggestReplenishment(row, sku, policy, forecast.meanDaily);
    if (line) suggestions.push({ ...line, storeName: store.name, skuName: sku.name, meanDaily: forecast.meanDaily });
    const list = bySku.get(row.sku) ?? [];
    list.push({ store, stock: row, policy, meanDaily: forecast.meanDaily, hoursToNextDelivery: hoursToNextDelivery(dc.leadTimeHours, now) });
    bySku.set(row.sku, list);
  }

  const truckLoads: TruckLoad[] = [];
  for (const dc of DISTRIBUTION_CENTRES) {
    const storeIds = new Set(STORES.filter((s) => s.dcId === dc.id).map((s) => s.id));
    truckLoads.push(...planTruckLoads(dc, suggestions.filter((l) => storeIds.has(l.storeId))));
  }
  truckLoads.sort((a, b) => (a.urgencyHours ?? Infinity) - (b.urgencyHours ?? Infinity));

  const transfers: ReplenishmentPlan["transfers"] = [];
  for (const [skuId, candidates] of bySku) {
    const sku = SKU_BY_ID.get(skuId)!;
    for (const t of recommendTransfers(sku, candidates)) {
      transfers.push({ ...t, skuName: sku.name, fromStoreName: storeById.get(t.fromStoreId)?.name ?? t.fromStoreId, toStoreName: storeById.get(t.toStoreId)?.name ?? t.toStoreId });
    }
  }
  transfers.sort((a, b) => a.receiverHoursOfCover - b.receiverHoursOfCover);
  suggestions.sort((a, b) => (a.hoursOfCover ?? Infinity) - (b.hoursOfCover ?? Infinity));

  return {
    generatedAt: now.toISOString(),
    scenario,
    method: "Periodic review (R, s, S): s = mean demand over lead time + z * sigma * sqrt(lead time + review period), z = 1.65 (95% cycle service level). Forecast: exponential smoothing on a de-seasonalised series x day-of-week index x scenario multiplier.",
    suggestions,
    truckLoads,
    transfers,
    summary: {
      linesBelowReorderPoint: suggestions.length,
      unitsSuggested: suggestions.reduce((s, l) => s + l.suggestedQty, 0),
      trucks: truckLoads.reduce((s, t) => s + t.trucks, 0),
      transfers: transfers.length,
    },
  };
}

export function dcFor(storeId: string): DcDoc | undefined {
  const store = STORE_BY_ID.get(storeId);
  const dc = store ? DC_BY_ID.get(store.dcId) : undefined;
  return dc ? { ...dc, _id: dc.id } : undefined;
}

export type { StockDoc };
