import { route } from "@/adapters/http/handler";
import { getStock, listMovements } from "@/services/inventory";

/** One stock row plus its most recent ledger entries. */
export const GET = route({ name: "GET /api/v1/stores/{storeId}/stock/{sku}", auth: "public" }, async ({ params }) => {
  const stock = await getStock(params.storeId, params.sku);
  const movements = await listMovements(params.storeId, params.sku, 25);
  return { body: { stock, movements }, headers: { etag: `"${stock.version}"` } };
});
