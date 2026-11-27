import { route } from "@/adapters/http/handler";
import { replayDeadLetter } from "@/services/outbox";

export const POST = route({ name: "POST /api/v1/events/deliveries/{deliveryId}/replay", auth: "key", drainOutbox: true }, async ({ params }) => ({
  body: await replayDeadLetter(params.deliveryId),
}));
