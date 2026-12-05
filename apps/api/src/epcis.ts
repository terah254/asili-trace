import type { Db, Tx } from './db.js';

// Maps a lot's history to GS1 EPCIS 2.0 JSON. See docs/epcis-mapping.md.
//
// Every EPCIS event comes from one of our own events, and its eventID is that event's urn:uuid,
// so each one can be matched to an anchored event hash (Milestone 4). Identifiers are urn:uuid
// values of our records. Nothing in the document names a farmer or gives an exact location.

export const EPCIS_CONTEXT = 'https://ref.gs1.org/standards/epcis/epcis-context.jsonld';

/** Kenya is always UTC+3, with no daylight saving. */
const KENYA_OFFSET = '+03:00';

const urn = (id: string) => `urn:uuid:${id}`;
const kilograms = (id: string, weightKg: string) => ({
  epcClass: urn(id),
  quantity: Number(weightKg),
  uom: 'KGM',
});

type EpcisEvent = Record<string, unknown>;

interface StoredEvent {
  id: string;
  type: string;
  organisationId: string | null;
  entityId: string;
  createdAt: Date;
  canonicalPayload: unknown;
}

interface Payload {
  data: Record<string, unknown>;
}

interface WeightedLot {
  lotId: string;
  weightKg: string;
}

/** The lot, every lot it came from, and every delivery in them, however far back. */
export async function lotGenealogy(db: Tx, lotId: string) {
  const lots = new Set<string>();
  const deliveries = new Set<string>();
  const transformations = new Set<string>();
  const queue = [lotId];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id || lots.has(id)) continue;
    lots.add(id);
    const inputs = await db.lotInput.findMany({ where: { lotId: id } });
    for (const input of inputs) {
      if (input.sourceDeliveryId) deliveries.add(input.sourceDeliveryId);
      if (input.sourceLotId) queue.push(input.sourceLotId);
    }
    const madeBy = await db.transformationOutput.findUnique({
      where: { lotId: id },
      include: { transformation: { include: { inputs: true } } },
    });
    if (madeBy) {
      transformations.add(madeBy.transformationId);
      queue.push(...madeBy.transformation.inputs.map((input) => input.lotId));
    }
  }
  const dispatches = await db.dispatch.findMany({
    where: { lotId: { in: [...lots] } },
    select: { id: true },
  });
  return { lots, deliveries, transformations, dispatches: dispatches.map(({ id }) => id) };
}

function toEpcisEvent(event: StoredEvent): EpcisEvent | null {
  const { data } = event.canonicalPayload as Payload;
  const common = {
    eventID: urn(event.id),
    eventTimeZoneOffset: KENYA_OFFSET,
    ...(event.organisationId ? { bizLocation: { id: urn(event.organisationId) } } : {}),
  };

  switch (event.type) {
    // A farmer's delivery: the crop enters the supply chain.
    case 'delivery.recorded':
      return {
        type: 'ObjectEvent',
        ...common,
        eventTime: data.deliveredAt,
        action: 'ADD',
        bizStep: 'commissioning',
        disposition: 'active',
        quantityList: [kilograms(event.entityId, String(data.weightKg))],
        readPoint: { id: urn(String(data.plotId)) },
      };

    // Deliveries or parts of other lots combined into a lot.
    case 'lot.inputs_added': {
      const inputs = data.inputs as { deliveryId?: string; lotId?: string; weightKg: string }[];
      const total = inputs.reduce((sum, { weightKg }) => sum + Number(weightKg), 0);
      return {
        type: 'TransformationEvent',
        ...common,
        eventTime: event.createdAt.toISOString(),
        inputQuantityList: inputs.map(({ deliveryId, lotId, weightKg }) =>
          kilograms(deliveryId ?? lotId ?? '', weightKg),
        ),
        outputQuantityList: [{ ...kilograms(event.entityId, '0'), quantity: total }],
      };
    }

    // Processing, such as milling or cracking.
    case 'transformation.recorded':
      return {
        type: 'TransformationEvent',
        ...common,
        eventTime: data.performedAt,
        transformationID: urn(event.entityId),
        inputQuantityList: (data.inputs as WeightedLot[]).map(({ lotId, weightKg }) =>
          kilograms(lotId, weightKg),
        ),
        outputQuantityList: (data.outputs as WeightedLot[]).map(({ lotId, weightKg }) =>
          kilograms(lotId, weightKg),
        ),
      };

    case 'dispatch.sent':
    case 'dispatch.received': {
      const sent = event.type === 'dispatch.sent';
      return {
        type: 'ObjectEvent',
        ...common,
        eventTime: sent ? data.dispatchedAt : data.receivedAt,
        action: 'OBSERVE',
        bizStep: sent ? 'shipping' : 'receiving',
        disposition: sent ? 'in_transit' : 'in_progress',
        quantityList: [
          kilograms(
            String(data.lotId),
            String(sent ? data.dispatchedWeightKg : data.receivedWeightKg),
          ),
        ],
        sourceList: [{ type: 'owning_party', source: urn(String(data.fromOrganisationId)) }],
        destinationList: [
          { type: 'owning_party', destination: urn(String(data.toOrganisationId)) },
        ],
      };
    }

    default:
      return null;
  }
}

/** An EPCISDocument with the lot's whole history, oldest event first. */
export async function buildLotEpcis(db: Db, lotId: string, now = new Date()) {
  const { lots, deliveries, transformations, dispatches } = await lotGenealogy(db, lotId);
  const events = await db.event.findMany({
    where: {
      OR: [
        { type: 'delivery.recorded', entityId: { in: [...deliveries] } },
        { type: 'lot.inputs_added', entityId: { in: [...lots] } },
        { type: 'transformation.recorded', entityId: { in: [...transformations] } },
        { type: { in: ['dispatch.sent', 'dispatch.received'] }, entityId: { in: dispatches } },
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  return {
    '@context': EPCIS_CONTEXT,
    type: 'EPCISDocument',
    schemaVersion: '2.0',
    creationDate: now.toISOString(),
    epcisBody: {
      eventList: events.flatMap((event) => {
        const mapped = toEpcisEvent(event);
        return mapped ? [mapped] : [];
      }),
    },
  };
}
