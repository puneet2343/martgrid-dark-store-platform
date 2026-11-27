import { route } from "@/adapters/http/handler";
import { config } from "@/lib/config";
import { getSimState, ordersPerMinute } from "@/services/simulator";

export const GET = route({ name: "GET /api/v1/simulator", auth: "public" }, async () => {
  const s = await getSimState();
  return {
    body: {
      ...s,
      ordersPerMinuteNow: s ? Math.round(ordersPerMinute(new Date(), s.scenario) * 10) / 10 : null,
      minTickIntervalMs: config.simulator.minTickIntervalMs,
      note: "SIMULATED order stream. Ticks are triggered by open console tabs (throttled globally) and a daily cron.",
    },
  };
});
