import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  deliveryFeatures,
  scoreDueDeliveries,
  type AnomalyResult,
  type DeliveryFeatures,
  type Scorer,
} from '../../src/anomaly.js';
import { Harness, randomPlace, type TestFarmer, type TestUser } from './harness.js';

// Anomaly scoring (SPEC section 7.5). A fake scorer stands in for the ML service.

const VERSION = 'iforest-test-000000000000';

class FakeScorer implements Scorer {
  readonly requests: DeliveryFeatures[] = [];
  down = false;
  next: (features: DeliveryFeatures) => AnomalyResult = () => ({
    score: 0.3,
    modelVersion: VERSION,
    reasons: [],
  });

  async score(features: DeliveryFeatures) {
    if (this.down) throw new TypeError('fetch failed');
    this.requests.push(features);
    return this.next(features);
  }
}

const quietLog = () => {
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
  return { log, logger: log as unknown as FastifyBaseLogger };
};

describe('anomaly scoring', () => {
  let api: Harness;
  let clerk: TestUser;
  let manager: TestUser;

  beforeAll(async () => {
    api = await Harness.start();
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
  });
  afterAll(() => api.stop());

  async function deliver(
    farmer: TestFarmer,
    plot: { id: string },
    weightKg: string,
    deliveredAt: string,
  ) {
    return api.ok<{ id: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, { weightKg, deliveredAt }),
    );
  }

  it('works out each delivery’s features as they were when it was delivered', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const neighbour = await api.farmer(clerk);
    const neighbourPlot = await api.plot(clerk, neighbour, {
      captureMethod: 'point',
      geometry: { type: 'Point', coordinates: randomPlace() },
    });

    // Four earlier deliveries by the farmer, two of them earlier the same day in Kenya.
    await deliver(farmer, plot, '10', '2026-12-01T06:00:00Z');
    await deliver(farmer, plot, '20', '2026-12-02T06:00:00Z');
    await deliver(farmer, plot, '30', '2026-12-03T05:00:00Z'); // 08:00 in Kenya
    await deliver(farmer, plot, '40', '2026-12-03T06:00:00Z'); // 09:00 in Kenya
    // A neighbour at the same collection point, so the point has five earlier deliveries.
    await deliver(neighbour, neighbourPlot, '50', '2026-12-02T07:00:00Z');
    const target = await deliver(farmer, plot, '60', '2026-12-03T06:30:00Z'); // 09:30
    // Deliveries after it change nothing.
    await deliver(farmer, plot, '500', '2026-12-04T06:00:00Z');

    const areaHa = Number((await api.db.plot.findUniqueOrThrow({ where: { id: plot.id } })).areaHa);
    const features = await deliveryFeatures(api.db, target.id);
    expect(features).toEqual({
      weightKg: 60,
      weightVsFarmerMedian: 60 / 25, // median of 10, 20, 30 and 40
      deliveryKgPerHa: expect.closeTo(60 / areaHa, 6),
      hourOfDay: 9.5,
      clerkDeliveriesToday: 2,
      weightVsPointMedian: 60 / 30, // median of 10, 20, 30, 40 and 50
    });

    // The first delivery has no history, and the neighbour's point plot has no area.
    const first = await api.db.delivery.findFirstOrThrow({
      where: { farmerId: neighbour.id },
    });
    expect(await deliveryFeatures(api.db, first.id)).toMatchObject({
      weightVsFarmerMedian: null,
      deliveryKgPerHa: null,
    });
  });

  it('saves each score with its model version, as an event, and flags high scores for staff', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const usual = await deliver(farmer, plot, '20', '2026-12-04T06:00:00Z');
    const odd = await deliver(farmer, plot, '900', '2026-12-04T07:00:00Z');
    const scorer = new FakeScorer();
    scorer.next = (features) =>
      features.weightKg > 100
        ? {
            score: 0.8123,
            modelVersion: VERSION,
            reasons: [
              {
                feature: 'weightKg',
                direction: 'high',
                value: 900,
                usualLow: 5,
                usualHigh: 120,
                text: 'The delivery’s weight is 900 kg, higher than usual (5 to 120 kg).',
              },
            ],
          }
        : { score: 0.31, modelVersion: VERSION, reasons: [] };

    const { logger } = quietLog();
    expect(await scoreDueDeliveries(api.db, scorer, logger, { only: [usual.id, odd.id] })).toBe(2);

    const saved = await api.db.anomalyScore.findUniqueOrThrow({ where: { deliveryId: odd.id } });
    expect(saved.score.toFixed(4)).toBe('0.8123');
    expect(saved.modelVersion).toBe(VERSION);
    expect(saved.features).toEqual(scorer.requests.find((f) => f.weightKg === 900));

    const event = await api.db.event.findFirstOrThrow({
      where: { type: 'delivery.scored', entityId: odd.id },
    });
    expect(event.canonicalPayload).toMatchObject({
      data: { score: '0.8123', modelVersion: VERSION, reasons: ['weightKg'] },
    });

    const flags = await api.db.flag.findMany({
      where: { rule: 'anomaly', entityId: { in: [usual.id, odd.id] } },
    });
    expect(flags).toEqual([
      expect.objectContaining({ entityId: odd.id, severity: 'medium', status: 'open' }),
    ]);
    expect(flags[0]?.message).toContain('Unusual delivery, please check');
    expect(flags[0]?.message).toContain('900 kg');

    const body = await api.ok<{ anomalyScore: { score: string; modelVersion: string } }>(
      manager,
      'GET',
      `/deliveries/${odd.id}`,
    );
    expect(body.anomalyScore).toMatchObject({ score: '0.8123', modelVersion: VERSION });

    // Nothing is scored twice.
    expect(await scoreDueDeliveries(api.db, scorer, logger, { only: [usual.id, odd.id] })).toBe(0);
  });

  it('leaves deliveries unscored while the ML service is down, and scores them later', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const delivery = await deliver(farmer, plot, '25', '2026-12-04T08:00:00Z');
    const body = await api.ok<{ anomalyScore: unknown }>(
      manager,
      'GET',
      `/deliveries/${delivery.id}`,
    );
    expect(body.anomalyScore).toBeNull();

    const scorer = new FakeScorer();
    scorer.down = true;
    const { log, logger } = quietLog();
    expect(await scoreDueDeliveries(api.db, scorer, logger, { only: [delivery.id] })).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId: delivery.id, error: 'TypeError' }),
      expect.any(String),
    );
    expect(await api.db.anomalyScore.count({ where: { deliveryId: delivery.id } })).toBe(0);

    scorer.down = false;
    expect(await scoreDueDeliveries(api.db, scorer, logger, { only: [delivery.id] })).toBe(1);
  });

  it('scores each delivery once when two workers run at once', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const ids: string[] = [];
    for (const weight of ['21', '22', '23']) {
      ids.push((await deliver(farmer, plot, weight, '2026-12-04T09:00:00Z')).id);
    }
    const { logger } = quietLog();
    const scorer = new FakeScorer();
    await Promise.all([
      scoreDueDeliveries(api.db, scorer, logger, { only: ids }),
      scoreDueDeliveries(api.db, scorer, logger, { only: ids }),
    ]);
    expect(await api.db.anomalyScore.count({ where: { deliveryId: { in: ids } } })).toBe(3);
    expect(
      await api.db.event.count({ where: { type: 'delivery.scored', entityId: { in: ids } } }),
    ).toBe(3);
  });

  it('never changes a score once it is saved', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const delivery = await deliver(farmer, plot, '24', '2026-12-04T10:00:00Z');
    const { logger } = quietLog();
    await scoreDueDeliveries(api.db, new FakeScorer(), logger, { only: [delivery.id] });
    const saved = await api.db.anomalyScore.findUniqueOrThrow({
      where: { deliveryId: delivery.id },
    });
    await expect(
      api.db.anomalyScore.update({ where: { id: saved.id }, data: { modelVersion: 'changed' } }),
    ).rejects.toThrow('append-only');
  });
});
