import { route } from "@/adapters/http/handler";
import { DcDispatchBody } from "@/adapters/http/schemas";
import { AppError } from "@/lib/errors";
import { dispatchShipment } from "@/services/inventory";
import { dcFor } from "@/services/planning";
import { SIM_MINUTES_PER_LEAD_HOUR } from "@/services/simulator";

/** DC replenishment run to a store. In the demo the lead time is compressed (1 h -> 2 min). */
export const POST = route(
  { name: "POST /api/v1/shipments/dc", auth: "key", body: DcDispatchBody, idempotency: "required", drainOutbox: true },
  async ({ body, principal, idempotencyKey, requestId }) => {
    const dc = dcFor(body.toStoreId);
    if (!dc) throw new AppError("NOT_FOUND", `Store ${body.toStoreId} was not found.`);
    const { shipment } = await dispatchShipment(
      { kind: "dc", fromId: dc.id, toStoreId: body.toStoreId, lines: body.lines, etaMinutes: dc.leadTimeHours * SIM_MINUTES_PER_LEAD_HOUR, reason: body.reason ?? "replenishment", idempotencyKey: `${principal.id}|dc|${idempotencyKey}` },
      { requestId },
    );
    return { status: 201, body: shipment };
  },
);
