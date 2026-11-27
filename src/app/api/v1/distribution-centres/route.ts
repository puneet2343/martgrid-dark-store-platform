import { route } from "@/adapters/http/handler";
import { distributionCentres } from "@/services/network";

export const GET = route({ name: "GET /api/v1/distribution-centres", auth: "public" }, async () => ({ body: { data: distributionCentres() } }));
