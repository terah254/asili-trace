import {
  buildEudrFeatureCollection,
  COMPLIANCE_DISCLAIMER,
  EUDR_PRODUCER_COUNTRY,
  riskLevelLabels,
  serializeEudrGeoJson,
  validateEudrGeoJson,
  type RiskLevel,
} from '@asili-trace/shared';
import { zipSync, strToU8 } from 'fflate';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { Actor } from './auth/access.js';
import {
  exportGeometry,
  latestChecks,
  selectExportPlots,
  type ExportGeometry,
  type ExportPlot,
} from './compliance.js';
import type { Config } from './config.js';
import type { Db, Tx } from './db.js';
import { buildLotEpcis, lotGenealogy } from './epcis.js';
import { ApiError } from './errors.js';
import type { ComplianceCheck, Lot } from './generated/prisma/client.js';

// The EUDR GeoJSON export and the evidence pack (SPEC section 7.7). Both hold plots' exact
// locations, which only the farmer's cooperative, admins, and auditors of organisations the lot
// is shared with may see (SPEC section 6).

/** The plots whose crop went into the lot, through its whole genealogy. */
export async function contributingPlots(db: Tx, lotId: string) {
  const genealogy = await lotGenealogy(db, lotId);
  const deliveries = await db.delivery.findMany({
    where: { id: { in: [...genealogy.deliveries] } },
    select: { plotId: true },
  });
  const plots = await selectExportPlots(db, [...new Set(deliveries.map(({ plotId }) => plotId))]);
  return { genealogy, plots };
}

/**
 * Who may see the plots' exact locations through a lot. Admins, and auditors of an organisation
 * the lot is visible to (one it was made by, is held by or was dispatched to), may. A cooperative
 * manager may only when every plot is their cooperative's. Processors and exporters may not.
 */
export function requireCoordinateAccess(actor: Actor, plots: readonly ExportPlot[]): void {
  if (actor.role === 'admin' || actor.role === 'auditor') return;
  if (
    actor.role === 'coop_manager' &&
    plots.every((plot) => plot.cooperativeId === actor.organisationId)
  ) {
    return;
  }
  throw new ApiError(
    403,
    'forbidden',
    'Only the cooperatives whose plots are in this lot, auditors it is shared with, and admins can see their locations',
  );
}

export interface EudrExport {
  /** The file's text. Only plots that could be exported are in it. */
  readonly text: string;
  readonly rows: readonly { readonly plot: ExportPlot; readonly exported: ExportGeometry }[];
  /** Problems with the file as a whole, from the validator. */
  readonly fileProblems: readonly string[];
}

export function buildEudrExport(plots: readonly ExportPlot[]): EudrExport {
  const rows = plots.map((plot) => ({ plot, exported: exportGeometry(plot) }));
  const text = serializeEudrGeoJson(
    buildEudrFeatureCollection(
      rows.flatMap(({ plot, exported }) =>
        exported.ok
          ? [{ plotId: plot.id, geometry: exported.geometry, pointAreaHa: exported.pointAreaHa }]
          : [],
      ),
    ),
  );
  return { text, rows, fileProblems: validateEudrGeoJson(text) };
}

/** Refuses to hand over a GeoJSON file that leaves plots out or wouldn't be accepted. */
export function requireCompleteExport(result: EudrExport): void {
  const missing = result.rows.flatMap(({ plot, exported }) =>
    exported.ok ? [] : [{ plotId: plot.id, problem: exported.problem }],
  );
  if (result.rows.length === 0) {
    throw new ApiError(422, 'no_plots', 'No deliveries, and so no plots, have gone into this lot');
  }
  if (missing.length > 0 || result.fileProblems.length > 0) {
    throw new ApiError(
      422,
      'geojson_incomplete',
      `The GeoJSON file would be incomplete or refused. ${[
        ...missing.map(({ plotId, problem }) => `Plot ${plotId}: ${problem}`),
        ...result.fileProblems,
      ].join(' ')}`,
    );
  }
}

