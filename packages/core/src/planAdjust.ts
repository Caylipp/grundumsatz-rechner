import { ADAPTIVE_WINDOW_DAYS, dayNumber, isoFromDay, KCAL_PER_KG } from './adaptive';
import { linearRegression, mean, quad, Z80 } from './stats';
import type { Estimate, LogEntry } from './types';

/** Mindestabstand zwischen erster und letzter Messung (Tage) und Mindestzahl Wägungen. */
export const PLAN_ADJUST_MIN_DAYS = 14;
export const PLAN_ADJUST_MIN_WEIGHTS = 4;
/** Größte vorgeschlagene Änderung der Tageszufuhr pro Anpassung (kcal). */
export const PLAN_ADJUST_MAX_STEP = 300;
/** Unterhalb dieser Abweichung (kcal/Tag) gilt der Verlauf als im Plan. */
export const PLAN_ADJUST_TOLERANCE = 100;
const MIN_KCAL_DAYS = 7;
const MIN_KCAL_COVERAGE = 0.5;
const MIN_WEIGHT_NOISE = 0.3;
const INTAKE_REL_RANGE = 0.07;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export interface PlanAdjustInput {
  entries: LogEntry[];
  /** Geplante Änderung in kg pro Woche (mit Vorzeichen, Abnahme negativ) */
  planRateKgPerWeek: number;
  /** Zielzufuhr laut Plan (kcal/Tag); Bezugswert, wenn keine Kalorien protokolliert sind */
  planIntake: number;
  /** Untergrenze, unter die kein Vorschlag fällt (z. B. 1.200/1.500 kcal) */
  minIntake?: number;
}

export interface PlanAdjustInsufficient {
  status: 'insufficient';
  days: number;
  weights: number;
}

export interface PlanAdjustOk {
  status: 'ok';
  days: number;
  weights: number;
  fromDate: string;
  toDate: string;
  /** Tatsächliche Gewichtsänderung (Regressionstrend) in kg pro Woche und ihre Unsicherheit (± ca. 80 %) */
  actualRateKgPerWeek: number;
  rateRange: number;
  planRateKgPerWeek: number;
  /** Nur mit protokollierten Kalorien: Ø Zufuhr und daraus geschätzter Gesamtumsatz */
  avgIntake?: number;
  tdee?: Estimate;
  /** Zufuhr, auf die sich der Vorschlag bezieht (Ø protokolliert, sonst Plan-Zufuhr) */
  referenceIntake: number;
  /** onTrack: im Plan; adjust: Änderung vorgeschlagen; uncertain: Abweichung nicht größer als das Messrauschen */
  verdict: 'onTrack' | 'adjust' | 'uncertain';
  /** Vorgeschlagene Änderung der Tageszufuhr (kcal, auf 10 gerundet, höchstens ± 300) */
  deltaKcal: number;
  recommendedIntake: number;
  /** cap: Schritt auf 300 begrenzt; floor: Untergrenze der Zufuhr greift */
  limit?: 'cap' | 'floor';
}

export type PlanAdjustResult = PlanAdjustInsufficient | PlanAdjustOk;

function valid(n: number | null | undefined, min: number, max: number): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
}

/**
 * Plan-Anpassung aus dem gemessenen Verlauf (letzte 28 Tage): Der Regressionstrend des Gewichts wird mit der
 * geplanten Rate verglichen. Die Abweichung × 7700 kcal/kg ergibt die Änderung der Tageszufuhr (gedeckelt auf
 * ± 300 kcal). Mit Kalorienprotokoll wird zusätzlich der tatsächliche Verbrauch geschätzt
 * (Ø Zufuhr − Trend × 7700 / 7). Erst ab 14 Tagen Spanne und 4 Wägungen.
 */
