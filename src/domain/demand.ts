import type { DarkStore, Scenario, Sku } from "./types";
import { hashString, mulberry32, normal } from "./random";
import { addDays, gstDateKey, gstDayOfWeek } from "./time";

/**
 * Synthetic demand model. All numbers here are SIMULATED and only meant to look plausible
 * for a Gulf quick-commerce network; they are not talabat data.
 */

/** Share of daily orders per local hour (0..23). Sums to 1. */
const NORMAL_HOURLY = normalise([
  1.2, 0.8, 0.5, 0.3, 0.2, 0.3, 0.8, 2.0, 3.6, 4.6, 5.0, 5.4, 6.2, 6.0, 5.2, 4.8, 5.0, 5.8, 7.2, 8.0, 8.2, 7.4, 4.8, 2.6,
]);

/** Ramadan: quiet days, a sharp pre-iftar peak, a dip while people eat, then a long late-night tail to suhoor. */
const RAMADAN_HOURLY = normalise([
  6.0, 5.6, 4.4, 2.4, 0.6, 0.2, 0.3, 0.8, 1.4, 2.0, 2.4, 2.8, 3.4, 4.0, 5.2, 7.6, 9.8, 9.4, 3.2, 3.6, 5.8, 7.0, 7.4, 6.8,
]);

/** Day-of-week factor, Sunday..Saturday. The UAE weekend is Saturday-Sunday. */
export const DOW_FACTOR = [1.1, 0.94, 0.92, 0.95, 1.02, 1.07, 1.2];

function normalise(values: number[]): number[] {
  const total = values.reduce((a, b) => a + b, 0);
  return values.map((v) => v / total);
}

export function hourlyShare(hour: number, scenario: Scenario): number {
  const curve = scenario === "ramadan" ? RAMADAN_HOURLY : NORMAL_HOURLY;
  return curve[((hour % 24) + 24) % 24];
}

export function hourlyCurve(scenario: Scenario): number[] {
  return [...(scenario === "ramadan" ? RAMADAN_HOURLY : NORMAL_HOURLY)];
}

/** Network-wide order volume multiplier for a scenario. */
export function scenarioVolumeFactor(scenario: Scenario): number {
  if (scenario === "ramadan") return 1.25;
  if (scenario === "weekend_peak") return 1.3;
  return 1;
}

export function skuScenarioFactor(sku: Sku, scenario: Scenario): number {
  return scenario === "ramadan" ? sku.ramadanUplift : 1;
}

/**
 * Deterministic synthetic sales for one store/SKU on one local date.
 * Same inputs always give the same number, so history never needs to be stored.
 */
export function syntheticDailyUnits(store: DarkStore, sku: Sku, date: Date): number {
  const key = `${store.id}|${sku.sku}|${gstDateKey(date)}`;
  const rand = mulberry32(hashString(key));
  const base = sku.baseDailyUnits * store.demandWeight;
  const dow = DOW_FACTOR[gstDayOfWeek(date)];
  // Store-specific sensitivity to weekends, so the forecaster has something to learn per store.
  const weekendBias = 1 + ((hashString(store.id) % 7) - 3) * 0.02;
  const isWeekend = gstDayOfWeek(date) === 0 || gstDayOfWeek(date) === 6;
  const noise = Math.exp(normal(rand) * 0.18 - 0.016);
  return Math.max(0, Math.round(base * dow * (isWeekend ? weekendBias : 1) * noise));
}

export interface DailyPoint {
  date: string;
  units: number;
}

/** The last `days` complete local days before `now`, oldest first. */
export function syntheticHistory(store: DarkStore, sku: Sku, now: Date, days = 28): DailyPoint[] {
  const out: DailyPoint[] = [];
  for (let d = days; d >= 1; d--) {
    const date = addDays(now, -d);
    out.push({ date: gstDateKey(date), units: syntheticDailyUnits(store, sku, date) });
  }
  return out;
}
