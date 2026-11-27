import { z } from "zod";

/**
 * Request and response schemas. The same objects validate requests at runtime and generate
 * the OpenAPI document (src/adapters/http/openapi.ts), so the docs cannot drift from the code.
 */

export const StoreId = z.string().regex(/^[A-Z]{3}-[A-Z]{3}$/, "store id like DXB-MRN").meta({ example: "DXB-MRN" });
export const SkuId = z.string().min(3).max(40).meta({ example: "DAI-MILK-1L" });
export const LatLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).meta({ id: "LatLng", example: { lat: 25.0805, lng: 55.1403 } });
export const OrderLine = z.object({ sku: SkuId, qty: z.number().int().min(1).max(50) }).meta({ id: "OrderLine" });
export const Lines = z.array(OrderLine).min(1).max(30);
export const ScenarioSchema = z.enum(["normal", "ramadan", "weekend_peak"]);

export const PlaceOrderBody = z
  .object({
    customer: LatLng,
    lines: Lines,
    promiseMinutes: z.number().int().min(10).max(120).default(30),
    policy: z.object({ allowSplit: z.boolean().default(true), allowPartial: z.boolean().default(false) }).partial().optional(),
    reservationTtlSeconds: z.number().int().min(10).max(3600).optional(),
  })
  .meta({
    id: "PlaceOrderRequest",
    example: { customer: { lat: 25.0772, lng: 55.1391 }, lines: [{ sku: "DAI-MILK-1L", qty: 2 }, { sku: "BAK-ARABIC-6", qty: 1 }], promiseMinutes: 30, policy: { allowSplit: true, allowPartial: false } },
  });

export const AllocateBody = PlaceOrderBody.omit({ reservationTtlSeconds: true }).meta({ id: "AllocateRequest" });

export const ReservationBody = z
  .object({ storeId: StoreId, lines: Lines, ttlSeconds: z.number().int().min(5).max(3600).default(600) })
  .meta({ id: "CreateReservationRequest", example: { storeId: "DXB-MRN", lines: [{ sku: "LAB-RACE-001", qty: 1 }], ttlSeconds: 120 } });

export const ReceiptBody = z
  .object({ qty: z.number().int().min(1).max(10_000), reason: z.string().max(200).optional() })
  .meta({ id: "ReceiptRequest", example: { qty: 24, reason: "supplier delivery" } });

export const AdjustBody = z
  .object({ onHand: z.number().int().min(0).max(100_000), expectedVersion: z.number().int().min(0), reason: z.string().min(3).max(200) })
  .meta({ id: "AdjustRequest", example: { onHand: 40, expectedVersion: 12, reason: "cycle count" } });

export const TransferBody = z
  .object({ fromStoreId: StoreId, toStoreId: StoreId, lines: Lines, etaMinutes: z.number().int().min(5).max(240).optional(), reason: z.string().max(200).optional() })
  .meta({ id: "TransferRequest", example: { fromStoreId: "DXB-JVC", toStoreId: "DXB-MRN", lines: [{ sku: "DAI-LABAN-1L", qty: 12 }] } });

export const DcDispatchBody = z
  .object({ toStoreId: StoreId, lines: Lines, reason: z.string().max(200).optional() })
  .meta({ id: "DcDispatchRequest", example: { toStoreId: "DXB-MRN", lines: [{ sku: "WAT-500-12", qty: 24 }] } });

export const StoreStatusBody = z.object({ status: z.enum(["open", "paused"]) }).meta({ id: "StoreStatusRequest", example: { status: "paused" } });

export const ScenarioBody = z.object({ scenario: ScenarioSchema }).meta({ id: "ScenarioRequest", example: { scenario: "ramadan" } });
export const ChaosBody = z.object({ webhookFailureRate: z.number().min(0).max(0.9) }).meta({ id: "ChaosRequest", example: { webhookFailureRate: 0.3 } });

export const OrdersQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.enum(["allocated", "picked", "delivered", "cancelled", "expired", "rejected"]).optional(),
  storeId: StoreId.optional(),
  source: z.enum(["api", "simulator"]).optional(),
});
export const WindowQuery = z.object({ windowMinutes: z.coerce.number().int().min(5).max(1440).default(60) });
export const LimitQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
export const EventsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), type: z.string().max(40).optional() });
export const DeliveriesQuery = z.object({ status: z.enum(["pending", "in_flight", "done", "dead"]).default("dead"), limit: z.coerce.number().int().min(1).max(200).default(50) });
export const ForecastQuery = z.object({ storeId: StoreId, sku: SkuId });

/* ---------------------------------------------------------------- response shapes (docs) */

export const Problem = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    code: z.string(),
    detail: z.string().optional(),
    requestId: z.string(),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    details: z.unknown().optional(),
  })
  .meta({ id: "Problem", description: "RFC 9457 problem document. `code` is stable and machine-readable." });

export const Candidate = z
  .object({
    storeId: z.string(),
    storeName: z.string(),
    distanceKm: z.number(),
    inZone: z.boolean(),
    open: z.boolean(),
    loadRatio: z.number(),
    prepMinutes: z.number(),
    travelMinutes: z.number(),
    etaMinutes: z.number(),
    fillRate: z.number(),
    coversAll: z.boolean(),
    score: z.number().nullable(),
    eligible: z.boolean(),
    rejections: z.array(z.string()),
  })
  .meta({ id: "CandidateEvaluation" });

export const Decision = z
  .object({
    outcome: z.enum(["single", "split", "partial", "rejected"]),
    assignments: z.array(z.object({ storeId: z.string(), lines: z.array(OrderLine), etaMinutes: z.number() })),
    unfulfilled: z.array(OrderLine),
    etaMinutes: z.number().nullable(),
    reason: z.string(),
    candidates: z.array(Candidate),
    engineVersion: z.string(),
  })
  .meta({ id: "AllocationDecision", description: "Explainable decision record: every store is listed with its score or the reasons it was rejected." });

export const Order = z
  .object({
    id: z.string(),
    status: z.enum(["allocated", "picked", "delivered", "cancelled", "expired", "rejected"]),
    source: z.enum(["api", "simulator"]),
    customer: LatLng,
    lines: z.array(OrderLine),
    promiseMinutes: z.number(),
    decision: Decision,
    reservationIds: z.array(z.string()),
    attempts: z.number().int(),
    conflicts: z.array(z.string()),
    computeMs: z.number(),
    valueAed: z.number(),
    createdAt: z.string(),
    etaAt: z.string().optional(),
  })
  .meta({ id: "Order" });

export const Stock = z
  .object({
    id: z.string(),
    storeId: z.string(),
    sku: z.string(),
    onHand: z.number().int(),
    reserved: z.number().int(),
    available: z.number().int(),
    inTransit: z.number().int(),
    reorderPoint: z.number().int(),
    orderUpTo: z.number().int(),
    version: z.number().int(),
  })
  .meta({ id: "StockRow", description: "Invariant: available = onHand - reserved. `version` increases on every change." });

export const Reservation = z
  .object({
    id: z.string(),
    storeId: z.string(),
    orderId: z.string().optional(),
    lines: z.array(OrderLine),
    status: z.enum(["active", "committed", "released", "expired"]),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .meta({ id: "Reservation" });
