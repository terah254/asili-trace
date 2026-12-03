# EPCIS mapping

`GET /lots/:id/epcis` returns a lot's whole history as a GS1 [EPCIS 2.0](https://ref.gs1.org/standards/epcis/) JSON-LD document (`application/ld+json`). The code is in [epcis.ts](../apps/api/src/epcis.ts). This page explains how our events become EPCIS events, as SPEC section 7.1 asks.

## Who can download it

Anyone who can see the lot: the organisation that made it, the one that holds it now, any organisation it was dispatched to, and admins. Everyone else gets the same 404 error as for a lot that doesn't exist.

The document goes back through every lot the lot came from, to the farmers' deliveries. An exporter therefore sees the cooperative's and processor's steps. That's the purpose of traceability, so the document leaves out anything that identifies a farmer (see [Personal data](#personal-data)).

## The document

```json
{
  "@context": "https://ref.gs1.org/standards/epcis/epcis-context.jsonld",
  "type": "EPCISDocument",
  "schemaVersion": "2.0",
  "creationDate": "2026-12-03T07:00:00.000Z",
  "epcisBody": { "eventList": [] }
}
```

Events are listed oldest first, in the order they were saved.

## Events

| Our event                 | EPCIS event           | Details                                                                                                                                      |
| ------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `delivery.recorded`       | `ObjectEvent`         | `action: ADD`, `bizStep: commissioning`, `disposition: active`. One quantity: the delivery's weight. `readPoint` is the plot's ID            |
| `lot.inputs_added`        | `TransformationEvent` | Deliveries, or weights taken from other lots, go into a lot. Inputs are the deliveries or source lots. The output is the lot, with the total |
| `transformation.recorded` | `TransformationEvent` | Processing, such as pulping or cracking. `transformationID` is our transformation's ID. Inputs and outputs are lots with their weights       |
| `dispatch.sent`           | `ObjectEvent`         | `action: OBSERVE`, `bizStep: shipping`, `disposition: in_transit`. The dispatched weight. `sourceList` and `destinationList` are the owners  |
| `dispatch.received`       | `ObjectEvent`         | `action: OBSERVE`, `bizStep: receiving`, `disposition: in_progress`. The received weight, with the same source and destination               |

Other events, such as flags, consent and settings, aren't supply chain events, so they're left out. A lot that's created or closed doesn't move any product, so `lot.created` and `lot.closed` are left out too.

### Fields every event has

- **`eventID`:** `urn:uuid:` followed by our event's ID. Every EPCIS event therefore matches one stored event and its SHA-256 hash. From Milestone 4, that hash can be checked against its Hedera anchor.
- **`eventTime`:** when it happened: the delivery, processing, dispatch or receipt time. For `lot.inputs_added`, it's when the inputs were saved.
- **`eventTimeZoneOffset`:** always `+03:00`. Kenya doesn't use daylight saving.
- **`bizLocation`:** `urn:uuid:` followed by the organisation's ID.

### Identifiers and quantities

- **IDs:** lots, deliveries, plots, transformations and organisations use `urn:uuid:` plus our own ID. EPCIS allows any URI. We don't have GS1 company prefixes, so we can't create GTINs, SGTINs or GLNs. If partners get GS1 numbers, they can be added without changing the events. `TODO(confirm-with-partner)`
- **Quantities:** every product is in a `quantityList` (or `inputQuantityList` and `outputQuantityList`), because bags of coffee cherry or nuts aren't individually labelled. `epcClass` is the lot's or delivery's ID, and `uom` is `KGM` (kilograms, from UN/CEFACT Recommendation 20). Our weights are stored to the gram as strings. EPCIS needs a JSON number, so the document converts them.
- **Parties:** `sourceList` and `destinationList` use the standard `owning_party` type, because a dispatch hands the lot to another organisation.

## Personal data

The document contains no names, phone numbers, national IDs, member numbers, farmer IDs or plot locations. The test checks this for a whole supply chain.

It does include record IDs: each delivery's ID and the ID of the plot it came from. Someone with access to our database could link those to a farmer, so treat the document as confidential business data, not public data. It's never put on a blockchain.

## Validation

The integration test ([epcis.test.ts](../apps/api/test/integration/epcis.test.ts)) builds a supply chain from cooperative to processor to exporter, then checks the exporter's document against GS1's EPCIS 2.0 JSON schema with [Ajv](https://ajv.js.org/) and `ajv-formats`.

GS1 hasn't given permission to copy its schema into this repository. The test downloads it from `https://ref.gs1.org/standards/epcis/epcis-json-schema.json` and checks its SHA-256 hash (`0f46ff69…ae210af`, version 2.0.1). It keeps a copy in `apps/api/test/.cache/`, which Git ignores. If GS1 changes the file, the test fails until someone reviews the new version and updates the hash.

The schema doesn't check everything in the standard. For example, it doesn't check that a `bizStep` makes sense for an `action`. The choices above follow the CBV 2.0 definitions.
