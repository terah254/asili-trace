import {
  hashEvent,
  parseAnchorMessage,
  verifyAnchoredEvent,
  verifyMerkleProof,
  type EventPayload,
  type ProofStep,
  type VerifiableEvent,
} from '@asili-trace/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  confirmBatches,
  createBatches,
  ensureTopics,
  raiseAlerts,
  submitBatches,
} from '../../src/anchoring.js';
import { recordChange } from '../../src/changes.js';
import { fakeAnchoring, OPERATOR, settled, type FakeMirror } from './hedera-fakes.js';
import { Harness, randomPhone, type TestUser } from './harness.js';

const at = (start: Date, ms: number) => new Date(start.getTime() + ms);
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const settings = { network: 'testnet', publisherAccountId: OPERATOR } as const;

/** What the browser does with an answer from GET /verify/:id. */
function browserCheck(id: string, body: VerifiableEvent, mirror: FakeMirror) {
  const anchor = body.anchor;
  if (!anchor || anchor.sequenceNumber === null) throw new Error('The event is not posted yet');
  return verifyAnchoredEvent({
    requestedId: id,
    event: body.event,
    anchor: { ...anchor, sequenceNumber: anchor.sequenceNumber },
    message: mirror.message(anchor.topicId, anchor.sequenceNumber),
    settings,
  });
}

