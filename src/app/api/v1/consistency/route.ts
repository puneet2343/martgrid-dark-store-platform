import { route } from "@/adapters/http/handler";
import { consistencyReport } from "@/services/inventory";

/** Checks the stock invariants over the whole live database. Anyone can run it. */
export const GET = route({ name: "GET /api/v1/consistency", auth: "public" }, async () => ({ body: await consistencyReport() }));
