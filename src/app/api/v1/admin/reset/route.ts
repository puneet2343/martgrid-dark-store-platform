import { route } from "@/adapters/http/handler";
import { resetDatabase } from "@/services/setup";

/** Drop and re-seed the demo database. Admin key only. */
export const POST = route({ name: "POST /api/v1/admin/reset", auth: "admin" }, async () => {
  await resetDatabase();
  return { body: { reset: true, at: new Date().toISOString() } };
});
