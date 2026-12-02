import {
  canonicalJson,
  fastestWalkingSpeed,
  type CreatePlotInput,
  type JsonValue,
  type PlotGeometry,
} from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import type { Actor } from './auth/access.js';
import { recordChange, type ChangeSource } from './changes.js';
import { requireActiveConsent } from './consent.js';
import { lockForCheck, type Tx } from './db.js';
import { unprocessable } from './errors.js';
import { raiseFlags, type FlagInput } from './flags.js';
import { Prisma, type PlotStatus } from './generated/prisma/client.js';
import type { Privacy } from './privacy.js';
import { pastTime } from './routes/common.js';
import { loadPlotSettings, type PlotSettings } from './settings.js';

/**
 * Coordinates are rounded to 9 decimal places (about 0.1 mm) before they're checked and saved.
 * PostGIS can return that many exactly, so the saved, returned and HMAC'd values always match.
 * With full precision they wouldn't: its GeoJSON stops at 15 decimal places, and positions near
 * the equator can need more. The EUDR GeoJSON export needs at least 6 (SPEC section 7.7).
 */
const COORDINATE_DECIMALS = 9;

function toGeoJson(geometry: PlotGeometry): string {
  return JSON.stringify(geometry, (_key, value: unknown) =>
    typeof value === 'number' ? Number(value.toFixed(COORDINATE_DECIMALS)) : value,
  );
}

export interface PlotRecord {
  id: string;
  farmerId: string;
  crop: string;
  /** Exact location as GeoJSON. Only show it to people who are allowed to see it. */
  geometry: JsonValue;
  /** Empty for points. */
  areaHa: string | null;
  captureMethod: string;
  gpsAccuracyM: string | null;
  mockedLocation: boolean;
  captureDeviceId: string | null;
  capturedAt: Date;
  status: PlotStatus;
  flags: JsonValue;
  createdAt: Date;
}

/**
 * Finds plots with a condition on the plot (`p`) and farmer (`f`). Always include the user's
 * scope in the condition.
 */
export function selectPlots(tx: Tx, condition: Prisma.Sql): Promise<PlotRecord[]> {
  return tx.$queryRaw<PlotRecord[]>`
    SELECT
      p."id",
      p."farmer_id" AS "farmerId",
      p."crop"::text AS "crop",
      ST_AsGeoJSON(p."geometry", ${COORDINATE_DECIMALS}::int)::jsonb AS "geometry",
      p."area_ha"::text AS "areaHa",
      p."capture_method"::text AS "captureMethod",
      p."gps_accuracy_m"::text AS "gpsAccuracyM",
      p."mocked_location" AS "mockedLocation",
      p."capture_device_id" AS "captureDeviceId",
      p."captured_at" AS "capturedAt",
      p."status"::text AS "status",
      p."flags",
      p."created_at" AS "createdAt"
    FROM "plot" p
    JOIN "farmer" f ON f."id" = p."farmer_id"
    WHERE ${condition}
    ORDER BY p."id"`;
}

/** The HMAC of a plot's exact location, which takes its place in events. */
export function geometryHmac(privacy: Privacy, geometry: JsonValue): string {
  return privacy.hmac(canonicalJson(geometry));
}

/**
 * Checks and saves a plot. The caller must have checked that the farmer is in the user's scope.
 * A plot with problems is still saved with its flags, so that there is a record of the attempt.
 */
