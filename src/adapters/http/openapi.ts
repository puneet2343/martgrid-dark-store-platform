import { z } from "zod";
import { DEMO_API_KEY } from "@/lib/config";
import * as S from "./schemas";

/**
 * OpenAPI 3.1 document generated from the zod schemas used for validation.
 * Component schemas come from every schema registered with `.meta({ id })`.
 */

type Method = "get" | "post" | "put" | "patch";

interface Endpoint {
  method: Method;
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: "public" | "key" | "admin" | "cron";
  body?: string;
  idempotent?: boolean;
  ifMatch?: boolean;
  query?: z.ZodObject;
  ok: { status: number; description: string; schema?: string };
  errors?: number[];
}

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });

const E: Endpoint[] = [
  { method: "get", path: "/health", tag: "System", summary: "Liveness and database round-trip", auth: "public", ok: { status: 200, description: "Healthy" }, errors: [503] },
  { method: "get", path: "/stores", tag: "Network", summary: "List dark stores with load and stock summary", auth: "public", ok: { status: 200, description: "Stores" } },
  { method: "get", path: "/stores/{storeId}", tag: "Network", summary: "Get one store (ETag carries its version)", auth: "public", ok: { status: 200, description: "Store" }, errors: [404] },
  { method: "patch", path: "/stores/{storeId}", tag: "Network", summary: "Pause or resume a store", description: "Send `If-Match: \"<version>\"` for optimistic concurrency; a stale version returns 409 VERSION_CONFLICT.", auth: "key", body: "StoreStatusRequest", ifMatch: true, ok: { status: 200, description: "Updated store" }, errors: [400, 401, 404, 409] },
  { method: "get", path: "/distribution-centres", tag: "Network", summary: "List distribution centres", auth: "public", ok: { status: 200, description: "DCs" } },
  { method: "get", path: "/catalogue", tag: "Network", summary: "SKU catalogue (simulated)", auth: "public", ok: { status: 200, description: "SKUs" } },
  { method: "get", path: "/stores/{storeId}/stock", tag: "Inventory", summary: "All stock rows for a store", auth: "public", ok: { status: 200, description: "Stock rows" }, errors: [404] },
  { method: "get", path: "/stores/{storeId}/stock/{sku}", tag: "Inventory", summary: "One stock row and its latest ledger entries", auth: "public", ok: { status: 200, description: "Row and movements" }, errors: [404] },
  { method: "post", path: "/stores/{storeId}/stock/{sku}/receipts", tag: "Inventory", summary: "Receive goods (idempotent)", description: "The idempotency key is stored on the ledger row under a unique index, so a retried or concurrent duplicate receipt never adds stock twice.", auth: "key", body: "ReceiptRequest", idempotent: true, ok: { status: 201, description: "Ledger row and new stock level" }, errors: [400, 401, 404, 409, 422, 429] },
  { method: "post", path: "/stores/{storeId}/stock/{sku}/adjustments", tag: "Inventory", summary: "Cycle count with optimistic concurrency", description: "`expectedVersion` must equal the row's current `version`; otherwise 409 VERSION_CONFLICT and nothing changes.", auth: "key", body: "AdjustRequest", ok: { status: 200, description: "Updated row", schema: "StockRow" }, errors: [400, 401, 404, 409] },
  { method: "get", path: "/inventory/heatmap", tag: "Inventory", summary: "Store x category stock health", auth: "public", ok: { status: 200, description: "Matrix" } },
  { method: "get", path: "/consistency", tag: "Inventory", summary: "Check stock invariants over the whole database", description: "available = onHand - reserved; reserved = active reservations; inTransit = open shipments; each row equals its latest ledger entry.", auth: "public", ok: { status: 200, description: "Report" } },
  { method: "post", path: "/allocations/preview", tag: "Allocation", summary: "Dry-run the allocation engine (no writes)", auth: "public", body: "AllocateRequest", ok: { status: 200, description: "Decision with every candidate explained" }, errors: [400] },
  { method: "post", path: "/orders", tag: "Orders", summary: "Place an order (allocate + reserve, idempotent)", description: "Allocation, store capacity, stock reservations, the order and its outbox events are written in one transaction. If stock changed since the snapshot, the engine re-runs on fresh data (up to 3 attempts). A retry with the same Idempotency-Key returns the original order with `Idempotent-Replayed: true`.", auth: "key", body: "PlaceOrderRequest", idempotent: true, ok: { status: 201, description: "Allocated order (200 when the decision is `rejected`)", schema: "Order" }, errors: [400, 401, 409, 422, 429] },
  { method: "get", path: "/orders", tag: "Orders", summary: "List recent orders", auth: "public", query: S.OrdersQuery, ok: { status: 200, description: "Orders" } },
  { method: "get", path: "/orders/{orderId}", tag: "Orders", summary: "Get an order with its decision record", auth: "public", ok: { status: 200, description: "Order", schema: "Order" }, errors: [404] },
  { method: "post", path: "/orders/{orderId}/pick", tag: "Orders", summary: "Confirm picking (commit reservations)", auth: "key", ok: { status: 200, description: "Order", schema: "Order" }, errors: [401, 404, 409] },
  { method: "post", path: "/orders/{orderId}/cancel", tag: "Orders", summary: "Cancel (release reservations)", auth: "key", ok: { status: 200, description: "Order", schema: "Order" }, errors: [401, 404, 409] },
  { method: "post", path: "/reservations", tag: "Reservations", summary: "Reserve stock with a time-to-live (idempotent)", description: "Never oversells: each line is a conditional update `available >= qty`. Use the LAB-RACE-001 SKU to try concurrent requests.", auth: "key", body: "CreateReservationRequest", idempotent: true, ok: { status: 201, description: "Reservation", schema: "Reservation" }, errors: [400, 401, 404, 409, 422, 429] },
  { method: "get", path: "/reservations/{reservationId}", tag: "Reservations", summary: "Get a reservation", auth: "public", ok: { status: 200, description: "Reservation", schema: "Reservation" }, errors: [404] },
  { method: "post", path: "/reservations/{reservationId}/commit", tag: "Reservations", summary: "Commit (units leave the shelf)", auth: "key", ok: { status: 200, description: "Reservation", schema: "Reservation" }, errors: [401, 404, 409] },
  { method: "post", path: "/reservations/{reservationId}/release", tag: "Reservations", summary: "Release (units return to available)", auth: "key", ok: { status: 200, description: "Reservation", schema: "Reservation" }, errors: [401, 404, 409] },
  { method: "get", path: "/replenishment/plan", tag: "Replenishment", summary: "Reorder suggestions, truck loads and transfer recommendations", auth: "public", ok: { status: 200, description: "Plan" } },
  { method: "get", path: "/forecast", tag: "Replenishment", summary: "Forecast and stock policy for one store x SKU", auth: "public", query: S.ForecastQuery, ok: { status: 200, description: "Forecast" }, errors: [400, 404] },
  { method: "get", path: "/shipments", tag: "Replenishment", summary: "Recent shipments", auth: "public", query: S.LimitQuery, ok: { status: 200, description: "Shipments" } },
  { method: "post", path: "/shipments/transfers", tag: "Replenishment", summary: "Inter-store transfer (idempotent)", auth: "key", body: "TransferRequest", idempotent: true, ok: { status: 201, description: "Shipment" }, errors: [400, 401, 404, 409, 422] },
  { method: "post", path: "/shipments/dc", tag: "Replenishment", summary: "DC replenishment run (idempotent)", auth: "key", body: "DcDispatchRequest", idempotent: true, ok: { status: 201, description: "Shipment" }, errors: [400, 401, 404, 422] },
  { method: "get", path: "/events", tag: "Events", summary: "Recent domain events (outbox)", auth: "public", query: S.EventsQuery, ok: { status: 200, description: "Events and outbox stats" } },
  { method: "get", path: "/events/deliveries", tag: "Events", summary: "Deliveries by status (`dead` = dead-letter queue)", auth: "public", query: S.DeliveriesQuery, ok: { status: 200, description: "Deliveries" } },
  { method: "post", path: "/events/deliveries/{deliveryId}/replay", tag: "Events", summary: "Replay a dead letter", auth: "key", ok: { status: 200, description: "Delivery" }, errors: [401, 404, 409] },
  { method: "post", path: "/events/dispatch", tag: "Events", summary: "Run the outbox dispatcher once", auth: "key", ok: { status: 200, description: "Dispatch result" } },
  { method: "get", path: "/audit", tag: "Events", summary: "Audit trail", auth: "public", ok: { status: 200, description: "Audit entries" } },
  { method: "get", path: "/alerts", tag: "Observability", summary: "Live early-warning alerts", auth: "public", ok: { status: 200, description: "Alerts" } },
  { method: "get", path: "/metrics", tag: "Observability", summary: "Latency percentiles and business metrics", auth: "public", query: S.WindowQuery, ok: { status: 200, description: "Metrics" } },
  { method: "get", path: "/metrics/prometheus", tag: "Observability", summary: "Prometheus text format", auth: "public", ok: { status: 200, description: "text/plain" } },
  { method: "get", path: "/simulator", tag: "Simulator", summary: "Simulator state (SIMULATED order stream)", auth: "public", ok: { status: 200, description: "State" } },
  { method: "post", path: "/simulator/tick", tag: "Simulator", summary: "Advance the simulator (globally throttled)", auth: "key", ok: { status: 200, description: "Tick result" } },
  { method: "put", path: "/simulator/scenario", tag: "Simulator", summary: "Switch demand scenario", auth: "key", body: "ScenarioRequest", ok: { status: 200, description: "State" }, errors: [400, 401] },
  { method: "put", path: "/simulator/chaos", tag: "Simulator", summary: "Set partner-webhook failure rate", auth: "key", body: "ChaosRequest", ok: { status: 200, description: "State" }, errors: [400, 401] },
  { method: "post", path: "/admin/reset", tag: "System", summary: "Drop and re-seed the demo database", auth: "admin", ok: { status: 200, description: "Reset" }, errors: [401, 403] },
];

