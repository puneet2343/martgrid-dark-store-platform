import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/adapters/mongo/client";
import { config, DEMO_API_KEY } from "@/lib/config";
import { AppError } from "@/lib/errors";
import { newRequestId } from "@/lib/ids";
import { logger, type Logger } from "@/lib/logger";
import { resourceIdFor, sha256, withIdempotency } from "@/services/idempotency";
import { recordRequest } from "@/services/metrics";
import { dispatchDue } from "@/services/outbox";
import { consume, type RateLimitResult } from "@/services/rate-limit";
import { ensureReady } from "@/services/setup";

/**
 * Every /api/v1 route goes through `route()`. It gives each request, in order:
 * a request id, authentication, a distributed rate limit, zod validation, optional
 * idempotency, a consistent RFC 9457 error format, a structured log line and a latency
 * sample for the metrics endpoint (the last two after the response is sent).
 */

export type Auth = "public" | "key" | "admin" | "cron";

export interface Principal {
  id: string;
  kind: "anonymous" | "demo" | "admin" | "cron";
}

export interface HandlerContext<B, Q> {
  req: NextRequest;
  requestId: string;
  principal: Principal;
  body: B;
  query: Q;
  params: Record<string, string>;
  log: Logger;
  idempotencyKey?: string;
  /** Deterministic id for the resource this request creates (derived from the idempotency key). */
  resourceId: (prefix: string) => string | undefined;
  /** For If-Match style optimistic concurrency: the version the client sent, if any. */
  ifMatchVersion?: number;
}

export interface JsonResult {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface RouteOptions<BS extends z.ZodType | undefined, QS extends z.ZodType | undefined> {
  /** Route template used for metrics and logs, e.g. "POST /api/v1/orders". */
  name: string;
  auth: Auth;
  body?: BS;
  query?: QS;
  idempotency?: "required" | "optional";
  /** Drain a little of the outbox after the response (write endpoints). */
  drainOutbox?: boolean;
}

type Infer<S> = S extends z.ZodType ? z.output<S> : undefined;

const REQUEST_ID_RE = /^[A-Za-z0-9_.:-]{6,80}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;

function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

function authenticate(req: NextRequest, auth: Auth): Principal {
  const header = req.headers.get("x-api-key") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const admin = config.adminApiKey();
  const cron = config.cronSecret();
  const ip = clientIp(req);
  let principal: Principal | null = null;
  if (header) {
    if (admin && header === admin) principal = { id: "admin", kind: "admin" };
    else if (cron && header === cron) principal = { id: "cron", kind: "cron" };
    else if (header === DEMO_API_KEY) principal = { id: `demo:${sha256(ip).slice(0, 12)}`, kind: "demo" };
    else throw new AppError("UNAUTHORIZED", "The API key is not valid.");
  }
  principal ??= { id: `anon:${sha256(ip).slice(0, 12)}`, kind: "anonymous" };
  const need = { public: 0, key: 1, admin: 2, cron: 2 }[auth];
  const have = { anonymous: 0, demo: 1, cron: 2, admin: 3 }[principal.kind];
  if (auth === "cron" && !(principal.kind === "cron" || principal.kind === "admin")) {
    throw new AppError(principal.kind === "anonymous" ? "UNAUTHORIZED" : "FORBIDDEN", "This endpoint is for the scheduler or an admin key.");
  }
  if (have < need) {
    if (principal.kind === "anonymous") throw new AppError("UNAUTHORIZED", `Send an API key in the X-API-Key header. The public demo key is ${DEMO_API_KEY}.`);
    throw new AppError("FORBIDDEN", "This endpoint needs the admin key.");
  }
  return principal;
}

function limitFor(p: Principal): number {
  if (p.kind === "admin" || p.kind === "cron") return config.rateLimits.adminPerMinute;
  if (p.kind === "demo") return config.rateLimits.demoKeyPerMinute;
  return config.rateLimits.anonymousPerMinute;
}

export function problem(err: AppError | Error, requestId: string): { status: number; body: Record<string, unknown> } {
  if (err instanceof AppError) {
    const body: Record<string, unknown> = {
      type: `/docs/03-api-reference#${err.code.toLowerCase().replace(/_/g, "-")}`,
      title: err.message,
      status: err.status,
      code: err.code,
      requestId,
    };
    if (err.code === "VALIDATION_FAILED" && Array.isArray(err.details)) body.errors = err.details;
    else if (err.details !== undefined) body.details = err.details;
    return { status: err.status, body };
  }
  return { status: 500, body: { type: "/docs/03-api-reference#internal", title: "Unexpected server error.", status: 500, code: "INTERNAL", requestId } };
}

function validationError(error: z.ZodError, where: string): AppError {
  return new AppError(
    "VALIDATION_FAILED",
    `The request ${where} is invalid.`,
    error.issues.map((i) => ({ path: [where, ...i.path.map(String)].join("."), message: i.message })),
  );
}

/** JSON with Dates as ISO strings and Mongo `_id` renamed to `id`. */
export function toApi<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value), function (key, v) {
    if (v && typeof v === "object" && !Array.isArray(v) && "_id" in v) {
      const { _id, ...rest } = v as Record<string, unknown>;
      return { id: _id, ...rest };
    }
    return v;
  });
}

function runAfter(fn: () => Promise<unknown>) {
  try {
    after(fn);
  } catch {
    // Outside a Next.js request scope (unit tests): run it detached.
    void fn().catch(() => undefined);
  }
}

