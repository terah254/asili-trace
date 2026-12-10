import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { recordChange, type ChangeSource } from './changes.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { errorCode } from './errors.js';
import { raiseFlags } from './flags.js';
import type { Payment, Prisma } from './generated/prisma/client.js';

// Checks recorded payments with M-Pesa Daraja's Transaction Status API (SPEC section 7.9),
// following Safaricom's documentation at developer.safaricom.co.ke/apis/TransactionStatus and
// /apis/Authorization. The API is asynchronous: the request is accepted, and the answer is posted
// later to the ResultURL. Without Daraja settings, payments stay "unverified". Nothing here can
// move money: Transaction Status only reads.

const BASE_URLS = {
  sandbox: 'https://sandbox.safaricom.co.ke',
  production: 'https://api.safaricom.co.ke',
} as const;

/** Each payment is asked about at most this many times, an hour apart. */
export const MAX_VERIFICATION_ATTEMPTS = 3;

type DarajaKey =
  | 'MPESA_ENV'
  | 'MPESA_CONSUMER_KEY'
  | 'MPESA_CONSUMER_SECRET'
  | 'MPESA_SHORTCODE'
  | 'MPESA_INITIATOR_NAME'
  | 'MPESA_SECURITY_CREDENTIAL'
  | 'MPESA_CALLBACK_URL'
  | 'MPESA_CALLBACK_SECRET';
export type DarajaConfig = { readonly [K in DarajaKey]: NonNullable<Config[K]> };

/** Daraja's settings, if all of them are set. The config check refuses some but not all. */
export function darajaConfig(config: Config): DarajaConfig | null {
  const {
    MPESA_CONSUMER_KEY,
    MPESA_CONSUMER_SECRET,
    MPESA_SHORTCODE,
    MPESA_INITIATOR_NAME,
    MPESA_SECURITY_CREDENTIAL,
    MPESA_CALLBACK_URL,
    MPESA_CALLBACK_SECRET,
  } = config;
  if (
    !MPESA_CONSUMER_KEY ||
    !MPESA_CONSUMER_SECRET ||
    !MPESA_SHORTCODE ||
    !MPESA_INITIATOR_NAME ||
    !MPESA_SECURITY_CREDENTIAL ||
    !MPESA_CALLBACK_URL ||
    !MPESA_CALLBACK_SECRET
  ) {
    return null;
  }
  return {
    MPESA_ENV: config.MPESA_ENV,
    MPESA_CONSUMER_KEY,
    MPESA_CONSUMER_SECRET,
    MPESA_SHORTCODE,
    MPESA_INITIATOR_NAME,
    MPESA_SECURITY_CREDENTIAL,
    MPESA_CALLBACK_URL,
    MPESA_CALLBACK_SECRET,
  };
}

/** Where Daraja posts results and timeouts. The secret is in the path, as for Africa's Talking. */
export function callbackUrls(config: DarajaConfig) {
  const base = `${config.MPESA_CALLBACK_URL.replace(/\/+$/, '')}/webhooks/mpesa/${config.MPESA_CALLBACK_SECRET.toString('base64url')}`;
  return {
    result: `${base}/transaction-status/result`,
    timeout: `${base}/transaction-status/timeout`,
  };
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive(),
});

const acceptedSchema = z.object({
  OriginatorConversationID: z.string().min(1).max(100),
  ConversationID: z.string().min(1).max(100),
  ResponseCode: z.coerce.string(),
  ResponseDescription: z.string().max(500).optional(),
});

export interface TransactionStatusRequest {
  readonly originatorConversationId: string;
  readonly conversationId: string;
}

