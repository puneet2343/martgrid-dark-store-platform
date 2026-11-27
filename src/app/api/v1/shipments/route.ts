import { route } from "@/adapters/http/handler";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { LimitQuery } from "@/adapters/http/schemas";

export const GET = route({ name: "GET /api/v1/shipments", auth: "public", query: LimitQuery }, async ({ query }) => ({
  body: { data: await col.shipments(getDb()).find({}).sort({ dispatchedAt: -1 }).limit(query.limit).toArray() },
}));
