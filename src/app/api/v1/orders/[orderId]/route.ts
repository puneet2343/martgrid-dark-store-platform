import { route } from "@/adapters/http/handler";
import { getOrder } from "@/services/orders";

export const GET = route({ name: "GET /api/v1/orders/{orderId}", auth: "public" }, async ({ params }) => ({ body: await getOrder(params.orderId) }));
