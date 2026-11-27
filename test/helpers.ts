import { MongoClient } from "mongodb";
import { afterAll, beforeAll, inject } from "vitest";
import { closeDatabase, setDatabase } from "@/adapters/mongo/client";
import { col } from "@/adapters/mongo/collections";
import { getDb } from "@/adapters/mongo/client";
import { STORES } from "@/domain/network-data";
import { resetConsumerCaches } from "@/services/consumers/handlers";
import { receiveStock } from "@/services/inventory";
import { LAB_SKU, resetReadyFlag, seed } from "@/services/setup";

/** Fresh, seeded database per test file on the shared in-memory replica set. */
export function withSeededDatabase(name: string) {
  beforeAll(async () => {
    const client = new MongoClient(inject("mongoUri"));
    await client.connect();
    setDatabase(client, `t_${name}_${Date.now()}`);
    resetReadyFlag();
    resetConsumerCaches();
    await seed();
  });
  afterAll(async () => {
    await getDb().dropDatabase();
    await closeDatabase();
  });
}

export const MARINA = STORES.find((s) => s.id === "DXB-MRN")!;
export const JVC = STORES.find((s) => s.id === "DXB-JVC")!;
/** A point inside both the Dubai Marina and JVC zones' neighbourhood (Marina side). */
export const MARINA_CUSTOMER = { lat: 25.0772, lng: 55.1391 };

let counter = 0;
export const key = (p = "k") => `${p}-${Date.now().toString(36)}-${(counter++).toString(36)}-test`;

/** Give the lab SKU exactly `qty` free units at a store (through the ledger, so invariants hold). */
export async function setLabStock(storeId: string, qty: number) {
  const { adjustStock } = await import("@/services/inventory");
  const row = await col.stock(getDb()).findOne({ _id: `${storeId}:${LAB_SKU.sku}` });
  if (!row) throw new Error("lab row missing");
  if (row.onHand === 0 && row.reserved === 0 && qty > 0) {
    await receiveStock({ storeId, sku: LAB_SKU.sku, qty, idempotencyKey: key("lab") });
  } else if (row.available !== qty) {
    await adjustStock({ storeId, sku: LAB_SKU.sku, onHand: row.reserved + qty, expectedVersion: row.version, reason: "test setup" });
  }
}

/** Set every store's stock for one SKU to zero (via the ledger, so invariants hold). */
export async function zeroSkuEverywhere(sku: string) {
  const { adjustStock } = await import("@/services/inventory");
  for (const s of STORES) {
    const row = await col.stock(getDb()).findOne({ _id: `${s.id}:${sku}` });
    if (row && row.onHand !== 0) await adjustStock({ storeId: s.id, sku, onHand: row.reserved, expectedVersion: row.version, reason: "test setup" });
  }
}
