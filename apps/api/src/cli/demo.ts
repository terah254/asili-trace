import process from 'node:process';
// The scripted demo (SPEC Milestone 8): one coffee lot from farm to importer in about five
// minutes, then every record checked against Hedera the way the public verify page does it.
// Everything it creates is made up and labelled "Demo".
//
// Usage, in the API container (docs/demo.md):
//   node dist/cli/demo.js <admin email> [--no-hedera] [--timeout-seconds 420]
// The admin's password is read from standard input. --no-hedera skips waiting for anchoring, for
// seeding a stack that has no Hedera account, such as in CI.

import { randomBytes, randomInt } from 'node:crypto';
import {
  hederaEntityId,
  hederaNetworks,
  mirrorTopicMessageUrl,
  parseMirrorTopicMessage,
  PUBLIC_MIRROR_URLS,
  validateEudrGeoJson,
  verifyAnchoredEvent,
  type VerifiableLot,
} from '@asili-trace/shared';
import { readPassword } from './password.js';

const API = (
  process.env.DEMO_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? '4000'}`
).replace(/\/+$/, '');
const WEB = (process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const started = Date.now();

const args = process.argv.slice(2);
const adminEmail = args.find((arg) => !arg.startsWith('--'));
const withHedera = !args.includes('--no-hedera');
const timeoutIndex = args.indexOf('--timeout-seconds');
const timeoutSeconds = timeoutIndex === -1 ? 420 : Number(args[timeoutIndex + 1]);

function say(text: string): void {
  const seconds = Math.round((Date.now() - started) / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  process.stdout.write(`[${clock}] ${text}\n`);
}

class DemoError extends Error {}

interface Session {
  readonly token: string;
}

async function call<T>(
  session: Session | null,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; json: T; text: string }> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(session ? { authorization: `Bearer ${session.token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON, such as a GeoJSON file served as text. The caller uses `text`.
  }
  return { status: response.status, json: json as T, text };
}

