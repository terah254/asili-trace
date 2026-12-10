import { randomInt } from 'node:crypto';
import type { Crop, Language } from '@asili-trace/shared';
import type { FastifyBaseLogger } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import type { Config } from './config.js';
import type { Db, Tx } from './db.js';
import type { Privacy } from './privacy.js';

// --- GSM-7 ------------------------------------------------------------------------------------

/** The GSM 03.38 basic character set. Each of these takes one of the 160 places in an SMS. */
const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
/** The extension set. Each of these takes two places. */
const GSM7_EXTENDED = '^{}\\[~]|€\f';

/** An SMS is one part if it has at most this many GSM-7 places. */
export const SMS_MAX_LENGTH = 160;

/** The places a text takes in a GSM-7 SMS, or null if it has a character GSM-7 can't send. */
export function gsm7Length(text: string): number | null {
  let length = 0;
  for (const character of text) {
    if (GSM7_BASIC.includes(character)) length += 1;
    else if (GSM7_EXTENDED.includes(character)) length += 2;
    else return null;
  }
  return length;
}

const replacements: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '…': '...',
};

/**
 * Makes a text sendable as GSM-7. Otherwise one unusual character would turn the whole message
 * into Unicode, which only fits 70 characters per part. Accents GSM-7 doesn't have are dropped,
 * and anything else becomes "?".
 */
export function toGsm7(text: string): string {
  let result = '';
  for (const character of text) {
    if (gsm7Length(character) !== null) result += character;
    else if (character in replacements) result += replacements[character];
    else {
      const plain = character.normalize('NFD').replace(/\p{Mark}/gu, '');
      result += gsm7Length(plain) === null ? '?' : plain;
    }
  }
  return result;
}

/** Shortens a text so it takes at most `places` GSM-7 places. */
function fitGsm7(text: string, places: number): string {
  let result = '';
  for (const character of text) {
    if ((gsm7Length(result + character) ?? Infinity) > places) break;
    result += character;
  }
  return result.trimEnd();
}

// --- Receipts ---------------------------------------------------------------------------------

const cropNames: Record<Language, Record<Crop, string>> = {
  en: { coffee: 'Coffee', macadamia: 'Macadamia' },
  // TODO(confirm-with-partner): Swahili wording to be checked by a native speaker.
  sw: { coffee: 'Kahawa', macadamia: 'Makadamia' },
};

export interface ReceiptDetails {
  cooperativeName: string;
  deliveredAt: Date;
  crop: Crop;
  /** Kilograms as a decimal string, such as "12.500". */
  weightKg: string;
  grade: string;
  receiptCode: string;
  ussdCode: string;
}

/** 12.500 becomes 12.5 and 10.000 becomes 10, to save space. */
function shortWeight(weightKg: string): string {
  return weightKg.includes('.') ? weightKg.replace(/\.?0+$/, '') : weightKg;
}

