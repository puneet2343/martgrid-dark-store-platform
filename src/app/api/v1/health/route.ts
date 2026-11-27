import { getDb } from "@/adapters/mongo/client";
import { newRequestId } from "@/lib/ids";
import { ENGINE_VERSION } from "@/domain/allocation";

/** Liveness plus a database round-trip. Deliberately outside auth and the rate limiter. */
export async function GET() {
  const requestId = newRequestId();
  const headers = { "cache-control": "no-store", "x-request-id": requestId };
  const started = performance.now();
  try {
    await getDb().command({ ping: 1 });
    const dbPingMs = Math.round((performance.now() - started) * 10) / 10;
    return Response.json({ status: "ok", database: "reachable", dbPingMs, engineVersion: ENGINE_VERSION, region: process.env.VERCEL_REGION ?? "local", requestId }, { headers });
  } catch {
    return Response.json({ status: "degraded", database: "unreachable", requestId }, { status: 503, headers });
  }
}