const safeName = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, '_');
export const exportFileName = (lot: Lot, suffix: string) => `${safeName(lot.code)}-${suffix}`;

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  // Quote everything, and stop spreadsheets reading a cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};
const csv = (rows: readonly (readonly unknown[])[]) =>
  `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;

const kenyaTime = (date: Date) =>
  `${new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Nairobi',
  }).format(date)} (Kenya time)`;

/** Everything in the pack except the PDF, so tests can read it. */
export async function evidencePackFiles(db: Db, config: Config, lot: Lot, now = new Date()) {
  const { genealogy, plots } = await contributingPlots(db, lot.id);
  const eudr = buildEudrExport(plots);
  const plotIds = plots.map((plot) => plot.id);
  const [checks, latest, deliveries, lots, transformations, dispatches] = await Promise.all([
    db.complianceCheck.findMany({
      where: { plotId: { in: plotIds } },
      orderBy: [{ checkedAt: 'asc' }, { id: 'asc' }],
    }),
    latestChecks(db, plotIds),
    db.delivery.findMany({
      where: { id: { in: [...genealogy.deliveries] } },
      select: { id: true, plotId: true, crop: true, weightKg: true, deliveredAt: true },
      orderBy: [{ deliveredAt: 'asc' }, { id: 'asc' }],
    }),
    db.lot.findMany({
      where: { id: { in: [...genealogy.lots] } },
      include: { organisation: true, holder: true },
      orderBy: { createdAt: 'asc' },
    }),
    db.transformation.findMany({
      where: { id: { in: [...genealogy.transformations] } },
      include: { organisation: true, inputs: true, outputs: true },
      orderBy: { performedAt: 'asc' },
    }),
    db.dispatch.findMany({
      where: { id: { in: genealogy.dispatches } },
      include: { fromOrganisation: true, toOrganisation: true },
      orderBy: { dispatchedAt: 'asc' },
    }),
  ]);
  const checkIds = checks.map((check) => check.id);
  const flagged = [...genealogy.lots, ...genealogy.deliveries, ...plotIds];
  const [flags, checkEvents, events] = await Promise.all([
    db.flag.findMany({
      where: { entityId: { in: flagged } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    db.event.findMany({
      where: { type: 'compliance_check.recorded', entityId: { in: checkIds } },
      select: { id: true, entityId: true },
    }),
    lotEvents(db, genealogy, checkIds),
  ]);
  const checkEvent = new Map(checkEvents.map((event) => [event.entityId, event.id]));

  const web = config.PUBLIC_WEB_URL?.replace(/\/+$/, '') ?? '';
  const lotLink = `${web}/verify/lot/${lot.code}`;
  const eventLink = (id: string) => `${web}/verify/${id}`;

  const plotsCsv = csv([
    [
      'plot_id',
      'crop',
      'capture_method',
      'area_ha',
      'exported_as',
      'point_area_ha',
      'gps_accuracy_m',
      'captured_at',
      'plot_status',
      'risk_level',
      'risk_tool',
      'risk_tool_version',
      'risk_checked_at',
      'note',
    ],
    ...eudr.rows.map(({ plot, exported }) => {
      const check = latest.get(plot.id);
      return [
        plot.id,
        plot.crop,
        plot.captureMethod,
        plot.areaHa,
        exported.ok ? exported.geometry.type : 'not exported',
        exported.ok ? exported.pointAreaHa : null,
        plot.gpsAccuracyM,
        plot.capturedAt.toISOString(),
        plot.status,
        check?.riskLevel ?? 'not checked',
        check?.tool,
        check?.modelOrToolVersion,
        check?.checkedAt.toISOString(),
        exported.ok ? exported.note : exported.problem,
      ];
    }),
  ]);

  const genealogyJson = {
    lot: { id: lot.id, code: lot.code, crop: lot.crop, productForm: lot.productForm },
    lots: lots.map((item) => ({
      id: item.id,
      code: item.code,
      crop: item.crop,
      productForm: item.productForm,
      status: item.status,
      madeBy: item.organisation.name,
      heldBy: item.holder.name,
      createdAt: item.createdAt.toISOString(),
    })),
    // Deliveries say which plot, never which farmer.
    deliveries: deliveries.map((delivery) => ({
      id: delivery.id,
      plotId: delivery.plotId,
      crop: delivery.crop,
      weightKg: delivery.weightKg.toFixed(3),
      deliveredAt: delivery.deliveredAt.toISOString(),
    })),
    transformations: transformations.map((step) => ({
      id: step.id,
      process: step.process,
      by: step.organisation.name,
      inputs: step.inputs.map((input) => ({
        lotId: input.lotId,
        weightKg: input.weightKg.toFixed(3),
      })),
      outputs: step.outputs.map((output) => ({
        lotId: output.lotId,
        weightKg: output.weightKg.toFixed(3),
      })),
      performedAt: step.performedAt.toISOString(),
    })),
    dispatches: dispatches.map((step) => ({
      id: step.id,
      lotId: step.lotId,
      from: step.fromOrganisation.name,
      to: step.toOrganisation.name,
      dispatchedAt: step.dispatchedAt.toISOString(),
      receivedAt: step.receivedAt?.toISOString() ?? null,
      receivedWeightKg: step.receivedWeightKg?.toFixed(3) ?? null,
    })),
  };

  const complianceJson = {
    disclaimer: COMPLIANCE_DISCLAIMER,
    howToVerify:
      'Each verdict is signed with Ed25519 by the compliance agent. Canonicalise the verdict with RFC 8785 (JCS) and check the base64 signature with the base64 public key. input_geometry_hash is the SHA-256 (hex) of the RFC 8785 form of {"geometry": <the plot\'s geometry in plots.geojson>, "salt": <inputGeometrySalt>}. verdictHash is the SHA-256 (hex) of the canonical verdict. Each check is also an anchored event: see eventId and its verification link.',
    checks: checks.map((check) => checkRecord(check, latest, checkEvent, eventLink)),
  };

  const flagsJson = flags.map((flag) => ({
    id: flag.id,
    on: { type: flag.entityType, id: flag.entityId },
    rule: flag.rule,
    severity: flag.severity,
    message: flag.message,
    status: flag.status,
    explanation: flag.explanation,
    raisedAt: flag.createdAt.toISOString(),
    lastChangedAt: flag.updatedAt.toISOString(),
  }));

  const verificationCsv = csv([
    ['event_id', 'type', 'recorded_at', 'anchor_status', 'link'],
    ['', 'lot history', '', '', lotLink],
    ...events.map((event) => [
      event.id,
      event.type,
      event.createdAt.toISOString(),
      event.anchorBatch?.status ?? 'not yet batched',
      eventLink(event.id),
    ]),
  ]);

  const risk = { low: 0, more_info_needed: 0, high: 0 } as Record<RiskLevel, number>;
  for (const check of latest.values()) risk[check.riskLevel] += 1;
  const notExported = eudr.rows.filter(({ exported }) => !exported.ok);
  const summary = {
    lot,
    generatedAt: now,
    plots: plots.length,
    polygons: eudr.rows.filter(
      ({ exported }) => exported.ok && exported.geometry.type === 'Polygon',
    ).length,
    points: eudr.rows.filter(({ exported }) => exported.ok && exported.geometry.type === 'Point')
      .length,
    mappedAreaHa: plots.reduce((total, plot) => total + Number(plot.areaHa ?? 0), 0),
    deliveries: deliveries.length,
    risk,
    notChecked: plots.length - latest.size,
    openFlags: flags.filter((flag) => flag.status === 'open').length,
    closedFlags: flags.filter((flag) => flag.status !== 'open').length,
    notExported: notExported.length,
    fileProblems: eudr.fileProblems,
    lotLink,
  };

  const readme = [
    `Evidence pack for lot ${lot.code} (${lot.crop}, ${lot.productForm})`,
    `Made ${kenyaTime(now)} by Asili Trace.`,
    '',
    COMPLIANCE_DISCLAIMER,
    '',
    'Files:',
    '  summary.pdf              One-page summary.',
    `  plots.geojson            Every plot the lot came from, in the EUDR GeoJSON format: WGS 84, longitude then latitude, 6 decimal places, polygons for plots over 4 ha. ProducerCountry is ${EUDR_PRODUCER_COUNTRY}. ProductionPlace is the plot ID. Farmers' names are left out.`,
    '  plots.csv                The plots, with area, how each was mapped, and the latest deforestation risk check.',
    '  genealogy.json           Deliveries, lots, processing and dispatches that made the lot.',
    '  genealogy.epcis.json     The same history as an EPCIS 2.0 document.',
    '  compliance-checks.json   Every deforestation risk check of the plots, with signed verdicts and how to verify them.',
    '  flags.json               Problems the platform found, and how they were explained or resolved.',
    '  verification.csv         A link for each record, to check it against the Hedera network.',
    '',
    ...(notExported.length > 0 || eudr.fileProblems.length > 0
      ? [
          'INCOMPLETE: plots.geojson leaves out these plots, or would be refused:',
          ...notExported.map(({ plot, exported }) =>
            exported.ok ? '' : `  ${plot.id}: ${exported.problem}`,
          ),
          ...eudr.fileProblems.map((problem) => `  ${problem}`),
          '',
        ]
      : []),
    `Check the whole history: ${lotLink}`,
    '',
  ].join('\r\n');

  return {
    summary,
    files: {
      'README.txt': readme,
      'plots.geojson': eudr.text,
      'plots.csv': plotsCsv,
      'genealogy.json': `${JSON.stringify(genealogyJson, null, 2)}\n`,
      'genealogy.epcis.json': `${JSON.stringify(await buildLotEpcis(db, lot.id, now), null, 2)}\n`,
      'compliance-checks.json': `${JSON.stringify(complianceJson, null, 2)}\n`,
      'flags.json': `${JSON.stringify(flagsJson, null, 2)}\n`,
      'verification.csv': verificationCsv,
    } satisfies Record<string, string>,
  };
}

