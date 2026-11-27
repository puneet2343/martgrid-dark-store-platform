import { route } from "@/adapters/http/handler";
import { listStores } from "@/services/network";

export const GET = route({ name: "GET /api/v1/stores", auth: "public" }, async () => ({ body: { data: await listStores() } }));
