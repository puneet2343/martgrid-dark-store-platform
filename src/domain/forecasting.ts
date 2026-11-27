import type { DailyPoint } from "./demand";

/**
 * Daily demand forecast: simple exponential smoothing (SES) on a de-seasonalised series,
 * multiplied back by a day-of-week index and an optional event multiplier (e.g. Ramadan).
 *
 * Chosen because it is cheap enough to run for every store x SKU on every request, easy to
 * explain to an operations team, and a reasonable baseline to beat with anything fancier.
 */

export interface ForecastOptions {
  alpha?: number;
  horizonDays?: number;
  /** Multiplier applied to every forecast day (1 = none). */
  eventMultiplier?: number;
  /** Days held out for the accuracy backtest. */
  backtestDays?: number;
}

export interface ForecastResult {
  method: string;
  alpha: number;
  /** De-seasonalised daily level after smoothing. */
  level: number;
  /** Day-of-week index, Sunday..Saturday, mean 1. */
  dowIndex: number[];
  eventMultiplier: number;
  daily: DailyPoint[];
  /** Average forecast units per day over the horizon. */
  meanDaily: number;
  /** Standard deviation of one-step-ahead errors, in units/day. */
  sigmaDaily: number;
  backtest: { days: number; wape: number | null; bias: number | null };
}

const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const nextDate = (date: string, n: number) =>
  new Date(new Date(`${date}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export function dayOfWeekIndex(history: DailyPoint[]): number[] {
  const sums = new Array(7).fill(0);
  const counts = new Array(7).fill(0);
  for (const p of history) {
    const d = dayOfWeek(p.date);
    sums[d] += p.units;
    counts[d] += 1;
  }
  const overall = history.reduce((s, p) => s + p.units, 0) / Math.max(1, history.length);
  if (overall === 0) return new Array(7).fill(1);
  const raw = sums.map((s, d) => (counts[d] ? s / counts[d] / overall : 1));
  const mean = raw.reduce((a, b) => a + b, 0) / 7;
  return raw.map((v) => (v > 0 ? v / mean : 1));
}

interface Fit {
  level: number;
  dowIndex: number[];
  residuals: number[];
}

function fit(history: DailyPoint[], alpha: number): Fit {
  const dowIndex = dayOfWeekIndex(history);
  const deseason = history.map((p) => p.units / dowIndex[dayOfWeek(p.date)]);
  const warmup = Math.min(7, deseason.length);
  let level = deseason.slice(0, warmup).reduce((a, b) => a + b, 0) / Math.max(1, warmup);
  const residuals: number[] = [];
  for (let i = warmup; i < deseason.length; i++) {
    const predicted = level * dowIndex[dayOfWeek(history[i].date)];
    residuals.push(history[i].units - predicted);
    level = alpha * deseason[i] + (1 - alpha) * level;
  }
  return { level, dowIndex, residuals };
}

export function forecastDemand(history: DailyPoint[], options: ForecastOptions = {}): ForecastResult {
  const alpha = options.alpha ?? 0.3;
  const horizon = options.horizonDays ?? 7;
  const eventMultiplier = options.eventMultiplier ?? 1;
  const backtestDays = options.backtestDays ?? 7;

  if (history.length === 0) {
    return {
      method: "SES on de-seasonalised series x day-of-week index",
      alpha,
      level: 0,
      dowIndex: new Array(7).fill(1),
      eventMultiplier,
      daily: [],
      meanDaily: 0,
      sigmaDaily: 0,
      backtest: { days: 0, wape: null, bias: null },
    };
  }

  const { level, dowIndex, residuals } = fit(history, alpha);
  const last = history[history.length - 1].date;
  const daily: DailyPoint[] = [];
  for (let h = 1; h <= horizon; h++) {
    const date = nextDate(last, h);
    daily.push({ date, units: round1(level * dowIndex[dayOfWeek(date)] * eventMultiplier) });
  }
  const meanDaily = daily.reduce((s, p) => s + p.units, 0) / Math.max(1, daily.length);
  const sigmaDaily =
    residuals.length > 1
      ? Math.sqrt(residuals.reduce((s, r) => s + r * r, 0) / (residuals.length - 1)) * eventMultiplier
      : meanDaily * 0.3;

  return {
    method: "SES on de-seasonalised series x day-of-week index",
    alpha,
    level: round1(level),
    dowIndex: dowIndex.map((v) => Math.round(v * 1000) / 1000),
    eventMultiplier,
    daily,
    meanDaily: round1(meanDaily),
    sigmaDaily: round1(sigmaDaily),
    backtest: backtest(history, alpha, backtestDays),
  };
}

/**
 * Hold out the last `days` points, forecast them from the rest, and report
 * WAPE (sum |error| / sum actual) and bias (sum error / sum actual).
 */
export function backtest(history: DailyPoint[], alpha: number, days: number) {
  if (history.length < days + 14) return { days, wape: null, bias: null };
  const train = history.slice(0, history.length - days);
  const test = history.slice(history.length - days);
  const { level, dowIndex } = fit(train, alpha);
  let absErr = 0;
  let err = 0;
  let actual = 0;
  for (const p of test) {
    const predicted = level * dowIndex[dayOfWeek(p.date)];
    absErr += Math.abs(predicted - p.units);
    err += predicted - p.units;
    actual += p.units;
  }
  if (actual === 0) return { days, wape: null, bias: null };
  return { days, wape: round3(absErr / actual), bias: round3(err / actual) };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