/** A call that must succeed. */
async function ok<T>(
  session: Session | null,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<T> {
  const result = await call<T>(session, method, path, body);
  if (result.status >= 300) {
    throw new DemoError(
      `${method} ${path} returned ${result.status}: ${result.text.slice(0, 500)}`,
    );
  }
  return result.json;
}

async function signIn(email: string, password: string): Promise<Session> {
  const { accessToken } = await ok<{ accessToken: string }>(null, 'POST', '/auth/login', {
    email,
    password,
  });
  return { token: accessToken };
}

// --- Made-up places near Nyeri. Each run is moved a little, so plots from runs don't overlap. ----

type Position = [number, number];
const METRES_PER_DEGREE = 111_320;

function square(centre: Position, sideM: number) {
  const [lon, lat] = centre;
  const dLat = sideM / 2 / METRES_PER_DEGREE;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  const round = (value: number) => Number(value.toFixed(7));
  const ring: Position[] = [
    [round(lon - dLon), round(lat - dLat)],
    [round(lon + dLon), round(lat - dLat)],
    [round(lon + dLon), round(lat + dLat)],
    [round(lon - dLon), round(lat + dLat)],
  ];
  return { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/**
 * Times for the supply chain's steps, in order: the first 30 minutes ago, after the deliveries,
 * then 3 minutes apart, all in the past. The demo makes them within seconds, so without this the
 * origin page would show a lot being sent on before it was received.
 */
const nextStepAt = (() => {
  let next = 30;
  return () => {
    const at = minutesAgo(next);
    next -= 3;
    return at;
  };
})();

interface Lot {
  id: string;
  code: string;
  availableKg: string;
  dispatches: { id: string; dispatchedWeightKg: string }[];
}

async function run(): Promise<void> {
  if (!adminEmail) {
    throw new DemoError('Usage: demo <admin email> [--no-hedera] [--timeout-seconds 420]');
  }
  const tag = randomBytes(2).toString('hex').toUpperCase();
  const admin = await signIn(adminEmail, await readPassword('Admin password: '));
  say(`Demo ${tag}. Signed in as the platform admin.`);

  // 1. Who is involved: a cooperative, a mill, an exporter and an importer.
  const organisation = (type: string, name: string, county: string) =>
    ok<{ id: string }>(admin, 'POST', '/organisations', { type, name: `${name} ${tag}`, county });
  const coop = await organisation('cooperative', 'Demo Farmers Cooperative', 'Nyeri');
  const mill = await organisation('processor', 'Demo Coffee Mill', 'Nyeri');
  const exporter = await organisation('exporter', 'Demo Coffee Exporters', 'Nairobi');
  const importer = await organisation('importer', 'Demo Roasters', 'Hamburg');
  // Demo users get random passwords that are never shown. The admin can see everything they do.
  const person = async (role: string, organisationId: string, name: string) => {
    const email = `demo-${role.replace('_', '-')}-${tag.toLowerCase()}@example.test`;
    const password = randomBytes(18).toString('base64url');
    await ok(admin, 'POST', '/users', {
      role,
      organisationId,
      name: `${name} ${tag}`,
      email,
      password,
    });
    return signIn(email, password);
  };
  const manager = await person('coop_manager', coop.id, 'Demo Manager');
  const millStaff = await person('processor', mill.id, 'Demo Miller');
  const exportStaff = await person('exporter', exporter.id, 'Demo Exporter');
  const auditor = await person('auditor', importer.id, 'Demo Importer Auditor');
  say('1. Set up a cooperative, a mill, an exporter and an importer, each with a user.');

  // 2. Three farmers give consent and have their plots mapped. One plot is over 4 ha.
  const base: Position = [36.9 + randomInt(0, 900) / 10_000, -0.45 + randomInt(0, 900) / 10_000];
  const at = (east: number, north: number): Position => [
    base[0] + east / 1000,
    base[1] + north / 1000,
  ];
  const farmers: { id: string; plotId: string }[] = [];
  const plots = [
    { geometry: square(at(0, 0), 100), name: '1 ha' },
    { geometry: square(at(6, 0), 230), name: '5.3 ha, so it must be a polygon' },
    { geometry: square(at(12, 0), 70), name: '0.5 ha' },
  ];
  for (const [index, plot] of plots.entries()) {
    const farmer = await ok<{ id: string }>(manager, 'POST', '/farmers', {
      memberNumber: `DEMO-${tag}-${index + 1}`,
      fullName: `Demo Farmer ${index + 1}`,
      preferredLanguage: index === 1 ? 'en' : 'sw',
      consent: { textVersion: 'draft-0-en', channel: 'in_person', givenAt: minutesAgo(60) },
    });
    const mapped = await ok<{ id: string; areaHa: string }>(
      manager,
      'POST',
      `/farmers/${farmer.id}/plots`,
      {
        crop: 'coffee',
        captureMethod: 'drawn_polygon',
        geometry: plot.geometry,
        mockedLocation: false,
        capturedAt: minutesAgo(50),
      },
    );
    farmers.push({ id: farmer.id, plotId: mapped.id });
  }
  say('2. Registered 3 farmers with consent, and mapped their plots (1 ha, 5.3 ha and 0.5 ha).');

  // 3. They deliver coffee cherry.
  const deliveries: string[] = [];
  const weights = ['412.5', '380', '1210', '955.5', '260', '190.25'];
  for (const [index, weightKg] of weights.entries()) {
    const farmer = farmers[Math.floor(index / 2)];
    if (!farmer) continue;
    const delivery = await ok<{ id: string }>(manager, 'POST', '/deliveries', {
      farmerId: farmer.id,
      plotId: farmer.plotId,
      crop: 'coffee',
      weightKg,
      grade: 'Cherry A',
      deliveredAt: minutesAgo(40 - index),
      collectionPoint: 'Demo collection point',
    });
    deliveries.push(delivery.id);
  }
  const totalKg = weights.reduce((sum, weight) => sum + Number(weight), 0);
  say(`3. Recorded ${deliveries.length} deliveries of coffee cherry, ${totalKg} kg in all.`);

  // 4. The cooperative makes a lot and sends it to the mill.
  const cherry = await ok<Lot>(manager, 'POST', '/lots', { crop: 'coffee', productForm: 'cherry' });
  await ok(manager, 'POST', `/lots/${cherry.id}/inputs`, {
    inputs: deliveries.map((deliveryId) => ({ deliveryId })),
  });
  await ok(manager, 'POST', `/lots/${cherry.id}/close`);
  const received = await send(manager, millStaff, cherry, mill.id);
  say(`4. Lot ${cherry.code} closed and dispatched to the mill, which received it.`);

  // 5. The mill pulps it, and sends the parchment to the exporter, which mills it.
  const parchment = await transform(millStaff, received, 'pulping', 'parchment', 0.2);
  const atExporter = await send(millStaff, exportStaff, parchment, exporter.id);
  const green = await transform(exportStaff, atExporter, 'milling', 'green', 0.8);
  say(
    `5. Pulped into parchment lot ${parchment.code}, then milled by the exporter into green coffee lot ${green.code} (${green.availableKg} kg).`,
  );

  // 6. The exporter ships the green coffee to the importer.
  await send(exportStaff, null, green, importer.id);
  say(`6. Lot ${green.code} dispatched to the importer.`);

  // 7. The importer's auditor checks deforestation risk and downloads the EUDR files.
  const checks = await call<{ checks: { riskLevel: string }[]; notRun: { reason: string }[] }>(
    auditor,
    'POST',
    `/lots/${green.id}/compliance-checks`,
    {},
  );
  if (checks.status === 201) {
    const levels = checks.json.checks.map((check) => check.riskLevel.replace(/_/g, ' '));
    say(
      `7. Deforestation risk checks: ${levels.length} plots checked (${levels.join(', ') || 'none'})${checks.json.notRun.length ? `, ${checks.json.notRun.length} not run: ${checks.json.notRun[0]?.reason ?? ''}` : ''}. A risk assessment, not a statement of EUDR compliance.`,
    );
  } else {
    say(
      `7. Deforestation risk checks skipped: the compliance agent is not set up (HTTP ${checks.status}).`,
    );
  }
  const geojson = await call(auditor, 'GET', `/lots/${green.id}/eudr-geojson`);
  const problems =
    geojson.status === 200 ? validateEudrGeoJson(geojson.text) : [`HTTP ${geojson.status}`];
  if (problems.length > 0)
    throw new DemoError(`The EUDR GeoJSON file is not valid: ${problems.join('; ')}`);
  say('   The EUDR GeoJSON file has 3 plots and passes every check from the EC file description.');

  // 8. The cooperative pays farmer 1 on M-Pesa and records the receipt.
  const receipt = `DM${randomBytes(6).toString('hex').toUpperCase().slice(0, 8)}`;
  const payment = await ok<{ deliveryIds: string[]; verificationStatus: string }>(
    manager,
    'POST',
    '/payments',
    {
      farmerId: farmers[0]?.id,
      amountKes: '9450.00',
      mpesaReceiptCode: receipt,
      paidAt: new Date().toISOString(),
    },
  );
  say(
    `8. Recorded an M-Pesa payment (${receipt}) for ${payment.deliveryIds.length} deliveries. M-Pesa check: ${payment.verificationStatus}.`,
  );

  // 9. Every record is anchored on Hedera, and checked against the public mirror node.
  if (withHedera) await verifyOnHedera(green.code);
  else say('9. Skipped anchoring on Hedera (--no-hedera).');

  const metrics = await ok<{
    farmersWithConsent: number;
    kgByCrop: { coffee: string };
    events: number;
    eventsAnchored: number;
  }>(admin, 'GET', `/metrics?organisationId=${coop.id}`);
  say(
    `Done. The cooperative's metrics: ${metrics.farmersWithConsent} farmers with consent, ${metrics.kgByCrop.coffee} kg of coffee traced, ${metrics.eventsAnchored} of its ${metrics.events} records anchored so far.`,
  );
  process.stdout.write(
    `\nCheck it yourself:\n  ${WEB}/verify/lot/${green.code}\n  ${WEB}/o/${green.code}\n`,
  );
}

/** Dispatches a lot, and has the receiver take it in full. Returns the received lot. */
async function send(
  from: Session,
  to: Session | null,
  lot: Lot,
  toOrganisationId: string,
): Promise<Lot> {
  const sent = await ok<Lot>(from, 'POST', `/lots/${lot.id}/dispatch`, {
    toOrganisationId,
    dispatchedAt: nextStepAt(),
  });
  if (!to) return sent;
  const dispatch = sent.dispatches.at(-1);
  if (!dispatch) throw new DemoError('The dispatch was not recorded');
  return ok<Lot>(to, 'POST', `/dispatches/${dispatch.id}/receive`, {
    receivedWeightKg: dispatch.dispatchedWeightKg,
    receivedAt: nextStepAt(),
  });
}

/** Turns a whole lot into a new one, at the given yield, and closes the new lot. */
async function transform(
  session: Session,
  lot: Lot,
  step: string,
  productForm: string,
  yieldRatio: number,
): Promise<Lot> {
  const inputKg = Number(lot.availableKg);
  const result = await ok<{ outputs: { id: string }[] }>(session, 'POST', '/transformations', {
    process: step,
    performedAt: nextStepAt(),
    inputs: [{ lotId: lot.id, weightKg: inputKg.toFixed(3) }],
    outputs: [{ productForm, weightKg: (inputKg * yieldRatio).toFixed(3) }],
  });
  const output = result.outputs[0];
  if (!output) throw new DemoError('The transformation made no lot');
  return ok<Lot>(session, 'POST', `/lots/${output.id}/close`);
}

/** Waits until every record in the lot's history is anchored, then checks each one on Hedera. */
async function verifyOnHedera(lotCode: string): Promise<void> {
  const network = hederaNetworks.find((name) => name === process.env.HEDERA_NETWORK) ?? 'testnet';
  const publisher = hederaEntityId.safeParse(process.env.HEDERA_OPERATOR_ID);
  if (!publisher.success) {
    throw new DemoError(
      'HEDERA_OPERATOR_ID is not set, so nothing is anchored. Use --no-hedera to skip this step.',
    );
  }
  const mirror = (process.env.HEDERA_MIRROR_URL || PUBLIC_MIRROR_URLS[network]).replace(/\/+$/, '');
  say(`9. Waiting for the records to be anchored on Hedera ${network} and confirmed…`);

  const deadline = Date.now() + timeoutSeconds * 1000;
  let history: VerifiableLot;
  for (;;) {
    history = await ok<VerifiableLot>(null, 'GET', `/verify/lot/${lotCode}`);
    // Confirmed means the platform has read each batch back from the mirror node, as the
    // metrics count it.
    const waiting = history.events.filter((item) => item.anchor?.status !== 'confirmed').length;
    if (waiting === 0) break;
    if (Date.now() > deadline) {
      throw new DemoError(
        `${waiting} of ${history.events.length} records were still not anchored after ${timeoutSeconds} s`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }

  const messages = new Map<string, ReturnType<typeof parseMirrorTopicMessage>>();
  let verified = 0;
  for (const item of history.events) {
    const anchor = item.anchor;
    if (!anchor || anchor.sequenceNumber === null) continue;
    const url = mirrorTopicMessageUrl(mirror, anchor.topicId, anchor.sequenceNumber);
    if (!messages.has(url)) {
      // The mirror node can take a few seconds to have a new message.
      let message = null;
      for (let attempt = 0; attempt < 6 && !message; attempt += 1) {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        message = response.ok ? parseMirrorTopicMessage(await response.json()) : null;
        if (!message) await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      messages.set(url, message);
    }
    const result = verifyAnchoredEvent({
      requestedId: item.event.id,
      event: item.event,
      anchor: { ...anchor, sequenceNumber: anchor.sequenceNumber },
      message: messages.get(url) ?? null,
      settings: { network, publisherAccountId: publisher.data },
    });
    if (!result.ok) {
      const failed = result.checks
        .filter((check) => !check.ok)
        .map((check) => `${check.name}: ${check.reason}`);
      throw new DemoError(
        `Record ${item.event.id} (${item.event.type}) failed: ${failed.join(', ')}`,
      );
    }
    verified += 1;
  }
  const batches = new Set(history.events.map((item) => item.anchor?.batchId)).size;
  say(
    `   ✓ All ${verified} records in the lot's history match what Hedera recorded, in ${batches} batches, checked against ${new URL(mirror).host}.`,
  );
}

try {
  await run();
} catch (error) {
  process.stderr.write(`Demo failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
