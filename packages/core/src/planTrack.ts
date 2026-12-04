import { dayNumber, isoFromDay } from './adaptive';
import type { GoalPoint } from './goal';

export interface PlanTrackPoint {
  /** ISO-Datum (JJJJ-MM-TT) */
  date: string;
  expected: number;
  fast: number;
  slow: number;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Legt die Wochenkurve des Ziel-Rechners auf den Kalender: Woche n liegt n × 7 Tage nach dem Startdatum.
 * Mit `untilDate` werden nur Punkte bis einschließlich diesem Datum geliefert. Ungültiges Startdatum
 * oder eine Kurve mit weniger als 2 Punkten ergibt eine leere Liste.
 */
export function planTrack(curve: GoalPoint[], startDate: string, opts: { untilDate?: string } = {}): PlanTrackPoint[] {
  if (!ISO.test(startDate) || curve.length < 2) return [];
  const d0 = dayNumber(startDate);
  const until = opts.untilDate && ISO.test(opts.untilDate) ? dayNumber(opts.untilDate) : Infinity;
  return curve
    .map((p) => ({ day: d0 + p.week * 7, p }))
    .filter(({ day }) => day <= until)
    .map(({ day, p }) => ({ date: isoFromDay(day), expected: p.expected, fast: p.fast, slow: p.slow }));
}

/** Geplantes Gewicht an einem Datum (lineare Interpolation zwischen Kurvenpunkten); außerhalb der Kurve `undefined`. */
export function planWeightAt(curve: GoalPoint[], startDate: string, date: string): number | undefined {
  if (!ISO.test(startDate) || !ISO.test(date) || curve.length < 2) return undefined;
  const t = (dayNumber(date) - dayNumber(startDate)) / 7;
  const first = curve[0]!;
  const last = curve[curve.length - 1]!;
  if (t < first.week || t > last.week) return undefined;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]!;
    const b = curve[i]!;
    if (t <= b.week) {
      const share = b.week === a.week ? 0 : (t - a.week) / (b.week - a.week);
      return a.expected + (b.expected - a.expected) * share;
    }
  }
  return last.expected;
}
