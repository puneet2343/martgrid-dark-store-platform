import { route } from "@/adapters/http/handler";
import { ScenarioBody } from "@/adapters/http/schemas";
import { setScenario } from "@/services/simulator";

/** Switch the demand scenario (normal, ramadan, weekend_peak). Re-computes stock policies. */
export const PUT = route({ name: "PUT /api/v1/simulator/scenario", auth: "key", body: ScenarioBody }, async ({ body }) => ({ body: await setScenario(body.scenario) }));
