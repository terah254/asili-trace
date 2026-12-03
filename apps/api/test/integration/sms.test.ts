import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_SMS_ATTEMPTS, sendDueSms, type SendResult, type SmsGateway } from '../../src/sms.js';
import { redactWebhookUrl } from '../../src/routes/webhooks.js';
import { Harness, randomPhone, type TestUser } from './harness.js';

/** Stands in for Africa's Talking, and records what would have been sent. */
class FakeGateway implements SmsGateway {
  sent: { phoneNumber: string; message: string }[] = [];
  next: () => SendResult = () => ({
    accepted: true,
    messageId: `ATPid_${randomBytes(6).toString('hex')}`,
    status: 'Success',
  });

  async send(phoneNumber: string, message: string): Promise<SendResult> {
    this.sent.push({ phoneNumber, message });
    return this.next();
  }
}

describe('SMS receipts', () => {
  const secret = randomBytes(32);
  let api: Harness;
  let clerk: TestUser;

  beforeAll(async () => {
    api = await Harness.start({
      AT_USSD_CODE: '*384*123#',
      AT_CALLBACK_SECRET: secret.toString('base64'),
    });
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
  });
  afterAll(() => api.stop());

  /** A farmer with a phone, a plot and one delivery. Returns the queued receipt. */
  async function deliveryWithReceipt(language: 'en' | 'sw' = 'sw') {
    const phone = randomPhone();
    const farmer = await api.farmer(clerk, { phone, preferredLanguage: language });
    const plot = await api.plot(clerk, farmer);
    const delivery = await api.ok<{ id: string; receiptCode: string; receiptSmsStatus: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, { weightKg: '12.5' }),
    );
    const sms = await api.db.smsMessage.findFirstOrThrow({ where: { deliveryId: delivery.id } });
    return { phone, farmer, delivery, sms };
  }

  const deliveryReport = (fields: Record<string, string>, key = secret) =>
    api.app.inject({
      method: 'POST',
      url: `/webhooks/africastalking/${key.toString('base64url')}/sms-delivery`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(fields).toString(),
    });

  /** Runs the worker at a given time, then returns this message's row. */
  async function runWorker(gateway: FakeGateway, id: string, minutesFromNow = 0) {
    await sendDueSms(
      api.db,
      api.privacy,
      gateway,
      api.app.log,
      new Date(Date.now() + minutesFromNow * 60_000),
    );
    return api.db.smsMessage.findUniqueOrThrow({ where: { id } });
  }

  it('queues a receipt with the delivery, in the farmer’s language, and sends it', async () => {
    const { phone, delivery, sms } = await deliveryWithReceipt('sw');
    expect(delivery.receiptSmsStatus).toBe('queued');
    expect(sms).toMatchObject({ status: 'queued', language: 'sw', attempts: 0 });
    expect(sms.body).toContain(`Risiti ${delivery.receiptCode}. Kuna kosa? Piga *384*123#`);
    expect(sms.body).not.toContain(phone);

    const gateway = new FakeGateway();
    const sent = await runWorker(gateway, sms.id);
    expect(sent).toMatchObject({ status: 'sent', attempts: 1, providerStatus: 'Success' });
    expect(gateway.sent).toContainEqual({ phoneNumber: phone, message: sms.body });

    const report = await deliveryReport({
      id: sent.providerMessageId ?? '',
      status: 'Success',
      phoneNumber: phone,
      networkCode: '99999',
    });
    expect(report.statusCode).toBe(200);
    expect(await api.db.smsMessage.findUnique({ where: { id: sms.id } })).toMatchObject({
      status: 'delivered',
    });
    expect(await api.db.delivery.findUnique({ where: { id: delivery.id } })).toMatchObject({
      receiptSmsStatus: 'delivered',
    });
  });

  it('sends each message only once, even when two workers run at the same time', async () => {
    const { sms } = await deliveryWithReceipt();
    const gateway = new FakeGateway();
    await Promise.all([
      sendDueSms(api.db, api.privacy, gateway, api.app.log),
      sendDueSms(api.db, api.privacy, gateway, api.app.log),
    ]);
    expect(gateway.sent.filter(({ message }) => message === sms.body)).toHaveLength(1);
  });

  it(`tries a refused message ${MAX_SMS_ATTEMPTS} times in total, then marks it failed`, async () => {
    const { delivery, sms } = await deliveryWithReceipt();
    const gateway = new FakeGateway();
    gateway.next = () => ({ accepted: false, messageId: null, status: 'GatewayError' });

    let row = await runWorker(gateway, sms.id);
    expect(row).toMatchObject({ status: 'queued', attempts: 1, failureReason: 'GatewayError' });
    // Not tried again before its retry time.
    row = await runWorker(gateway, sms.id, 0.5);
    expect(row.attempts).toBe(1);

    for (const minutes of [2, 10, 30]) row = await runWorker(gateway, sms.id, minutes);
    expect(row).toMatchObject({ status: 'failed', attempts: MAX_SMS_ATTEMPTS });
    expect(await api.db.delivery.findUnique({ where: { id: delivery.id } })).toMatchObject({
      receiptSmsStatus: 'failed',
    });
    await runWorker(gateway, sms.id, 60);
    expect(gateway.sent.filter(({ message }) => message === sms.body)).toHaveLength(
      MAX_SMS_ATTEMPTS,
    );
  });

  it('tries again when a delivery report says the message did not arrive', async () => {
    const { sms } = await deliveryWithReceipt();
    const gateway = new FakeGateway();
    const sent = await runWorker(gateway, sms.id);
    await deliveryReport({
      id: sent.providerMessageId ?? '',
      status: 'Failed',
      failureReason: 'DeliveryFailure',
    });
    const queued = await api.db.smsMessage.findUniqueOrThrow({ where: { id: sms.id } });
    expect(queued).toMatchObject({ status: 'queued', failureReason: 'DeliveryFailure' });
    expect((await runWorker(gateway, sms.id, 2)).status).toBe('sent');
  });

  it('stops pending receipts when consent is withdrawn', async () => {
    const { farmer, delivery, sms } = await deliveryWithReceipt();
    await api.ok(clerk, 'POST', `/farmers/${farmer.id}/consents/withdraw`, {
      channel: 'in_person',
    });
    expect(await api.db.smsMessage.findUnique({ where: { id: sms.id } })).toMatchObject({
      status: 'cancelled',
    });
    expect(await api.db.delivery.findUnique({ where: { id: delivery.id } })).toMatchObject({
      receiptSmsStatus: 'not_sent',
    });
    const gateway = new FakeGateway();
    await runWorker(gateway, sms.id, 60);
    expect(gateway.sent.map(({ message }) => message)).not.toContain(sms.body);
  });

  it('queues nothing for a farmer without a phone', async () => {
    const farmer = await api.farmer(clerk);
    const plot = await api.plot(clerk, farmer);
    const delivery = await api.ok<{ id: string; receiptSmsStatus: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot),
    );
    expect(delivery.receiptSmsStatus).toBe('not_sent');
    expect(await api.db.smsMessage.count({ where: { deliveryId: delivery.id } })).toBe(0);
  });

  it('refuses callbacks with the wrong secret, and hides the secret in logs', async () => {
    expect((await deliveryReport({ id: 'x', status: 'Success' }, randomBytes(32))).statusCode).toBe(
      404,
    );
    expect((await deliveryReport({ id: 'x', status: 'Success' }, randomBytes(8))).statusCode).toBe(
      404,
    );
    // An unknown message is ignored.
    expect((await deliveryReport({ id: 'unknown', status: 'Success' })).statusCode).toBe(200);
    const url = `/webhooks/africastalking/${secret.toString('base64url')}/ussd`;
    expect(redactWebhookUrl(url)).toBe('/webhooks/africastalking/[secret]/ussd');
  });

  it('turns callbacks off when there is no secret', async () => {
    const plain = await Harness.start();
    try {
      const response = await plain.app.inject({
        method: 'POST',
        url: `/webhooks/africastalking/${secret.toString('base64url')}/sms-delivery`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'id=x&status=Success',
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await plain.stop();
    }
  });
});
