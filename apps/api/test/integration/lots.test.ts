import { hashEvent, type EventPayload } from '@asili-trace/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, type PlotBody, type TestFarmer, type TestUser } from './harness.js';

interface LotBody {
  id: string;
  code: string;
  status: string;
  holderOrganisationId: string;
  producedKg: string;
  availableKg: string;
  flags: { id: string; rule: string; severity: string; status: string }[];
}

interface TransformationBody {
  id: string;
  outputs: LotBody[];
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe('lots, processing and dispatch', () => {
  let api: Harness;
  let clerk: TestUser;
  let manager: TestUser;
  let processor: TestUser;
  let exporter: TestUser;
  let otherManager: TestUser;
  let farmer: TestFarmer;
  let plot: PlotBody;

  beforeAll(async () => {
    api = await Harness.start();
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
    processor = await api.user('processor', await api.organisation('processor'));
    exporter = await api.user('exporter', await api.organisation('exporter'));
    otherManager = await api.user('coop_manager', await api.organisation());
    farmer = await api.farmer(clerk);
    plot = await api.plot(clerk, farmer);
  });
  afterAll(() => api.stop());

  const delivery = async (weightKg: string) =>
    (
      await api.ok<{ id: string }>(
        clerk,
        'POST',
        '/deliveries',
        api.deliveryInput(farmer, plot, { weightKg }),
      )
    ).id;

  /** A closed cooperative lot of coffee cherry, from new deliveries. */
  async function cherryLot(...weights: string[]): Promise<LotBody> {
    const lot = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    const inputs = [];
    for (const weight of weights) inputs.push({ deliveryId: await delivery(weight) });
    await api.ok(manager, 'POST', `/lots/${lot.id}/inputs`, { inputs });
    return api.ok<LotBody>(manager, 'POST', `/lots/${lot.id}/close`);
  }

  /** Sends a lot to another organisation, which receives it in full. */
  async function sendAndReceive(from: TestUser, to: TestUser, lot: LotBody, weight?: string) {
    const sent = await api.ok<
      LotBody & { dispatches: { id: string; dispatchedWeightKg: string }[] }
    >(from, 'POST', `/lots/${lot.id}/dispatch`, {
      toOrganisationId: to.organisationId,
      dispatchedAt: minutesAgo(30),
    });
    const dispatch = sent.dispatches.at(-1);
    return api.ok<LotBody>(to, 'POST', `/dispatches/${dispatch?.id}/receive`, {
      receivedWeightKg: weight ?? dispatch?.dispatchedWeightKg,
      receivedAt: minutesAgo(10),
    });
  }

  const pulp = (lot: LotBody, inKg: string, outKg: string) =>
    api.ok<TransformationBody>(processor, 'POST', '/transformations', {
      process: 'pulping',
      performedAt: minutesAgo(5),
      inputs: [{ lotId: lot.id, weightKg: inKg }],
      outputs: [{ productForm: 'parchment', weightKg: outKg }],
    });

  it('blocks a lot whose output is more than its input allows, until the flag is resolved', async () => {
    const received = await sendAndReceive(manager, processor, await cherryLot('100', '100'));
    expect(received).toMatchObject({ status: 'received', availableKg: '200.000' });

    // Pulping allows 0.6 kg out per kg in, plus 2%: at most 122.4 kg from 200 kg.
    const { outputs } = await pulp(received, '200', '150');
    const [output] = outputs;
    expect(output?.flags).toEqual([
      expect.objectContaining({ rule: 'mass_balance', severity: 'high', status: 'open' }),
    ]);

    const close = () => api.call(processor, 'POST', `/lots/${output?.id}/close`);
    const blocked = await close();
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: { code: 'lot_blocked' } });

    const flagId = output?.flags[0]?.id;
    const resolved = await api.ok<{ status: string }>(
      processor,
      'POST',
      `/flags/${flagId}/resolve`,
      {
        explanation: 'Synthetic explanation: the input was weighed wrongly and has been corrected.',
      },
    );
    expect(resolved.status).toBe('resolved');

    expect((await close()).statusCode).toBe(200);
    const shipped = await sendAndReceive(processor, exporter, {
      ...output,
      status: 'closed',
    } as LotBody);
    expect(shipped).toMatchObject({
      status: 'received',
      holderOrganisationId: exporter.organisationId,
    });
  });

  it('also unblocks a lot when a manager explains the flag', async () => {
    const received = await sendAndReceive(manager, processor, await cherryLot('50'));
    const { outputs } = await pulp(received, '50', '45');
    const flagId = outputs[0]?.flags[0]?.id;

    await api.ok(processor, 'POST', `/flags/${flagId}/explain`, {
      explanation: 'Synthetic explanation: unusually wet cherry.',
    });
    expect((await api.call(processor, 'POST', `/lots/${outputs[0]?.id}/close`)).statusCode).toBe(
      200,
    );
    // An explained flag can still be resolved later, but not explained twice.
    const again = await api.call(processor, 'POST', `/flags/${flagId}/explain`, {
      explanation: 'Again',
    });
    expect(again.statusCode).toBe(409);
  });

  it('accepts output within the ratio and tolerance, without a flag', async () => {
    const received = await sendAndReceive(manager, processor, await cherryLot('100'));
    const { outputs } = await pulp(received, '100', '61.2');
    expect(outputs[0]?.flags).toEqual([]);
    expect(outputs[0]).toMatchObject({ producedKg: '61.200', status: 'open' });
  });

