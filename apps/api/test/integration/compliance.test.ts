import {
  COMPLIANCE_DISCLAIMER,
  geometryCommitment,
  validateEudrGeoJson,
  verdictHash,
  verifyVerdictSignature,
  type ComplianceVerdict,
  type JsonValue,
} from '@asili-trace/shared';
import { strFromU8, unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeComplianceAgent } from './compliance-fakes.js';
import {
  Harness,
  randomPlace,
  rectanglePlot,
  squarePlot,
  type PlotBody,
  type TestFarmer,
  type TestUser,
} from './harness.js';

// The compliance agent (SPEC section 7.6), the EUDR GeoJSON export and the evidence pack (SPEC
// section 7.7). The agent is a fake that signs real verdicts. The farmers' names below are made up
// and must not appear in any export.

const FARMER_NAME = 'Synthetic Farmer Wanjiru';
const WEB = 'https://verify.example.test';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

interface CheckBody {
  id: string;
  plotId: string;
  riskLevel: string;
  tool: string;
  toolVersion: string;
  verdictHash: string;
  signature: string;
  agentPublicKey: string;
  checkedAt: string;
}
interface CheckRun {
  checks: CheckBody[];
  notRun: { plotId: string; reason: string }[];
  remaining?: number;
}
interface LotBody {
  id: string;
  code: string;
  dispatches: { id: string; dispatchedWeightKg: string }[];
}
interface GeoJson {
  features: {
    geometry: { type: string; coordinates: unknown };
    properties: Record<string, unknown>;
  }[];
}

