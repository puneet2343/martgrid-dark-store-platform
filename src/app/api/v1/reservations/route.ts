import { route } from "@/adapters/http/handler";
import { ReservationBody } from "@/adapters/http/schemas";
import { createReservation } from "@/services/inventory";

/** Hold stock at one store for `ttlSeconds`. Fails with 409 INSUFFICIENT_STOCK rather than overselling. */
export const POST = route(
  { name: "POST /api/v1/reservations", auth: "key", body: ReservationBody, idempotency: "required", drainOutbox: true },
  async ({ body, resourceId, requestId }) => ({
    status: 201,
    body: await createReservation({ storeId: body.storeId, lines: body.lines, ttlSeconds: body.ttlSeconds, reservationId: resourceId("res") }, { requestId }),
  }),
);