const ERROR_TEXT: Record<number, string> = {
  400: "Validation failed (VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED)",
  401: "Missing or invalid API key",
  403: "Key lacks permission",
  404: "Not found",
  409: "Conflict: INSUFFICIENT_STOCK, STORE_AT_CAPACITY, VERSION_CONFLICT, RESERVATION_NOT_ACTIVE, IDEMPOTENCY_IN_PROGRESS",
  422: "IDEMPOTENCY_KEY_REUSED: same key, different body",
  429: "Rate limited (see Retry-After)",
  503: "Database unavailable",
};

function queryParams(q?: z.ZodObject) {
  if (!q) return [];
  const json = z.toJSONSchema(q, { io: "input", unrepresentable: "any" }) as { properties?: Record<string, object>; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([name, schema]) => ({ name, in: "query", required: json.required?.includes(name) ?? false, schema }));
}

export function buildOpenApi(origin: string) {
  const components = z.toJSONSchema(z.globalRegistry, { uri: (id) => `#/components/schemas/${id}`, io: "input", unrepresentable: "any" }) as { schemas: Record<string, unknown> };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of E) {
    const pathParams = [...e.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const headerParams = [
      ...(e.idempotent ? [{ name: "Idempotency-Key", in: "header", required: true, description: "Unique per logical operation (e.g. a UUID). Retries must reuse it.", schema: { type: "string", minLength: 8, maxLength: 128 } }] : []),
      ...(e.ifMatch ? [{ name: "If-Match", in: "header", required: false, description: "Version you read, e.g. \"7\".", schema: { type: "string" } }] : []),
      { name: "X-Request-Id", in: "header", required: false, description: "Optional; echoed back and attached to logs and events.", schema: { type: "string" } },
    ];
    const responses: Record<string, unknown> = {
      [e.ok.status]: { description: e.ok.description, content: { "application/json": { schema: e.ok.schema ? ref(e.ok.schema) : { type: "object" } } } },
    };
    for (const code of e.errors ?? []) responses[code] = { description: ERROR_TEXT[code], content: { "application/problem+json": { schema: ref("Problem") } } };
    paths[e.path] ??= {};
    paths[e.path][e.method] = {
      tags: [e.tag],
      summary: e.summary,
      description: [e.description, e.auth === "key" ? `Requires an API key (demo key: \`${DEMO_API_KEY}\`).` : e.auth === "admin" ? "Admin key only." : undefined].filter(Boolean).join("\n\n") || undefined,
      operationId: `${e.method}${e.path.replace(/[{}]/g, "").replace(/\/(\w)/g, (_, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9]/g, "")}`,
      security: e.auth === "public" ? [] : [{ apiKey: [] }],
      parameters: [...pathParams, ...queryParams(e.query), ...headerParams],
      ...(e.body ? { requestBody: { required: true, content: { "application/json": { schema: ref(e.body) } } } } : {}),
      responses,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "MartGrid API",
      version: "1.0.0",
      description:
        "Dark-store network platform: a case study built for talabat's DMarts Network Management team. All data is SIMULATED.\n\n" +
        `Write endpoints need \`X-API-Key: ${DEMO_API_KEY}\` (public demo key, rate limited per IP). ` +
        "Errors use RFC 9457 problem documents with a stable `code`. Every response carries `X-Request-Id` and rate-limit headers.",
    },
    servers: [{ url: `${origin}/api/v1` }],
    tags: ["Orders", "Allocation", "Reservations", "Inventory", "Replenishment", "Events", "Observability", "Network", "Simulator", "System"].map((name) => ({ name })),
    components: {
      securitySchemes: { apiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
      schemas: components.schemas,
    },
    paths,
  };
}
