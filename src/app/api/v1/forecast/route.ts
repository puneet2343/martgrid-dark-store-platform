import { route } from "@/adapters/http/handler";
import { ForecastQuery } from "@/adapters/http/schemas";
import { forecastView } from "@/services/planning";
import { currentScenario } from "@/services/simulator";

export const GET = route({ name: "GET /api/v1/forecast", auth: "public", query: ForecastQuery }, async ({ query }) => ({
  body: forecastView(query.storeId, query.sku, new Date(), await currentScenario()),
}));
