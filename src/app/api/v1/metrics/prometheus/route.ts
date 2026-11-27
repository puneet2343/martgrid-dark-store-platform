import { route } from "@/adapters/http/handler";
import { businessSummary, httpSummary, toPrometheus } from "@/services/metrics";

export const GET = route({ name: "GET /api/v1/metrics/prometheus", auth: "public" }, async () => {
  const [http, business] = await Promise.all([httpSummary(15), businessSummary(15)]);
  return new Response(toPrometheus(http, business), { headers: { "content-type": "text/plain; version=0.0.4" } });
});
