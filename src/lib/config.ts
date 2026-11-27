/**
 * Runtime configuration. Everything has a safe default so tests and local runs work
 * without any environment variables except MONGODB_URI.
 */

export const DEMO_API_KEY = "mg_demo_2026_public";

export const config = {
  mongoUri: () => process.env.MONGODB_URI ?? "",
  dbName: () => process.env.MONGODB_DB ?? "martgrid",
  /** Secret key for admin endpoints and the load test. Never logged. */
  adminApiKey: () => process.env.ADMIN_API_KEY ?? "",
  /** Vercel sends `Authorization: Bearer <CRON_SECRET>` to cron routes. */
  cronSecret: () => process.env.CRON_SECRET ?? "",
  rateLimits: {
    /** Requests per minute for the public demo key. */
    demoKeyPerMinute: Number(process.env.RATE_LIMIT_DEMO_PER_MIN ?? 120),
    /** Requests per minute per IP for anonymous read endpoints. */
    anonymousPerMinute: Number(process.env.RATE_LIMIT_ANON_PER_MIN ?? 300),
    adminPerMinute: Number(process.env.RATE_LIMIT_ADMIN_PER_MIN ?? 100_000),
  },
  reservations: {
    defaultTtlSeconds: 600,
    maxTtlSeconds: 3600,
  },
  outbox: {
    maxAttempts: 5,
    baseBackoffMs: 5_000,
    leaseMs: 30_000,
    /** Deliveries to process after each write request (0 = leave it to the simulator tick / cron). */
    inlineDrain: Number(process.env.OUTBOX_INLINE_DRAIN ?? 3),
  },
  simulator: {
    /** Minimum gap between two simulator ticks across all instances. */
    minTickIntervalMs: Number(process.env.SIM_MIN_TICK_MS ?? 8_000),
    /** Upper bound on new orders per tick so a long idle gap never produces a burst. */
    maxOrdersPerTick: 8,
  },
} as const;
