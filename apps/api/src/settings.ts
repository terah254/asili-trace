import { z } from 'zod';
import type { Tx } from './db.js';

// Values that a partner must confirm. They're stored in the `config` table and there are no
// fallbacks in the code, so a missing or invalid setting stops the check instead of skipping it.
const plotSettingsSchema = z.object({
  'plot.min_area_ha': z.number().nonnegative(),
  'plot.max_area_ha': z.number().positive(),
  'plot.max_overlap_pct': z.number().min(0).max(100),
  'gps.max_accuracy_m': z.number().positive(),
  'gps.max_walking_speed_mps': z.number().positive(),
});

export type PlotSettings = z.infer<typeof plotSettingsSchema>;

export async function loadPlotSettings(tx: Tx): Promise<PlotSettings> {
  const keys = Object.keys(plotSettingsSchema.shape);
  const rows = await tx.config.findMany({ where: { key: { in: keys } } });
  const result = plotSettingsSchema.safeParse(
    Object.fromEntries(rows.map(({ key, value }) => [key, value])),
  );
  if (!result.success) {
    const invalid = result.error.issues.map((issue) => String(issue.path[0]));
    throw new Error(`Missing or invalid settings: ${invalid.join(', ')}`);
  }
  return result.data;
}