export interface Daraja {
  /** Asks for a transaction's status. The answer comes later, to the ResultURL. */
  queryTransactionStatus(receiptCode: string): Promise<TransactionStatusRequest>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function darajaClient(config: DarajaConfig, fetchImpl: Fetch = fetch): Daraja {
  const base = BASE_URLS[config.MPESA_ENV];
  let token: { value: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt > Date.now()) return token.value;
    const basic = Buffer.from(
      `${config.MPESA_CONSUMER_KEY}:${config.MPESA_CONSUMER_SECRET}`,
    ).toString('base64');
    const response = await fetchImpl(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
      method: 'GET',
      headers: { authorization: `Basic ${basic}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Daraja's token request returned HTTP ${response.status}`);
    const parsed = tokenSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error("Daraja's token answer was unexpected");
    // A minute early, so a token never expires mid-request.
    token = {
      value: parsed.data.access_token,
      expiresAt: Date.now() + (parsed.data.expires_in - 60) * 1000,
    };
    return token.value;
  }

  return {
    async queryTransactionStatus(receiptCode) {
      const urls = callbackUrls(config);
      const response = await fetchImpl(`${base}/mpesa/transactionstatus/v1/query`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          Initiator: config.MPESA_INITIATOR_NAME,
          SecurityCredential: config.MPESA_SECURITY_CREDENTIAL,
          CommandID: 'TransactionStatusQuery',
          TransactionID: receiptCode,
          PartyA: config.MPESA_SHORTCODE,
          IdentifierType: '4',
          ResultURL: urls.result,
          QueueTimeOutURL: urls.timeout,
          Remarks: 'Asili Trace payment check',
          Occasion: 'Payment check',
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Daraja returned HTTP ${response.status}`);
      const parsed = acceptedSchema.safeParse(await response.json());
      if (!parsed.success || parsed.data.ResponseCode !== '0') {
        throw new Error('Daraja did not accept the request');
      }
      return {
        originatorConversationId: parsed.data.OriginatorConversationID,
        conversationId: parsed.data.ConversationID,
      };
    },
  };
}

const PLATFORM: ChangeSource = { userId: null, deviceId: null, requestId: null };

/**
 * Asks Daraja about payments that aren't verified yet: new ones, and ones with no answer after
 * an hour, up to MAX_VERIFICATION_ATTEMPTS times. Returns how many it asked about.
 */
export async function requestDueVerifications(
  db: Db,
  daraja: Daraja,
  log: FastifyBaseLogger,
  options: { readonly limit?: number; readonly only?: readonly string[] } = {},
): Promise<number> {
  const due = await db.payment.findMany({
    where: {
      verificationStatus: { in: ['unverified', 'pending'] },
      verificationAttempts: { lt: MAX_VERIFICATION_ATTEMPTS },
      OR: [
        { verificationRequestedAt: null },
        { verificationRequestedAt: { lt: new Date(Date.now() - 3600_000) } },
      ],
      ...(options.only ? { id: { in: [...options.only] } } : {}),
    },
    orderBy: { createdAt: 'asc' },
    take: options.limit ?? 10,
  });
  let asked = 0;
  for (const payment of due) {
    // Claims the payment first, so two API processes don't both ask.
    const claimed = await db.payment.updateMany({
      where: { id: payment.id, verificationAttempts: payment.verificationAttempts },
      data: {
        verificationAttempts: { increment: 1 },
        verificationRequestedAt: new Date(),
      },
    });
    if (claimed.count !== 1) continue;
    try {
      const request = await daraja.queryTransactionStatus(payment.mpesaReceiptCode);
      await db.payment.update({
        where: { id: payment.id },
        data: {
          verificationStatus: 'pending',
          darajaOriginatorConversationId: request.originatorConversationId,
          darajaConversationId: request.conversationId,
        },
      });
      asked += 1;
    } catch (error) {
      log.warn(
        { paymentId: payment.id, error: errorCode(error) },
        'could not ask Daraja about a payment',
      );
      break;
    }
  }
  return asked;
}

const parameterSchema = z.object({ Key: z.string(), Value: z.unknown().optional() });

export const transactionStatusResultSchema = z.object({
  Result: z.object({
    ConversationID: z.string().max(100).optional(),
    OriginatorConversationID: z.string().max(100),
    ResultCode: z.coerce.string(),
    ResultDesc: z.string().max(1024).optional(),
    ResultType: z.coerce.number().optional(),
    TransactionID: z.string().max(50).optional(),
    ResultParameters: z
      .object({
        ResultParameter: z.union([z.array(parameterSchema), parameterSchema]),
      })
      .optional(),
  }),
});

/** Parameters that hold people's names or phone numbers. They're never stored. */
const PERSONAL_PARAMETERS = new Set(['DebitPartyName', 'CreditPartyName']);

/**
 * Applies Daraja's answer to the payment it was about. Verified only if the transaction
 * completed, with the payment's receipt code and amount. Returns false if no payment was waiting
 * for this answer.
 */
export async function recordTransactionStatusResult(db: Db, body: unknown): Promise<boolean> {
  const { Result: result } = transactionStatusResultSchema.parse(body);
  const payment = await db.payment.findUnique({
    where: { darajaOriginatorConversationId: result.OriginatorConversationID },
  });
  if (!payment || payment.verificationStatus !== 'pending') return false;

  const list = result.ResultParameters?.ResultParameter ?? [];
  const parameters = new Map<string, string>();
  for (const { Key, Value } of Array.isArray(list) ? list : [list]) {
    if (!PERSONAL_PARAMETERS.has(Key) && Value !== undefined && Value !== null) {
      parameters.set(Key, String(Value).slice(0, 200));
    }
  }
  const problem = resultProblem(payment, result.ResultCode, parameters);
  const status = problem ? 'failed' : 'verified';
  const stored: Prisma.InputJsonObject = {
    resultCode: result.ResultCode,
    resultDesc: result.ResultDesc?.slice(0, 500) ?? null,
    ...(problem ? { problem } : {}),
    parameters: Object.fromEntries(parameters),
  };

  await db.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, verificationStatus: 'pending' },
      data: { verificationStatus: status, verificationResult: stored, verifiedAt: new Date() },
    });
    if (count !== 1) return;
    await recordChange(tx, PLATFORM, {
      action: 'payment.verified',
      entity: { type: 'payment', id: payment.id },
      organisationId: payment.cooperativeId,
      after: { status, resultCode: result.ResultCode, ...(problem ? { problem } : {}) },
    });
    if (problem) {
      await raiseFlags(tx, PLATFORM, { type: 'payment', id: payment.id }, payment.cooperativeId, [
        {
          rule: 'payment_not_verified',
          severity: 'high',
          message: `M-Pesa did not confirm this payment: ${problem}`,
        },
      ]);
    }
  });
  return true;
}

function resultProblem(
  payment: Payment,
  resultCode: string,
  parameters: ReadonlyMap<string, string>,
): string | null {
  if (resultCode !== '0') return `Daraja answered with result code ${resultCode}.`;
  const status = parameters.get('TransactionStatus');
  if (status !== 'Completed')
    return `The transaction's status is ${status ?? 'missing'}, not Completed.`;
  const receipt = parameters.get('ReceiptNo');
  if (receipt && receipt.toUpperCase() !== payment.mpesaReceiptCode) {
    return 'The receipt number differs.';
  }
  const amount = Number(parameters.get('Amount'));
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== payment.amountKesCents) {
    return `The amount differs: M-Pesa has ${parameters.get('Amount') ?? 'none'}.`;
  }
  return null;
}

/** Starts the verification worker, unless Daraja isn't set up. Returns a function that stops it. */
export function startPaymentVerificationWorker(
  db: Db,
  config: Config,
  log: FastifyBaseLogger,
): () => void {
  const settings = darajaConfig(config);
  if (!settings) {
    log.info('M-Pesa Daraja is not set up, so payments stay unverified');
    return () => undefined;
  }
  const daraja = darajaClient(settings);
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    requestDueVerifications(db, daraja, log)
      .catch((error: unknown) => log.error({ error: errorCode(error) }, 'payment checks failed'))
      .finally(() => {
        running = false;
      });
  }, config.PAYMENT_WORKER_INTERVAL_SECONDS * 1000);
  return () => clearInterval(timer);
}
