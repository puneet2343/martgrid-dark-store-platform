import { route } from "@/adapters/http/handler";
import { getReservation } from "@/services/inventory";

export const GET = route({ name: "GET /api/v1/reservations/{reservationId}", auth: "public" }, async ({ params }) => ({ body: await getReservation(params.reservationId) }));
