import { describe, expect, it } from 'vitest';
import { planTrack, planWeightAt } from '../src/planTrack';
import type { GoalPoint } from '../src/goal';

const curve: GoalPoint[] = [
  { week: 0, expected: 90, fast: 90, slow: 90 },
  { week: 1, expected: 89.5, fast: 89.3, slow: 89.7 },
  { week: 2, expected: 89, fast: 88.6, slow: 89.4 },
];

describe('Plan-Verlauf im Gewichts-Chart', () => {
  it('ordnet jeder Woche ein Datum zu (Start + 7 Tage je Woche)', () => {
    const t = planTrack(curve, '2026-12-01');
    expect(t.map((p) => p.date)).toEqual(['2026-12-01', '2026-12-08', '2026-12-15']);
    expect(t[2]).toMatchObject({ expected: 89, fast: 88.6, slow: 89.4 });
  });

  it('kürzt auf ein Enddatum (inklusive erstem Punkt danach nicht)', () => {
    const t = planTrack(curve, '2026-12-01', { untilDate: '2026-12-10' });
    expect(t.map((p) => p.date)).toEqual(['2026-12-01', '2026-12-08']);
  });

  it('liefert leer bei kaputtem Datum oder zu kurzer Kurve', () => {
    expect(planTrack(curve, 'x')).toEqual([]);
    expect(planTrack(curve.slice(0, 1), '2026-12-01')).toEqual([]);
  });

  it('interpoliert den Plan linear zwischen den Wochen', () => {
    expect(planWeightAt(curve, '2026-12-01', '2026-12-01')).toBe(90);
    expect(planWeightAt(curve, '2026-12-01', '2026-12-04')).toBeCloseTo(89.786, 2); // 3/7 Woche
    expect(planWeightAt(curve, '2026-12-01', '2026-12-15')).toBe(89);
  });

  it('liefert undefined vor dem Start und nach dem Ende der Kurve', () => {
    expect(planWeightAt(curve, '2026-12-01', '2026-11-30')).toBeUndefined();
    expect(planWeightAt(curve, '2026-12-01', '2026-12-16')).toBeUndefined();
  });
});
