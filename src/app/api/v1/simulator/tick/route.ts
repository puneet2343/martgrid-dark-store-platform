import { route } from "@/adapters/http/handler";
import { tick } from "@/services/simulator";

export const maxDuration = 30;

/** Called by open console tabs. Globally throttled: most calls return `ran: false`. */
export const POST = route({ name: "POST /api/v1/simulator/tick", auth: "key" }, async () => ({ body: await tick({ trigger: "visit" }) }));

/** Vercel Cron (sends `Authorization: Bearer $CRON_SECRET`): housekeeping even when nobody is watching. */
export const GET = route({ name: "GET /api/v1/simulator/tick", auth: "cron" }, async () => ({ body: await tick({ trigger: "cron" }) }));
