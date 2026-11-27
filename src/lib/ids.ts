import { randomUUID } from "node:crypto";

/** Short, sortable-ish, prefixed ids, e.g. `ord_m3k9x2_a1b2c3d4`. */
export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

export function newRequestId(): string {
  return `req_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
