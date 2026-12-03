import {
  giveConsentSchema,
  registerFarmerSchema,
  updateFarmerSchema,
  withdrawConsentSchema,
  type JsonValue,
} from '@asili-trace/shared';
import type { FastifyInstance } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { actorOf, cooperativeOf, sourceOf, type Actor } from '../auth/access.js';
import { recordChange } from '../changes.js';
import { giveConsent, withdrawConsent } from '../consent.js';
import type { AppContext } from '../context.js';
import { lockForCheck, type Tx } from '../db.js';
import { notFound } from '../errors.js';
import { raiseFlags, type FlagInput } from '../flags.js';
import { runOnce } from '../idempotency.js';
import type { Farmer, Gender, Language } from '../generated/prisma/client.js';
import type { Privacy } from '../privacy.js';
import { COOP_READERS, COOP_STAFF, idParam, pageQuery } from './common.js';

/** A farmer's details in readable form. */
interface FarmerDetails {
  memberNumber: string;
  fullName: string;
  phone: string | null;
  nationalId: string | null;
  gender: Gender | null;
  /** Not personal enough to encrypt, but left out of events like gender. */
  preferredLanguage: Language;
}

/** Limits a query to the user's own cooperative. Admins can read all of them. */
export function farmerScope(actor: Actor): { cooperativeId?: string } {
  return actor.role === 'admin' ? {} : { cooperativeId: cooperativeOf(actor) };
}

/** Finds a farmer the user has access to. Otherwise, returns the same error as a missing one. */
export async function findFarmer(tx: Tx, actor: Actor, id: string): Promise<Farmer> {
  const farmer = await tx.farmer.findFirst({ where: { ...farmerScope(actor), id } });
  if (!farmer) throw notFound();
  return farmer;
}

const fieldContext = (id: string, field: string) => `farmer:${id}:${field}`;

function encryptDetails(privacy: Privacy, id: string, details: FarmerDetails) {
  const { fullName, phone, nationalId } = details;
  return {
    memberNumber: details.memberNumber,
    fullNameEncrypted: privacy.encrypt(fullName, fieldContext(id, 'full_name')),
    phoneEncrypted: phone === null ? null : privacy.encrypt(phone, fieldContext(id, 'phone')),
    nationalIdEncrypted:
      nationalId === null ? null : privacy.encrypt(nationalId, fieldContext(id, 'national_id')),
    phoneHmac: phone === null ? null : privacy.hmac(phone),
    nationalIdHmac: nationalId === null ? null : privacy.hmac(nationalId),
    gender: details.gender,
    preferredLanguage: details.preferredLanguage,
  };
}

function decryptDetails(privacy: Privacy, farmer: Farmer): FarmerDetails {
  const { id, phoneEncrypted, nationalIdEncrypted } = farmer;
  return {
    memberNumber: farmer.memberNumber,
    fullName: privacy.decrypt(farmer.fullNameEncrypted, fieldContext(id, 'full_name')),
    phone:
      phoneEncrypted === null ? null : privacy.decrypt(phoneEncrypted, fieldContext(id, 'phone')),
    nationalId:
      nationalIdEncrypted === null
        ? null
        : privacy.decrypt(nationalIdEncrypted, fieldContext(id, 'national_id')),
    gender: farmer.gender,
    preferredLanguage: farmer.preferredLanguage,
  };
}

/**
 * Event details, with each personal field replaced by its HMAC. Gender is left out because it has
 * so few values that matching HMACs would group farmers by gender.
 */
function eventData(privacy: Privacy, details: FarmerDetails): Record<string, JsonValue> {
  const { phone, nationalId } = details;
  return {
    memberNumberHmac: privacy.hmac(details.memberNumber),
    fullNameHmac: privacy.hmac(details.fullName),
    phoneHmac: phone === null ? null : privacy.hmac(phone),
    nationalIdHmac: nationalId === null ? null : privacy.hmac(nationalId),
  };
}

/** Adds gender for the audit log. That's safe because it only stores a hash of the whole record. */
function auditState(privacy: Privacy, details: FarmerDetails): Record<string, JsonValue> {
  const { gender } = details;
  return {
    ...eventData(privacy, details),
    genderHmac: gender === null ? null : privacy.hmac(gender),
    preferredLanguage: details.preferredLanguage,
  };
}

