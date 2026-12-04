import { describe, expect, it } from 'vitest';
import {
  consensusTimestampToIso,
  formatAnchorMessage,
  mirrorTopicMessageUrl,
  parseAnchorMessage,
  parseMirrorTopicMessage,
  type AnchorMessage,
} from '../src/index.js';

const message: AnchorMessage = {
  v: 1,
  batch: '01939c5e-7a00-7000-8000-0000000000aa',
  root: 'ab'.repeat(32),
  n: 123,
  from: '2026-12-04T07:00:00.000Z',
  to: '2026-12-04T07:04:59.999Z',
};

describe('anchor messages', () => {
  it('are compact JSON with the keys in a fixed order', () => {
    const reordered = Object.fromEntries(Object.entries(message).reverse()) as AnchorMessage;
    const text = formatAnchorMessage(reordered);
    expect(text).toBe(
      `{"v":1,"batch":"${message.batch}","root":"${message.root}","n":123,"from":"2026-12-04T07:00:00.000Z","to":"2026-12-04T07:04:59.999Z"}`,
    );
    expect(new TextEncoder().encode(text).length).toBeLessThan(1024);
  });

  it('can be read back', () => {
    expect(parseAnchorMessage(formatAnchorMessage(message))).toEqual(message);
  });

  it.each([
    ['an uppercase root', { root: 'AB'.repeat(32) }],
    ['an empty batch', { n: 0 }],
    ['a batch ID that is not a UUID', { batch: 'batch-1' }],
    ['a time without milliseconds', { from: '2026-12-04T07:00:00Z' }],
    ['a newer version', { v: 2 }],
  ])('refuse %s', (_name, change) => {
    expect(() => formatAnchorMessage({ ...message, ...change } as AnchorMessage)).toThrow();
  });

  it.each([
    ['text that is not JSON', 'hello'],
    ['an extra field', JSON.stringify({ ...message, farmer: 'Synthetic Farmer' })],
    ['a missing field', JSON.stringify({ ...message, root: undefined })],
  ])('are not read from %s', (_name, text) => {
    expect(parseAnchorMessage(text)).toBeNull();
  });
});

describe('mirror node topic messages', () => {
  const response = {
    chunk_info: null,
    consensus_timestamp: '1796375061.123456789',
    message: Buffer.from(formatAnchorMessage(message)).toString('base64'),
    payer_account_id: '0.0.1001',
    running_hash: 'cnVubmluZ19oYXNo',
    running_hash_version: 3,
    sequence_number: 7,
    topic_id: '0.0.2002',
  };

  it('are read and decoded', () => {
    expect(parseMirrorTopicMessage(response)).toEqual({
      consensusTimestamp: '1796375061.123456789',
      payerAccountId: '0.0.1001',
      sequenceNumber: 7,
      topicId: '0.0.2002',
      text: formatAnchorMessage(message),
    });
  });

  it.each([
    ['a missing message', { message: undefined }],
    ['a message that is not base64', { message: '%%%' }],
    ['a message that is not UTF-8', { message: Buffer.from([0xff, 0xfe]).toString('base64') }],
    ['a malformed account', { payer_account_id: 'alice' }],
    ['a malformed timestamp', { consensus_timestamp: '1796375061' }],
  ])('are rejected with %s', (_name, change) => {
    expect(parseMirrorTopicMessage({ ...response, ...change })).toBeNull();
  });

  it('have addresses built from the topic and sequence number', () => {
    expect(mirrorTopicMessageUrl('https://testnet.mirrornode.hedera.com/', '0.0.2002', 7)).toBe(
      'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.2002/messages/7',
    );
  });

  it('give consensus times in UTC', () => {
    expect(consensusTimestampToIso('1796375061.123456789')).toBe('2026-12-04T09:04:21.123Z');
  });
});
