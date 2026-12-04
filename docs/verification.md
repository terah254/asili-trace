# Anchoring and verification

Every change in Asili Trace is saved as an event with a SHA-256 hash ([data-model.md](data-model.md#events-and-hashing)). Since Milestone 4, those hashes are anchored on Hedera, so anyone can check that a record hasn't changed since it was anchored, without an account and without trusting our server. This page explains how (SPEC sections 7.2 and 7.3).

## What goes on Hedera

The API gathers events into batches, builds a Merkle tree from their hashes, and posts one short message per batch to a topic on Hedera's Consensus Service:

```json
{
  "v": 1,
  "batch": "01939c5e-7a00-7000-8000-0000000000b0",
  "root": "…64 hex characters…",
  "n": 123,
  "from": "2026-12-04T07:00:00.000Z",
  "to": "2026-12-04T07:04:59.999Z"
}
```

- **Only this.** The batch ID, the Merkle root, the number of events and the times of the first and last events. No events, names, phone numbers, IDs, locations or record contents. Messages are always under 1,024 bytes.
- **Topics:** one per organisation and network, and one for platform events, such as adding an admin. A topic's memo is `Asili Trace anchors: ` followed by the organisation's ID, or `platform`.
- **Who can post:** each topic's submit key is our operator account's key, so nobody else can post to it. Topics have no admin key, so nobody, including us, can delete one or change its submit key.
- **Who pays:** our operator account (`HEDERA_OPERATOR_ID`) pays for every topic and message. The verifier uses this to tell our messages from anyone else's.

## The Merkle tree

The code is in [packages/shared/src/merkle.ts](../packages/shared/src/merkle.ts). The API and the browser both use it.

- **Leaves:** `SHA-256(0x00 || event hash)`, in the order the events were saved (time, then ID).
- **Nodes:** `SHA-256(0x01 || left || right)`. The different prefixes stop a leaf being passed off as a node (a second-preimage attack), as in RFC 6962.
- **Odd levels:** if a level has an odd number of nodes, the last one moves up to the next level unchanged.
- **Proofs:** a list of sibling hashes from the leaf up, each with the side it's on: `[{"side": "left", "hash": "…"}, …]`. A proof must also have the sides that its position and the batch's size imply, so it can't be passed off as belonging to another position.

The tests compare the code with test vectors from an independent Python implementation ([merkle_vectors.py](../packages/shared/test/fixtures/merkle_vectors.py)).

## The checks

`/verify/<event ID>` on the web app checks one record, `/verify/lot/<lot code>` checks every record in a lot's history, and `/o/<lot code>` is the page a lot's QR code opens. The browser fetches the record and its proof from our API, then runs four checks itself ([verify.ts](../packages/shared/src/verify.ts)):

| Check     | What the browser does                                                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contents  | Recomputes the record's hash: RFC 8785 canonical JSON, then SHA-256. It must match the hash our API gave, and be the record that was asked for                                |
| Batch     | Follows the proof from that hash to a root. The root and batch size must match the message on Hedera, not what our API says                                                   |
| Hedera    | Reads the message at the claimed topic and sequence number from Hedera's public mirror node. It must be an anchor message for the same batch, on the network this site checks |
| Publisher | The message must have been paid for by our operator account. The web server reads that account from its own settings, never from our API                                      |

A record passes only if all four checks pass. Changing one byte of a record changes its hash, so it fails the first two checks. An API that also changes the hash to match still fails the batch check, because the proof no longer leads to the root on Hedera. An API that points to a look-alike topic fails the publisher check, because only our account pays for our messages. The tests check each of these.

## What the verifier trusts

- **Hedera's mirror node.** The browser reads it directly. It's run by Hedera, and any other mirror node gives the same answers.
- **This site's settings:** the network and the operator account. Check them against what the project publishes.
- **The code the site sends to your browser.** If the web server itself were taken over, it could send code that lies. The code is open source, and anyone can run their own copy or check a record by hand.

## Checking a record by hand

1. Get the record, its proof and where it was anchored. `<api>` is the API's address:

   ```sh
   curl <api>/verify/<event ID>
   ```

2. Hash `event.payload` with RFC 8785 (JSON Canonicalization Scheme) and SHA-256. The result must equal `event.hash`.
3. Compute the leaf, `SHA-256(0x00 || hash bytes)`, then for each step of `anchor.proof`, `SHA-256(0x01 || sibling || current)` if the sibling is on the left, or `SHA-256(0x01 || current || sibling)` if it's on the right.
4. Read the message from Hedera's mirror node. For testnet:

   ```sh
   curl https://testnet.mirrornode.hedera.com/api/v1/topics/<anchor.topicId>/messages/<anchor.sequenceNumber>
   ```

   Decode its `message` field from base64. Its `root` must equal your result from step 3, its `batch` must equal `anchor.batchId`, and `payer_account_id` must be our operator account.

## Batch states

| State       | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| `pending`   | Made, not posted yet                                                     |
| `submitted` | Hedera accepted it and gave it a sequence number                         |
| `confirmed` | The mirror node has it, exactly as we posted it, paid for by our account |
| `failed`    | The last attempt failed. It will be tried again                          |

A batch's events and proofs never change. A batch that isn't confirmed 30 minutes after it was made raises an alert ([architecture.md](architecture.md#anchoring-on-hedera)). A record that isn't in a batch yet shows as "Not anchored yet".

## Limits

- **Completeness:** each record in a lot's history is checked, but the list of records comes from our API. The checks prove that each record shown is genuine. They can't prove that none were left out.
- **Testnet:** Milestone 4 uses Hedera's testnet. Hedera can reset its testnet, which removes its topics and messages, so testnet anchors are only for testing. Moving to mainnet is a setting, and needs the project owner's approval.
- **Switching networks** creates new topics. Batches are only posted on the network they were made for, so switch only when every batch is confirmed.
- **Language:** the pages are in English for now.

## Privacy

The public endpoints return event payloads, which have no readable personal data: personal fields are HMACs (SPEC section 6). They do include record IDs, such as a delivery's farmer and plot IDs, and business details, such as weights and grades. Nothing personal goes on Hedera. See [data-processing-register.md](data-processing-register.md).
