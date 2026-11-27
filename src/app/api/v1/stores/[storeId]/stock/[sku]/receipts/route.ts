import { route } from "@/adapters/http/handler";
import { ReceiptBody } from "@/adapters/http/schemas";
import { receiveStock } from "@/services/inventory";

/** Goods received. Idempotent: the same Idempotency-Key never adds stock twice. */
export const POST = route(
  { name: "POST /api/v1/stores/{storeId}/stock/{sku}/receipts", auth: "key", body: ReceiptBody, idempotency: "required", drainOutbox: true },
  async ({ params, body, idempotencyKey, principal, requestId }) => {
    const r = await receiveStock(
      { storeId: params.storeId, sku: params.sku, qty: body.qty, reason: body.reason, idempotencyKey: `${principal.id}|receipt|${idempotencyKey}` },
      { requestId },
    );
    return { status: 201, body: { movement: r.movement, stock: r.stock } };
  },
);
