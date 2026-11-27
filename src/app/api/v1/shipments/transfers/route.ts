import { route } from "@/adapters/http/handler";
import { TransferBody } from "@/adapters/http/schemas";
import { haversineKm } from "@/domain/geo";
import { STORES } from "@/domain/network-data";
import { AppError } from "@/lib/errors";
import { dispatchShipment } from "@/services/inventory";

/** Store-to-store transfer. Donor stock leaves at once; the receiver sees it as in transit until arrival. */
export const POST = route(
  { name: "POST /api/v1/shipments/transfers", auth: "key", body: TransferBody, idempotency: "required", drainOutbox: true },
  async ({ body, principal, idempotencyKey, requestId }) => {
    const from = STORES.find((s) => s.id === body.fromStoreId);
    const to = STORES.find((s) => s.id === body.toStoreId);
    if (!from || !to) throw new AppError("NOT_FOUND", "Unknown store.");
    if (from.city !== to.city) throw new AppError("VALIDATION_FAILED", "Transfers are only allowed within the same city.");
    const eta = body.etaMinutes ?? Math.round(10 + (haversineKm(from.location, to.location) * 1.35 * 60) / 24);
    const { shipment } = await dispatchShipment(
      { kind: "transfer", fromId: from.id, toStoreId: to.id, lines: body.lines, etaMinutes: eta, reason: body.reason ?? "inter-store transfer", idempotencyKey: `${principal.id}|transfer|${idempotencyKey}` },
      { requestId },
    );
    return { status: 201, body: shipment };
  },
);
