import type { ClientSession } from "mongodb";
import { getClient } from "./client";

/**
 * Run `fn` inside a multi-document ACID transaction.
 *
 * The driver's `withTransaction` retries the whole callback on TransientTransactionError
 * (for example a write conflict with a concurrent transaction) and retries the commit on
 * UnknownTransactionCommitResult, so callers only see business errors (AppError) or real
 * failures. Callbacks must therefore be safe to re-run: they only touch the database through
 * the session and never perform external side effects.
 */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = getClient().startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(
      async () => {
        result = await fn(session);
      },
      {
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
        readPreference: "primary",
        maxCommitTimeMS: 5_000,
      },
    );
    return result as T;
  } finally {
    await session.endSession();
  }
}

/** MongoDB duplicate-key error (unique index violation). */
export function isDuplicateKey(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;
}
