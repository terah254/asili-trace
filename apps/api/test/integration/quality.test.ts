import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, type TestFarmer, type TestUser } from './harness.js';

// Quality tests (SPEC section 5) and the maturity rule (SPEC section 7.4, rule 7). The pass marks
// are the placeholders the migration seeds: coffee moisture at most 12 %, macadamia maturity_float
// at least 75 %.

interface QualityTestBody {
  id: string;
  type: string;
  value: string;
  unit: string;
  passed: boolean;
  passMark: unknown;
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe('quality tests', () => {
  let api: Harness;
  let clerk: TestUser;
  let manager: TestUser;
  let otherClerk: TestUser;
  let processor: TestUser;
  let farmer: TestFarmer;

  beforeAll(async () => {
    api = await Harness.start();
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
    otherClerk = await api.user('clerk', await api.organisation());
    processor = await api.user('processor', await api.organisation('processor'));
    farmer = await api.farmer(clerk);
  });
  afterAll(() => api.stop());

  async function deliver(crop: 'coffee' | 'macadamia', weightKg = '100') {
    const plot = await api.plot(clerk, farmer, { crop });
    return api.ok<{ id: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, { crop, weightKg, deliveredAt: minutesAgo(120) }),
    );
  }

  const test = (type: string, value: string, unit: string, extra: object = {}) => ({
    type,
    value,
    unit,
    testedAt: minutesAgo(30),
    ...extra,
  });

  async function maturityFlag(entityType: 'delivery' | 'lot', entityId: string) {
    return api.db.flag.findFirst({ where: { entityType, entityId, rule: 'maturity_failed' } });
  }

  /** A closed lot of macadamia nuts holding the delivery. */
  async function nutsLot(deliveryId: string) {
    const lot = await api.ok<{ id: string; code: string }>(manager, 'POST', '/lots', {
      crop: 'macadamia',
      productForm: 'nuts_in_shell',
    });
    await api.ok(manager, 'POST', `/lots/${lot.id}/inputs`, { inputs: [{ deliveryId }] });
    await api.ok(manager, 'POST', `/lots/${lot.id}/close`);
    return lot;
  }

  const crack = (lotId: string) =>
    api.call(manager, 'POST', '/transformations', {
      process: 'cracking',
      performedAt: minutesAgo(10),
      inputs: [{ lotId, weightKg: '100' }],
      outputs: [{ productForm: 'kernel', weightKg: '35' }],
    });

  it('decides pass or fail from the pass mark, and records an event', async () => {
    const delivery = await deliver('coffee');
    const dry = await api.ok<QualityTestBody>(
      clerk,
      'POST',
      `/deliveries/${delivery.id}/quality-tests`,
      test('moisture', '11.5', '%'),
    );
    expect(dry).toMatchObject({ type: 'moisture', value: '11.500', passed: true });
    expect(dry.passMark).toEqual({ unit: '%', max: 12 });
    const wet = await api.ok<QualityTestBody>(
      clerk,
      'POST',
      `/deliveries/${delivery.id}/quality-tests`,
      test('moisture', '13', '%'),
    );
    expect(wet.passed).toBe(false);

    const event = await api.db.event.findFirstOrThrow({
      where: { type: 'quality_test.recorded', entityId: wet.id },
    });
    expect(event.canonicalPayload).toMatchObject({
      data: {
        tested: { type: 'delivery', id: delivery.id },
        value: '13.000',
        passed: false,
        // Event numbers must be whole, so pass marks are strings there.
        passMark: { unit: '%', max: '12' },
      },
    });

    const list = await api.ok<{ items: QualityTestBody[] }>(
      manager,
      'GET',
      `/deliveries/${delivery.id}/quality-tests`,
    );
    expect(list.items.map((item) => item.id)).toEqual([dry.id, wet.id]);
  });

  it('checks the unit, and only lets the tester decide when there is no pass mark', async () => {
    const delivery = await deliver('coffee');
    const url = `/deliveries/${delivery.id}/quality-tests`;
    const refused = async (body: object, code: string) => {
      const response = await api.call(clerk, 'POST', url, body);
      expect(response.statusCode).toBe(422);
      expect(response.json<{ error: { code: string } }>().error.code).toBe(code);
    };
    await refused(test('moisture', '11', 'percent'), 'wrong_unit');
    await refused(test('moisture', '11', '%', { passed: true }), 'passed_is_decided');
    await refused(test('other', '3', 'defects'), 'passed_required');

    const other = await api.ok<QualityTestBody>(
      clerk,
      'POST',
      url,
      test('other', '3', 'defects', { passed: false }),
    );
    expect(other).toMatchObject({ passed: false, passMark: null });
  });

  it('flags a failed maturity test, and keeps the nuts out of kernel lots until a manager explains it', async () => {
    const delivery = await deliver('macadamia');
    const failed = await api.ok<QualityTestBody>(
      clerk,
      'POST',
      `/deliveries/${delivery.id}/quality-tests`,
      test('maturity_float', '60', '%'),
    );
    expect(failed.passed).toBe(false);
    const flag = await maturityFlag('delivery', delivery.id);
    expect(flag).toMatchObject({ severity: 'high', status: 'open' });
    expect(flag?.message).toContain('at least 75 %');

    // The nuts can still go into a lot of nuts, but not be cracked into kernel.
    const lot = await nutsLot(delivery.id);
    const blocked = await crack(lot.id);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('maturity_not_cleared');

    // The manager's override: an explanation, which needs a written reason.
    await api.ok(manager, 'POST', `/flags/${flag?.id}/explain`, {
      explanation: 'Re-sorted: the immature nuts were removed before cracking',
    });
    expect((await crack(lot.id)).statusCode).toBe(201);
  });

  it('keeps a lot that failed a maturity test out of other kernel lots until its flag is resolved', async () => {
    const delivery = await deliver('macadamia');
    const lot = await nutsLot(delivery.id);
    const cracked = await crack(lot.id);
    const kernel = cracked.json<{ outputs: { id: string }[] }>().outputs[0]!.id;
    await api.ok(manager, 'POST', `/lots/${kernel}/close`);

    // A sample of the kernels is tested, and fails.
    await api.ok(
      manager,
      'POST',
      `/lots/${kernel}/quality-tests`,
      test('maturity_float', '50', '%'),
    );
    const flag = await maturityFlag('lot', kernel);
    expect(flag?.status).toBe('open');

    const export1 = await api.ok<{ id: string }>(manager, 'POST', '/lots', {
      crop: 'macadamia',
      productForm: 'kernel',
    });
    const add = () =>
      api.call(manager, 'POST', `/lots/${export1.id}/inputs`, {
        inputs: [{ lotId: kernel, weightKg: '10' }],
      });
    expect((await add()).statusCode).toBe(409);
    await api.ok(manager, 'POST', `/flags/${flag?.id}/resolve`, {
      explanation: 'Re-tested a larger sample, which passed',
    });
    expect((await add()).statusCode).toBe(200);
  });

  it('passed maturity tests raise no flag', async () => {
    const delivery = await deliver('macadamia');
    const passed = await api.ok<QualityTestBody>(
      clerk,
      'POST',
      `/deliveries/${delivery.id}/quality-tests`,
      test('maturity_float', '80', '%'),
    );
    expect(passed.passed).toBe(true);
    expect(await maturityFlag('delivery', delivery.id)).toBeNull();
    expect((await crack((await nutsLot(delivery.id)).id)).statusCode).toBe(201);
  });

  it('only lets the organisation that has the record test it', async () => {
    const delivery = await deliver('coffee');
    const fromOther = await api.call(
      otherClerk,
      'POST',
      `/deliveries/${delivery.id}/quality-tests`,
      test('moisture', '11', '%'),
    );
    expect(fromOther.statusCode).toBe(404);
    const lot = await nutsLot((await deliver('macadamia')).id);
    const notHolder = await api.call(
      processor,
      'POST',
      `/lots/${lot.id}/quality-tests`,
      test('moisture', '8', '%'),
    );
    expect(notHolder.statusCode).toBe(404);
    expect(
      (await api.call(otherClerk, 'GET', `/deliveries/${delivery.id}/quality-tests`)).statusCode,
    ).toBe(404);
  });

  it('never changes a test once it is saved', async () => {
    const delivery = await deliver('coffee');
    const saved = await api.ok<QualityTestBody>(
      clerk,
      'POST',
      `/deliveries/${delivery.id}/quality-tests`,
      test('moisture', '11', '%'),
    );
    await expect(
      api.db.qualityTest.update({ where: { id: saved.id }, data: { passed: false } }),
    ).rejects.toThrow('append-only');
  });

  it('refuses pass marks that make no sense', async () => {
    const admin = await api.user('admin', null);
    const response = await api.call(admin, 'PUT', '/config/quality.pass_marks', {
      value: { coffee: { moisture: { unit: '%', min: 20, max: 10 } } },
      confirmedByPartner: false,
    });
    expect(response.statusCode).toBe(422);
  });
});
