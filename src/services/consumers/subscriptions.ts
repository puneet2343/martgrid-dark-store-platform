import type { EventType } from "../events";

/**
 * Which consumer receives which event types. Kept separate from the handlers so that
 * `publish` can fan out deliveries without importing consumer code (no import cycles).
 */
export const SUBSCRIPTIONS: Record<string, EventType[] | "*"> = {
  /** Append-only audit trail of everything that happened. */
  "audit-trail": "*",
  /** Read models: hourly allocation stats and daily sales per store x SKU. */
  "ops-projections": ["order.placed", "order.rejected", "stock.committed"],
  /**
   * SIMULATED external partner (think rider dispatch or a supplier EDI endpoint). It fails on
   * purpose (configurable rate, plus a few "poison" events that always fail) so that retries,
   * back-off and the dead-letter queue can be seen working.
   */
  "partner-webhook": ["order.placed", "order.cancelled", "order.expired", "stock.depleted"],
};

export const CONSUMER_NAMES = Object.keys(SUBSCRIPTIONS);

export function subscribersFor(type: EventType): string[] {
  return CONSUMER_NAMES.filter((name) => {
    const sub = SUBSCRIPTIONS[name];
    return sub === "*" || sub.includes(type);
  });
}