/**
 * Looks for other farmers with the same phone or national ID, in any cooperative. Call it while
 * holding the 'farmers' lock, so duplicates registered at the same time are found.
 */
async function findDuplicates(
  tx: Tx,
  farmer: Pick<Farmer, 'id' | 'cooperativeId'>,
  hmacs: { phoneHmac?: string | null; nationalIdHmac?: string | null },
): Promise<FlagInput[]> {
  const checks = [
    {
      rule: 'duplicate_phone',
      severity: 'medium', // Families often share a phone.
      label: 'phone number',
      match: hmacs.phoneHmac ? { phoneHmac: hmacs.phoneHmac } : null,
    },
    {
      rule: 'duplicate_national_id',
      severity: 'high',
      label: 'national ID',
      match: hmacs.nationalIdHmac ? { nationalIdHmac: hmacs.nationalIdHmac } : null,
    },
  ] as const;

  const flags: FlagInput[] = [];
  for (const { rule, severity, label, match } of checks) {
    if (!match) continue;
    const found = await tx.farmer.findFirst({ where: { ...match, NOT: { id: farmer.id } } });
    // The message doesn't say which farmer or cooperative, because it may be a different one.
    if (found) flags.push({ rule, severity, message: `Another farmer has the same ${label}` });
  }
  return flags;
}