describe('anchoring', () => {
  let api: Harness;

  beforeAll(async () => {
    api = await Harness.start();
  });
  afterAll(() => api.stop());

  /** A cooperative with a clerk and some farmers, so it has events to anchor. */
  async function cooperative(farmers = 2) {
    const org = await api.organisation();
    const clerk = await api.user('clerk', org);
    for (let index = 0; index < farmers; index += 1) await api.farmer(clerk);
    return { org, clerk };
  }

  /** Runs every step, as the worker would, and returns the organisation's batch. */
  async function anchorEverything(owners: (string | null)[]) {
    const fakes = fakeAnchoring(api.db, owners);
    const now = settled();
    await ensureTopics(fakes.anchoring, now);
    await createBatches(fakes.anchoring, now);
    await submitBatches(fakes.anchoring, now);
    await confirmBatches(fakes.anchoring, at(now, 5_000));
    return fakes;
  }

  it('anchors an organisation’s events in its own topic, with a proof for each', async () => {
    const { org } = await cooperative();
    const { anchoring, hedera, mirror } = fakeAnchoring(api.db, [org]);
    const now = settled();

    expect(await ensureTopics(anchoring, now)).toBe(1);
    const topic = await api.db.anchorTopic.findFirstOrThrow({ where: { organisationId: org } });
    expect(topic.network).toBe('testnet');
    expect(hedera.topics.get(topic.topicId)?.memo).toBe(`Asili Trace anchors: ${org}`);
    // Creating the topic is a change too, so it's an event, and it gets anchored.
    const created = await api.db.event.findFirstOrThrow({ where: { entityId: topic.id } });
    expect(created).toMatchObject({ type: 'anchor_topic.created', organisationId: org });

    expect(await createBatches(anchoring, now)).toBe(1);
    const batch = await api.db.anchorBatch.findFirstOrThrow({ where: { anchorTopicId: topic.id } });
    const events = await api.db.event.findMany({
      where: { organisationId: org },
      include: { proof: true },
    });
    expect(batch).toMatchObject({ status: 'pending', eventCount: events.length, attempts: 0 });
    expect(parseAnchorMessage(batch.message)).toEqual({
      v: 1,
      batch: batch.id,
      root: batch.merkleRoot,
      n: events.length,
      from: batch.firstEventAt.toISOString(),
      to: batch.lastEventAt.toISOString(),
    });
    for (const event of events) {
      expect(event.anchorBatchId).toBe(batch.id);
      expect(
        verifyMerkleProof({
          eventHash: event.eventHash,
          leafIndex: event.proof?.leafIndex ?? -1,
          leafCount: batch.eventCount,
          proof: event.proof?.proof as unknown as ProofStep[],
          root: batch.merkleRoot,
        }),
      ).toBe(true);
    }
    // Oldest first.
    const inTreeOrder = [...events].sort(
      (a, b) => (a.proof?.leafIndex ?? 0) - (b.proof?.leafIndex ?? 0),
    );
    const times = inTreeOrder.map((event) => event.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));

    await submitBatches(anchoring, now);
    expect(await api.db.anchorBatch.findUniqueOrThrow({ where: { id: batch.id } })).toMatchObject({
      status: 'submitted',
      attempts: 1,
      sequenceNumber: 1n,
      lastError: null,
    });
    expect(hedera.topics.get(topic.topicId)?.messages.map((message) => message.text)).toEqual([
      batch.message,
    ]);

    await confirmBatches(anchoring, at(now, 5_000));
    expect(await api.db.anchorBatch.findUniqueOrThrow({ where: { id: batch.id } })).toMatchObject({
      status: 'confirmed',
      consensusTimestamp: mirror.message(topic.topicId, 1)?.consensusTimestamp,
    });

    // Nothing is left to do.
    expect(await createBatches(anchoring, now)).toBe(0);
  });

  it('lets anyone check an anchored event without signing in, as the browser does', async () => {
    const { org } = await cooperative(1);
    const { mirror } = await anchorEverything([org]);
    const event = await api.db.event.findFirstOrThrow({
      where: { organisationId: org, type: 'farmer.registered' },
    });

    const response = await api.call(null, 'GET', `/verify/${event.id}`);
    expect(response.statusCode).toBe(200);
    const body = response.json<VerifiableEvent>();
    expect(body.event).toMatchObject({
      id: event.id,
      type: 'farmer.registered',
      hash: event.eventHash,
    });
    expect(body.anchor).toMatchObject({
      status: 'confirmed',
      network: 'testnet',
      sequenceNumber: 1,
    });
    expect(browserCheck(event.id, body, mirror).ok).toBe(true);

    // The payload holds HMACs, never the farmer's details (SPEC section 6).
    expect(JSON.stringify(body)).not.toMatch(/Synthetic Farmer|\+2547/);

    // An API that changes one byte is caught.
    const tampered = structuredClone(body);
    const payload = tampered.event.payload as { data: { memberNumberHmac: string } };
    const first = payload.data.memberNumberHmac[0] === '0' ? '1' : '0';
    payload.data.memberNumberHmac = first + payload.data.memberNumberHmac.slice(1);
    expect(browserCheck(event.id, tampered, mirror).ok).toBe(false);

    expect((await api.call(null, 'GET', `/verify/${uuidv7()}`)).statusCode).toBe(404);
  });

  it('says when an event is not in a batch yet', async () => {
    const { org } = await cooperative(1);
    const event = await api.db.event.findFirstOrThrow({ where: { organisationId: org } });
    const body = (await api.call(null, 'GET', `/verify/${event.id}`)).json<VerifiableEvent>();
    expect(body.anchor).toBeNull();
    expect(hashEvent(body.event.payload as EventPayload).hash).toBe(event.eventHash);
  });

  it('leaves events from the last 30 seconds for the next batch', async () => {
    const { org } = await cooperative(1);
    const { anchoring } = fakeAnchoring(api.db, [org]);
    // Their transactions might not have committed yet when the batch is made.
    expect(await ensureTopics(anchoring, new Date())).toBe(0);
    expect(await ensureTopics(anchoring, settled())).toBe(1);
    expect(await createBatches(anchoring, new Date())).toBe(0);
    expect(await createBatches(anchoring, settled())).toBe(1);
  });

  it('keeps each organisation’s events in its own topic', async () => {
    const [a, b] = [await cooperative(1), await cooperative(1)];
    await anchorEverything([a.org, b.org]);
    for (const { org } of [a, b]) {
      const events = await api.db.event.findMany({
        where: { organisationId: org },
        include: { anchorBatch: { include: { topic: true } } },
      });
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((event) => event.anchorBatch?.topic.organisationId === org)).toBe(true);
    }

    // The database won't put an event in another organisation's batch.
    await api.farmer(a.clerk);
    const unbatched = await api.db.event.findFirstOrThrow({
      where: { organisationId: a.org, anchorBatchId: null },
    });
    const otherBatch = await api.db.anchorBatch.findFirstOrThrow({
      where: { topic: { organisationId: b.org } },
    });
    await expect(
      api.db
        .$executeRaw`UPDATE "event" SET "anchor_batch_id" = ${otherBatch.id}::uuid WHERE "id" = ${unbatched.id}::uuid`,
    ).rejects.toThrow('another organisation');
  });

  it('anchors platform events, such as settings changes, in a platform topic', async () => {
    const id = uuidv7();
    await api.db.$transaction((tx) =>
      recordChange(
        tx,
        { userId: null, deviceId: null, requestId: null },
        {
          action: 'config.changed',
          entity: { type: 'config', id },
          organisationId: null,
          after: { key: 'synthetic.setting', valueJson: '1' },
        },
      ),
    );
    await anchorEverything([null]);
    const event = await api.db.event.findFirstOrThrow({
      where: { entityId: id },
      include: { anchorBatch: { include: { topic: true } } },
    });
    expect(event.anchorBatch?.topic.organisationId).toBeNull();
    expect(event.anchorBatch?.status).toBe('confirmed');
  });

  it('puts each event in exactly one batch when two workers run at once', async () => {
    const { org } = await cooperative(6);
    const { anchoring } = fakeAnchoring(api.db, [org]);
    const now = settled();
    await ensureTopics(anchoring, now);
    const made = await Promise.all([createBatches(anchoring, now), createBatches(anchoring, now)]);

    const events = await api.db.event.findMany({ where: { organisationId: org } });
    const batches = await api.db.anchorBatch.findMany({
      where: { topic: { organisationId: org } },
    });
    expect(events.every((event) => event.anchorBatchId !== null)).toBe(true);
    expect(batches.reduce((total, batch) => total + batch.eventCount, 0)).toBe(events.length);
    expect(made[0] + made[1]).toBe(batches.length);
  });

  it('tries a failed batch again with growing delays, and alerts once after 30 minutes', async () => {
    const { org } = await cooperative(1);
    const { anchoring, hedera, log } = fakeAnchoring(api.db, [org]);
    const start = settled();
    await ensureTopics(anchoring, start);
    await createBatches(anchoring, start);
    const batch = () =>
      api.db.anchorBatch.findFirstOrThrow({ where: { topic: { organisationId: org } } });

    hedera.failNext = 3;
    await submitBatches(anchoring, start);
    expect(await batch()).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE',
      nextAttemptAt: at(start, 30_000),
    });
    await submitBatches(anchoring, at(start, 29_000)); // Not due yet.
    expect((await batch()).attempts).toBe(1);
    await submitBatches(anchoring, at(start, 30_000));
    expect(await batch()).toMatchObject({ attempts: 2, nextAttemptAt: at(start, 90_000) });
    await submitBatches(anchoring, at(start, 90_000));
    expect(await batch()).toMatchObject({ attempts: 3, nextAttemptAt: at(start, 210_000) });
    expect(log.warn).toHaveBeenCalledTimes(3);

    // Still not confirmed 30 minutes after the batch was made: one alert, not one per run.
    expect((await raiseAlerts(anchoring, at(start, 29 * 60_000))).batches).toBe(0);
    expect((await raiseAlerts(anchoring, at(start, 31 * 60_000))).batches).toBe(1);
    expect((await raiseAlerts(anchoring, at(start, 36 * 60_000))).batches).toBe(0);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ alert: 'anchor_batch_unconfirmed', status: 'failed', attempts: 3 }),
      expect.any(String),
    );

    // The data for the dashboard banner shows it to the cooperative's manager.
    const manager = await api.user('coop_manager', org);
    const status = await api.ok<{ alerts: unknown[] }>(manager, 'GET', '/anchoring/status');
    expect(status.alerts).toEqual([expect.objectContaining({ status: 'failed', attempts: 3 })]);

    // It keeps trying, and goes through once Hedera accepts it.
    await submitBatches(anchoring, at(start, 31 * 60_000));
    await confirmBatches(anchoring, at(start, 32 * 60_000));
    expect(await batch()).toMatchObject({ status: 'confirmed', attempts: 4 });
    const after = await api.ok<{ alerts: unknown[] }>(manager, 'GET', '/anchoring/status');
    expect(after.alerts).toEqual([]);
  });

  it('waits for the mirror node to catch up', async () => {
    const { org } = await cooperative(1);
    const { anchoring, mirror } = fakeAnchoring(api.db, [org]);
    const start = settled();
    await ensureTopics(anchoring, start);
    await createBatches(anchoring, start);
    await submitBatches(anchoring, start);

    mirror.lagging = true;
    await confirmBatches(anchoring, at(start, 5_000));
    const waiting = await api.db.anchorBatch.findFirstOrThrow({
      where: { topic: { organisationId: org } },
    });
    expect(waiting.status).toBe('submitted');
    expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(at(start, 5_000).getTime());

    mirror.lagging = false;
    await confirmBatches(anchoring, waiting.nextAttemptAt);
    expect((await api.db.anchorBatch.findUniqueOrThrow({ where: { id: waiting.id } })).status).toBe(
      'confirmed',
    );
  });

  it('posts a batch again if the mirror node has someone else’s message in its place', async () => {
    const { org } = await cooperative(1);
    const { anchoring, hedera, log } = fakeAnchoring(api.db, [org]);
    const start = settled();
    await ensureTopics(anchoring, start);
    await createBatches(anchoring, start);
    const topic = await api.db.anchorTopic.findFirstOrThrow({ where: { organisationId: org } });

    // As if Hedera's receipt pointed to a message that isn't ours.
    hedera.postAsSomeoneElse(topic.topicId, 'not ours');
    const submit = hedera.submitMessage.bind(hedera);
    hedera.submitMessage = async (topicId, message) => ({
      ...(await submit(topicId, message)),
      sequenceNumber: 1,
    });
    await submitBatches(anchoring, start);
    await confirmBatches(anchoring, at(start, 5_000));
    const batch = await api.db.anchorBatch.findFirstOrThrow({ where: { anchorTopicId: topic.id } });
    expect(batch).toMatchObject({ status: 'failed', lastError: 'MirrorMismatch' });
    expect(log.error).toHaveBeenCalled();

    hedera.submitMessage = submit;
    await submitBatches(anchoring, batch.nextAttemptAt);
    await confirmBatches(anchoring, at(batch.nextAttemptAt, 5_000));
    expect(await api.db.anchorBatch.findUniqueOrThrow({ where: { id: batch.id } })).toMatchObject({
      status: 'confirmed',
      sequenceNumber: 3n,
    });
  });

  describe('database rules', () => {
    it('let an event join one batch, once, with no other changes', async () => {
      const { org } = await cooperative(1);
      const event = await api.db.event.findFirstOrThrow({ where: { organisationId: org } });
      const update = (data: object) => api.db.event.update({ where: { id: event.id }, data });

      await expect(update({ eventHash: '0'.repeat(64) })).rejects.toThrow('append-only');
      await anchorEverything([org]);
      await expect(update({ anchorBatchId: uuidv7() })).rejects.toThrow('append-only');
      await expect(update({ anchorBatchId: null })).rejects.toThrow('append-only');
    });

    it('keep a batch’s contents fixed, and a confirmed batch unchanged', async () => {
      const { org } = await cooperative(1);
      const { anchoring } = fakeAnchoring(api.db, [org]);
      await ensureTopics(anchoring, settled());
      await createBatches(anchoring, settled());
      const batch = await api.db.anchorBatch.findFirstOrThrow({
        where: { topic: { organisationId: org } },
      });
      const change = (data: object) => api.db.anchorBatch.update({ where: { id: batch.id }, data });

      await expect(change({ merkleRoot: 'a'.repeat(64) })).rejects.toThrow('cannot change');
      await expect(change({ message: '{}' })).rejects.toThrow('cannot change');
      await expect(api.db.anchorBatch.delete({ where: { id: batch.id } })).rejects.toThrow(
        'never deleted',
      );

      await submitBatches(anchoring, settled());
      await confirmBatches(anchoring, at(settled(), 5_000));
      await expect(change({ attempts: 9 })).rejects.toThrow('confirmed');
    });

    it('never change or delete proofs and topics', async () => {
      const { org } = await cooperative(1);
      await anchorEverything([org]);
      const proof = await api.db.eventProof.findFirstOrThrow({
        where: { batch: { topic: { organisationId: org } } },
      });
      await expect(
        api.db.eventProof.update({ where: { eventId: proof.eventId }, data: { leafIndex: 5 } }),
      ).rejects.toThrow('append-only');
      await expect(api.db.eventProof.delete({ where: { eventId: proof.eventId } })).rejects.toThrow(
        'append-only',
      );

      const topic = await api.db.anchorTopic.findFirstOrThrow({ where: { organisationId: org } });
      await expect(
        api.db.anchorTopic.update({ where: { id: topic.id }, data: { topicId: '0.0.1' } }),
      ).rejects.toThrow('append-only');
    });

    it('refuse a batch that doesn’t hold exactly its events and proofs', async () => {
      const { org } = await cooperative(1);
      const { anchoring } = fakeAnchoring(api.db, [org]);
      await ensureTopics(anchoring, settled());
      const topic = await api.db.anchorTopic.findFirstOrThrow({ where: { organisationId: org } });
      const event = await api.db.event.findFirstOrThrow({
        where: { organisationId: org, anchorBatchId: null },
      });
      const id = uuidv7();
      await expect(
        api.db.$transaction(async (tx) => {
          await tx.anchorBatch.create({
            data: {
              id,
              anchorTopicId: topic.id,
              merkleRoot: 'a'.repeat(64),
              eventCount: 2, // Only one event is added.
              firstEventAt: event.createdAt,
              lastEventAt: event.createdAt,
              message: '{}',
            },
          });
          await tx.$executeRaw`UPDATE "event" SET "anchor_batch_id" = ${id}::uuid WHERE "id" = ${event.id}::uuid`;
          await tx.eventProof.create({
            data: { eventId: event.id, anchorBatchId: id, leafIndex: 0, proof: [] },
          });
        }),
      ).rejects.toThrow('does not have exactly');
      expect(await api.db.anchorBatch.findUnique({ where: { id } })).toBeNull();
    });
  });

  describe('a lot’s history', () => {
    let clerk: TestUser;
    let manager: TestUser;
    let processor: TestUser;
    let exporter: TestUser;
    let owners: string[];

    beforeAll(async () => {
      const coop = await api.organisation();
      clerk = await api.user('clerk', coop);
      manager = await api.user('coop_manager', coop);
      processor = await api.user('processor', await api.organisation('processor'));
      exporter = await api.user('exporter', await api.organisation('exporter'));
      owners = [coop, processor.organisationId!, exporter.organisationId!];
    });

    async function sendAndReceive(from: TestUser, to: TestUser, lotId: string, minutes: number) {
      const sent = await api.ok<{ dispatches: { id: string; dispatchedWeightKg: string }[] }>(
        from,
        'POST',
        `/lots/${lotId}/dispatch`,
        { toOrganisationId: to.organisationId, dispatchedAt: minutesAgo(minutes) },
      );
      const dispatch = sent.dispatches.at(-1);
      await api.ok(to, 'POST', `/dispatches/${dispatch?.id}/receive`, {
        receivedWeightKg: dispatch?.dispatchedWeightKg,
        receivedAt: minutesAgo(minutes - 5),
      });
    }

    /** Cooperative, then processor, then exporter, like the EPCIS test. */
    async function supplyChain() {
      const farmer = await api.farmer(clerk, { phone: randomPhone() });
      const plot = await api.plot(clerk, farmer);
      const deliveries = [];
      for (const weightKg of ['60', '40']) {
        const input = api.deliveryInput(farmer, plot, { weightKg, deliveredAt: minutesAgo(120) });
        deliveries.push(await api.ok<{ id: string }>(clerk, 'POST', '/deliveries', input));
      }
      const cherry = await api.ok<{ id: string }>(manager, 'POST', '/lots', {
        crop: 'coffee',
        productForm: 'cherry',
      });
      await api.ok(manager, 'POST', `/lots/${cherry.id}/inputs`, {
        inputs: deliveries.map(({ id }) => ({ deliveryId: id })),
      });
      await api.ok(manager, 'POST', `/lots/${cherry.id}/close`);
      await sendAndReceive(manager, processor, cherry.id, 90);
      const pulped = await api.ok<{ outputs: { id: string; code: string }[] }>(
        processor,
        'POST',
        '/transformations',
        {
          process: 'pulping',
          performedAt: minutesAgo(60),
          inputs: [{ lotId: cherry.id, weightKg: '100' }],
          outputs: [{ productForm: 'parchment', weightKg: '55' }],
        },
      );
      const parchment = pulped.outputs[0]!;
      await api.ok(processor, 'POST', `/lots/${parchment.id}/close`);
      await sendAndReceive(processor, exporter, parchment.id, 30);
      return { farmer, plot, deliveries, parchment };
    }

    it('can be checked event by event, from the lot’s printed code', async () => {
      const chain = await supplyChain();
      const { mirror } = await anchorEverything(owners);

      const response = await api.call(
        null,
        'GET',
        `/verify/lot/${chain.parchment.code.toLowerCase()}`,
      );
      expect(response.statusCode).toBe(200);
      const body = response.json<{ lot: { id: string }; events: VerifiableEvent[] }>();
      expect(body.lot.id).toBe(chain.parchment.id);
      const types = body.events.map((item) => item.event.type);
      expect(types.filter((type) => type === 'delivery.recorded')).toHaveLength(2);
      for (const type of [
        'lot.created',
        'lot.inputs_added',
        'lot.closed',
        'transformation.recorded',
        'dispatch.sent',
        'dispatch.received',
      ]) {
        expect(types).toContain(type);
      }
      for (const item of body.events) {
        expect(browserCheck(item.event.id, item, mirror).ok).toBe(true);
      }
      // The deliveries are the farmers' records, but their payloads hold no personal details.
      expect(JSON.stringify(body)).not.toMatch(/Synthetic Farmer|\+2547/);

      expect((await api.call(null, 'GET', '/verify/lot/L-00000000')).statusCode).toBe(404);
    });

    it('has a public origin summary with no personal data', async () => {
      const chain = await supplyChain();
      await anchorEverything(owners);

      const response = await api.call(null, 'GET', `/origin/${chain.parchment.code}`);
      expect(response.statusCode).toBe(200);
      const body = response.json<{
        region: { counties: string[]; cooperatives: string[] };
        harvest: { from: string; to: string };
        steps: { step: string }[];
        anchoring: { events: number; confirmed: number };
      }>();
      expect(body.region.counties).toEqual(['Nyeri']);
      expect(body.region.cooperatives).toHaveLength(1);
      expect(body.harvest.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(body.steps.map((step) => step.step)).toEqual([
        'dispatched',
        'received',
        'processed',
        'dispatched',
        'received',
      ]);
      expect(body.anchoring.events).toBeGreaterThan(0);
      expect(body.anchoring.confirmed).toBe(body.anchoring.events);

      const text = response.body;
      for (const secret of [chain.farmer.id, chain.farmer.memberNumber, chain.plot.id]) {
        expect(text).not.toContain(secret);
      }
      expect(text).not.toMatch(/Synthetic Farmer|\+2547/);
    });
  });

  it('shows anchoring status to managers and admins only', async () => {
    const { org, clerk } = await cooperative(1);
    const manager = await api.user('coop_manager', org);
    const status = await api.ok<{
      enabled: boolean;
      unanchoredEvents: { count: number };
      batches: Record<string, number>;
    }>(manager, 'GET', '/anchoring/status');
    expect(status).toMatchObject({ enabled: false, network: 'testnet', alerts: [] });
    expect(status.unanchoredEvents.count).toBeGreaterThan(0);
    expect((await api.call(clerk, 'GET', '/anchoring/status')).statusCode).toBe(403);
    expect((await api.call(null, 'GET', '/anchoring/status')).statusCode).toBe(401);
  });
});
