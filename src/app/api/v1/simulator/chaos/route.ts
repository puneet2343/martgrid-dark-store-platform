import { route } from "@/adapters/http/handler";
import { ChaosBody } from "@/adapters/http/schemas";
import { setWebhookFailureRate } from "@/services/simulator";

/** Failure-injection rate for the simulated partner-webhook consumer (0 to 0.9). */
export const PUT = route({ name: "PUT /api/v1/simulator/chaos", auth: "key", body: ChaosBody }, async ({ body }) => ({ body: await setWebhookFailureRate(body.webhookFailureRate) }));
