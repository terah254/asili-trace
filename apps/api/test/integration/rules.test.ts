import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, randomPlace, type PlotBody, type TestFarmer, type TestUser } from './harness.js';

interface DeliveryBody {
  id: string;
  receiptCode: string;
  receiptSmsStatus: string;
}

describe('delivery rules and settings', () => {
  let api: Harness;
  let clerk: TestUser;
  let manager: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
    admin = await api.user('admin', null);
  });
  afterAll(() => api.stop());

  const deliver = (farmer: TestFarmer, plot: PlotBody, change: object = {}) =>
    api.ok<DeliveryBody>(clerk, 'POST', '/deliveries', api.deliveryInput(farmer, plot, change));

  const flagsOn = (id: string) =>
    api.db.flag.findMany({ where: { entityType: 'delivery', entityId: id } });

  it('gives each delivery an 8-digit receipt code', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const [a, b] = [await deliver(farmer, plot), await deliver(farmer, plot)];
    expect(a.receiptCode).toMatch(/^\d{8}$/);
    expect(a.receiptCode).not.toBe(b.receiptCode);
    // Without a USSD code, receipts can't be sent, so none is queued.
    expect(a.receiptSmsStatus).toBe('not_sent');
  });

  it("flags a delivery that takes the season above the yield limit for the farmer's plots", async () => {
    // A 1 ha coffee plot. The placeholder limit is 8000 kg per hectare.
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    expect(Number(plot.areaHa)).toBeCloseTo(1, 1);

    const under = await deliver(farmer, plot, { weightKg: '7900' });
    expect(await flagsOn(under.id)).toEqual([]);
    const over = await deliver(farmer, plot, { weightKg: '200' });
    expect(await flagsOn(over.id)).toEqual([
      expect.objectContaining({ rule: 'yield_ceiling', severity: 'high', status: 'open' }),
    ]);
  });

  it('cannot check the yield of a farmer whose plots are only points', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer, {
      captureMethod: 'point',
      geometry: { type: 'Point', coordinates: randomPlace() },
    });
    const delivery = await deliver(farmer, plot, { weightKg: '999999' });
    expect(await flagsOn(delivery.id)).toEqual([]);
  });

  it('flags macadamia delivered during a closure window an admin entered', async () => {
    // A window in the past, so other test files' deliveries, dated now, aren't affected.
    const windows = [
      { from: '2026-01-10', to: '2026-01-20', noticeReference: 'SYNTHETIC-NOTICE-001' },
    ];
    const set = await api.call(admin, 'PUT', '/config/macadamia.closure_windows', {
      value: windows,
      confirmedByPartner: false,
    });
    expect(set.statusCode).toBe(200);

    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer, { crop: 'macadamia' });
    const inside = await deliver(farmer, plot, {
      crop: 'macadamia',
      weightKg: '10',
      deliveredAt: '2026-01-20T20:00:00Z', // Still 20 January in Kenya (23:00).
    });
    const outside = await deliver(farmer, plot, {
      crop: 'macadamia',
      weightKg: '10',
      deliveredAt: '2026-01-20T21:30:00Z', // Already 21 January in Kenya.
    });

    expect(await flagsOn(inside.id)).toEqual([
      expect.objectContaining({
        rule: 'closure_window',
        severity: 'high',
        message: expect.stringContaining('SYNTHETIC-NOTICE-001'),
      }),
    ]);
    expect(await flagsOn(outside.id)).toEqual([]);
  });

  describe('settings', () => {
    it('can only be changed by an admin, with a valid value, and each change is an event', async () => {
      const value = { coffee: { default: 8000, Nyeri: 9000 }, macadamia: { default: 5000 } };
      const put = (user: TestUser, body: object, key = 'yield.max_kg_per_ha') =>
        api.call(user, 'PUT', `/config/${key}`, body);

      expect((await put(manager, { value, confirmedByPartner: false })).statusCode).toBe(403);
      expect(
        (await put(admin, { value: { coffee: { Nyeri: 1 } }, confirmedByPartner: false })).json(),
      ).toMatchObject({
        error: { code: 'invalid_setting' },
      });
      expect(
        (await put(admin, { value: 1, confirmedByPartner: false }, 'no.such.key')).statusCode,
      ).toBe(404);

      const ok = await put(admin, { value, confirmedByPartner: false });
      expect(ok.json()).toMatchObject({
        key: 'yield.max_kg_per_ha',
        value,
        confirmedByPartner: false,
      });
      const event = await api.db.event.findFirst({
        where: { type: 'config.changed' },
        orderBy: { id: 'desc' },
      });
      expect(event?.canonicalPayload).toMatchObject({
        data: { key: 'yield.max_kg_per_ha', confirmedByPartner: false },
      });

      // Managers can read settings.
      const list = await api.ok<{ items: { key: string }[] }>(manager, 'GET', '/config');
      expect(list.items.map(({ key }) => key)).toContain('mass_balance.max_ratio');
    });

    it('refuses a closure window that ends before it starts', async () => {
      const response = await api.call(admin, 'PUT', '/config/macadamia.closure_windows', {
        value: [{ from: '2026-02-10', to: '2026-02-01', noticeReference: 'X' }],
        confirmedByPartner: false,
      });
      expect(response.json()).toMatchObject({ error: { code: 'invalid_setting' } });
    });
  });
});
