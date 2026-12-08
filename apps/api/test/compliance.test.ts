import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/auth/access.js';
import { exportGeometry, mlComplianceAgent, type ExportPlot } from '../src/compliance.js';
import {
  buildEudrExport,
  requireCompleteExport,
  requireCoordinateAccess,
} from '../src/evidence.js';

const COOP_A = '0190a0b0-0000-7000-8000-00000000000a';
const COOP_B = '0190a0b0-0000-7000-8000-00000000000b';

const square = (side: number, [lon, lat] = [36.95, -0.42]) => ({
  type: 'Polygon' as const,
  coordinates: [
    [
      [lon, lat],
      [lon + side, lat],
      [lon + side, lat + side],
      [lon, lat + side],
      [lon, lat],
    ],
  ],
});

const plot = (overrides: Partial<ExportPlot> = {}): ExportPlot => ({
  id: '0190a0b0-0000-7000-8000-000000000001',
  farmerId: '0190a0b0-0000-7000-8000-000000000002',
  cooperativeId: COOP_A,
  crop: 'coffee',
  captureMethod: 'walked_polygon',
  areaHa: '1.2345',
  gpsAccuracyM: '4.80',
  capturedAt: new Date('2026-12-01T08:00:00Z'),
  status: 'ok',
  geometry: square(0.001),
  pointOnSurface: { type: 'Point', coordinates: [36.9505, -0.4195] },
  ...overrides,
});

// 0.0000004 degrees is about 4 cm, which rounding to 6 decimal places flattens.
const sliver = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [36.95, -0.42],
      [36.96, -0.42],
      [36.96, -0.4199996],
      [36.95, -0.4199996],
      [36.95, -0.42],
    ],
  ],
};

describe('exportGeometry', () => {
  it('keeps a valid polygon, rounded', () => {
    const exported = exportGeometry(plot({ geometry: square(0.0010000004) }));
    expect(exported).toMatchObject({ ok: true, pointAreaHa: null, note: null });
    expect(exported.ok && exported.geometry.coordinates).toEqual([
      [
        [36.95, -0.42],
        [36.951, -0.42],
        [36.951, -0.419],
        [36.95, -0.419],
        [36.95, -0.42],
      ],
    ]);
  });

  it('uses a point with the area when rounding spoils a plot of 4 ha or less', () => {
    const exported = exportGeometry(plot({ geometry: sliver, areaHa: '0.0440' }));
    expect(exported).toMatchObject({
      ok: true,
      geometry: { type: 'Point', coordinates: [36.9505, -0.4195] },
      pointAreaHa: 0.044,
    });
  });

  it('refuses a plot over 4 ha that rounding spoils, because it must be a polygon', () => {
    const exported = exportGeometry(plot({ geometry: sliver, areaHa: '4.5000' }));
    expect(exported).toMatchObject({ ok: false });
    expect(!exported.ok && exported.problem).toContain('must be polygons');
  });

  it('notes a dropped hole', () => {
    const outer = square(0.002).coordinates[0] ?? [];
    const hole = [...(square(0.0005, [36.9505, -0.4195]).coordinates[0] ?? [])].reverse();
    const exported = exportGeometry(
      plot({ geometry: { type: 'Polygon', coordinates: [outer, hole] } }),
    );
    expect(exported.ok && exported.note).toContain('without its hole');
  });
});

describe('buildEudrExport', () => {
  it('refuses a file that would leave a plot out, or has no plots', () => {
    const bad = buildEudrExport([plot(), plot({ id: 'x', geometry: sliver, areaHa: '6' })]);
    expect(() => requireCompleteExport(bad)).toThrow(/Plot x: The boundary can't be exported/);
    expect(() => requireCompleteExport(buildEudrExport([]))).toThrow(/No deliveries/);
    expect(() => requireCompleteExport(buildEudrExport([plot()]))).not.toThrow();
  });
});

describe('requireCoordinateAccess', () => {
  const actor = (role: Actor['role'], organisationId: string | null): Actor => ({
    role,
    organisationId,
    userId: 'u',
    deviceId: null,
    sessionId: 's',
  });
  const plots = [plot(), plot({ cooperativeId: COOP_B })];

  it('lets a cooperative manager see only their own cooperative’s plots', () => {
    expect(() => requireCoordinateAccess(actor('coop_manager', COOP_A), [plot()])).not.toThrow();
    expect(() => requireCoordinateAccess(actor('coop_manager', COOP_A), plots)).toThrow(
      /Only the cooperatives/,
    );
  });

  it('lets admins and auditors see them, and nobody else', () => {
    expect(() => requireCoordinateAccess(actor('admin', null), plots)).not.toThrow();
    expect(() => requireCoordinateAccess(actor('auditor', COOP_B), plots)).not.toThrow();
    for (const role of ['processor', 'exporter', 'clerk'] as const) {
      expect(() => requireCoordinateAccess(actor(role, COOP_A), [plot()])).toThrow();
    }
  });
});

describe('mlComplianceAgent', () => {
  const sent = [
    {
      plotId: plot().id,
      crop: 'coffee',
      geometry: { type: 'Point', coordinates: [36.95, -0.42] },
    } as const,
  ];

  it('posts the plots to /compliance/check and returns the parsed answer', async () => {
    const requests: { url: string; body: unknown }[] = [];
    const agent = mlComplianceAgent('http://ml:8000/', async (url, init) => {
      requests.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({
        mode: 'mock',
        publicKey: null,
        results: [{ plotId: plot().id, status: 'not_run', reason: 'No key.' }],
      });
    });
    const answer = await agent.check(sent);
    expect(requests).toEqual([{ url: 'http://ml:8000/compliance/check', body: { plots: sent } }]);
    expect(answer.results[0]).toEqual({ plotId: plot().id, status: 'not_run', reason: 'No key.' });
  });

  it('fails on an HTTP error or an unexpected answer', async () => {
    const failing = mlComplianceAgent(
      'http://ml:8000',
      async () => new Response('', { status: 500 }),
    );
    await expect(failing.check(sent)).rejects.toThrow('HTTP 500');
    const odd = mlComplianceAgent('http://ml:8000', async () =>
      Response.json({ mode: 'mock', publicKey: null, results: [{ status: 'compliant' }] }),
    );
    await expect(odd.check(sent)).rejects.toThrow('unexpected answer');
  });
});
