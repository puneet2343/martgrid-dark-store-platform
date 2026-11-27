import { route } from "@/adapters/http/handler";
import { StoreStatusBody } from "@/adapters/http/schemas";
import { getStore, setStoreStatus } from "@/services/network";

export const GET = route({ name: "GET /api/v1/stores/{storeId}", auth: "public" }, async ({ params }) => {
  const store = await getStore(params.storeId);
  return { body: store, headers: { etag: `"${store.version}"` } };
});

/** Pause or resume a store. Send `If-Match: "<version>"` for optimistic concurrency. */
export const PATCH = route({ name: "PATCH /api/v1/stores/{storeId}", auth: "key", body: StoreStatusBody }, async ({ params, body, ifMatchVersion }) => {
  const store = await setStoreStatus(params.storeId, body.status, ifMatchVersion);
  return { body: store, headers: { etag: `"${store.version}"` } };
});
