/**
 * Start a throwaway single-node MongoDB replica set (transactions need a replica set) for
 * local runs and the load test. Prints the connection string and keeps running until Ctrl+C.
 *
 *   npm run db:local
 *   MONGODB_URI="mongodb://127.0.0.1:27027/?replicaSet=rs0" npm run dev
 */
import { MongoMemoryReplSet } from "mongodb-memory-server";

const port = Number(process.env.LOCAL_DB_PORT ?? 27027);

async function main() {
  const rs = await MongoMemoryReplSet.create({ replSet: { name: "rs0", count: 1, storageEngine: "wiredTiger" }, instanceOpts: [{ port }] });
  console.log(`Local MongoDB replica set ready: ${rs.getUri()}`);
  const stop = async () => {
    await rs.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

void main();
