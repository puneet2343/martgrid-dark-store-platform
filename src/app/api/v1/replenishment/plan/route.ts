import { route } from "@/adapters/http/handler";
import { planReplenishment } from "@/services/planning";
import { currentScenario } from "@/services/simulator";

export const GET = route({ name: "GET /api/v1/replenishment/plan", auth: "public" }, async () => ({ body: await planReplenishment(new Date(), await currentScenario()) }));
