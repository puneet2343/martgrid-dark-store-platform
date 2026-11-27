import type { DarkStore, DistributionCentre, Sku, StockPosition } from "./types";
import { haversineKm } from "./geo";

/**
 * Periodic-review (R, s, S) replenishment from the distribution centre, plus
 * inter-store transfer recommendations when a store will run out before the next DC delivery.
 */

/** z-value for a 95% cycle service level. */
export const DEFAULT_SERVICE_Z = 1.65;
/** The DC runs a dispatch wave every 12 hours in this model. */
export const DEFAULT_REVIEW_DAYS = 0.5;

export interface PolicyInput {
  meanDaily: number;
  sigmaDaily: number;
  leadTimeDays: number;
  reviewDays?: number;
  serviceZ?: number;
  shelfCapacity: number;
}

export interface StockPolicy {
  safetyStock: number;
  reorderPoint: number;
  orderUpTo: number;
}

export function stockPolicy(input: PolicyInput): StockPolicy {
  const review = input.reviewDays ?? DEFAULT_REVIEW_DAYS;
  const z = input.serviceZ ?? DEFAULT_SERVICE_Z;
  const exposure = input.leadTimeDays + review;
  const safetyStock = Math.ceil(z * input.sigmaDaily * Math.sqrt(exposure));
  const reorderPoint = Math.min(input.shelfCapacity, Math.ceil(input.meanDaily * input.leadTimeDays + safetyStock));
  const orderUpTo = Math.max(reorderPoint, Math.min(input.shelfCapacity, Math.ceil(input.meanDaily * exposure + safetyStock)));
  return { safetyStock, reorderPoint, orderUpTo };
}

/** Inventory position used for reorder decisions: what is free now plus what is already on its way. */
export function inventoryPosition(p: Pick<StockPosition, "available" | "inTransit">): number {
  return p.available + p.inTransit;
}

export interface ReplenishmentLine {
  storeId: string;
  sku: string;
  position: number;
  reorderPoint: number;
  orderUpTo: number;
  suggestedQty: number;
  casePack: number;
  /** Hours until the free stock runs out at the forecast rate. */
  hoursOfCover: number | null;
  reason: string;
}

export function suggestReplenishment(
  stock: StockPosition,
  sku: Sku,
  policy: StockPolicy,
  meanDaily: number,
): ReplenishmentLine | null {
  const position = inventoryPosition(stock);
  if (position > policy.reorderPoint) return null;
  const gap = policy.orderUpTo - position;
  if (gap <= 0) return null;
  // Round up to full cases, but never above the shelf space left.
  const shelfRoom = Math.max(0, sku.shelfCapacity - stock.onHand - stock.inTransit);
  let qty = Math.ceil(gap / sku.casePack) * sku.casePack;
  if (qty > shelfRoom) qty = Math.floor(shelfRoom / sku.casePack) * sku.casePack;
  if (qty <= 0) return null;
  const hoursOfCover = meanDaily > 0 ? round1((stock.available / meanDaily) * 24) : null;
  return {
    storeId: stock.storeId,
    sku: stock.sku,
    position,
    reorderPoint: policy.reorderPoint,
    orderUpTo: policy.orderUpTo,
    suggestedQty: qty,
    casePack: sku.casePack,
    hoursOfCover,
    reason: `Position ${position} is at or below the reorder point ${policy.reorderPoint}; ordering ${qty} units (${qty / sku.casePack} cases) brings it to ~${position + qty} against an order-up-to level of ${policy.orderUpTo}.`,
  };
}

export interface TruckLoad {
  dcId: string;
  storeId: string;
  trucks: number;
  units: number;
  lines: ReplenishmentLine[];
  /** Lowest hours-of-cover among the lines; drives dispatch priority. */
  urgencyHours: number | null;
}

