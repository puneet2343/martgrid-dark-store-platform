import { route } from "@/adapters/http/handler";
import { WindowQuery } from "@/adapters/http/schemas";
import { businessSummary, httpSummary } from "@/services/metrics";

/** Server-side latency percentiles per route and business metrics for the window. */
export const GET = route({ name: "GET /api/v1/metrics", auth: "public", query: WindowQuery }, async ({ query }) => {
  const [http, business] = await Promise.all([httpSummary(query.windowMinutes), businessSummary(query.windowMinutes)]);
  return { body: { generatedAt: new Date().toISOString(), http, business } };
});
