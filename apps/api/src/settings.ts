import { crops, processes, qualityTestTypes } from '@asili-trace/shared';
import { z } from 'zod';
import type { Tx } from './db.js';

const date = z.iso.date();

/** One day for a crop's season to start, as month-day (for example 10-01). */
const monthDay = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be MM-DD');

/**
 * Every setting in the `config` table, with the shape its value must have. Values that a partner
 * must confirm are seeded as placeholders by the migrations. There are no fallbacks in the code,
 * so a missing or invalid setting stops the check that needs it, instead of skipping it.
 */
export const settingSchemas = {
  'plot.min_area_ha': z.number().nonnegative(),
  'plot.max_area_ha': z.number().positive(),
  'plot.max_overlap_pct': z.number().min(0).max(100),
  'gps.max_accuracy_m': z.number().positive(),
  'gps.max_walking_speed_mps': z.number().positive(),
  /** Highest output per kg of input, by crop and process. A missing process can't be recorded. */
  'mass_balance.max_ratio': z.partialRecord(
    z.enum(crops),
    z.partialRecord(z.enum(processes), z.number().positive().max(1)),
  ),
  'mass_balance.tolerance': z.number().min(0).max(0.5),
  'dispatch.received_tolerance': z.number().min(0).max(0.5),
  /** Kilograms per hectare per season, by crop, with "default" and optional values by county. */
  'yield.max_kg_per_ha': z.partialRecord(
    z.enum(crops),
    z.record(z.string().min(1), z.number().positive()).refine((byCounty) => 'default' in byCounty, {
      message: 'Needs a "default" value',
    }),
  ),
  'season.start': z.partialRecord(z.enum(crops), monthDay),
  'macadamia.closure_windows': z
    .array(
      z
        .strictObject({
          from: date,
          to: date,
          /** The reference of the official notice, typed in by the admin. */
          noticeReference: z.string().trim().min(1).max(200),
        })
        .refine(({ from, to }) => from <= to, 'The window must end on or after its start'),
    )
    .max(50),
  /** Anomaly scores at or above this raise a medium flag (SPEC section 7.5). */
  'anomaly.flag_threshold': z.number().min(0).max(1),
  /** Pass marks for quality tests, by crop and test. Tests without one are decided by the tester. */
  'quality.pass_marks': z.partialRecord(
    z.enum(crops),
    z.partialRecord(
      z.enum(qualityTestTypes),
      z
        .strictObject({
          unit: z.string().trim().min(1).max(20),
          min: z.number().optional(),
          max: z.number().optional(),
        })
        .refine(({ min, max }) => min !== undefined || max !== undefined, 'Needs a min or a max')
        .refine(
          ({ min, max }) => min === undefined || max === undefined || min <= max,
          'min must not be more than max',
        ),
    ),
  ),
};

export type SettingKey = keyof typeof settingSchemas;
export type Settings = { [K in SettingKey]: z.infer<(typeof settingSchemas)[K]> };

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(settingSchemas, key);
}

/** Loads and checks the given settings. Throws if any is missing or invalid. */
export async function loadSettings<K extends SettingKey>(
  tx: Tx,
  keys: readonly K[],
): Promise<Pick<Settings, K>> {
  const rows = await tx.config.findMany({ where: { key: { in: [...keys] } } });
  const values = new Map(rows.map(({ key, value }) => [key, value]));
  const invalid: string[] = [];
  const result: Partial<Settings> = {};
  for (const key of keys) {
    const parsed = settingSchemas[key].safeParse(values.get(key));
    if (parsed.success) (result as Record<string, unknown>)[key] = parsed.data;
    else invalid.push(key);
  }
  if (invalid.length > 0) throw new Error(`Missing or invalid settings: ${invalid.join(', ')}`);
  return result as Pick<Settings, K>;
}

const plotKeys = [
  'plot.min_area_ha',
  'plot.max_area_ha',
  'plot.max_overlap_pct',
  'gps.max_accuracy_m',
  'gps.max_walking_speed_mps',
] as const;

export type PlotSettings = Pick<Settings, (typeof plotKeys)[number]>;

export function loadPlotSettings(tx: Tx): Promise<PlotSettings> {
  return loadSettings(tx, plotKeys);
}
