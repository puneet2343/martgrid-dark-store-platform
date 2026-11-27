import { z } from "zod";
import { route } from "@/adapters/http/handler";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";

const Query = z.object({ aggregateId: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });

/** Append-only audit trail written by the audit-trail consumer. */
export const GET = route({ name: "GET /api/v1/audit", auth: "public", query: Query }, async ({ query }) => ({
  body: { data: await col.audit(getDb()).find(query.aggregateId ? { "aggregate.id": query.aggregateId } : {}).sort({ at: -1 }).limit(query.limit).toArray() },
}));
