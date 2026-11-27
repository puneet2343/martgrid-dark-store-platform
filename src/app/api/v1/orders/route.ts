import { route } from "@/adapters/http/handler";
import { OrdersQuery, PlaceOrderBody } from "@/adapters/http/schemas";
import { listOrders, placeOrder } from "@/services/orders";
import { currentScenario } from "@/services/simulator";

export const GET = route({ name: "GET /api/v1/orders", auth: "public", query: OrdersQuery }, async ({ query }) => ({ body: { data: await listOrders(query) } }));

/**
 * Place an order: allocate, reserve stock and record the decision in one transaction.
 * Requires an Idempotency-Key; a retry returns the original order with `Idempotent-Replayed: true`.
 */
export const POST = route(
  { name: "POST /api/v1/orders", auth: "key", body: PlaceOrderBody, idempotency: "required", drainOutbox: true },
  async ({ body, resourceId, requestId }) => {
    const { order } = await placeOrder({ ...body, source: "api", orderId: resourceId("ord"), scenario: await currentScenario() }, { requestId });
    return { status: order.status === "rejected" ? 200 : 201, body: order };
  },
);
