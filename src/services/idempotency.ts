import { createHash } from "node:crypto";
import { getDb } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { isDuplicateKey } from "@/adapters/mongo/transaction";
import { AppError } from "@/lib/errors";

/**
 * HTTP idempotency keys (the `Idempotency-Key` header), modelled on how payment APIs do it:
 *
 * 1. The first request with a key inserts an `in_progress` record (unique _id) holding a hash
 *    of the request body, then does the work.
 * 2. The response is stored on the record. A retry with the same key and the same body gets
 *    the stored response back (`Idempotent-Replayed: true`) without running anything again.
 * 3. The same key with a different body is a client bug: 422 IDEMPOTENCY_KEY_REUSED.
 * 4. A retry while the first attempt is still running: 409 IDEMPOTENCY_IN_PROGRESS.
 * 5. If the first attempt crashed, its lock expires and a retry may take over.
 *
 * The key also seeds the id of the resource being created (`resourceId`). Even if the
 * process dies after the business transaction commits but before the response is stored,
 * the retry tries to insert a document with the same _id, hits the unique index and returns
 * the existing one. That closes the gap between "work committed" and "response recorded".
 */

export interface IdempotentResponse {
  status: number;
  body: unknown;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Stable JSON (sorted keys) so that semantically equal bodies hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function resourceIdFor(prefix: string, principal: string, scope: string, key: string): string {
  return `${prefix}_${sha256(`${principal}|${scope}|${key}`).slice(0, 20)}`;
}

const LOCK_MS = 30_000;
const RETAIN_MS = 24 * 3_600_000;

export async function withIdempotency(
  opts: { principal: string; scope: string; key: string; body: unknown },
  run: () => Promise<IdempotentResponse>,
): Promise<IdempotentResponse & { replayed: boolean }> {
  const db = getDb();
  const id = sha256(`${opts.principal}|${opts.scope}|${opts.key}`);
  const requestHash = sha256(canonicalJson(opts.body ?? null));
  const now = new Date();

  try {
    await col.idempotency(db).insertOne({
      _id: id,
      scope: opts.scope,
      requestHash,
      status: "in_progress",
      lockedUntil: new Date(now.getTime() + LOCK_MS),
      createdAt: now,
      expiresAt: new Date(now.getTime() + RETAIN_MS),
    });
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const existing = await col.idempotency(db).findOne({ _id: id });
    if (!existing) throw new AppError("IDEMPOTENCY_IN_PROGRESS", "Idempotency record is being replaced; retry shortly.");
    if (existing.requestHash !== requestHash) {
      throw new AppError("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used with a different request body.");
    }
    if (existing.status === "completed" && existing.response) return { ...existing.response, replayed: true };
    const takeover = await col.idempotency(db).findOneAndUpdate(
      { _id: id, status: "in_progress", lockedUntil: { $lt: now } },
      { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
    );
    if (!takeover) throw new AppError("IDEMPOTENCY_IN_PROGRESS", "A request with this Idempotency-Key is still being processed. Retry later.");
  }

  let response: IdempotentResponse;
  try {
    response = await run();
  } catch (err) {
    if (err instanceof AppError && err.status < 500) {
      // Business outcomes (e.g. 409 INSUFFICIENT_STOCK) are final: a retry must get the same answer.
      response = {
        status: err.status,
        body: { code: err.code, title: err.message, status: err.status, ...(err.details ? { details: err.details } : {}) },
      };
      await col.idempotency(db).updateOne({ _id: id }, { $set: { status: "completed", response } });
      throw err;
    }
    // Unexpected failure: forget the key so the client can retry.
    await col.idempotency(db).deleteOne({ _id: id, status: "in_progress" });
    throw err;
  }
  await col.idempotency(db).updateOne({ _id: id }, { $set: { status: "completed", response } });
  return { ...response, replayed: false };
}
