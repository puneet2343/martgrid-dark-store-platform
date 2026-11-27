/**
 * Early-warning rules: turn a snapshot of the network into a list of problems, each with a
 * stable dedupe key so a scan can open, refresh and auto-resolve alerts idempotently.
 */

export type AlertSeverity = "critical" | "warning" | "info";
export type AlertType =
  | "stockout"
  | "projected_stockout"
  | "store_overload"
  | "demand_spike"
  | "allocation_failure_rate"
  | "dead_letters"
  | "inventory_drift";

export interface Alert {
  key: string;
  type: AlertType;
  severity: AlertSeverity;
  storeId?: string;
  sku?: string;
  title: string;
  detail: string;
}

export interface StockSignal {
  storeId: string;
  storeName: string;
  sku: string;
  skuName: string;
  available: number;
  inTransit: number;
  meanDaily: number;
  hoursToNextDelivery: number;
  /** Units sold today so far (simulated) and what the forecast expected by now. */
  soldToday: number;
  expectedSoFar: number;
}

export interface StoreSignal {
  storeId: string;
  storeName: string;
  activeOrders: number;
  maxConcurrentOrders: number;
  open: boolean;
}

export interface NetworkSignals {
  stock: StockSignal[];
  stores: StoreSignal[];
  recentAllocations: { total: number; rejected: number; windowMinutes: number };
  deadLetters: number;
}

export const THRESHOLDS = {
  overloadRatio: 0.85,
  spikeRatio: 1.6,
  spikeMinUnits: 12,
  failureRate: 0.1,
  failureMinOrders: 20,
  /** Only flag stock-outs for SKUs that normally sell at least this much per day. */
  minDailyForStockout: 1,
} as const;

export function evaluateAlerts(s: NetworkSignals): Alert[] {
  const alerts: Alert[] = [];

  for (const x of s.stock) {
    if (x.meanDaily < THRESHOLDS.minDailyForStockout) continue;
    if (x.available <= 0) {
      alerts.push({
        key: `stockout|${x.storeId}|${x.sku}`,
        type: "stockout",
        severity: "critical",
        storeId: x.storeId,
        sku: x.sku,
        title: `${x.skuName} is out of stock at ${x.storeName}`,
        detail: x.inTransit > 0 ? `${x.inTransit} units are in transit.` : "Nothing is in transit. Consider a transfer.",
      });
      continue;
    }
    const hoursOfCover = (x.available / x.meanDaily) * 24;
    if (hoursOfCover < x.hoursToNextDelivery && x.inTransit === 0) {
      alerts.push({
        key: `projected_stockout|${x.storeId}|${x.sku}`,
        type: "projected_stockout",
        severity: "warning",
        storeId: x.storeId,
        sku: x.sku,
        title: `${x.skuName} at ${x.storeName} runs out in ~${hoursOfCover.toFixed(1)} h`,
        detail: `Next DC delivery could land in ~${x.hoursToNextDelivery.toFixed(1)} h and nothing is in transit.`,
      });
    }
    if (x.soldToday >= THRESHOLDS.spikeMinUnits && x.soldToday >= THRESHOLDS.spikeRatio * Math.max(1, x.expectedSoFar)) {
      alerts.push({
        key: `demand_spike|${x.storeId}|${x.sku}`,
        type: "demand_spike",
        severity: "warning",
        storeId: x.storeId,
        sku: x.sku,
        title: `Demand spike for ${x.skuName} at ${x.storeName}`,
        detail: `${x.soldToday} units sold today vs ~${Math.round(x.expectedSoFar)} expected by now.`,
      });
    }
  }

  for (const st of s.stores) {
    const ratio = st.maxConcurrentOrders > 0 ? st.activeOrders / st.maxConcurrentOrders : 0;
    if (st.open && ratio >= THRESHOLDS.overloadRatio) {
      alerts.push({
        key: `store_overload|${st.storeId}`,
        type: "store_overload",
        severity: ratio >= 1 ? "critical" : "warning",
        storeId: st.storeId,
        title: `${st.storeName} is at ${Math.round(ratio * 100)}% of picking capacity`,
        detail: `${st.activeOrders} open orders (max ${st.maxConcurrentOrders}). New orders will be routed to neighbouring stores.`,
      });
    }
  }

  const { total, rejected, windowMinutes } = s.recentAllocations;
  if (total >= THRESHOLDS.failureMinOrders && rejected / total >= THRESHOLDS.failureRate) {
    alerts.push({
      key: "allocation_failure_rate",
      type: "allocation_failure_rate",
      severity: "critical",
      title: `${Math.round((rejected / total) * 100)}% of orders could not be allocated`,
      detail: `${rejected} of ${total} orders in the last ${windowMinutes} min were rejected.`,
    });
  }

  if (s.deadLetters > 0) {
    alerts.push({
      key: "dead_letters",
      type: "dead_letters",
      severity: "warning",
      title: `${s.deadLetters} event deliveries are in the dead-letter queue`,
      detail: "A consumer failed repeatedly. Inspect and replay from the Events page.",
    });
  }

  return alerts;
}
