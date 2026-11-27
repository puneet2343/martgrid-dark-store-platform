import { buildOpenApi } from "@/adapters/http/openapi";

export function GET(req: Request) {
  const origin = new URL(req.url).origin;
  return Response.json(buildOpenApi(origin), { headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
}
