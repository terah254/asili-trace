import type { Db } from './db.js';
import { Prisma } from './generated/prisma/client.js';

// The metrics page (SPEC section 7.11), for the grant application. Every number is a direct
// count from the database, for one organisation or the whole platform. Nothing personal.

export const PAGE_VIEW_PAGES = ['verify_event', 'verify_lot', 'origin'] as const;
export type PageViewPage = (typeof PAGE_VIEW_PAGES)[number];

/** Counts one request for a public page, by day in Kenya. No address or record is kept. */
export async function countPageView(db: Db, page: PageViewPage): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "page_view_count" ("day", "page", "count", "updated_at")
    VALUES ((now() AT TIME ZONE 'Africa/Nairobi')::date, ${page}, 1, now())
    ON CONFLICT ("day", "page")
      DO UPDATE SET "count" = "page_view_count"."count" + 1, "updated_at" = now()`;
}

export interface Metrics {
  readonly scope: { readonly organisationId: string | null };
  readonly generatedAt: string;
  readonly farmers: number;
  readonly farmersWithConsent: number;
  readonly plotsMapped: number;
  readonly plotPolygons: number;
  readonly plotPoints: number;
  readonly mappedAreaHa: string;
  readonly deliveries: number;
  readonly kgByCrop: { readonly coffee: string; readonly macadamia: string };
  readonly events: number;
  readonly eventsAnchored: number;
  readonly flagsRaised: number;
  readonly flagsOpen: number;
  readonly flagsExplained: number;
  readonly flagsResolved: number;
  readonly payments: number;
  readonly paymentsKes: string;
  readonly paymentsVerified: number;
  readonly deliveriesPaid: number;
  /** For the whole platform, whatever the scope: page views belong to no organisation. */
  readonly verifyPageViews: Readonly<Record<PageViewPage | 'total', number>>;
}

/** What each metric means, for the CSV and the page. */
export const METRIC_DESCRIPTIONS: Record<string, string> = {
  farmers: 'Farmers registered',
  farmersWithConsent: 'Farmers whose consent is active (given and not withdrawn)',
  plotsMapped: 'Plots mapped, except rejected ones',
  plotPolygons: 'Plots mapped as boundaries',
  plotPoints: 'Plots mapped as single points',
  mappedAreaHa: 'Area of the mapped boundaries, in hectares',
  deliveries: 'Deliveries recorded',
  'kgByCrop.coffee': 'Coffee delivered, in kg',
  'kgByCrop.macadamia': 'Macadamia delivered, in kg',
  events: 'Records (events) created',
  eventsAnchored: 'Records in batches confirmed on Hedera',
  flagsRaised: 'Flags raised',
  flagsOpen: 'Flags still open',
  flagsExplained: 'Flags explained by a manager',
  flagsResolved: 'Flags resolved',
  payments: 'Payments recorded',
  paymentsKes: 'Payments recorded, in Kenyan shillings',
  paymentsVerified: 'Payments M-Pesa confirmed through Daraja',
  deliveriesPaid: 'Deliveries matched to a payment',
  'verifyPageViews.verify_event': 'Requests for a record’s verify page (whole platform)',
  'verifyPageViews.verify_lot': 'Requests for a lot’s verify page (whole platform)',
  'verifyPageViews.origin': 'Requests for a lot’s QR origin page (whole platform)',
  'verifyPageViews.total': 'All public page requests (whole platform)',
};

const count = (value: bigint | number | null) => Number(value ?? 0);

export async function computeMetrics(db: Db, organisationId: string | null): Promise<Metrics> {
  const coop = organisationId
    ? Prisma.sql`f."cooperative_id" = ${organisationId}::uuid`
    : Prisma.sql`TRUE`;
  const org = (column: string) =>
    organisationId ? Prisma.sql`${Prisma.raw(column)} = ${organisationId}::uuid` : Prisma.sql`TRUE`;

  const [[farmers], [plots], [deliveries], [events], [flags], [payments], views] =
    await Promise.all([
      db.$queryRaw<[{ all: bigint; consented: bigint }]>`
        SELECT count(*) AS "all",
          count(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM "consent" c WHERE c."farmer_id" = f."id" AND c."withdrawn_at" IS NULL
          )) AS "consented"
        FROM "farmer" f WHERE ${coop}`,
      db.$queryRaw<[{ all: bigint; polygons: bigint; points: bigint; area: string | null }]>`
        SELECT count(*) AS "all",
          count(*) FILTER (WHERE p."area_ha" IS NOT NULL) AS "polygons",
          count(*) FILTER (WHERE p."area_ha" IS NULL) AS "points",
          coalesce(sum(p."area_ha"), 0)::numeric(14, 4)::text AS "area"
        FROM "plot" p JOIN "farmer" f ON f."id" = p."farmer_id"
        WHERE p."status" <> 'rejected' AND ${coop}`,
      db.$queryRaw<[{ all: bigint; coffee: string; macadamia: string }]>`
        SELECT count(*) AS "all",
          coalesce(sum(d."weight_kg") FILTER (WHERE d."crop" = 'coffee'), 0)::numeric(14, 3)::text AS "coffee",
          coalesce(sum(d."weight_kg") FILTER (WHERE d."crop" = 'macadamia'), 0)::numeric(14, 3)::text AS "macadamia"
        FROM "delivery" d JOIN "farmer" f ON f."id" = d."farmer_id"
        WHERE ${coop}`,
      db.$queryRaw<[{ all: bigint; anchored: bigint }]>`
        SELECT count(*) AS "all",
          count(*) FILTER (WHERE b."status" = 'confirmed') AS "anchored"
        FROM "event" e LEFT JOIN "anchor_batch" b ON b."id" = e."anchor_batch_id"
        WHERE ${org('e."organisation_id"')}`,
      db.$queryRaw<[{ all: bigint; open: bigint; explained: bigint; resolved: bigint }]>`
        SELECT count(*) AS "all",
          count(*) FILTER (WHERE "status" = 'open') AS "open",
          count(*) FILTER (WHERE "status" = 'explained') AS "explained",
          count(*) FILTER (WHERE "status" = 'resolved') AS "resolved"
        FROM "flag" WHERE ${org('"organisation_id"')}`,
      db.$queryRaw<[{ all: bigint; cents: bigint | null; verified: bigint; paid: bigint }]>`
        SELECT count(*) AS "all", sum("amount_kes_cents") AS "cents",
          count(*) FILTER (WHERE "verification_status" = 'verified') AS "verified",
          (SELECT count(*) FROM "payment_delivery" pd JOIN "payment" q ON q."id" = pd."payment_id"
            WHERE ${org('q."cooperative_id"')}) AS "paid"
        FROM "payment" WHERE ${org('"cooperative_id"')}`,
      db.$queryRaw<{ page: string; total: bigint }[]>`
        SELECT "page", sum("count") AS "total" FROM "page_view_count" GROUP BY "page"`,
    ]);

  const viewsBy = Object.fromEntries(views.map((row) => [row.page, count(row.total)]));
  const pageViews = Object.fromEntries(PAGE_VIEW_PAGES.map((page) => [page, viewsBy[page] ?? 0]));
  const cents = count(payments.cents);
  return {
    scope: { organisationId },
    generatedAt: new Date().toISOString(),
    farmers: count(farmers.all),
    farmersWithConsent: count(farmers.consented),
    plotsMapped: count(plots.all),
    plotPolygons: count(plots.polygons),
    plotPoints: count(plots.points),
    mappedAreaHa: plots.area ?? '0.0000',
    deliveries: count(deliveries.all),
    kgByCrop: { coffee: deliveries.coffee, macadamia: deliveries.macadamia },
    events: count(events.all),
    eventsAnchored: count(events.anchored),
    flagsRaised: count(flags.all),
    flagsOpen: count(flags.open),
    flagsExplained: count(flags.explained),
    flagsResolved: count(flags.resolved),
    payments: count(payments.all),
    paymentsKes: `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`,
    paymentsVerified: count(payments.verified),
    deliveriesPaid: count(payments.paid),
    verifyPageViews: {
      ...(pageViews as Record<PageViewPage, number>),
      total: Object.values(pageViews).reduce((sum, value) => sum + value, 0),
    },
  };
}

/** The metrics as CSV rows: metric, value, description. */
export function metricsCsv(metrics: Metrics): string {
  const rows: [string, string][] = [];
  const walk = (prefix: string, value: unknown) => {
    if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value))
        walk(prefix ? `${prefix}.${key}` : key, inner);
    } else {
      rows.push([prefix, value === null ? '' : String(value)]);
    }
  };
  walk('', metrics);
  const cell = (text: string) => `"${text.replace(/"/g, '""')}"`;
  return `${[
    ['metric', 'value', 'description'],
    ...rows.map(([name, value]) => [name, value, METRIC_DESCRIPTIONS[name] ?? '']),
  ]
    .map((row) => row.map(cell).join(','))
    .join('\r\n')}\r\n`;
}