/** The date in Kenya, as day/month/year. */
function nairobiDate(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/**
 * The delivery receipt, in one GSM-7 SMS of at most 160 places. The grade is shortened to 12
 * characters if needed, and the cooperative name to whatever space is left. It never contains
 * the farmer's name or phone number.
 */
export function receiptText(language: Language, details: ReceiptDetails): string {
  const date = nairobiDate(details.deliveredAt);
  const crop = cropNames[language][details.crop];
  const weight = shortWeight(details.weightKg);
  const grade = fitGsm7(toGsm7(details.grade), 12);
  const ussd = toGsm7(details.ussdCode);
  const rest =
    language === 'sw'
      ? // TODO(confirm-with-partner): Swahili wording to be checked by a native speaker.
        `${date} ${crop} kilo ${weight}, daraja ${grade}. Risiti ${details.receiptCode}. Kuna kosa? Piga ${ussd}`
      : `${date} ${crop} ${weight}kg, grade ${grade}. Receipt ${details.receiptCode}. Dispute? Dial ${ussd}`;

  const space = SMS_MAX_LENGTH - (gsm7Length(rest) ?? SMS_MAX_LENGTH) - 2;
  const cooperative = fitGsm7(toGsm7(details.cooperativeName), space);
  return cooperative ? `${cooperative}: ${rest}` : rest;
}

export interface PaymentDetails {
  cooperativeName: string;
  paidAt: Date;
  amountKesCents: number;
  mpesaReceiptCode: string;
  deliveries: number;
  /** Kilograms as a decimal string, such as "125.500". */
  weightKg: string;
  ussdCode: string;
}

/** 123456 cents becomes "1,234.56", and 100000 becomes "1,000". */
export function kesText(cents: number): string {
  const shillings = Math.floor(cents / 100).toLocaleString('en-GB');
  const rest = cents % 100;
  return rest === 0 ? shillings : `${shillings}.${String(rest).padStart(2, '0')}`;
}

/**
 * The payment SMS (SPEC section 7.9), in one GSM-7 SMS of at most 160 places, like the delivery
 * receipt. The cooperative name is shortened to whatever space is left.
 */
export function paymentText(language: Language, details: PaymentDetails): string {
  const date = nairobiDate(details.paidAt);
  const amount = kesText(details.amountKesCents);
  const weight = shortWeight(details.weightKg);
  const ussd = toGsm7(details.ussdCode);
  const rest =
    language === 'sw'
      ? // TODO(confirm-with-partner): Swahili wording to be checked by a native speaker.
        `Malipo KES ${amount} ${date}, M-Pesa ${details.mpesaReceiptCode}, mavuno ${details.deliveries} (kilo ${weight}). Swali? Piga ${ussd}`
      : `Paid KES ${amount} on ${date}, M-Pesa ${details.mpesaReceiptCode}, for ${details.deliveries} deliveries (${weight}kg). Query? Dial ${ussd}`;
  const space = SMS_MAX_LENGTH - (gsm7Length(rest) ?? SMS_MAX_LENGTH) - 2;
  const cooperative = fitGsm7(toGsm7(details.cooperativeName), space);
  return cooperative ? `${cooperative}: ${rest}` : rest;
}

/**
 * A new receipt code: 8 random digits that no other delivery has. Digits only, because farmers
 * type the code on a basic phone's USSD keypad. A unique index also stops duplicates if two
 * requests pick the same code at the same moment.
 */
export async function newReceiptCode(tx: Tx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    if ((await tx.delivery.count({ where: { receiptCode: code } })) === 0) return code;
  }
  throw new Error('Could not find an unused receipt code');
}

/**
 * Queues the receipt for a delivery, in the same transaction that saves it. Returns false, and
 * queues nothing, if the farmer has no phone or SMS isn't set up.
 */
export async function queueReceipt(
  tx: Tx,
  config: Pick<Config, 'AT_USSD_CODE'>,
  farmer: { id: string; phoneEncrypted: string | null; preferredLanguage: Language },
  delivery: { id: string } & Omit<ReceiptDetails, 'ussdCode'>,
): Promise<boolean> {
  if (!farmer.phoneEncrypted || !config.AT_USSD_CODE) return false;
  const { id: deliveryId, ...details } = delivery;
  await tx.smsMessage.create({
    data: {
      id: uuidv7(),
      farmerId: farmer.id,
      deliveryId,
      purpose: 'delivery_receipt',
      language: farmer.preferredLanguage,
      body: receiptText(farmer.preferredLanguage, { ...details, ussdCode: config.AT_USSD_CODE }),
    },
  });
  return true;
}

/** Stops unsent SMS messages to a farmer, for example after they withdraw consent. */
export async function cancelPendingSms(tx: Tx, farmerId: string): Promise<void> {
  const cancelled = await tx.smsMessage.findMany({
    where: { farmerId, status: 'queued' },
    select: { deliveryId: true },
  });
  await tx.smsMessage.updateMany({
    where: { farmerId, status: 'queued' },
    data: { status: 'cancelled' },
  });
  const deliveryIds = cancelled.flatMap(({ deliveryId }) => (deliveryId ? [deliveryId] : []));
  await tx.delivery.updateMany({
    where: { id: { in: deliveryIds } },
    data: { receiptSmsStatus: 'not_sent' },
  });
}

