import { route } from "@/adapters/http/handler";
import { inventoryHeatmap } from "@/services/network";

export const GET = route({ name: "GET /api/v1/inventory/heatmap", auth: "public" }, async () => ({ body: await inventoryHeatmap() }));
