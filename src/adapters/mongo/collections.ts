import type { Db } from "mongodb";
import type { DarkStore, DistributionCentre, LatLng, OrderLine, Scenario, Sku, StockPosition } from "@/domain/types";
import type { AllocationDecision, AllocationPolicy, Assignment } from "@/domain/allocation";

/**
 * Persistence model. Documents are plain data; all invariants are enforced by the services
 * with conditional updates and multi-document transactions (see docs/04-data-model.md).
 */

export interface StoreDoc extends DarkStore {
  _id: string;
  /** Orders allocated to this store and not yet picked. Changed only with conditional $inc. */
  activeOrders: number;
  version: number;
  updatedAt: Date;
}

export interface SkuDoc extends Sku {
  _id: string;
  lab?: boolean;
}

export interface DcDoc extends DistributionCentre {
  _id: string;
}

/** One row per store x SKU. Invariant: available = onHand - reserved, all >= 0. */
export interface StockDoc extends StockPosition {
  _id: string;
  reorderPoint: number;
  orderUpTo: number;
  /** Incremented on every change; used for optimistic concurrency on manual adjustments. */
  version: number;
  updatedAt: Date;
}

export type MovementType = "receipt" | "reserve" | "release" | "commit" | "adjust" | "transfer_out" | "dispatch";

export interface StockLevels {
  onHand: number;
  reserved: number;
  available: number;
  inTransit: number;
}

/** Append-only stock ledger. Replaying it reproduces every StockDoc. */
export interface MovementDoc {
  _id: string;
  storeId: string;
  sku: string;
  type: MovementType;
  qty: number;
  delta: StockLevels;
  after: StockLevels;
  /** The stock row's version after this change: a gap-free sequence per store x SKU. */
  version: number;
  ref?: { orderId?: string; reservationId?: string; shipmentId?: string };
  idempotencyKey?: string;
  reason?: string;
  requestId?: string;
  at: Date;
}

export type ReservationStatus = "active" | "committed" | "released" | "expired";

export interface ReservationDoc {
  _id: string;
  storeId: string;
  orderId?: string;
  lines: OrderLine[];
  status: ReservationStatus;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  closedReason?: string;
}

export type OrderStatus = "allocated" | "picked" | "delivered" | "cancelled" | "expired" | "rejected";

export interface OrderDoc {
  _id: string;
  status: OrderStatus;
  source: "api" | "simulator";
  customer: LatLng;
  lines: OrderLine[];
  promiseMinutes: number;
  policy: AllocationPolicy;
  decision: AllocationDecision;
  assignments: Assignment[];
  reservationIds: string[];
  /** Allocation attempts (a retry happens when stock or capacity changed under us). */
  attempts: number;
  conflicts: string[];
  computeMs: number;
  scenario: Scenario;
  valueAed: number;
  createdAt: Date;
  updatedAt: Date;
  pickDueAt?: Date;
  pickedAt?: Date;
  etaAt?: Date;
  deliveredAt?: Date;
  closedAt?: Date;
}

export interface ShipmentDoc {
  _id: string;
  kind: "dc" | "transfer";
  fromId: string;
  toStoreId: string;
  lines: OrderLine[];
  status: "in_transit" | "received";
  reason: string;
  dispatchedAt: Date;
  arriveAt: Date;
  receivedAt?: Date;
}

export interface EventDoc {
  _id: string;
  type: string;
  aggregate: { type: string; id: string };
  payload: Record<string, unknown>;
  occurredAt: Date;
  requestId?: string;
  consumers: string[];
}

export type DeliveryStatus = "pending" | "in_flight" | "done" | "dead";

export interface DeliveryDoc {
  _id: string;
  eventId: string;
  eventType: string;
  consumer: string;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: Date;
  leaseUntil?: Date;
  lastError?: string;
  createdAt: Date;
  doneAt?: Date;
  deadAt?: Date;
  replays?: number;
}

export interface InboxDoc {
  _id: string;
  consumer: string;
  eventId: string;
  processedAt: Date;
}

export interface AuditDoc {
  _id: string;
  eventType: string;
  aggregate: { type: string; id: string };
  summary: string;
  requestId?: string;
  at: Date;
}

export interface StatsHourlyDoc {
  _id: string;
  hour: Date;
  storeId: string;
  orders: number;
  single: number;
  split: number;
  partial: number;
  rejected: number;
  units: number;
  valueAed: number;
}

export interface SalesDailyDoc {
  _id: string;
  date: string;
  storeId: string;
  sku: string;
  units: number;
}

export interface IdempotencyDoc {
  _id: string;
  scope: string;
  requestHash: string;
  status: "in_progress" | "completed";
  response?: { status: number; body: unknown };
  lockedUntil: Date;
  createdAt: Date;
  expiresAt: Date;
}

export interface RateLimitDoc {
  _id: string;
  count: number;
  expiresAt: Date;
}

export interface HttpMetricDoc {
  _id: string;
  route: string;
  minute: Date;
  count: number;
  errors: number;
  sumMs: number;
  /** Histogram: bucket index -> count. */
  buckets: Record<string, number>;
}

