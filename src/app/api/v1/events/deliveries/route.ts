import { route } from "@/adapters/http/handler";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { DeliveriesQuery } from "@/adapters/http/schemas";

/** Outbox deliveries by status. `status=dead` is the dead-letter queue. */
export const GET = route({ name: "GET /api/v1/events/deliveries", auth: "public", query: DeliveriesQuery }, async ({ query }) => ({
  body: { data: await col.deliveries(getDb()).find({ status: query.status }).sort({ createdAt: -1 }).limit(query.limit).toArray() },
}));
