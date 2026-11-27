import type { LatLng, OrderLine } from "./types";
import { haversineKm, pointInPolygon } from "./geo";

/**
 * Order-to-store allocation engine.
 *
 * Pure function: given the order and a snapshot of every candidate store (location, zone,
 * open/paused, current load, free stock for the requested SKUs) it returns a decision plus a
 * full explanation of how every store was scored or why it was rejected.
 *
 * No I/O and no clock: the caller passes the snapshot, so the function is deterministic and
 * cheap to test (worked examples in docs/05-allocation-algorithm.md).
 */

export const ENGINE_VERSION = "alloc-v1.2";

export const WEIGHTS = {
  /** ETA as a share of the promised delivery time. */
  eta: 0.6,
  /** Store load (open orders / max concurrent orders). */
  load: 0.25,
  /** Distance as a share of the 6 km reference radius. */
  distance: 0.15,
} as const;

export const MODEL = {
  roadFactor: 1.35,
  riderSpeedKmh: 24,
  riderAssignMinutes: 3,
  splitHandoverMinutes: 4,
  splitScorePenalty: 0.2,
  referenceRadiusKm: 6,
  minPartialFillRate: 0.6,
} as const;

export interface StoreSnapshot {
  id: string;
  name: string;
  location: LatLng;
  zone: LatLng[];
  open: boolean;
  activeOrders: number;
  maxConcurrentOrders: number;
  pickCapacityPerHour: number;
  basePrepMinutes: number;
  /** Free (available) units per requested SKU. Missing SKU = 0. */
  stock: Record<string, number>;
}

export interface AllocationPolicy {
  allowSplit: boolean;
  allowPartial: boolean;
}

export interface AllocationRequest {
  customer: LatLng;
  lines: OrderLine[];
  promiseMinutes: number;
  policy: AllocationPolicy;
}

export interface CandidateEvaluation {
  storeId: string;
  storeName: string;
  distanceKm: number;
  inZone: boolean;
  open: boolean;
  loadRatio: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
  /** Fraction of requested units this store can supply on its own. */
  fillRate: number;
  coversAll: boolean;
  /** Lower is better. Only set for eligible stores. */
  score: number | null;
  eligible: boolean;
  rejections: string[];
}

export interface Assignment {
  storeId: string;
  lines: OrderLine[];
  etaMinutes: number;
}

export type AllocationOutcome = "single" | "split" | "partial" | "rejected";

