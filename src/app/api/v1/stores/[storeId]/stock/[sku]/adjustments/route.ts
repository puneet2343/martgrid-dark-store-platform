import { route } from "@/adapters/http/handler";
import { AdjustBody } from "@/adapters/http/schemas";
import { adjustStock } from "@/services/inventory";

/** Cycle count. Optimistic concurrency: `expectedVersion` must match the row's current version. */
export const POST = route(
  { name: "POST /api/v1/stores/{storeId}/stock/{sku}/adjustments", auth: "key", body: AdjustBody, drainOutbox: true },
  async ({ params, body, requestId }) => {
    const stock = await adjustStock({ storeId: params.storeId, sku: params.sku, ...body }, { requestId });
    return { body: stock, headers: { etag: `"${stock.version}"` } };
  },
);
