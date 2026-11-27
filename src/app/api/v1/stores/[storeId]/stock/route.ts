import { route } from "@/adapters/http/handler";
import { getStoreStock } from "@/services/inventory";
import { getStore } from "@/services/network";

export const GET = route({ name: "GET /api/v1/stores/{storeId}/stock", auth: "public" }, async ({ params }) => {
  await getStore(params.storeId);
  return { body: { data: await getStoreStock(params.storeId) } };
});