// --- Africa's Talking ---------------------------------------------------------------------------

export interface SendResult {
  /** True if Africa's Talking took the message (status codes 100, 101 and 102). */
  readonly accepted: boolean;
  readonly messageId: string | null;
  readonly status: string;
}

export interface SmsGateway {
  send(phoneNumber: string, message: string): Promise<SendResult>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Sends SMS with Africa's Talking's form-encoded endpoint. Its newer JSON endpoint has no
 * sandbox version yet. The username "sandbox" selects the sandbox.
 */
export function africasTalkingSms(
  config: Pick<Config, 'AT_USERNAME' | 'AT_API_KEY' | 'AT_SENDER_ID'>,
  fetchImpl: Fetch = fetch,
): SmsGateway | null {
  const apiKey = config.AT_API_KEY;
  if (!apiKey) return null;
  const host =
    config.AT_USERNAME === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';

  return {
    async send(phoneNumber, message) {
      const form = new URLSearchParams({
        username: config.AT_USERNAME,
        to: phoneNumber,
        message,
        bulkSMSMode: '1',
        enqueue: '1',
        ...(config.AT_SENDER_ID ? { from: config.AT_SENDER_ID } : {}),
      });
      const response = await fetchImpl(`https://${host}/version1/messaging`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
          apiKey,
        },
        body: form.toString(),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`Africa's Talking returned HTTP ${response.status}`);
      const body = (await response.json()) as {
        SMSMessageData?: {
          Recipients?: { statusCode?: number; status?: string; messageId?: string }[];
        };
      };
      const recipient = body.SMSMessageData?.Recipients?.[0];
      const statusCode = recipient?.statusCode ?? 0;
      return {
        accepted: statusCode >= 100 && statusCode <= 102,
        messageId:
          recipient?.messageId && recipient.messageId !== 'None' ? recipient.messageId : null,
        status: recipient?.status ?? 'NoRecipient',
      };
    },
  };
}

// --- Sending ----------------------------------------------------------------------------------

/** The first attempt plus 3 retries (SPEC section 7.8). */
export const MAX_SMS_ATTEMPTS = 4;

/** 1, 2, then 4 minutes before the next attempt. */
const retryDelayMs = (attempts: number) => 60_000 * 2 ** Math.max(0, attempts - 1);

interface ClaimedMessage {
  id: string;
  farmerId: string;
  deliveryId: string | null;
  body: string;
  attempts: number;
}

async function setDeliveryStatus(
  tx: Tx | Db,
  deliveryId: string | null,
  status: 'sent' | 'delivered' | 'failed' | 'not_sent',
): Promise<void> {
  if (deliveryId) {
    await tx.delivery.update({ where: { id: deliveryId }, data: { receiptSmsStatus: status } });
  }
}

/** Either schedules another attempt, or gives up after the last one. */
async function failAttempt(
  db: Db,
  message: { id: string; deliveryId: string | null; attempts: number },
  reason: string,
  now: Date,
): Promise<void> {
  const final = message.attempts >= MAX_SMS_ATTEMPTS;
  await db.smsMessage.update({
    where: { id: message.id },
    data: final
      ? { status: 'failed', failureReason: reason, providerMessageId: null }
      : {
          status: 'queued',
          failureReason: reason,
          providerMessageId: null,
          nextAttemptAt: new Date(now.getTime() + retryDelayMs(message.attempts)),
        },
  });
  if (final) await setDeliveryStatus(db, message.deliveryId, 'failed');
}

/**
 * Sends the SMS messages that are due. Several API processes can run this at the same time:
 * each message is claimed with FOR UPDATE SKIP LOCKED, so only one of them sends it. Returns how
 * many messages it tried to send.
 */
