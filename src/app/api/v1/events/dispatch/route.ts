import { route } from "@/adapters/http/handler";
import { dispatchDue } from "@/services/outbox";

/** Run the outbox dispatcher once (normally it runs after writes and on every simulator tick). */
export const POST = route({ name: "POST /api/v1/events/dispatch", auth: "key" }, async () => ({ body: await dispatchDue({ limit: 50, budgetMs: 4_000 }) }));