export interface AllocationDecision {
  outcome: AllocationOutcome;
  assignments: Assignment[];
  unfulfilled: OrderLine[];
  etaMinutes: number | null;
  reason: string;
  candidates: CandidateEvaluation[];
  engineVersion: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function evaluateCandidate(store: StoreSnapshot, req: AllocationRequest): CandidateEvaluation {
  const distanceKm = haversineKm(store.location, req.customer);
  const inZone = pointInPolygon(req.customer, store.zone);
  const loadRatio = store.maxConcurrentOrders > 0 ? store.activeOrders / store.maxConcurrentOrders : 1;
  const queueMinutes = store.pickCapacityPerHour > 0 ? (store.activeOrders / store.pickCapacityPerHour) * 60 : 999;
  const prepMinutes = store.basePrepMinutes + queueMinutes;
  const travelMinutes = MODEL.riderAssignMinutes + ((distanceKm * MODEL.roadFactor) / MODEL.riderSpeedKmh) * 60;
  const etaMinutes = prepMinutes + travelMinutes;

  const requested = req.lines.reduce((s, l) => s + l.qty, 0);
  const suppliable = req.lines.reduce((s, l) => s + Math.min(l.qty, store.stock[l.sku] ?? 0), 0);
  const fillRate = requested > 0 ? suppliable / requested : 0;
  const coversAll = req.lines.every((l) => (store.stock[l.sku] ?? 0) >= l.qty);

  const rejections: string[] = [];
  if (!inZone) rejections.push("customer is outside the store's delivery zone");
  if (!store.open) rejections.push("store is closed or paused");
  if (loadRatio >= 1) rejections.push(`store is at capacity (${store.activeOrders}/${store.maxConcurrentOrders} open orders)`);
  if (etaMinutes > req.promiseMinutes) rejections.push(`ETA ${round1(etaMinutes)} min exceeds the ${req.promiseMinutes} min promise`);
  if (suppliable === 0) rejections.push("none of the requested items are in stock");

  const eligible = rejections.length === 0;
  const score = eligible
    ? round3(
        WEIGHTS.eta * (etaMinutes / req.promiseMinutes) +
          WEIGHTS.load * loadRatio +
          WEIGHTS.distance * (distanceKm / MODEL.referenceRadiusKm),
      )
    : null;

  return {
    storeId: store.id,
    storeName: store.name,
    distanceKm: round1(distanceKm),
    inZone,
    open: store.open,
    loadRatio: round3(loadRatio),
    prepMinutes: round1(prepMinutes),
    travelMinutes: round1(travelMinutes),
    etaMinutes: round1(etaMinutes),
    fillRate: round3(fillRate),
    coversAll,
    score,
    eligible,
    rejections,
  };
}

/** Deterministic ordering: lower score first, then store id, so both engines agree on ties. */
function byScore(a: CandidateEvaluation, b: CandidateEvaluation): number {
  return (a.score ?? Infinity) - (b.score ?? Infinity) || a.storeId.localeCompare(b.storeId);
}

export function allocate(stores: StoreSnapshot[], req: AllocationRequest): AllocationDecision {
  const candidates = stores.map((s) => evaluateCandidate(s, req));
  const byId = new Map(stores.map((s) => [s.id, s]));
  const eligible = candidates.filter((c) => c.eligible).sort(byScore);
  // Eligible stores by score, then rejected stores by distance (nearest rejections are the interesting ones).
  const sortedCandidates = [...candidates].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (!a.eligible) return a.distanceKm - b.distanceKm || a.storeId.localeCompare(b.storeId);
    return byScore(a, b);
  });

  // 1. A single store that can supply the whole basket.
  const full = eligible.find((c) => c.coversAll);
  if (full) {
    return {
      outcome: "single",
      assignments: [{ storeId: full.storeId, lines: req.lines.map((l) => ({ ...l })), etaMinutes: full.etaMinutes }],
      unfulfilled: [],
      etaMinutes: full.etaMinutes,
      reason: `${full.storeName} has every item, ETA ${full.etaMinutes} min, score ${full.score}.`,
      candidates: sortedCandidates,
      engineVersion: ENGINE_VERSION,
    };
  }

  // 2. Split across two stores: the primary supplies what it can, the secondary the rest.
  if (req.policy.allowSplit && eligible.length >= 2) {
    let best: { primary: CandidateEvaluation; secondary: CandidateEvaluation; a: OrderLine[]; b: OrderLine[]; eta: number; score: number } | null = null;
    for (const primary of eligible) {
      for (const secondary of eligible) {
        if (primary.storeId === secondary.storeId) continue;
        const ps = byId.get(primary.storeId)!.stock;
        const ss = byId.get(secondary.storeId)!.stock;
        const a: OrderLine[] = [];
        const b: OrderLine[] = [];
        let ok = true;
        for (const line of req.lines) {
          const fromA = Math.min(line.qty, ps[line.sku] ?? 0);
          const fromB = line.qty - fromA;
          if (fromB > (ss[line.sku] ?? 0)) {
            ok = false;
            break;
          }
          if (fromA > 0) a.push({ sku: line.sku, qty: fromA });
          if (fromB > 0) b.push({ sku: line.sku, qty: fromB });
        }
        if (!ok || b.length === 0) continue;
        const eta = round1(Math.max(primary.etaMinutes, secondary.etaMinutes) + MODEL.splitHandoverMinutes);
        if (eta > req.promiseMinutes) continue;
        const score = round3(Math.max(primary.score!, secondary.score!) + MODEL.splitScorePenalty);
        if (!best || score < best.score || (score === best.score && eta < best.eta)) {
          best = { primary, secondary, a, b, eta, score };
        }
      }
    }
    if (best) {
      return {
        outcome: "split",
        assignments: [
          { storeId: best.primary.storeId, lines: best.a, etaMinutes: best.primary.etaMinutes },
          { storeId: best.secondary.storeId, lines: best.b, etaMinutes: best.secondary.etaMinutes },
        ],
        unfulfilled: [],
        etaMinutes: best.eta,
        reason: `No single store has every item. ${best.primary.storeName} and ${best.secondary.storeName} together cover the basket; combined ETA ${best.eta} min including handover, score ${best.score}.`,
        candidates: sortedCandidates,
        engineVersion: ENGINE_VERSION,
      };
    }
  }

  // 3. Partial fulfilment from the store with the best fill rate (if the customer accepts substitutions/removals).
  if (req.policy.allowPartial && eligible.length > 0) {
    const bestFill = [...eligible].sort((a, b) => b.fillRate - a.fillRate || byScore(a, b))[0];
    if (bestFill.fillRate >= MODEL.minPartialFillRate) {
      const stock = byId.get(bestFill.storeId)!.stock;
      const lines: OrderLine[] = [];
      const unfulfilled: OrderLine[] = [];
      for (const line of req.lines) {
        const qty = Math.min(line.qty, stock[line.sku] ?? 0);
        if (qty > 0) lines.push({ sku: line.sku, qty });
        if (qty < line.qty) unfulfilled.push({ sku: line.sku, qty: line.qty - qty });
      }
      return {
        outcome: "partial",
        assignments: [{ storeId: bestFill.storeId, lines, etaMinutes: bestFill.etaMinutes }],
        unfulfilled,
        etaMinutes: bestFill.etaMinutes,
        reason: `No store or pair of stores covers the full basket. ${bestFill.storeName} supplies ${Math.round(bestFill.fillRate * 100)}% of units; the rest is removed.`,
        candidates: sortedCandidates,
        engineVersion: ENGINE_VERSION,
      };
    }
  }

  return {
    outcome: "rejected",
    assignments: [],
    unfulfilled: req.lines.map((l) => ({ ...l })),
    etaMinutes: null,
    reason: rejectionSummary(candidates),
    candidates: sortedCandidates,
    engineVersion: ENGINE_VERSION,
  };
}

function rejectionSummary(candidates: CandidateEvaluation[]): string {
  const inZone = candidates.filter((c) => c.inZone);
  if (inZone.length === 0) return "No store delivers to this location.";
  if (inZone.every((c) => !c.open)) return "Every store that covers this location is closed or paused.";
  if (inZone.every((c) => c.loadRatio >= 1 || !c.open)) return "Every store that covers this location is at capacity.";
  if (inZone.every((c) => c.rejections.some((r) => r.startsWith("ETA")))) return "No store can deliver within the promised time.";
  return "The basket cannot be covered from the stores in range (stock), even with a split.";
}