describe('compliance checks and exports', () => {
  const agent = new FakeComplianceAgent();
  let api: Harness;
  let clerkA: TestUser;
  let managerA: TestUser;
  let clerkB: TestUser;
  let managerB: TestUser;
  let processor: TestUser;
  let importerAuditor: TestUser;
  let otherAuditor: TestUser;
  let exporter: TestUser;
  let admin: TestUser;
  let farmerA: TestFarmer;
  /** Plots of cooperative A: 1 ha, 6.25 ha, a point, one with a hole, and a sliver. */
  let small: PlotBody;
  let large: PlotBody;
  let point: PlotBody;
  let holed: PlotBody;
  let sliver: PlotBody;
  let plotB: PlotBody;
  let lotA: LotBody;
  /** Made by the processor from lots of both cooperatives, then dispatched to the importer. */
  let exportLot: LotBody;

  async function deliver(clerk: TestUser, farmer: TestFarmer, plot: PlotBody) {
    return (
      await api.ok<{ id: string }>(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot))
    ).id;
  }

  async function closedLot(manager: TestUser, deliveries: string[]) {
    const lot = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    await api.ok(manager, 'POST', `/lots/${lot.id}/inputs`, {
      inputs: deliveries.map((deliveryId) => ({ deliveryId })),
    });
    return api.ok<LotBody>(manager, 'POST', `/lots/${lot.id}/close`);
  }

  async function sendAndReceive(from: TestUser, to: TestUser, lot: LotBody) {
    const sent = await api.ok<LotBody>(from, 'POST', `/lots/${lot.id}/dispatch`, {
      toOrganisationId: to.organisationId,
      dispatchedAt: minutesAgo(30),
    });
    const dispatch = sent.dispatches.at(-1);
    return api.ok<LotBody>(to, 'POST', `/dispatches/${dispatch?.id}/receive`, {
      receivedWeightKg: dispatch?.dispatchedWeightKg,
      receivedAt: minutesAgo(20),
    });
  }

  beforeAll(async () => {
    api = await Harness.start({ PUBLIC_WEB_URL: WEB }, { complianceAgent: agent });
    const coopA = await api.organisation();
    const coopB = await api.organisation();
    clerkA = await api.user('clerk', coopA);
    managerA = await api.user('coop_manager', coopA);
    clerkB = await api.user('clerk', coopB);
    managerB = await api.user('coop_manager', coopB);
    processor = await api.user('processor', await api.organisation('processor'));
    importerAuditor = await api.user('auditor', await api.organisation('importer'));
    otherAuditor = await api.user('auditor', await api.organisation('importer'));
    exporter = await api.user('exporter', await api.organisation('exporter'));
    admin = await api.user('admin', null);

    farmerA = await api.farmer(clerkA, { fullName: FARMER_NAME });
    small = await api.plot(clerkA, farmerA, { geometry: squarePlot(randomPlace(), 100) });
    large = await api.plot(clerkA, farmerA, { geometry: squarePlot(randomPlace(), 250) });
    point = await api.plot(clerkA, farmerA, {
      captureMethod: 'point',
      geometry: { type: 'Point', coordinates: randomPlace() },
    });
    const centre = randomPlace();
    const outer = squarePlot(centre, 120).coordinates[0] ?? [];
    const hole = [...(squarePlot(centre, 20).coordinates[0] ?? [])].reverse();
    holed = await api.plot(clerkA, farmerA, {
      captureMethod: 'drawn_polygon',
      gpsAccuracyM: undefined,
      geometry: { type: 'Polygon', coordinates: [outer, hole] },
    });
    // 50 m by 5 cm: rounding to 6 decimal places (about 11 cm) flattens it.
    sliver = await api.plot(clerkA, farmerA, {
      captureMethod: 'drawn_polygon',
      gpsAccuracyM: undefined,
      geometry: rectanglePlot(randomPlace(), 50, 0.05),
    });
    const farmerB = await api.farmer(clerkB, { fullName: FARMER_NAME });
    plotB = await api.plot(clerkB, farmerB);

    const plotsA = [small, large, point, holed, sliver];
    const deliveriesA = [];
    for (const plot of plotsA) deliveriesA.push(await deliver(clerkA, farmerA, plot));
    lotA = await closedLot(managerA, deliveriesA);
    const lotB = await closedLot(managerB, [await deliver(clerkB, farmerB, plotB)]);

    const receivedA = await sendAndReceive(managerA, processor, lotA);
    const receivedB = await sendAndReceive(managerB, processor, lotB);
    const pulped = await api.ok<{ outputs: { id: string }[] }>(
      processor,
      'POST',
      '/transformations',
      {
        process: 'pulping',
        performedAt: minutesAgo(15),
        inputs: [
          { lotId: receivedA.id, weightKg: '62.5' },
          { lotId: receivedB.id, weightKg: '12.5' },
        ],
        outputs: [{ productForm: 'parchment', weightKg: '10' }],
      },
    );
    const parchment = pulped.outputs[0]?.id ?? '';
    await api.call(processor, 'POST', `/lots/${parchment}/close`);
    exportLot = await api.ok<LotBody>(processor, 'POST', `/lots/${parchment}/dispatch`, {
      toOrganisationId: importerAuditor.organisationId,
      dispatchedAt: minutesAgo(5),
    });
  });
  afterAll(() => api.stop());

  const allPlots = () => [small, large, point, holed, sliver, plotB].map((plot) => plot.id).sort();

  describe('the agent', () => {
    it('checks every plot a lot came from and saves verdicts that verify with the public key', async () => {
      agent.risk = (plotId) =>
        plotId === large.id ? 'high' : plotId === point.id ? 'more_info_needed' : 'low';
      const run = await api.call(
        importerAuditor,
        'POST',
        `/lots/${exportLot.id}/compliance-checks`,
      );
      expect(run.statusCode).toBe(201);
      const { checks, notRun, remaining } = run.json<CheckRun>();
      expect(notRun).toEqual([]);
      expect(remaining).toBe(0);
      expect(checks.map((check) => check.plotId).sort()).toEqual(allPlots());

      for (const check of checks) {
        const saved = await api.db.complianceCheck.findUniqueOrThrow({ where: { id: check.id } });
        const verdict: ComplianceVerdict = {
          plot_id: saved.plotId,
          tool: saved.tool,
          tool_version: saved.modelOrToolVersion,
          risk_level: saved.riskLevel,
          checked_at: saved.checkedAt.toISOString(),
          input_geometry_hash: saved.inputGeometryHash,
        };
        expect(saved.agentPublicKey).toBe(agent.publicKey);
        expect(await verifyVerdictSignature(verdict, saved.signature, agent.publicKey)).toBe(true);
        expect(verdictHash(verdict)).toBe(saved.verdictHash);
        expect(geometryCommitment(saved.inputGeometry as JsonValue, saved.inputGeometrySalt)).toBe(
          saved.inputGeometryHash,
        );
      }
    });

    it('records each verdict as an event, without the location, salt or tool output', async () => {
      const { items } = await api.ok<{ items: CheckBody[] }>(
        managerA,
        'GET',
        `/plots/${large.id}/compliance-checks`,
      );
      const check = items[0];
      if (!check) throw new Error('The plot has no check');
      const event = await api.db.event.findFirstOrThrow({
        where: { type: 'compliance_check.recorded', entityId: check.id },
      });
      const payload = event.canonicalPayload as { org: string; data: Record<string, unknown> };
      expect(payload.org).toBe(managerA.organisationId);
      expect(Object.keys(payload.data).sort()).toEqual(
        ['plotId', 'publicKey', 'signature', 'source', 'verdict', 'verdictHash'].sort(),
      );
      expect(event.canonicalPayload).toMatchObject({
        data: { plotId: large.id, verdict: { risk_level: 'high' }, signature: check.signature },
      });
      const text = JSON.stringify(event.canonicalPayload);
      expect(text).not.toMatch(/coordinates|salt|Centroid/);
    });

    it('flags high risk and plots that need more information, without blocking anything', async () => {
      const flags = await api.db.flag.findMany({
        where: { entityId: { in: [large.id, point.id, small.id] }, rule: 'deforestation_risk' },
      });
      expect(flags.map((flag) => [flag.entityId, flag.severity]).sort()).toEqual(
        [
          [large.id, 'high'],
          [point.id, 'medium'],
        ].sort(),
      );
      expect(flags[0]?.message).toContain('not a decision');
    });

    it('only checks plots without a check, unless asked to check again', async () => {
      const again = await api.ok<CheckRun>(
        importerAuditor,
        'POST',
        `/lots/${exportLot.id}/compliance-checks`,
      );
      expect(again.checks).toEqual([]);
      const recheck = await api.ok<CheckRun>(
        importerAuditor,
        'POST',
        `/lots/${exportLot.id}/compliance-checks`,
        { recheck: true },
      );
      expect(recheck.checks).toHaveLength(6);
      expect(
        agent.calls
          .at(-1)
          ?.map((plot) => plot.geometry.type)
          .sort(),
      ).toEqual(['Point', 'Point', 'Polygon', 'Polygon', 'Polygon', 'Polygon']);
    });

    it.each([
      [
        'a bad signature',
        (r: { signature: string }) => void (r.signature = Buffer.alloc(64).toString('base64')),
        'signature',
      ],
      [
        'a verdict for another shape',
        (r: { verdict: { input_geometry_hash: string } }) =>
          void (r.verdict.input_geometry_hash = 'ab'.repeat(32)),
        'shape',
      ],
      [
        'a verdict for another plot',
        (r: { verdict: { plot_id: string } }) =>
          void (r.verdict.plot_id = '0190a0b0-0000-7000-8000-000000000001'),
        'another plot',
      ],
      [
        'a result that differs from its verdict',
        (r: { riskLevel: string }) => void (r.riskLevel = 'low'),
        'differs',
      ],
      [
        'a wrong verdict hash',
        (r: { verdictHash: string }) => void (r.verdictHash = '00'.repeat(32)),
        'hash',
      ],
    ])('refuses %s and saves nothing', async (_name, tamper, problem) => {
      agent.risk = () => 'high';
      agent.tamper = tamper as NonNullable<FakeComplianceAgent['tamper']>;
      const before = await api.db.complianceCheck.count({ where: { plotId: small.id } });
      const run = await api.ok<CheckRun>(managerA, 'POST', `/plots/${small.id}/compliance-checks`);
      agent.tamper = null;
      expect(run.checks).toEqual([]);
      expect(run.notRun).toEqual([{ plotId: small.id, reason: expect.stringContaining(problem) }]);
      expect(await api.db.complianceCheck.count({ where: { plotId: small.id } })).toBe(before);
    });

    it('passes on "not run", and says so when the agent can’t be reached or isn’t set up', async () => {
      agent.notRun.set(small.id, 'Whisp isn’t installed in this ML service.');
      const notRun = await api.ok<CheckRun>(
        managerA,
        'POST',
        `/plots/${small.id}/compliance-checks`,
      );
      agent.notRun.clear();
      expect(notRun.notRun[0]?.reason).toBe('Whisp isn’t installed in this ML service.');

      agent.unreachable = true;
      const down = await api.ok<CheckRun>(managerA, 'POST', `/plots/${small.id}/compliance-checks`);
      agent.unreachable = false;
      expect(down.notRun[0]?.reason).toBe('The compliance agent could not be reached.');

      const withoutAgent = await Harness.start({}, { complianceAgent: null });
      try {
        // Each harness signs its own tokens, so this one needs its own user.
        const manager = await withoutAgent.user('coop_manager', managerA.organisationId);
        const response = await withoutAgent.call(
          manager,
          'POST',
          `/plots/${small.id}/compliance-checks`,
        );
        expect(response.statusCode).toBe(503);
        expect(response.json()).toMatchObject({ error: { code: 'compliance_not_configured' } });
      } finally {
        await withoutAgent.stop();
      }
    });

    it('lets only the plot’s cooperative manager check a plot', async () => {
      expect(
        (await api.call(managerB, 'POST', `/plots/${small.id}/compliance-checks`)).statusCode,
      ).toBe(404);
      expect(
        (await api.call(clerkA, 'POST', `/plots/${small.id}/compliance-checks`)).statusCode,
      ).toBe(403);
      expect(
        (await api.call(admin, 'POST', `/plots/${small.id}/compliance-checks`)).statusCode,
      ).toBe(403);
      expect(
        (await api.call(managerB, 'GET', `/plots/${small.id}/compliance-checks`)).statusCode,
      ).toBe(404);
    });

    it('shows the checks in the lot’s public history', async () => {
      const history = await api.ok<{ events: { event: { type: string } }[] }>(
        importerAuditor,
        'GET',
        `/verify/lot/${exportLot.code}`,
      );
      const types = history.events.map(({ event }) => event.type);
      expect(
        types.filter((type) => type === 'compliance_check.recorded').length,
      ).toBeGreaterThanOrEqual(6);
    });
  });

  describe('the EUDR GeoJSON export', () => {
    it('validates: valid geometry, 6 decimal places, polygons for plots over 4 ha', async () => {
      const response = await api.call(importerAuditor, 'GET', `/lots/${exportLot.id}/eudr-geojson`);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('application/geo+json');
      expect(response.headers['content-disposition']).toContain('.geojson');
      expect(validateEudrGeoJson(response.body)).toEqual([]);

      const file = JSON.parse(response.body) as GeoJson;
      const byPlot = new Map(file.features.map((f) => [f.properties.ProductionPlace, f]));
      expect([...byPlot.keys()].sort()).toEqual(allPlots());
      expect(file.features.every((f) => f.properties.ProducerCountry === 'KE')).toBe(true);
      expect(Number(large.areaHa)).toBeGreaterThan(4);
      expect(byPlot.get(large.id)?.geometry.type).toBe('Polygon');
      expect(byPlot.get(point.id)?.geometry.type).toBe('Point');
      expect(byPlot.get(point.id)?.properties.Area).toBeUndefined();
      // The hole is dropped, and the sliver becomes a point with its area.
      expect(byPlot.get(holed.id)?.geometry.coordinates).toHaveLength(1);
      expect(byPlot.get(sliver.id)?.geometry.type).toBe('Point');
      expect(byPlot.get(sliver.id)?.properties.Area).toBeCloseTo(Number(sliver.areaHa), 4);

      // PostGIS agrees that every geometry is valid.
      for (const feature of file.features) {
        const [row] = await api.db.$queryRaw<[{ valid: boolean }]>`
          SELECT ST_IsValid(ST_GeomFromGeoJSON(${JSON.stringify(feature.geometry)})) AS "valid"`;
        expect(row.valid).toBe(true);
      }
      expect(response.body).not.toContain(FARMER_NAME);
    });

    it('is the exact shape each verdict covers', async () => {
      const file = (
        await api.call(importerAuditor, 'GET', `/lots/${exportLot.id}/eudr-geojson`)
      ).json<GeoJson>();
      for (const feature of file.features) {
        const plotId = String(feature.properties.ProductionPlace);
        const check = await api.db.complianceCheck.findFirstOrThrow({ where: { plotId } });
        expect(
          geometryCommitment(feature.geometry as unknown as JsonValue, check.inputGeometrySalt),
        ).toBe(check.inputGeometryHash);
      }
    });

    it('is only for the plots’ cooperatives, auditors the lot is shared with, and admins', async () => {
      const status = async (user: TestUser, lot: LotBody) =>
        (await api.call(user, 'GET', `/lots/${lot.id}/eudr-geojson`)).statusCode;
      expect(await status(admin, exportLot)).toBe(200);
      expect(await status(managerA, lotA)).toBe(200);
      // Cooperative A can't see the processor's lot at all. A lot that had other cooperatives'
      // plots in it would be refused (see the unit tests).
      expect(await status(managerA, exportLot)).toBe(404);
      expect(await status(otherAuditor, exportLot)).toBe(404);
      expect(await status(processor, exportLot)).toBe(403);
      expect(await status(exporter, exportLot)).toBe(403);
      expect(await status(clerkA, lotA)).toBe(403);
    });
  });

  describe('the evidence pack', () => {
    let files: Record<string, string>;
    let pdf: Uint8Array;

    beforeAll(async () => {
      const response = await api.app.inject({
        method: 'GET',
        url: `/lots/${exportLot.id}/evidence-pack`,
        headers: { authorization: `Bearer ${importerAuditor.token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('application/zip');
      const unzipped = unzipSync(new Uint8Array(response.rawPayload));
      pdf = unzipped['summary.pdf'] ?? new Uint8Array();
      files = Object.fromEntries(
        Object.entries(unzipped)
          .filter(([name]) => name !== 'summary.pdf')
          .map(([name, bytes]) => [name, strFromU8(bytes)]),
      );
    });

    it('has every part the spec asks for', () => {
      expect(Object.keys(files).sort()).toEqual([
        'README.txt',
        'compliance-checks.json',
        'flags.json',
        'genealogy.epcis.json',
        'genealogy.json',
        'plots.csv',
        'plots.geojson',
        'verification.csv',
      ]);
      expect(validateEudrGeoJson(files['plots.geojson'] ?? '')).toEqual([]);
      expect(files['README.txt']).toContain(COMPLIANCE_DISCLAIMER);
    });

    it('has a one-page PDF summary', async () => {
      const document = await PDFDocument.load(pdf);
      expect(document.getPageCount()).toBe(1);
      expect(document.getTitle()).toBe(`Evidence pack for lot ${exportLot.code}`);
    });

    it('lists the plots with area, capture method and latest risk level', () => {
      const lines = (files['plots.csv'] ?? '').trim().split('\r\n');
      expect(lines[0]).toContain('"area_ha","exported_as"');
      expect(lines).toHaveLength(7);
      const largeRow = lines.find((line) => line.includes(large.id)) ?? '';
      expect(largeRow).toContain('"walked_polygon"');
      expect(largeRow).toContain('"Polygon"');
      expect(lines.find((line) => line.includes(sliver.id))).toContain('spoiled the boundary');
      expect(lines.find((line) => line.includes(holed.id))).toContain('without its hole');
    });

    it('has verdicts that verify, with what is needed to check them against the GeoJSON', async () => {
      const { checks, disclaimer } = JSON.parse(files['compliance-checks.json'] ?? '') as {
        disclaimer: string;
        checks: {
          verdict: ComplianceVerdict;
          signature: string;
          agentPublicKey: string;
          inputGeometrySalt: string;
          inputGeometry: JsonValue;
          verificationLink: string;
        }[];
      };
      expect(disclaimer).toBe(COMPLIANCE_DISCLAIMER);
      expect(checks.length).toBeGreaterThanOrEqual(12);
      for (const check of checks) {
        expect(
          await verifyVerdictSignature(check.verdict, check.signature, check.agentPublicKey),
        ).toBe(true);
        expect(geometryCommitment(check.inputGeometry, check.inputGeometrySalt)).toBe(
          check.verdict.input_geometry_hash,
        );
        expect(check.verificationLink).toMatch(new RegExp(`^${WEB}/verify/[0-9a-f-]{36}$`));
      }
    });

    it('has the genealogy, flags and verification links', () => {
      const genealogy = JSON.parse(files['genealogy.json'] ?? '') as {
        deliveries: { plotId: string }[];
        transformations: { process: string }[];
        dispatches: unknown[];
      };
      expect(genealogy.deliveries.map((d) => d.plotId).sort()).toEqual(allPlots());
      expect(genealogy.transformations.map((t) => t.process)).toEqual(['pulping']);
      expect(genealogy.dispatches).toHaveLength(3);
      const flags = JSON.parse(files['flags.json'] ?? '') as { rule: string }[];
      expect(flags.map((flag) => flag.rule)).toContain('deforestation_risk');
      expect(files['verification.csv']).toContain(`${WEB}/verify/lot/${exportLot.code}`);
      expect(files['verification.csv']).toContain('compliance_check.recorded');
    });

    it('has no farmer names', () => {
      for (const text of Object.values(files)) expect(text).not.toContain(FARMER_NAME);
    });
  });
});