export function planAdjustment(input: PlanAdjustInput): PlanAdjustResult {
  const weightByDay = new Map<number, number>();
  const kcalByDay = new Map<number, number>();
  for (const e of input.entries) {
    if (!ISO.test(e.date)) continue;
    const day = dayNumber(e.date);
    if (valid(e.weightKg, 25, 350)) weightByDay.set(day, e.weightKg);
    if (valid(e.kcal, 300, 10000)) kcalByDay.set(day, e.kcal);
  }
  const allDays = [...new Set([...weightByDay.keys(), ...kcalByDay.keys()])].sort((a, b) => a - b);
  if (allDays.length === 0) return { status: 'insufficient', days: 0, weights: 0 };
  const lastDay = allDays[allDays.length - 1]!;
  const windowStart = lastDay - ADAPTIVE_WINDOW_DAYS + 1;
  const days = allDays.filter((d) => d >= windowStart);
  const firstDay = days[0]!;
  const span = lastDay - firstDay + 1;
  const weightPts = days.filter((d) => weightByDay.has(d)).map((d) => ({ x: d - firstDay, w: weightByDay.get(d)! }));
  const kcalVals = days.filter((d) => kcalByDay.has(d)).map((d) => kcalByDay.get(d)!);
  if (span < PLAN_ADJUST_MIN_DAYS || weightPts.length < PLAN_ADJUST_MIN_WEIGHTS) {
    return { status: 'insufficient', days: span, weights: weightPts.length };
  }

  const xs = weightPts.map((p) => p.x);
  const reg = linearRegression(xs, weightPts.map((p) => p.w));
  const noise = Math.max(reg.residualSd, MIN_WEIGHT_NOISE);
  const sxx = xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0);
  const slopeSe = noise / Math.sqrt(sxx);
  const actual = reg.slope * 7;
  const rateRange = Z80 * slopeSe * 7;
  const kcalPerKgDay = KCAL_PER_KG / 7;

  let avgIntake: number | undefined;
  let tdee: Estimate | undefined;
  if (kcalVals.length >= MIN_KCAL_DAYS && kcalVals.length / span >= MIN_KCAL_COVERAGE) {
    avgIntake = mean(kcalVals);
    tdee = {
      value: avgIntake - reg.slope * KCAL_PER_KG,
      range: quad(Z80 * slopeSe * KCAL_PER_KG, INTAKE_REL_RANGE * avgIntake),
    };
  }
  const referenceIntake = avgIntake ?? input.planIntake;

  const diff = input.planRateKgPerWeek - actual;
  const raw = diff * kcalPerKgDay;
  let verdict: PlanAdjustOk['verdict'];
  if (Math.abs(raw) < PLAN_ADJUST_TOLERANCE) verdict = 'onTrack';
  else if (Math.abs(diff) <= rateRange) verdict = 'uncertain';
  else verdict = 'adjust';

  let deltaKcal = 0;
  let limit: PlanAdjustOk['limit'];
  if (verdict === 'adjust') {
    const clamp = (v: number) => Math.max(-PLAN_ADJUST_MAX_STEP, Math.min(PLAN_ADJUST_MAX_STEP, v));
    const capped = clamp(raw);
    if (capped !== raw) limit = 'cap';
    deltaKcal = Math.round(capped / 10) * 10;
    if (input.minIntake !== undefined && referenceIntake + deltaKcal < input.minIntake) {
      // Untergrenze: mindestens bis dorthin anheben (auch wenn die Berechnung senken wollte), weiter auf ± 300 gedeckelt
      const toFloor = input.minIntake - referenceIntake;
      deltaKcal = Math.round(clamp(Math.max(capped, toFloor)) / 10) * 10;
      if (referenceIntake + deltaKcal < input.minIntake && deltaKcal < PLAN_ADJUST_MAX_STEP) {
        deltaKcal = Math.min(PLAN_ADJUST_MAX_STEP, deltaKcal + 10);   // Rundung darf nicht unter die Grenze fallen
      }
      limit = 'floor';
    }
    // Nie "um 0 kcal" vorschlagen: dann ist der Verlauf (unter Beachtung der Untergrenze) im Plan
    deltaKcal += 0;   // -0 vermeiden
    if (deltaKcal === 0) verdict = 'onTrack';
  }
  return {
    status: 'ok',
    days: span,
    weights: weightPts.length,
    fromDate: isoFromDay(firstDay),
    toDate: isoFromDay(lastDay),
    actualRateKgPerWeek: actual,
    rateRange,
    planRateKgPerWeek: input.planRateKgPerWeek,
    avgIntake,
    tdee,
    referenceIntake,
    verdict,
    deltaKcal,
    recommendedIntake: Math.round(referenceIntake + deltaKcal),
    limit,
  };
}