export function route<BS extends z.ZodType | undefined = undefined, QS extends z.ZodType | undefined = undefined>(
  opts: RouteOptions<BS, QS>,
  handler: (ctx: HandlerContext<Infer<BS>, Infer<QS>>) => Promise<JsonResult | Response>,
) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<Record<string, string | string[]>> }): Promise<Response> => {
    const started = performance.now();
    const incoming = req.headers.get("x-request-id");
    const requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : newRequestId();
    const log = logger.child({ requestId, route: opts.name });
    let status = 500;
    let rate: RateLimitResult | undefined;
    let principal: Principal | undefined;
    let replayed = false;
    const headers: Record<string, string> = { "x-request-id": requestId, "cache-control": "no-store" };

    try {
      principal = authenticate(req, opts.auth);
      try {
        getDb();
      } catch (e) {
        throw e instanceof AppError ? e : new AppError("SERVICE_UNAVAILABLE", "Database is not configured.");
      }
      await ensureReady();

      rate = await consume(principal.id, limitFor(principal));
      headers["x-ratelimit-limit"] = String(rate.limit);
      headers["x-ratelimit-remaining"] = String(rate.remaining);
      headers["x-ratelimit-reset"] = String(rate.resetSeconds);
      if (!rate.allowed) {
        headers["retry-after"] = String(rate.resetSeconds);
        throw new AppError("RATE_LIMITED", `Rate limit of ${rate.limit} requests per minute exceeded. Retry in ${rate.resetSeconds} s.`);
      }

      const rawParams = (await routeCtx?.params) ?? {};
      const params = Object.fromEntries(Object.entries(rawParams).map(([k, v]) => [k, Array.isArray(v) ? v.join("/") : v]));

      let query: unknown = undefined;
      if (opts.query) {
        const parsed = opts.query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
        if (!parsed.success) throw validationError(parsed.error, "query");
        query = parsed.data;
      }
      let body: unknown = undefined;
      let rawBody: unknown = undefined;
      if (opts.body) {
        try {
          const text = await req.text();
          rawBody = text ? JSON.parse(text) : {};
        } catch {
          throw new AppError("VALIDATION_FAILED", "The request body is not valid JSON.", [{ path: "body", message: "invalid JSON" }]);
        }
        const parsed = opts.body.safeParse(rawBody);
        if (!parsed.success) throw validationError(parsed.error, "body");
        body = parsed.data;
      }

      const idemKey = req.headers.get("idempotency-key") ?? undefined;
      if (idemKey !== undefined && !IDEMPOTENCY_KEY_RE.test(idemKey)) {
        throw new AppError("VALIDATION_FAILED", "Idempotency-Key must be 8-128 characters of letters, digits, '_', '-', '.', ':'.", [{ path: "header.idempotency-key", message: "invalid format" }]);
      }
      if (opts.idempotency === "required" && !idemKey) {
        throw new AppError("IDEMPOTENCY_KEY_REQUIRED", "This endpoint creates something: send an Idempotency-Key header (for example a UUID) so retries are safe.");
      }
      const ifMatch = req.headers.get("if-match");
      const ifMatchVersion = ifMatch && /^"?\d+"?$/.test(ifMatch) ? Number(ifMatch.replace(/"/g, "")) : undefined;

      const ctx: HandlerContext<Infer<BS>, Infer<QS>> = {
        req,
        requestId,
        principal,
        body: body as Infer<BS>,
        query: query as Infer<QS>,
        params,
        log,
        idempotencyKey: idemKey,
        resourceId: (prefix) => (idemKey ? resourceIdFor(prefix, principal!.id, opts.name, idemKey) : undefined),
        ifMatchVersion,
      };

      const run = async () => {
        const out = await handler(ctx);
        if (out instanceof Response) throw new Error("idempotent handlers must return JSON results");
        return { status: out.status ?? 200, body: toApi(out.body) };
      };

      let result: JsonResult | Response;
      let converted = false;
      if (opts.idempotency && idemKey) {
        const r = await withIdempotency({ principal: principal.id, scope: opts.name, key: idemKey, body: rawBody ?? null }, run);
        replayed = r.replayed;
        if (replayed) headers["idempotent-replayed"] = "true";
        result = { status: r.status, body: r.body };
        converted = true;
      } else {
        result = await handler(ctx);
      }

      if (result instanceof Response) {
        status = result.status;
        for (const [k, v] of Object.entries(headers)) result.headers.set(k, v);
        return result;
      }
      status = result.status ?? 200;
      if (replayed && status >= 400) {
        // A stored business error: replay it in the same problem format.
        return Response.json({ ...(result.body as object), requestId }, { status, headers: { ...headers, "content-type": "application/problem+json" } });
      }
      return Response.json(converted ? result.body : toApi(result.body), { status, headers: { ...headers, ...(result.headers ?? {}) } });
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      const p = problem(e, requestId);
      status = p.status;
      if (status >= 500) log.error("request.failed", { error: e.message, stack: e.stack?.split("\n").slice(0, 4).join(" | ") });
      return Response.json(p.body, { status, headers: { ...headers, "content-type": "application/problem+json" } });
    } finally {
      const ms = Math.round((performance.now() - started) * 100) / 100;
      const principalKind = principal?.kind;
      runAfter(async () => {
        log.info("request", { method: req.method, path: req.nextUrl.pathname, status, ms, principal: principalKind, replayed });
        try {
          await recordRequest(opts.name, status, ms);
          if (opts.drainOutbox && status < 500 && config.outbox.inlineDrain > 0) await dispatchDue({ limit: config.outbox.inlineDrain, budgetMs: 1_000 });
        } catch (err) {
          log.warn("after.failed", { error: (err as Error).message });
        }
      });
    }
  };
}
