import { route } from "@/adapters/http/handler";
import { currentAlerts } from "@/services/alerts";
import { currentScenario } from "@/services/simulator";

export const GET = route({ name: "GET /api/v1/alerts", auth: "public" }, async () => ({ body: await currentAlerts(new Date(), await currentScenario()) }));
