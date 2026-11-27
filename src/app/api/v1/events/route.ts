import { route } from "@/adapters/http/handler";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { EventsQuery } from "@/adapters/http/schemas";
import { outboxStats } from "@/services/outbox";

/** Recent domain events from the outbox, newest first, with delivery stats. */
export const GET = route({ name: "GET /api/v1/events", auth: "public", query: EventsQuery }, async ({ query }) => {
  const filter = query.type ? { type: query.type } : {};
  const [data, stats] = await Promise.all([col.events(getDb()).find(filter).sort({ occurredAt: -1 }).limit(query.limit).toArray(), outboxStats()]);
  return { body: { data, outbox: stats } };
});
