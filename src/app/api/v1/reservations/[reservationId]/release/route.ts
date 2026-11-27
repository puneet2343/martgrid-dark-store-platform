import { route } from "@/adapters/http/handler";
import { releaseReservation } from "@/services/inventory";

export const POST = route({ name: "POST /api/v1/reservations/{reservationId}/release", auth: "key", drainOutbox: true }, async ({ params, requestId }) => ({
  body: await releaseReservation(params.reservationId, { requestId }),
}));
