import { formatAnchorMessage } from '@asili-trace/shared';
import { PrivateKey } from '@hiero-ledger/sdk';
import { describe, expect, it } from 'vitest';
import { retryDelayMs } from '../src/anchoring.js';
import { loadConfig } from '../src/config.js';
import { errorCode, hieroGateway, mirrorNode } from '../src/hedera.js';
import { testConfig, testEnv } from './support.js';

describe('Hedera settings', () => {
  it('default to testnet, with anchoring off', () => {
    expect(testConfig()).toMatchObject({
      HEDERA_NETWORK: 'testnet',
      ANCHOR_INTERVAL_SECONDS: 300,
    });
    expect(testConfig().HEDERA_OPERATOR_ID).toBeUndefined();
    expect(hieroGateway(testConfig())).toBeNull();
  });

  it('need both the operator account and its key', () => {
    expect(() => testConfig({ HEDERA_OPERATOR_ID: '0.0.1001' })).toThrow('HEDERA_OPERATOR_KEY');
    expect(() => testConfig({ HEDERA_OPERATOR_KEY: `30${'ab'.repeat(40)}` })).toThrow(
      'HEDERA_OPERATOR_ID',
    );
  });

  it.each([
    ['HEDERA_NETWORK', 'previewnet'],
    ['HEDERA_OPERATOR_ID', '0.0.abc'],
    ['HEDERA_MIRROR_URL', 'ftp://mirror.example.org'],
    ['ANCHOR_INTERVAL_SECONDS', '5'],
  ])('reject a bad %s', (name, value) => {
    expect(() => loadConfig(testEnv({ [name]: value }))).toThrow(name);
  });

  it('reject a key that is not DER-encoded hex, without printing it', () => {
    const key = PrivateKey.generateED25519().toStringRaw(); // Raw hex has no DER header.
    expect(() =>
      loadConfig(testEnv({ HEDERA_OPERATOR_ID: '0.0.1001', HEDERA_OPERATOR_KEY: key })),
    ).toThrow(/^Invalid environment variables: HEDERA_OPERATOR_KEY$/);
  });
});

describe('hieroGateway', () => {
  it('connects as the operator with a DER-encoded key', () => {
    for (const key of [PrivateKey.generateED25519(), PrivateKey.generateECDSA()]) {
      const gateway = hieroGateway(
        testConfig({ HEDERA_OPERATOR_ID: '0.0.1001', HEDERA_OPERATOR_KEY: key.toStringDer() }),
      );
      expect(gateway).toMatchObject({ network: 'testnet', operatorAccountId: '0.0.1001' });
      gateway?.close();
    }
  });

  it('says a key is unreadable without printing it', () => {
    const unreadable = `30${'00'.repeat(47)}`;
    expect(() =>
      hieroGateway(testConfig({ HEDERA_OPERATOR_ID: '0.0.1001', HEDERA_OPERATOR_KEY: unreadable })),
    ).toThrow(/^HEDERA_OPERATOR_KEY is not a DER-encoded private key$/);
  });
});

describe('mirrorNode', () => {
  const text = formatAnchorMessage({
    v: 1,
    batch: '01939c5e-7a00-7000-8000-0000000000b0',
    root: 'ab'.repeat(32),
    n: 3,
    from: '2026-12-04T07:00:00.000Z',
    to: '2026-12-04T07:01:00.000Z',
  });
  const body = {
    consensus_timestamp: '1796375061.123456789',
    message: Buffer.from(text).toString('base64'),
    payer_account_id: '0.0.1001',
    running_hash: 'cnVubmluZ19oYXNo',
    running_hash_version: 3,
    sequence_number: 7,
    topic_id: '0.0.2002',
  };

  function fakeFetch(status: number, json: unknown) {
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(json), { status });
    };
    return { urls, fetchImpl };
  }

  it('reads a topic message from Hedera’s public mirror node for the network', async () => {
    const { urls, fetchImpl } = fakeFetch(200, body);
    const mirror = mirrorNode(testConfig(), fetchImpl);
    expect(await mirror.getTopicMessage('0.0.2002', 7)).toEqual({
      consensusTimestamp: '1796375061.123456789',
      payerAccountId: '0.0.1001',
      sequenceNumber: 7,
      topicId: '0.0.2002',
      text,
    });
    expect(urls).toEqual([
      'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.2002/messages/7',
    ]);
  });

  it('can use another mirror node', async () => {
    const { urls, fetchImpl } = fakeFetch(200, body);
    const config = testConfig({ HEDERA_MIRROR_URL: 'https://mirror.example.org/' });
    await mirrorNode(config, fetchImpl).getTopicMessage('0.0.2002', 7);
    expect(urls).toEqual(['https://mirror.example.org/api/v1/topics/0.0.2002/messages/7']);
  });

  it('returns null while the mirror node does not have the message yet', async () => {
    const { fetchImpl } = fakeFetch(404, { _status: { messages: [{ message: 'Not found' }] } });
    expect(await mirrorNode(testConfig(), fetchImpl).getTopicMessage('0.0.2002', 7)).toBeNull();
  });

  it('fails on errors and unexpected answers', async () => {
    const failing = mirrorNode(testConfig(), fakeFetch(503, {}).fetchImpl);
    await expect(failing.getTopicMessage('0.0.2002', 7)).rejects.toThrow('HTTP 503');
    const odd = mirrorNode(testConfig(), fakeFetch(200, { ...body, message: 42 }).fetchImpl);
    await expect(odd.getTopicMessage('0.0.2002', 7)).rejects.toThrow('unexpected');
  });
});

describe('errorCode', () => {
  it('keeps the error name and Hedera status, never the message', () => {
    const error = Object.assign(new Error('secret details'), {
      name: 'ReceiptStatusError',
      status: 'INSUFFICIENT_PAYER_BALANCE',
    });
    expect(errorCode(error)).toBe('ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE');
    expect(errorCode(new TypeError('secret details'))).toBe('TypeError');
    expect(errorCode('a string')).toBe('UnknownError');
  });
});

describe('retryDelayMs', () => {
  it('doubles from 30 seconds up to 30 minutes', () => {
    expect([1, 2, 3, 4, 7, 20].map(retryDelayMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 1_800_000, 1_800_000,
    ]);
  });
});
