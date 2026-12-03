import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv, type SchemaObject, type ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EPCIS_CONTEXT } from '../../src/epcis.js';
import { Harness, randomPhone, type TestFarmer, type TestUser } from './harness.js';

// GS1's EPCIS 2.0 JSON schema. GS1 hasn't granted a licence to copy it into this repository, so the
// test downloads it, checks it is exactly the version we reviewed, and keeps it in a git-ignored
// cache folder.
const SCHEMA_URL = 'https://ref.gs1.org/standards/epcis/epcis-json-schema.json';
const SCHEMA_SHA256 = '0f46ff694efffd8d8ce840a33dfde84228add11b516b8b258f3200740ae210af';
const CACHE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '.cache',
  'gs1-epcis-schema.json',
);

// ajv-formats is CommonJS with a default export, which TypeScript sees one level down.
const addFormats = addFormatsModule.default;

async function gs1Schema(): Promise<SchemaObject> {
  let bytes = await readFile(CACHE).catch(() => null);
  if (!bytes) {
    const response = await fetch(SCHEMA_URL);
    if (!response.ok) throw new Error(`Downloading the GS1 schema failed: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== SCHEMA_SHA256) {
    throw new Error(
      `The GS1 schema has changed (SHA-256 ${hash}). Review it, then update the hash.`,
    );
  }
  await mkdir(dirname(CACHE), { recursive: true });
  await writeFile(CACHE, bytes);
  return JSON.parse(bytes.toString('utf8')) as SchemaObject;
}

interface LotBody {
  id: string;
  dispatches: { id: string; dispatchedWeightKg: string }[];
}

interface EpcisDocument {
  '@context': string;
  type: string;
  schemaVersion: string;
  epcisBody: { eventList: Record<string, unknown>[] };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe('EPCIS export', () => {
  let api: Harness;
  let validate: ValidateFunction;
  let clerk: TestUser;
  let manager: TestUser;
  let processor: TestUser;
  let exporter: TestUser;
  let farmer: TestFarmer;
  const phone = randomPhone();

  beforeAll(async () => {
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv);
    validate = ajv.compile(await gs1Schema());

    api = await Harness.start();
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
    processor = await api.user('processor', await api.organisation('processor'));
    exporter = await api.user('exporter', await api.organisation('exporter'));
    farmer = await api.farmer(clerk, { phone });
  }, 60_000);
  afterAll(() => api.stop());

  async function sendAndReceive(from: TestUser, to: TestUser, lotId: string, minutes: number) {
    const sent = await api.ok<LotBody>(from, 'POST', `/lots/${lotId}/dispatch`, {
      toOrganisationId: to.organisationId,
      dispatchedAt: minutesAgo(minutes),
    });
    const dispatch = sent.dispatches.at(-1);
    await api.ok(to, 'POST', `/dispatches/${dispatch?.id}/receive`, {
      receivedWeightKg: dispatch?.dispatchedWeightKg,
      receivedAt: minutesAgo(minutes - 5),
    });
  }

  /** Cooperative, then processor, then exporter. Returns the exporter's lot of parchment. */
  async function supplyChain() {
    const plot = await api.plot(clerk, farmer);
    const deliveries = [];
    for (const weightKg of ['60', '40']) {
      const input = api.deliveryInput(farmer, plot, { weightKg, deliveredAt: minutesAgo(120) });
      deliveries.push(await api.ok<{ id: string }>(clerk, 'POST', '/deliveries', input));
    }
    const cherry = await api.ok<LotBody>(manager, 'POST', '/lots', {
      crop: 'coffee',
      productForm: 'cherry',
    });
    await api.ok(manager, 'POST', `/lots/${cherry.id}/inputs`, {
      inputs: deliveries.map(({ id }) => ({ deliveryId: id })),
    });
    await api.ok(manager, 'POST', `/lots/${cherry.id}/close`);
    await sendAndReceive(manager, processor, cherry.id, 90);

    const pulped = await api.ok<{ id: string; outputs: LotBody[] }>(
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
    const parchment = pulped.outputs[0]?.id ?? '';
    await api.ok(processor, 'POST', `/lots/${parchment}/close`);
    await sendAndReceive(processor, exporter, parchment, 30);
    return { plot, deliveries, cherry: cherry.id, transformation: pulped.id, parchment };
  }

  it('gives the whole history of a lot as a document that passes GS1’s schema', async () => {
    const chain = await supplyChain();
    const response = await api.call(exporter, 'GET', `/lots/${chain.parchment}/epcis`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/ld+json');
    const document = response.json<EpcisDocument>();

    const valid = validate(document);
    expect(validate.errors ?? [], JSON.stringify(validate.errors, null, 2)).toEqual([]);
    expect(valid).toBe(true);
    expect(document).toMatchObject({
      '@context': EPCIS_CONTEXT,
      type: 'EPCISDocument',
      schemaVersion: '2.0',
    });

    const events = document.epcisBody.eventList;
    const summary = events.map((event) => [event.type, event.bizStep ?? null]);
    expect(summary).toEqual([
      ['ObjectEvent', 'commissioning'],
      ['ObjectEvent', 'commissioning'],
      ['TransformationEvent', null], // The deliveries go into the cherry lot.
      ['ObjectEvent', 'shipping'],
      ['ObjectEvent', 'receiving'],
      ['TransformationEvent', null], // Pulping.
      ['ObjectEvent', 'shipping'],
      ['ObjectEvent', 'receiving'],
    ]);

    // Each EPCIS event is one of our hashed events, so it can be checked against its anchor later.
    const ids = events.map(({ eventID }) => String(eventID).replace('urn:uuid:', ''));
    const stored = await api.db.event.findMany({ where: { id: { in: ids } } });
    expect(stored).toHaveLength(events.length);

    expect(events[5]).toMatchObject({
      transformationID: `urn:uuid:${chain.transformation}`,
      inputQuantityList: [{ epcClass: `urn:uuid:${chain.cherry}`, quantity: 100, uom: 'KGM' }],
      outputQuantityList: [{ epcClass: `urn:uuid:${chain.parchment}`, quantity: 55, uom: 'KGM' }],
    });
    expect(events[7]).toMatchObject({
      sourceList: [{ type: 'owning_party', source: `urn:uuid:${processor.organisationId}` }],
      destinationList: [
        { type: 'owning_party', destination: `urn:uuid:${exporter.organisationId}` },
      ],
    });
  });

  it('names no farmer and gives no location', async () => {
    const chain = await supplyChain();
    const document = await api.ok<EpcisDocument>(exporter, 'GET', `/lots/${chain.parchment}/epcis`);
    const text = JSON.stringify(document);
    for (const personal of [farmer.id, farmer.memberNumber, 'Synthetic Farmer', phone]) {
      expect(text).not.toContain(personal);
    }
    expect(text).not.toMatch(/coordinates|latitude|longitude|geometry/i);
    for (const coordinate of chain.plot.geometry.coordinates.flat(2)) {
      expect(text).not.toContain(String(coordinate));
    }
  });

  it('is only available to organisations that handled the lot', async () => {
    const chain = await supplyChain();
    const outsider = await api.user('coop_manager', await api.organisation());
    expect((await api.call(outsider, 'GET', `/lots/${chain.parchment}/epcis`)).statusCode).toBe(
      404,
    );
  });
});