/** Group suggestions into per-store truck runs and order them by urgency. */
export function planTruckLoads(dc: DistributionCentre, lines: ReplenishmentLine[]): TruckLoad[] {
  const byStore = new Map<string, ReplenishmentLine[]>();
  for (const line of lines) {
    const list = byStore.get(line.storeId) ?? [];
    list.push(line);
    byStore.set(line.storeId, list);
  }
  const loads: TruckLoad[] = [];
  for (const [storeId, storeLines] of byStore) {
    const units = storeLines.reduce((s, l) => s + l.suggestedQty, 0);
    const covers = storeLines.map((l) => l.hoursOfCover).filter((h): h is number => h !== null);
    loads.push({
      dcId: dc.id,
      storeId,
      trucks: Math.max(1, Math.ceil(units / dc.truckCapacityUnits)),
      units,
      lines: storeLines.sort((a, b) => (a.hoursOfCover ?? Infinity) - (b.hoursOfCover ?? Infinity)),
      urgencyHours: covers.length ? Math.min(...covers) : null,
    });
  }
  return loads.sort((a, b) => (a.urgencyHours ?? Infinity) - (b.urgencyHours ?? Infinity));
}

export interface TransferCandidate {
  store: DarkStore;
  stock: StockPosition;
  policy: StockPolicy;
  meanDaily: number;
  /** Hours until the next DC delivery could land at this store. */
  hoursToNextDelivery: number;
}

export interface TransferRecommendation {
  sku: string;
  fromStoreId: string;
  toStoreId: string;
  qty: number;
  distanceKm: number;
  receiverHoursOfCover: number;
  hoursToNextDelivery: number;
  donorExcess: number;
  reason: string;
}

export const MAX_TRANSFER_KM = 12;

/**
 * Recommend store-to-store transfers for one SKU. A receiver is a store whose free stock
 * runs out before its next DC delivery can arrive. A donor is a store in the same city
 * holding stock above its order-up-to level. Matching is greedy by distance.
 */
export function recommendTransfers(sku: Sku, candidates: TransferCandidate[]): TransferRecommendation[] {
  const receivers = candidates
    .filter((c) => c.store.status === "open" && c.meanDaily > 0)
    .map((c) => ({ c, cover: (c.stock.available / c.meanDaily) * 24 }))
    .filter(({ c, cover }) => cover < c.hoursToNextDelivery && inventoryPosition(c.stock) < c.policy.reorderPoint)
    .sort((a, b) => a.cover - b.cover);

  const donorExcess = new Map<string, number>();
  for (const c of candidates) {
    const excess = c.stock.available - c.policy.orderUpTo;
    if (excess > 0) donorExcess.set(c.store.id, excess);
  }

  const out: TransferRecommendation[] = [];
  for (const { c: receiver, cover } of receivers) {
    // Bring the receiver up to its reorder point; anything more can wait for the DC.
    let need = receiver.policy.reorderPoint - inventoryPosition(receiver.stock);
    const donors = candidates
      .filter((d) => d.store.id !== receiver.store.id && d.store.city === receiver.store.city)
      .filter((d) => (donorExcess.get(d.store.id) ?? 0) > 0)
      .map((d) => ({ d, km: haversineKm(d.store.location, receiver.store.location) }))
      .filter(({ km }) => km <= MAX_TRANSFER_KM)
      .sort((a, b) => a.km - b.km);
    for (const { d, km } of donors) {
      if (need <= 0) break;
      const excess = donorExcess.get(d.store.id) ?? 0;
      const qty = Math.min(need, excess);
      if (qty < Math.max(2, Math.ceil(sku.casePack / 2))) continue; // not worth a rider run
      donorExcess.set(d.store.id, excess - qty);
      need -= qty;
      out.push({
        sku: sku.sku,
        fromStoreId: d.store.id,
        toStoreId: receiver.store.id,
        qty,
        distanceKm: round1(km),
        receiverHoursOfCover: round1(cover),
        hoursToNextDelivery: round1(receiver.hoursToNextDelivery),
        donorExcess: excess,
        reason: `${receiver.store.name} runs out in ~${round1(cover)} h but the next DC delivery is ~${round1(receiver.hoursToNextDelivery)} h away. ${d.store.name} (${round1(km)} km) holds ${excess} units above its order-up-to level.`,
      });
    }
  }
  return out;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
