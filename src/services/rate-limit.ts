import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";

/**
 * Fixed-window rate limiter shared by every serverless instance: one atomic upsert-$inc per
 * request on a `subject|window` counter that expires through a TTL index.
 *
 * Trade-off: a fixed window allows up to 2x the limit across a window boundary. A sliding
 * window or token bucket in Redis would be the production choice; this keeps the demo on a
 * single datastore.
 */

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

export async function consume(subject: string, limit: number, windowSeconds = 60, now = new Date()): Promise<RateLimitResult> {
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(now.getTime() / windowMs) * windowMs;
  const doc = await col.rateLimits(getDb()).findOneAndUpdate(
    { _id: `${subject}|${windowStart}` },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(windowStart + windowMs * 2) } },
    { upsert: true, returnDocument: "after" },
  );
  const count = doc?.count ?? 1;
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    resetSeconds: Math.ceil((windowStart + windowMs - now.getTime()) / 1000),
  };
}