  it('refuses a received weight above the dispatched weight plus tolerance', async () => {
    const lot = await cherryLot('100');
    const sent = await api.ok<LotBody & { dispatches: { id: string }[] }>(
      manager,
      'POST',
      `/lots/${lot.id}/dispatch`,
      { toOrganisationId: processor.organisationId, dispatchedAt: minutesAgo(30) },
    );
    const receive = (receivedWeightKg: string) =>
      api.call(processor, 'POST', `/dispatches/${sent.dispatches[0]?.id}/receive`, {
        receivedWeightKg,
        receivedAt: minutesAgo(10),
      });

    // 0.5% tolerance: up to 100.5 kg.
    const tooMuch = await receive('100.6');
    expect(tooMuch.statusCode).toBe(422);
    expect(tooMuch.json()).toMatchObject({ error: { code: 'received_weight_too_high' } });
    const ok = await receive('100.5');
    expect(ok.json()).toMatchObject({ status: 'received', availableKg: '100.500' });
    expect((await receive('100')).statusCode).toBe(409);
  });

  it('flags a lot that takes more from another lot than it has', async () => {
    const source = await cherryLot('100');
    const target = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    const after = await api.ok<LotBody>(manager, 'POST', `/lots/${target.id}/inputs`, {
      inputs: [{ lotId: source.id, weightKg: '150' }],
    });
    expect(after.flags).toEqual([
      expect.objectContaining({ rule: 'mass_balance', severity: 'high' }),
    ]);
    expect((await api.ok<LotBody>(manager, 'GET', `/lots/${source.id}`)).availableKg).toBe(
      '-50.000',
    );
  });

  it('puts each delivery in one lot only, of the right crop and form', async () => {
    const deliveryId = await delivery('10');
    const lotA = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    const lotB = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    const parchment = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'parchment',
    });
    await api.ok(manager, 'POST', `/lots/${lotA.id}/inputs`, { inputs: [{ deliveryId }] });

    const twice = await api.call(manager, 'POST', `/lots/${lotB.id}/inputs`, {
      inputs: [{ deliveryId }],
    });
    expect(twice.json()).toMatchObject({ error: { code: 'delivery_in_lot' } });
    const wrongForm = await api.call(manager, 'POST', `/lots/${parchment.id}/inputs`, {
      inputs: [{ deliveryId: await delivery('5') }],
    });
    expect(wrongForm.json()).toMatchObject({ error: { code: 'wrong_crop' } });
    const otherCoop = await api.ok<LotBody>(otherManager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    const stolen = await api.call(otherManager, 'POST', `/lots/${otherCoop.id}/inputs`, {
      inputs: [{ deliveryId: await delivery('5') }],
    });
    expect(stolen.json()).toMatchObject({ error: { code: 'unknown_delivery' } });
    expect(
      (await api.call(manager, 'POST', '/lots', { crop: 'coffee', productForm: 'kernel' }))
        .statusCode,
    ).toBe(400);
  });

  it('keeps lots private to the organisations that made, hold or receive them', async () => {
    const lot = await cherryLot('20');
    const read = (user: TestUser) => api.call(user, 'GET', `/lots/${lot.id}`);
    expect((await read(manager)).statusCode).toBe(200);
    expect((await read(otherManager)).statusCode).toBe(404);
    expect((await read(processor)).statusCode).toBe(404);

    await sendAndReceive(manager, processor, lot);
    expect((await read(processor)).statusCode).toBe(200);
    // The cooperative can still see its lot, but can no longer change it.
    expect((await read(manager)).statusCode).toBe(200);
    const dispatchAgain = await api.call(manager, 'POST', `/lots/${lot.id}/dispatch`, {
      toOrganisationId: exporter.organisationId,
      dispatchedAt: minutesAgo(1),
    });
    expect(dispatchAgain.statusCode).toBe(403);
    expect((await read(exporter)).statusCode).toBe(404);

    const otherFlags = await api.ok<{ items: { organisationId: string }[] }>(
      otherManager,
      'GET',
      '/flags',
    );
    expect(
      otherFlags.items.every((flag) => flag.organisationId === otherManager.organisationId),
    ).toBe(true);
  });

  it('only lets managers change lots, and admins only read them', async () => {
    const admin = await api.user('admin', null);
    const lot = await cherryLot('5');
    expect(
      (await api.call(clerk, 'POST', '/lots', { crop: 'coffee', productForm: 'cherry' }))
        .statusCode,
    ).toBe(403);
    expect((await api.call(clerk, 'GET', `/lots/${lot.id}`)).statusCode).toBe(403);
    expect((await api.call(admin, 'GET', `/lots/${lot.id}`)).statusCode).toBe(200);
    expect((await api.call(admin, 'POST', `/lots/${lot.id}/close`)).statusCode).toBe(403);
  });

  it('records every step as an event with a valid hash', async () => {
    const received = await sendAndReceive(manager, processor, await cherryLot('30'));
    const { id, outputs } = await pulp(received, '30', '40');
    await api.ok(processor, 'POST', `/flags/${outputs[0]?.flags[0]?.id}/resolve`, {
      explanation: 'Synthetic explanation.',
    });

    const events = await api.db.event.findMany({
      where: {
        OR: [
          { entityId: received.id },
          { entityId: id },
          { entityId: outputs[0]?.id ?? '' },
          { entityId: outputs[0]?.flags[0]?.id ?? '' },
        ],
      },
      orderBy: { id: 'asc' },
    });
    expect(new Set(events.map(({ type }) => type))).toEqual(
      new Set([
        'lot.created',
        'lot.inputs_added',
        'lot.closed',
        'transformation.recorded',
        'flag.raised',
        'flag.resolved',
      ]),
    );
    for (const event of events) {
      expect(hashEvent(event.canonicalPayload as unknown as EventPayload).hash).toBe(
        event.eventHash,
      );
    }
    const review = events.find(({ type }) => type === 'flag.resolved');
    expect(JSON.stringify(review?.canonicalPayload)).not.toContain('Synthetic explanation');
  });
});
