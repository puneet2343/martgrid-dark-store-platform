import { route } from "@/adapters/http/handler";
import { catalogue } from "@/services/network";

export const GET = route({ name: "GET /api/v1/catalogue", auth: "public" }, async () => ({ body: { data: await catalogue() } }));