export function registerFarmerRoutes(app: FastifyInstance, { db, privacy }: AppContext): void {
  const readOptions = { config: { access: COOP_READERS } };
  const writeOptions = { config: { access: COOP_STAFF } };

  async function farmerResponse(tx: Tx, farmer: Farmer) {
    // One at a time, because a transaction only has one database connection.
    const consents = await tx.consent.findMany({
      where: { farmerId: farmer.id },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        textVersion: true,
        channel: true,
        givenAt: true,
        withdrawnAt: true,
        withdrawalChannel: true,
      },
    });
    const flags = await tx.flag.findMany({
      where: { entityType: 'farmer', entityId: farmer.id },
      orderBy: { id: 'asc' },
      select: { id: true, rule: true, severity: true, message: true, status: true },
    });
    return {
      id: farmer.id,
      cooperativeId: farmer.cooperativeId,
      ...decryptDetails(privacy, farmer),
      hasActiveConsent: consents.some((consent) => consent.withdrawnAt === null),
      consents,
      flags,
      createdAt: farmer.createdAt,
      updatedAt: farmer.updatedAt,
    };
  }

  /** Registers a farmer together with their consent, so neither is saved without the other. */
  app.post('/farmers', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const source = sourceOf(request);
    const { consent, ...body } = registerFarmerSchema.parse(request.body);
    const details: FarmerDetails = {
      memberNumber: body.memberNumber,
      fullName: body.fullName,
      phone: body.phone ?? null,
      nationalId: body.nationalId ?? null,
      gender: body.gender ?? null,
      preferredLanguage: body.preferredLanguage ?? 'sw',
    };

    const response = await db.$transaction(async (tx) => {
      const { entityId } = await runOnce(tx, request, reply, 'POST /farmers', async () => {
        await lockForCheck(tx, 'farmers');
        const id = body.id ?? uuidv7();
        const farmer = await tx.farmer.create({
          data: {
            id,
            cooperativeId: cooperativeOf(actor),
            ...encryptDetails(privacy, id, details),
            createdById: actor.userId,
          },
        });
        await recordChange(tx, source, {
          action: 'farmer.registered',
          entity: { type: 'farmer', id },
          organisationId: farmer.cooperativeId,
          after: auditState(privacy, details),
          data: eventData(privacy, details),
        });
        await giveConsent(tx, source, farmer, consent);
        const flags = await findDuplicates(tx, farmer, farmer);
        await raiseFlags(tx, source, { type: 'farmer', id }, farmer.cooperativeId, flags);
        return id;
      });
      return farmerResponse(tx, await findFarmer(tx, actor, entityId));
    });
    return reply.code(201).send(response);
  });

  /** The exact consent wording, so clerks can read it aloud before recording consent. */
  app.get('/consent-texts', readOptions, async () => ({
    items: await db.consentText.findMany({
      orderBy: { version: 'asc' },
      select: { version: true, language: true, body: true, createdAt: true },
    }),
  }));

  /** Only includes the details needed to find a farmer in the list. */
  app.get('/farmers', readOptions, async (request) => {
    const { where, page } = pageQuery(request);
    const farmers = await db.farmer.findMany({
      where: { ...where, ...farmerScope(actorOf(request)) },
      ...page,
      include: { consents: { where: { withdrawnAt: null }, select: { id: true } } },
    });
    return {
      items: farmers.map((farmer) => ({
        id: farmer.id,
        cooperativeId: farmer.cooperativeId,
        memberNumber: farmer.memberNumber,
        fullName: decryptDetails(privacy, farmer).fullName,
        hasActiveConsent: farmer.consents.length > 0,
      })),
    };
  });

  /** Everything held about a farmer. Plots and deliveries have their own endpoints. */
  app.get('/farmers/:id', readOptions, async (request) =>
    farmerResponse(db, await findFarmer(db, actorOf(request), idParam(request))),
  );

  /** Corrects a farmer's details. This still works after consent is withdrawn. */
  app.patch('/farmers/:id', writeOptions, async (request) => {
    const actor = actorOf(request);
    const source = sourceOf(request);
    const id = idParam(request);
    const body = updateFarmerSchema.parse(request.body);

    return db.$transaction(async (tx) => {
      await lockForCheck(tx, 'farmers');
      const current = await findFarmer(tx, actor, id);
      const before = decryptDetails(privacy, current);
      const after: FarmerDetails = {
        memberNumber: body.memberNumber ?? before.memberNumber,
        fullName: body.fullName ?? before.fullName,
        phone: body.phone === undefined ? before.phone : body.phone,
        nationalId: body.nationalId === undefined ? before.nationalId : body.nationalId,
        gender: body.gender === undefined ? before.gender : body.gender,
        preferredLanguage: body.preferredLanguage ?? before.preferredLanguage,
      };
      const fields = Object.keys(after) as (keyof FarmerDetails)[];
      const changed = fields.filter((field) => before[field] !== after[field]);
      if (changed.length === 0) return farmerResponse(tx, current);

      const farmer = await tx.farmer.update({
        where: { id },
        data: encryptDetails(privacy, id, after),
      });
      await recordChange(tx, source, {
        action: 'farmer.updated',
        entity: { type: 'farmer', id },
        organisationId: farmer.cooperativeId,
        before: auditState(privacy, before),
        after: auditState(privacy, after),
        data: { ...eventData(privacy, after), changed },
      });
      const flags = await findDuplicates(tx, farmer, {
        ...(changed.includes('phone') ? { phoneHmac: farmer.phoneHmac } : {}),
        ...(changed.includes('nationalId') ? { nationalIdHmac: farmer.nationalIdHmac } : {}),
      });
      await raiseFlags(tx, source, { type: 'farmer', id }, farmer.cooperativeId, flags);
      return farmerResponse(tx, farmer);
    });
  });

  app.post('/farmers/:id/consents', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const body = giveConsentSchema.parse(request.body);
    const response = await db.$transaction(async (tx) => {
      const operation = 'POST /farmers/:id/consents';
      const { entityId } = await runOnce(tx, request, reply, operation, async () => {
        const farmer = await findFarmer(tx, actor, idParam(request));
        await giveConsent(tx, sourceOf(request), farmer, body);
        return farmer.id;
      });
      return farmerResponse(tx, await findFarmer(tx, actor, entityId));
    });
    return reply.code(201).send(response);
  });

  /** Staff record this when a farmer asks. Farmers can do it by USSD from Milestone 3. */
  app.post('/farmers/:id/consents/withdraw', writeOptions, async (request, reply) => {
    const actor = actorOf(request);
    const { channel } = withdrawConsentSchema.parse(request.body);
    return db.$transaction(async (tx) => {
      const operation = 'POST /farmers/:id/consents/withdraw';
      const { entityId } = await runOnce(tx, request, reply, operation, async () => {
        const farmer = await findFarmer(tx, actor, idParam(request));
        await withdrawConsent(tx, sourceOf(request), farmer, channel);
        return farmer.id;
      });
      return farmerResponse(tx, await findFarmer(tx, actor, entityId));
    });
  });
}
