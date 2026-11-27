import { route } from "@/adapters/http/handler";
import { commitReservation } from "@/services/inventory";

export const POST = route({ name: "POST /api/v1/reservations/{reservationId}/commit", auth: "key", drainOutbox: true }, async ({ params, requestId }) => ({
  body: await commitReservation(params.reservationId, { requestId }),
}));