export interface SimStateDoc {
  _id: string;
  scenario: Scenario;
  lastTickAt: Date;
  lastReplenishAt: Date;
  policiesKey: string;
  ticks: number;
  ordersGenerated: number;
  webhookFailureRate: number;
}

export interface MetaDoc {
  _id: string;
  version: number;
  at: Date;
}

export interface WebhookLogDoc {
  _id: string;
  eventType: string;
  deliveredAt: Date;
  attempt: number;
}

export const col = {
  stores: (db: Db) => db.collection<StoreDoc>("stores"),
  skus: (db: Db) => db.collection<SkuDoc>("skus"),
  dcs: (db: Db) => db.collection<DcDoc>("distribution_centres"),
  stock: (db: Db) => db.collection<StockDoc>("stock"),
  movements: (db: Db) => db.collection<MovementDoc>("stock_movements"),
  reservations: (db: Db) => db.collection<ReservationDoc>("reservations"),
  orders: (db: Db) => db.collection<OrderDoc>("orders"),
  shipments: (db: Db) => db.collection<ShipmentDoc>("shipments"),
  events: (db: Db) => db.collection<EventDoc>("outbox_events"),
  deliveries: (db: Db) => db.collection<DeliveryDoc>("outbox_deliveries"),
  inbox: (db: Db) => db.collection<InboxDoc>("consumer_inbox"),
  audit: (db: Db) => db.collection<AuditDoc>("audit_log"),
  statsHourly: (db: Db) => db.collection<StatsHourlyDoc>("stats_hourly"),
  salesDaily: (db: Db) => db.collection<SalesDailyDoc>("sales_daily"),
  idempotency: (db: Db) => db.collection<IdempotencyDoc>("idempotency_keys"),
  rateLimits: (db: Db) => db.collection<RateLimitDoc>("rate_limits"),
  httpMetrics: (db: Db) => db.collection<HttpMetricDoc>("http_metrics"),
  sim: (db: Db) => db.collection<SimStateDoc>("sim_state"),
  meta: (db: Db) => db.collection<MetaDoc>("meta"),
  webhookLog: (db: Db) => db.collection<WebhookLogDoc>("partner_webhook_log"),
};

export const stockId = (storeId: string, sku: string) => `${storeId}:${sku}`;

const DAY = 86_400;

/**
 * Indexes, including TTL retention for the demo database (the free tier is 512 MB).
 * A production system would archive the ledger and audit log instead of expiring them.
 */
export async function ensureIndexes(db: Db) {
  await Promise.all([
    col.stock(db).createIndex({ storeId: 1 }),
    col.stock(db).createIndex({ sku: 1 }),
    col.movements(db).createIndex(
      { idempotencyKey: 1 },
      { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
    ),
    col.movements(db).createIndex({ storeId: 1, sku: 1, version: -1 }),
    col.movements(db).createIndex({ at: 1 }, { expireAfterSeconds: 14 * DAY }),
    col.reservations(db).createIndex({ status: 1, expiresAt: 1 }),
    col.reservations(db).createIndex({ updatedAt: 1 }, { expireAfterSeconds: 14 * DAY }),
    col.orders(db).createIndex({ createdAt: -1 }),
    col.orders(db).createIndex({ status: 1, pickDueAt: 1 }),
    col.orders(db).createIndex({ status: 1, etaAt: 1 }),
    col.orders(db).createIndex({ "assignments.storeId": 1, createdAt: -1 }),
    col.orders(db).createIndex({ updatedAt: 1 }, { expireAfterSeconds: 14 * DAY }),
    col.shipments(db).createIndex({ status: 1, arriveAt: 1 }),
    col.shipments(db).createIndex({ dispatchedAt: 1 }, { expireAfterSeconds: 14 * DAY }),
    col.events(db).createIndex({ type: 1, occurredAt: -1 }),
    col.events(db).createIndex({ occurredAt: -1 }, { expireAfterSeconds: 7 * DAY }),
    col.deliveries(db).createIndex({ status: 1, nextAttemptAt: 1 }),
    col.deliveries(db).createIndex({ eventId: 1 }),
    col.deliveries(db).createIndex({ createdAt: 1 }, { expireAfterSeconds: 7 * DAY }),
    col.inbox(db).createIndex({ processedAt: 1 }, { expireAfterSeconds: 8 * DAY }),
    col.audit(db).createIndex({ "aggregate.id": 1, at: -1 }),
    col.audit(db).createIndex({ at: -1 }, { expireAfterSeconds: 30 * DAY }),
    col.statsHourly(db).createIndex({ hour: 1 }),
    col.salesDaily(db).createIndex({ date: 1, storeId: 1 }),
    col.idempotency(db).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    col.rateLimits(db).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    col.httpMetrics(db).createIndex({ minute: 1 }, { expireAfterSeconds: 2 * DAY }),
    col.webhookLog(db).createIndex({ deliveredAt: 1 }, { expireAfterSeconds: 7 * DAY }),
  ]);
}
