import { MongoMemoryReplSet } from "mongodb-memory-server";
import type { TestProject } from "vitest/node";

/**
 * One single-node replica set for the whole run. A replica set (not a standalone mongod)
 * is required for multi-document transactions, which is what the tests exercise.
 */
let replSet: MongoMemoryReplSet | undefined;

export default async function setup(project: TestProject) {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  project.provide("mongoUri", replSet.getUri());
  return async () => {
    await replSet?.stop();
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
