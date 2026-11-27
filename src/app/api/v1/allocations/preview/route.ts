import { route } from "@/adapters/http/handler";
import { AllocateBody } from "@/adapters/http/schemas";
import { allocate } from "@/domain/allocation";
import { mergeLines } from "@/services/inventory";
import { loadSnapshot } from "@/services/orders";

/** Dry run: what the engine would decide right now, with the full explanation. Writes nothing. */
export const POST = route({ name: "POST /api/v1/allocations/preview", auth: "public", body: AllocateBody }, async ({ body }) => {
  const lines = mergeLines(body.lines);
  const snapshot = await loadSnapshot(lines.map((l) => l.sku), new Date());
  const t0 = performance.now();
  const decision = allocate(snapshot, {
    customer: body.customer,
    lines,
    promiseMinutes: body.promiseMinutes,
    policy: { allowSplit: body.policy?.allowSplit ?? true, allowPartial: body.policy?.allowPartial ?? false },
  });
  return { body: { decision, computeMs: Math.round((performance.now() - t0) * 1000) / 1000, snapshotAt: new Date().toISOString() } };
});