export async function createPlot(
  tx: Tx,
  privacy: Privacy,
  actor: Actor,
  source: ChangeSource,
  farmer: { id: string; cooperativeId: string },
  input: CreatePlotInput,
): Promise<PlotRecord> {
  // Taken before the consent lock and always in this order, so two requests can't deadlock. It
  // also means that overlapping plots saved at the same time are still found.
  await lockForCheck(tx, 'plots');
  await requireActiveConsent(tx, farmer.id);

  const capturedAt = pastTime(input.capturedAt, 'capturedAt');
  const geometry = Prisma.sql`
    ST_ForcePolygonCCW(ST_SetSRID(ST_GeomFromGeoJSON(${toGeoJson(input.geometry)}), 4326))`;
  const areaHa = await checkGeometry(tx, geometry);
  const accuracy = 'gpsAccuracyM' in input ? input.gpsAccuracyM : null;
  if (input.captureMethod === 'walked_polygon') {
    pastTime(new Date(input.track.at(-1)?.at ?? 0).toISOString(), 'track');
  }
  const walkingSpeed =
    input.captureMethod === 'walked_polygon'
      ? fastestWalkingSpeed(input.geometry.coordinates[0] ?? [], input.track)
      : null;

  const settings = await loadPlotSettings(tx);
  const flags = input.mockedLocation
    ? // Nothing else is checked. Otherwise fake locations could be used to look for other plots.
      [mockedLocationFlag]
    : [
        ...captureFlags(settings, accuracy, areaHa, walkingSpeed),
        ...(await overlapFlags(tx, settings, farmer, geometry, areaHa)),
      ];
  const status: PlotStatus = input.mockedLocation
    ? 'rejected'
    : flags.length > 0
      ? 'flagged'
      : 'ok';

  const id = input.id ?? uuidv7();
  const gpsAccuracyM = accuracy === null ? null : accuracy.toFixed(2);
  await tx.$executeRaw`
    INSERT INTO "plot" (
      "id", "farmer_id", "crop", "geometry", "area_ha", "capture_method", "gps_accuracy_m",
      "mocked_location", "capture_device_id", "captured_at", "status", "flags", "created_by",
      "updated_at"
    ) VALUES (
      ${id}::uuid, ${farmer.id}::uuid, ${input.crop}::"crop", ${geometry}, ${areaHa}::numeric,
      ${input.captureMethod}::"capture_method", ${gpsAccuracyM}::numeric,
      ${input.mockedLocation}, ${actor.deviceId}::uuid, ${capturedAt},
      ${status}::"plot_status", ${JSON.stringify(flags)}::jsonb, ${actor.userId}::uuid, now()
    )`;
  // Read back what was saved, so the event describes exactly what's in the database.
  const [plot] = await selectPlots(tx, Prisma.sql`p."id" = ${id}::uuid`);
  if (!plot) throw new Error('The new plot could not be read back');

  await recordChange(tx, source, {
    action: 'plot.mapped',
    entity: { type: 'plot', id },
    organisationId: farmer.cooperativeId,
    after: {
      farmerId: plot.farmerId,
      crop: plot.crop,
      geometryHmac: geometryHmac(privacy, plot.geometry),
      areaHa: plot.areaHa,
      captureMethod: plot.captureMethod,
      gpsAccuracyM: plot.gpsAccuracyM,
      mockedLocation: plot.mockedLocation,
      capturedAt: plot.capturedAt.toISOString(),
      status: plot.status,
      flags: flags.map(({ rule }) => rule),
    },
  });
  await raiseFlags(tx, source, { type: 'plot', id }, farmer.cooperativeId, flags);
  return plot;
}

/**
 * Rejects an invalid geometry. Returns a polygon's area in hectares, or null for a point. The
 * geography cast measures on the WGS 84 ellipsoid, not in degrees.
 */
async function checkGeometry(tx: Tx, geometry: Prisma.Sql): Promise<string | null> {
  const [result] = await tx.$queryRaw<{ reason: string; areaHa: string | null }[]>`
    SELECT
      ST_IsValidReason(g) AS "reason",
      CASE
        WHEN ST_IsValid(g) AND ST_GeometryType(g) = 'ST_Polygon'
          THEN round((ST_Area(g::geography) / 10000)::numeric, 4)::text
      END AS "areaHa"
    FROM (SELECT ${geometry} AS g) AS input`;
  if (result?.reason !== 'Valid Geometry') {
    // PostGIS adds the coordinates in square brackets, for example "Self-intersection[36.9 -0.4]".
    const reason = result?.reason.split('[')[0] ?? 'Invalid geometry';
    throw unprocessable('invalid_geometry', `The plot boundary is not valid: ${reason}`);
  }
  return result.areaHa;
}

