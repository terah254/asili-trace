import type { Crop } from '@asili-trace/shared';
import type { Tx } from './db.js';
import type { FlagInput } from './flags.js';
import { loadSettings } from './settings.js';

/** A date in Kenya as YYYY-MM-DD. The en-CA format puts the parts in that order. */
export function nairobiDay(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * The start of the season a delivery belongs to: the most recent season-start date on or before
 * the delivery day, as midnight in Kenya.
 */
export function seasonStart(deliveredAt: Date, startMonthDay: string): Date {
  const day = nairobiDay(deliveredAt);
  const year = Number(day.slice(0, 4));
  const thisYear = `${year}-${startMonthDay}`;
  const start = thisYear <= day ? thisYear : `${year - 1}-${startMonthDay}`;
  return new Date(`${start}T00:00:00+03:00`);
}

interface DeliveryFacts {
  id: string;
  farmerId: string;
  crop: Crop;
  deliveredAt: Date;
  county: string;
}

/**
 * The SPEC section 7.4 rules that apply to a new delivery. Call this after the delivery is saved,
 * in the same transaction, so its weight is part of the season total.
 */
export async function deliveryFlags(tx: Tx, delivery: DeliveryFacts): Promise<FlagInput[]> {
  const settings = await loadSettings(tx, [
    'macadamia.closure_windows',
    'yield.max_kg_per_ha',
    'season.start',
  ]);
  const flags: FlagInput[] = [];

  // Rule 6: macadamia delivered while harvesting is closed.
  if (delivery.crop === 'macadamia') {
    const day = nairobiDay(delivery.deliveredAt);
    const window = settings['macadamia.closure_windows'].find(
      ({ from, to }) => from <= day && day <= to,
    );
    if (window) {
      flags.push({
        rule: 'closure_window',
        severity: 'high',
        message: `Delivered during a macadamia harvest closure (notice ${window.noticeReference})`,
      });
    }
  }

  // Rule 3: more delivered this season than the farmer's mapped plots could grow.
  const byCounty = settings['yield.max_kg_per_ha'][delivery.crop];
  const startMonthDay = settings['season.start'][delivery.crop];
  if (!byCounty || !startMonthDay) {
    throw new Error(`Missing yield or season settings for ${delivery.crop}`);
  }
  const maxKgPerHa = byCounty[delivery.county] ?? byCounty.default ?? 0;
  const since = seasonStart(delivery.deliveredAt, startMonthDay);
  const [totals] = await tx.$queryRaw<[{ areaHa: string | null; deliveredKg: string | null }]>`
    SELECT
      (SELECT sum("area_ha") FROM "plot"
        WHERE "farmer_id" = ${delivery.farmerId}::uuid AND "crop" = ${delivery.crop}::"crop"
          AND "status" <> 'rejected')::text AS "areaHa",
      (SELECT sum("weight_kg") FROM "delivery"
        WHERE "farmer_id" = ${delivery.farmerId}::uuid AND "crop" = ${delivery.crop}::"crop"
          AND "delivered_at" >= ${since})::text AS "deliveredKg"`;
  // Points have no area, so a farmer with only points can't be checked.
  const areaHa = Number(totals.areaHa ?? 0);
  if (areaHa > 0 && Number(totals.deliveredKg ?? 0) > areaHa * maxKgPerHa) {
    flags.push({
      rule: 'yield_ceiling',
      severity: 'high',
      message: `This season's deliveries are above ${maxKgPerHa} kg per hectare of the farmer's mapped plots`,
    });
  }
  return flags;
}
