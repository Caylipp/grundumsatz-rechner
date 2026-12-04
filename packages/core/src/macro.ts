import { bmi as bmiOf } from './formulas';
import { formatters, messages } from './i18n';
import type { Hint, Locale } from './types';

/**
 * Makro-Verteilung (Protein, Fett, Kohlenhydrate) als Spannen.
 *
 * Eiweiß (g/kg): Morton 2018 (Plateau ab ca. 1,6 g/kg Körpergewicht, oberes Konfidenzende 2,2),
 * ISSN Position Stand 2017 (1,4–2,0), Helms 2014 (Diät bei Magerkeit: 2,3–3,1 g/kg fettfreie Masse).
 * Fett: mindestens 0,6 g/kg bzw. 20 % der Energie, nach oben 35 % (DGE: 30–35 %).
 * Kohlenhydrate sind der Rest. Ihre Spanne entsteht aus den Spannen von Eiweiß und Fett sowie
 * der Unsicherheit der Energie (nur wenn auf den Erhaltungsbedarf verteilt wird).
 */

/** Eiweißspannen in g je kg Bezugsmasse. */
export const PROTEIN_PER_KG = {
  weight: { lose: [1.8, 2.4], maintain: [1.2, 1.8], gain: [1.6, 2.2] },
  ffm: { lose: [2.3, 3.1], maintain: [1.5, 2.2], gain: [2.0, 2.7] },
} as const;
/**
 * Eiweißspannen ohne Krafttraining (Trainingsstatus "kein" oder "Ausdauer"). Der Mehrbedarf der hohen Werte
 * stammt aus Studien mit Widerstandstraining (Morton 2018) bzw. Diät bei schlanken Trainierenden (Helms 2014);
 * ohne Kraftreiz fällt die Spanne niedriger aus (DGE: 0,8 g/kg Minimum, ISSN 2017 für Abnehmen ab ca. 1,2).
 * Eigene Ableitung aus diesen Quellen, kein Zitat einer Tabelle.
 */
export const PROTEIN_PER_KG_NO_STRENGTH = {
  weight: { lose: [1.2, 1.6], maintain: [1.0, 1.4], gain: [1.2, 1.6] },
  ffm: { lose: [1.6, 2.2], maintain: [1.1, 1.6], gain: [1.4, 2.0] },
} as const;

export type TrainingStatus = 'none' | 'endurance' | 'strength';
export const TRAINING_STATUSES: readonly TrainingStatus[] = ['none', 'endurance', 'strength'];
/** Standard = bisheriges Verhalten (Spannen mit Krafttraining) */
export const DEFAULT_TRAINING: TrainingStatus = 'strength';
export const MEALS_MIN = 2;
export const MEALS_MAX = 5;
export const DEFAULT_MEALS = 3;
/** Unter diesem Richtwert je Mahlzeit wird die Muskelproteinsynthese kaum noch voll angeregt (Moore 2015, ca. 0,25 g/kg) */
export const PROTEIN_PER_MEAL_LOW_G = 20;

export function parseTraining(v: unknown): TrainingStatus {
  return TRAINING_STATUSES.includes(v as TrainingStatus) ? (v as TrainingStatus) : DEFAULT_TRAINING;
}

export function parseMeals(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= MEALS_MIN && n <= MEALS_MAX ? n : DEFAULT_MEALS;
}

export const PROTEIN_OVERRIDE_MIN = 0.8;
export const PROTEIN_OVERRIDE_MAX = 3.5;
export const FAT_MIN_PER_KG = 0.6;
export const FAT_MIN_SHARE = 0.2;
export const FAT_MAX_SHARE = 0.35;
/** Richtwert für den Einzelwert (Mitte der Spanne, zwischen Minimum und Maximum begrenzt) */
export const FAT_POINT_SHARE = 0.275;
export const PROTEIN_HIGH_SHARE = 0.35;
export const PROTEIN_HIGH_PER_KG_WEIGHT = 2.5;
export const CARBS_LOW_G = 100;
export const ENERGY_TINY = 1000;

export interface MacroInput {
  age: number;
  heightCm: number;
  weightKg: number;
  /** Energie, auf die verteilt wird (Zielzufuhr oder Gesamtumsatz), kcal/Tag */
  energy: number;
  /** Unsicherheit der Energie (±); 0, wenn die Zufuhr gewählt (Zielzufuhr) statt geschätzt ist */
  energyRange: number;
  direction: 'lose' | 'maintain' | 'gain';
  /** Fettfreie Masse, wenn das Körperfett bekannt ist */
  ffmKg?: number;
  /** Eigener Eiweißwert in g je kg Bezugsmasse; leer = Standard nach Ziel */
  proteinPerKg?: number;
  /** Trainingsstatus; leer = Standard (wie bisher: Spannen mit Krafttraining) */
  training?: TrainingStatus;
  locale?: Locale;
}

export interface MacroRange {
  low: number;
  mid: number;
  high: number;
}

