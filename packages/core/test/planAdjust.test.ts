import { describe, expect, it } from 'vitest';
import { isoFromDay, dayNumber } from '../src/adaptive';
import { planAdjustment, PLAN_ADJUST_MAX_STEP } from '../src/planAdjust';
import type { LogEntry } from '../src/types';

const start = dayNumber('2026-12-01');
/** Tägliche Einträge mit linearem Gewichtsverlauf (kg/Woche) und optionaler Kalorienzufuhr. */
function series(days: number, ratePerWeek: number, kcal?: number, w0 = 90): LogEntry[] {
  return Array.from({ length: days }, (_, i) => ({
    date: isoFromDay(start + i),
    weightKg: w0 + (ratePerWeek / 7) * i,
    ...(kcal ? { kcal } : {}),
  }));
}

describe('Plan-Anpassung aus dem gemessenen Verlauf', () => {
  it('zeigt vor 14 Tagen nichts an', () => {
    const r = planAdjustment({ entries: series(10, -0.5), planRateKgPerWeek: -0.5, planIntake: 1800 });
    expect(r.status).toBe('insufficient');
    if (r.status === 'insufficient') expect(r.days).toBe(10);
  });

  it('verlangt mindestens 4 Wägungen', () => {
    const e = [series(1, 0)[0]!, series(15, 0)[14]!, { date: isoFromDay(start + 7), weightKg: 90 }];
    const r = planAdjustment({ entries: e, planRateKgPerWeek: -0.5, planIntake: 1800 });
    expect(r.status).toBe('insufficient');
    if (r.status === 'insufficient') expect(r.weights).toBe(3);
  });

  it('ignoriert Einträge außerhalb des Wertebereichs', () => {
    const r = planAdjustment({ entries: [{ date: 'x', weightKg: 80 }, { date: '2026-12-01', weightKg: 3 }], planRateKgPerWeek: -0.5, planIntake: 1800 });
    expect(r).toMatchObject({ status: 'insufficient', weights: 0, days: 0 });
  });

  it('liegt der Verlauf im Plan, bleibt die Zufuhr unverändert', () => {
    const r = planAdjustment({ entries: series(21, -0.5), planRateKgPerWeek: -0.5, planIntake: 1800 });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.actualRateKgPerWeek).toBeCloseTo(-0.5, 3);
    expect(r.verdict).toBe('onTrack');
    expect(r.deltaKcal).toBe(0);
    expect(r.recommendedIntake).toBe(1800);
  });

  it('ohne Kalorien: langsamer als geplant, Vorschlag gedeckelt auf -300 kcal', () => {
    const r = planAdjustment({ entries: series(21, -0.2), planRateKgPerWeek: -0.5, planIntake: 1800 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.verdict).toBe('adjust');
    expect(r.deltaKcal).toBe(-PLAN_ADJUST_MAX_STEP);
    expect(r.recommendedIntake).toBe(1500);
    expect(r.tdee).toBeUndefined();
    expect(r.referenceIntake).toBe(1800);
  });

  it('kleine Abweichung wird ungedeckelt vorgeschlagen (auf 10 gerundet)', () => {
    // geplant -0,5, tatsächlich -0,3 -> 0,2 kg/Woche * 1100 = 220 kcal; Rauschgrenze etwas darunter
    const r = planAdjustment({ entries: series(28, -0.3), planRateKgPerWeek: -0.5, planIntake: 2000 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.deltaKcal).toBe(-220);
    expect(r.recommendedIntake).toBe(1780);
  });

  it('mit Kalorien: schätzt den Verbrauch und bezieht den Vorschlag auf die tatsächliche Zufuhr', () => {
    // Ø 2000 kcal, -0,5 kg/Woche -> Verbrauch 2000 + 550 = 2550
    const r = planAdjustment({ entries: series(21, -0.5, 2000), planRateKgPerWeek: -0.5, planIntake: 1800 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.tdee!.value).toBeCloseTo(2550, 0);
    expect(r.tdee!.range).toBeGreaterThan(100);
    expect(r.avgIntake).toBe(2000);
    expect(r.referenceIntake).toBe(2000);
    expect(r.verdict).toBe('onTrack');
    expect(r.recommendedIntake).toBe(2000);
  });

  it('mit Kalorien: Gewicht steigt trotz Abnahmeplan -> Absenkung, Verbrauch niedriger als Zufuhr', () => {
    const r = planAdjustment({ entries: series(21, 0.1, 2200), planRateKgPerWeek: -0.5, planIntake: 1800 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.tdee!.value).toBeCloseTo(2200 - 0.1 * 1100, 0);
    expect(r.deltaKcal).toBe(-300);
    expect(r.recommendedIntake).toBe(1900);
  });

  it('Zunahmeplan: zu schnelle Zunahme senkt die Zufuhr', () => {
    const r = planAdjustment({ entries: series(21, 0.5), planRateKgPerWeek: 0.3, planIntake: 2800 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.deltaKcal).toBe(-220);
    expect(r.recommendedIntake).toBe(2580);
  });

  it('respektiert eine Untergrenze der Zufuhr', () => {
    const r = planAdjustment({ entries: series(21, 0), planRateKgPerWeek: -0.5, planIntake: 1250, minIntake: 1200 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.recommendedIntake).toBe(1200);
    expect(r.deltaKcal).toBe(-50);
    expect(r.limit).toBe('floor');
  });

  it('Zufuhr unter der Untergrenze und zu schnelle Abnahme: hebt mindestens bis zur Untergrenze an', () => {
    // Plan -0.5, tatsächlich 0 -> Berechnung will senken; Ø Zufuhr 1100 liegt unter 1200
    const r = planAdjustment({ entries: series(21, 0, 1100), planRateKgPerWeek: -0.5, planIntake: 1500, minIntake: 1200 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.referenceIntake).toBe(1100);
    expect(r.verdict).toBe('adjust');
    expect(r.deltaKcal).toBe(100);
    expect(r.recommendedIntake).toBe(1200);
    expect(r.limit).toBe('floor');
  });

  it('Untergrenze: Anhebung bleibt auf +300 gedeckelt', () => {
    const r = planAdjustment({ entries: series(21, 0, 700), planRateKgPerWeek: -0.5, planIntake: 1500, minIntake: 1200 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.deltaKcal).toBe(PLAN_ADJUST_MAX_STEP);
    expect(r.recommendedIntake).toBe(1000);
    expect(r.limit).toBe('floor');
  });

  it('schlägt nie eine Änderung um 0 kcal vor', () => {
    // Zufuhr genau auf der Untergrenze, Berechnung will senken -> keine Änderung, im Plan
    const r = planAdjustment({ entries: series(21, 0, 1200), planRateKgPerWeek: -0.5, planIntake: 1500, minIntake: 1200 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.deltaKcal).toBe(0);
    expect(r.verdict).toBe('onTrack');
    expect(r.limit).toBe('floor');
  });

  it('bei stark streuendem Gewicht: unsicher, keine Änderung vorgeschlagen', () => {
    const noisy = series(14, -0.3).map((e, i) => ({ ...e, weightKg: (e.weightKg as number) + (i % 2 ? 1.5 : -1.5) }));
    const r = planAdjustment({ entries: noisy, planRateKgPerWeek: -0.5, planIntake: 1800 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.verdict).toBe('uncertain');
    expect(r.deltaKcal).toBe(0);
    expect(r.recommendedIntake).toBe(1800);
  });

  it('nutzt nur die letzten 28 Tage', () => {
    const old = series(30, -2, undefined, 100); // alter, steiler Abschnitt
    const recent = Array.from({ length: 28 }, (_, i) => ({ date: isoFromDay(start + 40 + i), weightKg: 80 - (0.5 / 7) * i }));
    const r = planAdjustment({ entries: [...old, ...recent], planRateKgPerWeek: -0.5, planIntake: 1800 });
    if (r.status !== 'ok') throw new Error('erwartet ok');
    expect(r.actualRateKgPerWeek).toBeCloseTo(-0.5, 3);
  });
});
