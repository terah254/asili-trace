import { randomInt } from 'node:crypto';
import type { MirrorTopicMessage } from '@asili-trace/shared';
import type { FastifyBaseLogger } from 'fastify';
import { vi } from 'vitest';
import type { Anchoring } from '../../src/anchoring.js';
import type { Db } from '../../src/db.js';
import type { HederaGateway, MirrorNode } from '../../src/hedera.js';

// Stand-ins for Hedera and its mirror node. Nothing in the tests talks to a real network.

export const OPERATOR = '0.0.1001';

interface PostedMessage {
  text: string;
  payerAccountId: string;
  consensusTimestamp: string;
}

/** Behaves like Hedera: topics get IDs, and messages get sequence numbers from 1. */
export class FakeHedera implements HederaGateway {
  readonly network = 'testnet' as const;
  readonly operatorAccountId = OPERATOR;
  readonly topics = new Map<string, { memo: string; messages: PostedMessage[] }>();
  /** How many of the next submissions fail, as if the account had run out of HBAR. */
  failNext = 0;

  async createTopic(memo: string) {
    // Random, because the tests share one database and topic IDs are unique.
    const topicId = `0.0.${randomInt(1_000_000, 2_000_000_000)}`;
    this.topics.set(topicId, { memo, messages: [] });
    return { topicId };
  }

  async submitMessage(topicId: string, message: string) {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw Object.assign(new Error('receipt for transaction contained error status'), {
        name: 'ReceiptStatusError',
        status: 'INSUFFICIENT_PAYER_BALANCE',
      });
    }
    // A real network keeps topics between workers, so an earlier test's topic is fine here.
    const topic = this.topics.get(topicId) ?? { memo: '', messages: [] };
    this.topics.set(topicId, topic);
    const seconds = 1_796_000_000 + randomInt(1_000_000);
    topic.messages.push({
      text: message,
      payerAccountId: OPERATOR,
      consensusTimestamp: `${seconds}.${String(randomInt(1e9)).padStart(9, '0')}`,
    });
    return {
      transactionId: `${OPERATOR}@${seconds}.000000000`,
      sequenceNumber: topic.messages.length,
    };
  }

  close() {}

  /** Posts a message as if someone else paid for it. */
  postAsSomeoneElse(topicId: string, text: string) {
    this.topics.get(topicId)?.messages.push({
      text,
      payerAccountId: '0.0.666',
      consensusTimestamp: '1796000000.000000001',
    });
  }
}

/** Reads FakeHedera's messages, as a mirror node would. */
export class FakeMirror implements MirrorNode {
  /** True while the mirror node hasn't caught up yet. */
  lagging = false;

  constructor(private readonly hedera: FakeHedera) {}

  async getTopicMessage(topicId: string, sequenceNumber: number) {
    if (this.lagging) return null;
    return this.message(topicId, sequenceNumber);
  }

  /** What a browser would get from the mirror node. */
  message(topicId: string, sequenceNumber: number): MirrorTopicMessage | null {
    const posted = this.hedera.topics.get(topicId)?.messages[sequenceNumber - 1];
    return posted
      ? {
          consensusTimestamp: posted.consensusTimestamp,
          payerAccountId: posted.payerAccountId,
          sequenceNumber,
          topicId,
          text: posted.text,
        }
      : null;
  }
}

/** A logger that records what it was given. */
export function recordingLogger() {
  const log = {
    level: 'info',
    fatal: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    silent: vi.fn(),
    child: () => log,
  };
  return log;
}

/** Anchoring limited to the given owners (organisation IDs, or null for the platform). */
export function fakeAnchoring(db: Db, owners: readonly (string | null)[]) {
  const hedera = new FakeHedera();
  const mirror = new FakeMirror(hedera);
  const log = recordingLogger();
  const anchoring: Anchoring = {
    db,
    gateway: hedera,
    mirror,
    log: log as unknown as FastifyBaseLogger,
    owners,
  };
  return { anchoring, hedera, mirror, log };
}

/** A time after every event made so far has settled. */
export const settled = () => new Date(Date.now() + 60_000);
