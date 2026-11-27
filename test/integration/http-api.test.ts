import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { POST as placeOrderRoute, GET as listOrdersRoute } from "@/app/api/v1/orders/route";
import { POST as reserveRoute } from "@/app/api/v1/reservations/route";
import { GET as openapiRoute } from "@/app/api/v1/openapi.json/route";
import { DEMO_API_KEY } from "@/lib/config";
import { LAB_SKU } from "@/services/setup";
import { MARINA_CUSTOMER, key, setLabStock, withSeededDatabase } from "../helpers";

withSeededDatabase("http");

const BASE = "http://localhost:3000/api/v1";

function req(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...(init.headers ?? {}) },
  });
}

const order = { customer: MARINA_CUSTOMER, lines: [{ sku: "DAI-LABAN-1L", qty: 1 }] };

describe("HTTP API", () => {
  it("requires an API key for writes and explains how to get one", async () => {
    const res = await placeOrderRoute(req("/orders", { method: "POST", body: order, headers: { "idempotency-key": key() } }));
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    const body = await res.json();
    expect(body).toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    expect(body.requestId).toBe(res.headers.get("x-request-id"));
  });

  it("validates bodies with field-level errors", async () => {
    const res = await placeOrderRoute(req("/orders", { method: "POST", body: { customer: { lat: 999 }, lines: [] }, headers: { "x-api-key": DEMO_API_KEY, "idempotency-key": key() } }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(body.errors.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(["body.customer.lat", "body.lines"]));
  });

  it("requires an Idempotency-Key on create endpoints", async () => {
    const res = await placeOrderRoute(req("/orders", { method: "POST", body: order, headers: { "x-api-key": DEMO_API_KEY } }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("replays the original response for a retried request and rejects a changed body", async () => {
    const k = key("order");
    const headers = { "x-api-key": DEMO_API_KEY, "idempotency-key": k, "x-request-id": "req_client_supplied_1" };
    const first = await placeOrderRoute(req("/orders", { method: "POST", body: order, headers }));
    expect(first.status).toBe(201);
    expect(first.headers.get("x-request-id")).toBe("req_client_supplied_1");
    expect(first.headers.get("x-ratelimit-limit")).toBe("120");
    const a = await first.json();
    const second = await placeOrderRoute(req("/orders", { method: "POST", body: order, headers }));
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect((await second.json()).id).toBe(a.id);
    const changed = await placeOrderRoute(req("/orders", { method: "POST", body: { ...order, lines: [{ sku: "DAI-LABAN-1L", qty: 2 }] }, headers }));
    expect(changed.status).toBe(422);
    const list = await (await listOrdersRoute(req("/orders?limit=5"))).json();
    expect(list.data.filter((o: { id: string }) => o.id === a.id)).toHaveLength(1);
  });

  it("concurrent HTTP reservations for the last units: 409s, never an oversell", async () => {
    await setLabStock("DXB-MRN", 5);
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        reserveRoute(req("/reservations", { method: "POST", body: { storeId: "DXB-MRN", lines: [{ sku: LAB_SKU.sku, qty: 1 }] }, headers: { "x-api-key": DEMO_API_KEY, "idempotency-key": key("r") } })),
      ),
    );
    const codes = responses.map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(5);
    expect(codes.filter((c) => c === 409)).toHaveLength(15);
  });

  it("serves an OpenAPI 3.1 document generated from the validation schemas", async () => {
    const doc = await openapiRoute(new Request(`${BASE}/openapi.json`)).json();
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.paths["/orders"].post.parameters.some((p: { name: string }) => p.name === "Idempotency-Key")).toBe(true);
    expect(doc.components.schemas.PlaceOrderRequest.properties.customer).toBeDefined();
  });
});