export interface MacroOk {
  status: 'ok';
  refKind: 'ffm' | 'weight';
  refKg: number;
  /** Eiweiß in g je kg Bezugsmasse (low = high bei eigenem Wert) */
  proteinPerKg: { low: number; high: number };
  customProtein: boolean;
  training: TrainingStatus;
  energy: number;
  energyRange: number;
  /** Gramm pro Tag */
  protein: MacroRange;
  fat: MacroRange;
  carbs: MacroRange;
  /** Anteil an der Energie beim Einzelwert (0–1) */
  share: { protein: number; fat: number; carbs: number };
  warnings: Hint[];
}

export interface MacroError {
  status: 'error';
  errors: { field: 'proteinPerKg'; message: string }[];
}

export type MacroPlan = MacroOk | MacroError;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function planMacros(input: MacroInput): MacroPlan {
  const locale = input.locale ?? 'de';
  const t = messages(locale).macro;
  const f = formatters(locale);
  const { energy: E, energyRange, weightKg, direction } = input;

  const custom = input.proteinPerKg !== undefined;
  if (custom && !(input.proteinPerKg! >= PROTEIN_OVERRIDE_MIN && input.proteinPerKg! <= PROTEIN_OVERRIDE_MAX)) {
    return {
      status: 'error',
      errors: [{ field: 'proteinPerKg', message: t.errProtein(f.num(PROTEIN_OVERRIDE_MIN), f.num(PROTEIN_OVERRIDE_MAX)) }],
    };
  }

  const useFfm = input.ffmKg !== undefined && input.ffmKg > 0;
  const refKind = useFfm ? 'ffm' : 'weight';
  const refKg = useFfm ? input.ffmKg! : weightKg;
  const training = parseTraining(input.training);
  const table = training === 'strength' ? PROTEIN_PER_KG : PROTEIN_PER_KG_NO_STRENGTH;
  const [pLowKg, pHighKg] = custom ? [input.proteinPerKg!, input.proteinPerKg!] : table[refKind][direction];

  const pLow = pLowKg * refKg;
  const pHigh = pHighKg * refKg;
  const pMid = (pLow + pHigh) / 2;

  const fatMin = Math.max(FAT_MIN_PER_KG * weightKg, (FAT_MIN_SHARE * E) / 9);
  const fatMax = Math.max(fatMin, (FAT_MAX_SHARE * E) / 9);
  const fatMid = clamp((FAT_POINT_SHARE * E) / 9, fatMin, fatMax);

  const carbsOf = (energy: number, protein: number, fat: number) => Math.max(0, (energy - 4 * protein - 9 * fat) / 4);
  const carbMid = carbsOf(E, pMid, fatMid);
  const carbLow = Math.min(carbMid, carbsOf(E - energyRange, pHigh, fatMax));
  const carbHigh = Math.max(carbMid, carbsOf(E + energyRange, pLow, fatMin));

  const share = {
    protein: (4 * pMid) / E,
    fat: (9 * fatMid) / E,
    carbs: (4 * carbMid) / E,
  };

  const warnings: Hint[] = [];
  const warn = (text: string) => warnings.push({ level: 'warn', text });
  const info = (text: string) => warnings.push({ level: 'info', text });
  if (input.age < 18) warn(t.under18);
  if (E < ENERGY_TINY) warn(t.tinyEnergy(f.int(E)));
  const minNeed = 4 * pLow + 9 * fatMin;
  if (minNeed > E) warn(t.infeasible(f.int(minNeed), f.int(E)));
  if (share.protein > PROTEIN_HIGH_SHARE || pMid / weightKg > PROTEIN_HIGH_PER_KG_WEIGHT) {
    info(t.proteinHigh(f.int(share.protein * 100), f.dec1(pMid / weightKg)));
  }
  if (carbMid < CARBS_LOW_G && minNeed <= E) info(t.carbsLow(f.int(CARBS_LOW_G)));
  if (!useFfm && bmiOf(weightKg, input.heightCm) >= 30) info(t.refObese);

  return {
    status: 'ok',
    refKind,
    refKg,
    proteinPerKg: { low: pLowKg, high: pHighKg },
    customProtein: custom,
    training,
    energy: E,
    energyRange,
    protein: { low: pLow, mid: pMid, high: pHigh },
    fat: { low: fatMin, mid: fatMid, high: fatMax },
    carbs: { low: carbLow, mid: carbMid, high: carbHigh },
    share,
    warnings,
  };
}

export interface MealInput {
  meals: number;
  /** Eiweiß pro Tag in g */
  protein: MacroRange;
  /** Energie pro Tag in kcal */
  energy: number;
}

export interface MealPlan {
  meals: number;
  /** Eiweiß je Mahlzeit in g */
  protein: MacroRange;
  /** kcal je Mahlzeit */
  kcal: number;
  /** Richtwert je Mahlzeit unter PROTEIN_PER_MEAL_LOW_G */
  lowPerMeal: boolean;
}

/** Gleichmäßige Verteilung auf 2 bis 5 Mahlzeiten. */
export function planMeals(input: MealInput): MealPlan {
  const meals = clamp(Math.round(input.meals), MEALS_MIN, MEALS_MAX);
  const protein = {
    low: input.protein.low / meals,
    mid: input.protein.mid / meals,
    high: input.protein.high / meals,
  };
  return { meals, protein, kcal: input.energy / meals, lowPerMeal: protein.mid < PROTEIN_PER_MEAL_LOW_G };
}