const mockedLocationFlag: FlagInput = {
  rule: 'mocked_location',
  severity: 'high',
  message: 'The phone reported a mocked location',
};

function captureFlags(
  settings: PlotSettings,
  accuracy: number | null,
  areaHa: string | null,
  walkingSpeed: number | null,
): FlagInput[] {
  const flags: FlagInput[] = [];

  // Usually a GPS jump or a faked walk. Flagged instead of rejected, because cheap phones do jump.
  const maxSpeed = settings['gps.max_walking_speed_mps'];
  if (walkingSpeed !== null && walkingSpeed > maxSpeed) {
    flags.push({
      rule: 'impossible_walking_speed',
      severity: 'high',
      message: `Part of the walk needed more than ${maxSpeed} m/s, even allowing for GPS accuracy`,
    });
  }

  const maxAccuracy = settings['gps.max_accuracy_m'];
  if (accuracy !== null && accuracy > maxAccuracy) {
    flags.push({
      rule: 'gps_accuracy',
      severity: 'medium',
      message: `GPS accuracy is worse than the ${maxAccuracy} m limit`,
    });
  }

  const area = areaHa === null ? null : Number(areaHa);
  const minArea = settings['plot.min_area_ha'];
  const maxArea = settings['plot.max_area_ha'];
  // A polygon too small to measure is always flagged, even if the minimum is set to 0.
  if (area !== null && (area === 0 || area < minArea)) {
    flags.push({
      rule: 'area_too_small',
      severity: 'medium',
      message: `The area is 0 or below the ${minArea} ha minimum`,
    });
  }
  if (area !== null && area > maxArea) {
    flags.push({
      rule: 'area_too_large',
      severity: 'high',
      message: `The area is above the ${maxArea} ha maximum`,
    });
  }
  return flags;
}

/**
 * Compares a new polygon with other farmers' polygons in every cooperative. The overlap is a
 * percentage of the smaller plot, so a small plot inside a large one counts as 100%.
 */
async function overlapFlags(
  tx: Tx,
  settings: PlotSettings,
  farmer: { id: string; cooperativeId: string },
  geometry: Prisma.Sql,
  areaHa: string | null,
): Promise<FlagInput[]> {
  // Points have no area to compare.
  if (areaHa === null) return [];

  const overlaps = await tx.$queryRaw<{ id: string; cooperativeId: string }[]>`
    SELECT "id", "cooperativeId"
    FROM (
      SELECT
        p."id",
        f."cooperative_id" AS "cooperativeId",
        100 * ST_Area(
          ST_CollectionExtract(ST_Intersection(p."geometry", input.g), 3)::geography
        ) / NULLIF(
          LEAST(ST_Area(p."geometry"::geography), ST_Area(input.g::geography)), 0
        ) AS "percent"
      FROM "plot" p
      JOIN "farmer" f ON f."id" = p."farmer_id"
      CROSS JOIN (SELECT ${geometry} AS g) AS input
      WHERE p."farmer_id" <> ${farmer.id}::uuid
        AND p."status" <> 'rejected'
        AND p."capture_method" <> 'point'
        AND ST_Intersects(p."geometry", input.g)
    ) AS compared
    WHERE "percent" > ${settings['plot.max_overlap_pct']}::float8
    ORDER BY "id"`;
  if (overlaps.length === 0) return [];

  return [
    {
      rule: 'plot_overlap',
      severity: 'high',
      // Doesn't give the size of the overlap or name another cooperative. Otherwise staff could
      // work out where its plots are.
      message: "This plot overlaps another farmer's plot by more than the limit",
      relatedIds: overlaps
        .filter(({ cooperativeId }) => cooperativeId === farmer.cooperativeId)
        .map(({ id }) => id),
    },
  ];
}