export async function sendDueSms(
  db: Db,
  privacy: Privacy,
  gateway: SmsGateway,
  log: FastifyBaseLogger,
  now = new Date(),
): Promise<number> {
  // A message left as "sending" by a process that stopped is tried again after 5 minutes.
  await db.$executeRaw`
    UPDATE "sms_message" SET "status" = 'queued', "updated_at" = now()
    WHERE "status" = 'sending' AND "updated_at" < now() - interval '5 minutes'`;

  const claimed = await db.$queryRaw<ClaimedMessage[]>`
    UPDATE "sms_message" SET "status" = 'sending', "attempts" = "attempts" + 1, "updated_at" = now()
    WHERE "id" IN (
      SELECT "id" FROM "sms_message"
      WHERE "status" = 'queued' AND "next_attempt_at" <= ${now}
      ORDER BY "next_attempt_at"
      LIMIT 20
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "farmer_id" AS "farmerId", "delivery_id" AS "deliveryId", "body", "attempts"`;

  for (const message of claimed) {
    const farmer = await db.farmer.findUniqueOrThrow({
      where: { id: message.farmerId },
      include: { consents: { where: { withdrawnAt: null }, select: { id: true } } },
    });
    // Consent may have been withdrawn after the message was queued.
    if (farmer.consents.length === 0 || !farmer.phoneEncrypted) {
      await db.smsMessage.update({ where: { id: message.id }, data: { status: 'cancelled' } });
      await setDeliveryStatus(db, message.deliveryId, 'not_sent');
      continue;
    }

    const phone = privacy.decrypt(farmer.phoneEncrypted, `farmer:${farmer.id}:phone`);
    let result: SendResult;
    try {
      result = await gateway.send(phone, message.body);
    } catch (error) {
      // Only the error type: messages could include the request.
      log.warn({ smsId: message.id, errorName: (error as Error).name }, 'SMS could not be sent');
      await failAttempt(db, message, 'NetworkError', now);
      continue;
    }

    if (result.accepted) {
      await db.smsMessage.update({
        where: { id: message.id },
        data: {
          status: 'sent',
          providerMessageId: result.messageId,
          providerStatus: result.status,
          sentAt: now,
        },
      });
      await setDeliveryStatus(db, message.deliveryId, 'sent');
    } else {
      log.warn({ smsId: message.id, status: result.status }, 'SMS was refused');
      await failAttempt(db, message, result.status, now);
    }
  }
  return claimed.length;
}

/** Final statuses that mean the message didn't reach the phone. */
const UNDELIVERED = new Set(['Rejected', 'Failed', 'AbsentSubscriber', 'Expired']);

/**
 * Records a delivery report from Africa's Talking. Success marks the message delivered. A
 * failure is tried again until the attempts run out. Reports for unknown messages are ignored.
 */
export async function recordDeliveryReport(
  db: Db,
  report: { id: string; status: string; failureReason?: string | undefined },
  now = new Date(),
): Promise<void> {
  const message = await db.smsMessage.findUnique({ where: { providerMessageId: report.id } });
  if (!message || message.status !== 'sent') return;

  if (report.status === 'Success') {
    await db.smsMessage.update({
      where: { id: message.id },
      data: { status: 'delivered', providerStatus: report.status },
    });
    await setDeliveryStatus(db, message.deliveryId, 'delivered');
  } else if (UNDELIVERED.has(report.status)) {
    await failAttempt(db, message, report.failureReason ?? report.status, now);
  } else {
    await db.smsMessage.update({
      where: { id: message.id },
      data: { providerStatus: report.status },
    });
  }
}

/** Sends due SMS messages regularly. Returns a function that stops it. */
export function startSmsWorker(
  db: Db,
  privacy: Privacy,
  config: Config,
  log: FastifyBaseLogger,
): () => void {
  const gateway = africasTalkingSms(config);
  if (!gateway) {
    log.info('AT_API_KEY is not set, so SMS messages stay queued');
    return () => undefined;
  }
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    sendDueSms(db, privacy, gateway, log)
      .catch((error: unknown) =>
        log.error({ errorName: (error as Error).name }, 'SMS worker failed'),
      )
      .finally(() => {
        running = false;
      });
  }, config.SMS_WORKER_INTERVAL_SECONDS * 1000);
  return () => clearInterval(timer);
}
