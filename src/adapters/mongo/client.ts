import { MongoClient, type Db } from "mongodb";
import { attachDatabasePool } from "@vercel/functions";
import { config } from "@/lib/config";
import { AppError } from "@/lib/errors";

/**
 * One MongoClient per process (module scope survives across invocations on a warm
 * serverless instance). `attachDatabasePool` lets Vercel close idle sockets before the
 * instance is suspended so connections are not leaked.
 */

interface Holder {
  client?: MongoClient;
  db?: Db;
}

const g = globalThis as typeof globalThis & { __martgridMongo?: Holder };
const holder: Holder = (g.__martgridMongo ??= {});

export function getClient(): MongoClient {
  if (holder.client) return holder.client;
  const uri = config.mongoUri();
  if (!uri) throw new AppError("SERVICE_UNAVAILABLE", "MONGODB_URI is not configured.");
  const client = new MongoClient(uri, {
    appName: "martgrid",
    maxPoolSize: 10,
    maxIdleTimeMS: 5_000,
    serverSelectionTimeoutMS: 8_000,
    retryWrites: true,
  });
  if (process.env.VERCEL) attachDatabasePool(client);
  holder.client = client;
  return client;
}

export function getDb(): Db {
  if (holder.db) return holder.db;
  holder.db = getClient().db(config.dbName());
  return holder.db;
}

/** Test hook: point the module at a specific client/database (mongodb-memory-server). */
export function setDatabase(client: MongoClient, dbName: string) {
  holder.client = client;
  holder.db = client.db(dbName);
}

export async function closeDatabase() {
  await holder.client?.close();
  holder.client = undefined;
  holder.db = undefined;
}
