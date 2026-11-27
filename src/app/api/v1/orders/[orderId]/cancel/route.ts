import { route } from "@/adapters/http/handler";
import { cancelOrder } from "@/services/orders";

/** Cancel an allocated order: reservations are released and store capacity is freed. */
export const POST = route({ name: "POST /api/v1/orders/{orderId}/cancel", auth: "key", drainOutbox: true }, async ({ params, requestId }) => ({
  body: await cancelOrder(params.orderId, { requestId }),
}));
