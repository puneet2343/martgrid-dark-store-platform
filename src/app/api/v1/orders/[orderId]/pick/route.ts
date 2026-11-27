import { route } from "@/adapters/http/handler";
import { pickOrder } from "@/services/orders";

/** The picker confirmed every item: commit the reservations (stock leaves the shelf). */
export const POST = route({ name: "POST /api/v1/orders/{orderId}/pick", auth: "key", drainOutbox: true }, async ({ params, requestId }) => ({
  body: await pickOrder(params.orderId, { requestId }),
}));