function checkRecord(
  check: ComplianceCheck,
  latest: ReadonlyMap<string, ComplianceCheck>,
  checkEvent: ReadonlyMap<string, string>,
  eventLink: (id: string) => string,
) {
  const eventId = checkEvent.get(check.id) ?? null;
  return {
    id: check.id,
    plotId: check.plotId,
    latest: latest.get(check.plotId)?.id === check.id,
    riskLevel: check.riskLevel,
    tool: check.tool,
    toolVersion: check.modelOrToolVersion,
    verdict: {
      plot_id: check.plotId,
      tool: check.tool,
      tool_version: check.modelOrToolVersion,
      risk_level: check.riskLevel,
      checked_at: check.checkedAt.toISOString(),
      input_geometry_hash: check.inputGeometryHash,
    },
    verdictHash: check.verdictHash,
    signature: check.signature,
    agentPublicKey: check.agentPublicKey,
    inputGeometry: check.inputGeometry,
    inputGeometrySalt: check.inputGeometrySalt,
    eventId,
    verificationLink: eventId ? eventLink(eventId) : null,
    result: check.result,
  };
}

/** The events of the lot's history and of the plots' compliance checks, oldest first. */
async function lotEvents(
  db: Db,
  genealogy: Awaited<ReturnType<typeof lotGenealogy>>,
  checkIds: readonly string[],
) {
  return db.event.findMany({
    where: {
      OR: [
        { type: 'delivery.recorded', entityId: { in: [...genealogy.deliveries] } },
        {
          type: { in: ['lot.created', 'lot.inputs_added', 'lot.closed'] },
          entityId: { in: [...genealogy.lots] },
        },
        { type: 'transformation.recorded', entityId: { in: [...genealogy.transformations] } },
        {
          type: { in: ['dispatch.sent', 'dispatch.received'] },
          entityId: { in: genealogy.dispatches },
        },
        { type: 'compliance_check.recorded', entityId: { in: [...checkIds] } },
      ],
    },
    include: { anchorBatch: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

type Summary = Awaited<ReturnType<typeof evidencePackFiles>>['summary'];

/** Text that Helvetica's WinAnsi encoding can draw. Lot codes and our own text are ASCII. */
const ascii = (text: string) => text.replace(/[^\x20-\x7e]/g, '?');

/** The one-page PDF summary. */
export async function summaryPdf(summary: Summary): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Evidence pack for lot ${ascii(summary.lot.code)}`);
  pdf.setProducer('Asili Trace');
  pdf.setCreator('Asili Trace');
  pdf.setCreationDate(summary.generatedAt);
  pdf.setModificationDate(summary.generatedAt);
  const page = pdf.addPage([595.28, 841.89]); // A4 in points
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const margin = 56;
  const width = page.getWidth() - margin * 2;
  let y = page.getHeight() - margin;

  const write = (
    text: string,
    options: { size?: number; font?: typeof regular; gap?: number } = {},
  ) => {
    const size = options.size ?? 11;
    const font = options.font ?? regular;
    const words = ascii(text).split(' ');
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        page.drawText(line, { x: margin, y, size, font });
        y -= size * 1.35;
        line = word;
      } else {
        line = next;
      }
    }
    if (line) page.drawText(line, { x: margin, y, size, font });
    y -= size * 1.35 + (options.gap ?? 0);
  };

  const { risk } = summary;
  write(`Evidence pack: lot ${summary.lot.code}`, { size: 18, font: bold, gap: 4 });
  write(
    `${summary.lot.crop}, ${summary.lot.productForm}. Made ${kenyaTime(summary.generatedAt)}.`,
    {
      gap: 12,
    },
  );
  write('Plots', { size: 13, font: bold });
  write(
    `${summary.plots} plots from ${summary.deliveries} deliveries: ${summary.polygons} exported as polygons and ${summary.points} as points. Mapped area ${summary.mappedAreaHa.toFixed(2)} ha (points have no area).`,
    { gap: 8 },
  );
  if (summary.notExported > 0 || summary.fileProblems.length > 0) {
    write(
      `INCOMPLETE: ${summary.notExported} plots could not be exported to the EUDR GeoJSON file. See README.txt.`,
      { font: bold, gap: 8 },
    );
  }
  write('Deforestation risk checks (latest per plot)', { size: 13, font: bold });
  write(
    `${riskLevelLabels.low}: ${risk.low}. ${riskLevelLabels.more_info_needed}: ${risk.more_info_needed}. ${riskLevelLabels.high}: ${risk.high}. Not checked: ${summary.notChecked}.`,
    { gap: 8 },
  );
  write('Flags', { size: 13, font: bold });
  write(
    `${summary.openFlags} open, ${summary.closedFlags} explained or resolved. See flags.json.`,
    {
      gap: 8,
    },
  );
  write('Verification', { size: 13, font: bold });
  write(
    'Every record is anchored on the Hedera network. Check the whole history, in a browser, at:',
  );
  write(summary.lotLink, { gap: 12 });
  page.drawRectangle({
    x: margin - 8,
    y: y - 52,
    width: width + 16,
    height: 66,
    borderColor: rgb(0.4, 0.4, 0.4),
    borderWidth: 0.75,
  });
  write(COMPLIANCE_DISCLAIMER, { size: 10, font: bold });
  return pdf.save();
}

/** The evidence pack as a ZIP file. */
export async function buildEvidencePack(
  db: Db,
  config: Config,
  lot: Lot,
  now = new Date(),
): Promise<Uint8Array> {
  const { summary, files } = await evidencePackFiles(db, config, lot, now);
  const entries = Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, strToU8(text)]),
  );
  return zipSync(
    { ...entries, 'summary.pdf': [await summaryPdf(summary), { level: 0 }] },
    { level: 6, mtime: now },
  );
}
