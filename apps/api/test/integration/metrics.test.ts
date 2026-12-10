import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, randomPhone, randomPlace, type TestUser } from './harness.js';

// The metrics page (SPEC section 7.11) and its acceptance check: its numbers equal direct
// database counts. The tests share one database, so they count one new cooperative. The
// expected numbers use Prisma queries, not the SQL that the metrics use.

describe('metrics', () => {
  let api: Harness;
  let clerk: TestUser;
  let manager: TestUser;
  let admin: TestUser;
  let coop: string;

  beforeAll(async () => {
    api = await Harness.start();
    coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
    admin = await api.user('admin', null);

    // Three farmers, one of whom withdraws consent.
    const farmers = [];
    for (let index = 0; index < 3; index += 1)
      farmers.push(await api.farmer(clerk, { phone: randomPhone() }));
    const [first, second, third] = farmers;
    if (!first || !second || !third) throw new Error('farmers');

    // Two boundaries, one point, and two plots with a mocked location, which are flagged and
    // rejected.
    const polygon = await api.plot(clerk, first);
    await api.plot(clerk, second);
    const point = await api.plot(clerk, second, {
      crop: 'macadamia',
      captureMethod: 'point',
      geometry: { type: 'Point', coordinates: randomPlace() },
    });
    await api.plot(clerk, third, { mockedLocation: true });
    await api.plot(clerk, third, { mockedLocation: true });

    for (const [farmer, plot, crop, weightKg] of [
      [first, polygon, 'coffee', '12.5'],
      [first, polygon, 'coffee', '7.25'],
      [second, point, 'macadamia', '30'],
    ] as const) {
      await api.ok(
        clerk,
        'POST',
        '/deliveries',
        api.deliveryInput(farmer, plot, { crop, weightKg }),
      );
    }

    // One flag explained, one resolved.
    const flags = await api.db.flag.findMany({ where: { organisationId: coop } });
    const [explain, resolve] = flags;
    if (explain)
      await api.ok(manager, 'POST', `/flags/${explain.id}/explain`, {
        explanation: 'Checked on site',
      });
    if (resolve)
      await api.ok(manager, 'POST', `/flags/${resolve.id}/resolve`, {
        explanation: 'Mapped again',
      });

    await api.ok(manager, 'POST', '/payments', {
      farmerId: first.id,
      amountKes: '1500.75',
      mpesaReceiptCode: `SM${Date.now().toString(36).toUpperCase().padStart(8, '0').slice(-8)}`,
      paidAt: new Date().toISOString(),
    });
    await api.ok(clerk, 'POST', `/farmers/${third.id}/consents/withdraw`, { channel: 'in_person' });
  });
  afterAll(() => api.stop());

  /** The numbers, counted directly. */
  async function expected() {
    const db = api.db;
    const farmer = { cooperativeId: coop };
    const plots = { farmer, status: { not: 'rejected' as const } };
    const kg = async (crop: 'coffee' | 'macadamia') =>
      (
        (await db.delivery.aggregate({ where: { farmer, crop }, _sum: { weightKg: true } }))._sum
          .weightKg ?? 0
      ).toString();
    const cents =
      (
        await db.payment.aggregate({
          where: { cooperativeId: coop },
          _sum: { amountKesCents: true },
        })
      )._sum.amountKesCents ?? 0;
    const area = (await db.plot.aggregate({ where: plots, _sum: { areaHa: true } }))._sum.areaHa;
    return {
      farmers: await db.farmer.count({ where: farmer }),
      farmersWithConsent: await db.farmer.count({
        where: { ...farmer, consents: { some: { withdrawnAt: null } } },
      }),
      plotsMapped: await db.plot.count({ where: plots }),
      plotPolygons: await db.plot.count({ where: { ...plots, areaHa: { not: null } } }),
      plotPoints: await db.plot.count({ where: { ...plots, areaHa: null } }),
      mappedAreaHa: Number(area ?? 0),
      deliveries: await db.delivery.count({ where: { farmer } }),
      kgByCrop: { coffee: Number(await kg('coffee')), macadamia: Number(await kg('macadamia')) },
      events: await db.event.count({ where: { organisationId: coop } }),
      eventsAnchored: await db.event.count({
        where: { organisationId: coop, anchorBatch: { status: 'confirmed' } },
      }),
      flagsRaised: await db.flag.count({ where: { organisationId: coop } }),
      flagsOpen: await db.flag.count({ where: { organisationId: coop, status: 'open' } }),
      flagsExplained: await db.flag.count({ where: { organisationId: coop, status: 'explained' } }),
      flagsResolved: await db.flag.count({ where: { organisationId: coop, status: 'resolved' } }),
      payments: await db.payment.count({ where: { cooperativeId: coop } }),
      paymentsKes: cents / 100,
      paymentsVerified: await db.payment.count({
        where: { cooperativeId: coop, verificationStatus: 'verified' },
      }),
      deliveriesPaid: await db.paymentDelivery.count({
        where: { payment: { cooperativeId: coop } },
      }),
    };
  }

  interface MetricsBody {
    scope: { organisationId: string | null };
    mappedAreaHa: string;
    kgByCrop: { coffee: string; macadamia: string };
    paymentsKes: string;
    verifyPageViews: Record<string, number>;
    [key: string]: unknown;
  }

  const comparable = ({
    scope: _scope,
    generatedAt: _at,
    verifyPageViews: _views,
    ...metrics
  }: MetricsBody) => ({
    ...metrics,
    mappedAreaHa: Number(metrics.mappedAreaHa),
    kgByCrop: {
      coffee: Number(metrics.kgByCrop.coffee),
      macadamia: Number(metrics.kgByCrop.macadamia),
    },
    paymentsKes: Number(metrics.paymentsKes),
  });

  it('equal direct database counts, for the manager’s cooperative', async () => {
    const metrics = await api.ok<MetricsBody>(manager, 'GET', '/metrics');
    expect(metrics.scope).toEqual({ organisationId: coop });
    const direct = await expected();
    expect(comparable(metrics)).toEqual(direct);
    // The setup above, so the counts aren't trivially zero.
    expect(direct).toMatchObject({
      farmers: 3,
      farmersWithConsent: 2,
      // The two plots with a mocked location are rejected, so they are not counted.
      plotsMapped: 3,
      plotPoints: 1,
      deliveries: 3,
      kgByCrop: { coffee: 19.75, macadamia: 30 },
      flagsExplained: 1,
      flagsResolved: 1,
      payments: 1,
      paymentsKes: 1500.75,
      deliveriesPaid: 2,
    });
  });

  it('equal direct database counts for any organisation an admin asks for', async () => {
    const metrics = await api.ok<MetricsBody>(admin, 'GET', `/metrics?organisationId=${coop}`);
    expect(comparable(metrics)).toEqual(await expected());
    const platform = await api.ok<MetricsBody>(admin, 'GET', '/metrics');
    expect(platform.scope).toEqual({ organisationId: null });
  });

  it('count requests for the public verify pages, without saying who made them', async () => {
    const lot = await api.ok<{ code: string }>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    const before = (await api.ok<MetricsBody>(manager, 'GET', '/metrics')).verifyPageViews;
    await api.call(null, 'GET', `/verify/lot/${lot.code}`);
    await api.call(null, 'GET', `/origin/${lot.code}`);
    const after = (await api.ok<MetricsBody>(manager, 'GET', '/metrics')).verifyPageViews;
    expect(after.verify_lot).toBeGreaterThanOrEqual((before.verify_lot ?? 0) + 1);
    expect(after.origin).toBeGreaterThanOrEqual((before.origin ?? 0) + 1);
    expect(after.total).toBe(
      (after.verify_event ?? 0) + (after.verify_lot ?? 0) + (after.origin ?? 0),
    );
    const stored = await api.db.pageViewCount.aggregate({ _sum: { count: true } });
    expect(stored._sum.count).toBeGreaterThanOrEqual(after.total ?? 0);
  });

  it('export the same numbers as CSV', async () => {
    const response = await api.call(manager, 'GET', '/metrics.csv');
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toMatch(
      /attachment; filename="asili-trace-metrics-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const rows = new Map(
      response.body
        .trim()
        .split('\r\n')
        .slice(1)
        .map((line) => {
          const [name, value] = line.split('","').map((cell) => cell.replace(/^"|"$/g, ''));
          return [name, value];
        }),
    );
    const direct = await expected();
    expect(Number(rows.get('farmersWithConsent'))).toBe(direct.farmersWithConsent);
    expect(Number(rows.get('kgByCrop.coffee'))).toBe(direct.kgByCrop.coffee);
    expect(Number(rows.get('paymentsKes'))).toBe(direct.paymentsKes);
    expect(response.body).toContain('"farmersWithConsent","2","Farmers whose consent is active');
  });

  it('are only for signed-in managers and admins', async () => {
    expect((await api.call(null, 'GET', '/metrics')).statusCode).toBe(401);
    expect((await api.call(clerk, 'GET', '/metrics')).statusCode).toBe(403);
    // A manager can't ask for another organisation's numbers.
    expect(
      (
        await api.call(manager, 'GET', `/metrics?organisationId=${await api.organisation()}`)
      ).json(),
    ).toMatchObject({
      scope: { organisationId: coop },
    });
  });
});
