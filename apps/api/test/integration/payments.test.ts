import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestDueVerifications, type Daraja } from '../../src/mpesa.js';
import { Harness, randomPhone, unique, type TestFarmer, type TestUser } from './harness.js';

// Payments (SPEC section 7.9), and the acceptance check that an imported statement matches
// payments to deliveries. The statement, names and phone numbers are made up.

const CALLBACK_SECRET = randomBytes(32);
const AT_SECRET = randomBytes(32);
const NAME = 'SYNTHETIC PAYEE';

interface PaymentBody {
  id: string;
  farmerId: string;
  amountKes: string;
  mpesaReceiptCode: string;
  matchMethod: string;
  deliveryIds: string[];
  weightKg: string;
  verificationStatus: string;
}
interface ImportBody {
  preview: boolean;
  recorded: number;
  alreadyRecorded: number;
  skipped: number;
  rows: {
    line: number;
    outcome: string;
    reason?: string;
    farmerId?: string;
    matchMethod?: string;
    deliveries?: number;
  }[];
}

const receipt = () =>
  `SL${randomBytes(6)
    .toString('hex')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8)}`;
const kenya = (date: Date) =>
  new Date(date.getTime() + 3 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe('payments', () => {
  let api: Harness;
  let clerk: TestUser;
  let manager: TestUser;
  let otherManager: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    api = await Harness.start({
      AT_CALLBACK_SECRET: AT_SECRET.toString('base64'),
      MPESA_CONSUMER_KEY: 'synthetic-key',
      MPESA_CONSUMER_SECRET: 'synthetic-secret',
      MPESA_SHORTCODE: '600782',
      MPESA_INITIATOR_NAME: 'testapiuser',
      MPESA_SECURITY_CREDENTIAL: 'U3ludGhldGljIGVuY3J5cHRlZCBjcmVkZW50aWFs',
      MPESA_CALLBACK_URL: 'https://api.example.test',
      MPESA_CALLBACK_SECRET: CALLBACK_SECRET.toString('base64'),
    });
    const coop = await api.organisation();
    clerk = await api.user('clerk', coop);
    manager = await api.user('coop_manager', coop);
    otherManager = await api.user('coop_manager', await api.organisation());
    admin = await api.user('admin', null);
  });
  afterAll(() => api.stop());

  async function farmerWith(phone: string, overrides: object = {}) {
    const farmer = await api.farmer(clerk, { phone, ...overrides });
    const plot = await api.plot(clerk, farmer);
    return { farmer, plot };
  }

  async function deliver(
    { farmer, plot }: { farmer: TestFarmer; plot: { id: string } },
    deliveredAt: Date,
    weightKg = '10',
  ) {
    return api.ok<{ id: string; receiptCode: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, { weightKg, deliveredAt: deliveredAt.toISOString() }),
    );
  }

  describe('importing an M-Pesa statement', () => {
    it('matches each payment to the deliveries it was for', async () => {
      const phoneA = randomPhone();
      const phoneB = randomPhone();
      const shared = randomPhone();
      const a = await farmerWith(phoneA);
      const b = await farmerWith(phoneB);
      const c = await farmerWith(shared, {
        memberNumber: unique('C').replace(/\D/g, '').slice(-9),
      });
      const d = await farmerWith(shared, {
        memberNumber: `9${unique('D').replace(/\D/g, '').slice(-8)}`,
      });

      // A: two deliveries before the payment and one after, so only the first two are paid.
      const a1 = await deliver(a, minutesAgo(300));
      const a2 = await deliver(a, minutesAgo(240));
      const a3 = await deliver(a, minutesAgo(30));
      // B: the statement names one delivery's receipt code, so only that one is paid.
      const b1 = await deliver(b, minutesAgo(300));
      const b2 = await deliver(b, minutesAgo(240));
      const d1 = await deliver(d, minutesAgo(300));
      await deliver(c, minutesAgo(300));

      const paidAt = minutesAgo(60);
      const digits = (phone: string) => phone.slice(1);
      const memberD = (await api.db.farmer.findUniqueOrThrow({ where: { id: d.farmer.id } }))
        .memberNumber;
      const [ra, rb, rd, rShared, rIn, rFailed, rHidden, rUnknown] = Array.from(
        { length: 8 },
        receipt,
      );
      const row = (
        code: string,
        status: string,
        paidIn: string,
        out: string,
        other: string,
        account = '',
      ) =>
        [
          code,
          kenya(paidAt),
          kenya(paidAt),
          `Business Payment to ${other}`,
          status,
          paidIn,
          out,
          '1000.00',
          'Business Payment to Customer via API',
          other,
          account,
        ]
          .map((cell) => `"${cell}"`)
          .join(',');
      const csv = [
        'Account Name,Synthetic Farmers Cooperative',
        '',
        'Receipt No.,Completion Time,Initiation Time,Details,Transaction Status,Paid In,Withdrawn,Balance,Reason Type,Other Party Info,A/C No.',
        row(ra!, 'Completed', '', '-2,000.00', `${digits(phoneA)} - ${NAME}`),
        row(rb!, 'Completed', '', '-500.50', `${digits(phoneB)} - ${NAME}`, b1.receiptCode),
        row(rd!, 'Completed', '', '-750.00', `${digits(shared)} - ${NAME}`, memberD),
        row(rShared!, 'Completed', '', '-100.00', `${digits(shared)} - ${NAME}`),
        row(rIn!, 'Completed', '300.00', '', `${digits(phoneA)} - ${NAME}`),
        row(rFailed!, 'Failed', '', '-100.00', `${digits(phoneA)} - ${NAME}`),
        row(rHidden!, 'Completed', '', '-100.00', `2547******01 - ${NAME}`),
        row(rUnknown!, 'Completed', '', '-100.00', `${digits(randomPhone())} - ${NAME}`),
      ].join('\r\n');

      // A preview saves nothing.
      const preview = await api.ok<ImportBody>(manager, 'POST', '/payments/import', {
        csv,
        preview: true,
      });
      expect(preview).toMatchObject({ preview: true, recorded: 3, skipped: 5 });
      expect(
        await api.db.payment.count({ where: { mpesaReceiptCode: { in: [ra!, rb!, rd!] } } }),
      ).toBe(0);

      const result = await api.ok<ImportBody>(manager, 'POST', '/payments/import', { csv });
      expect(result).toMatchObject({ recorded: 3, alreadyRecorded: 0, skipped: 5 });
      expect(
        result.rows.map(({ line, outcome, matchMethod, deliveries }) => ({
          line,
          outcome,
          matchMethod,
          deliveries,
        })),
      ).toEqual([
        { line: 4, outcome: 'recorded', matchMethod: 'up_to_payment_date', deliveries: 2 },
        { line: 5, outcome: 'recorded', matchMethod: 'receipt_codes', deliveries: 1 },
        { line: 6, outcome: 'recorded', matchMethod: 'up_to_payment_date', deliveries: 1 },
        { line: 7, outcome: 'skipped', matchMethod: undefined, deliveries: undefined },
        { line: 8, outcome: 'skipped', matchMethod: undefined, deliveries: undefined },
        { line: 9, outcome: 'skipped', matchMethod: undefined, deliveries: undefined },
        { line: 10, outcome: 'skipped', matchMethod: undefined, deliveries: undefined },
        { line: 11, outcome: 'skipped', matchMethod: undefined, deliveries: undefined },
      ]);
      expect(result.rows.slice(3).map((r) => r.reason)).toEqual([
        'Several farmers share that phone. Put the member number in A/C No.',
        'Not a payment out of the account',
        'Its status is "Failed", not Completed',
        'No full phone number in Other Party Info',
        'No farmer in this cooperative has that phone number',
      ]);
      expect(JSON.stringify(result)).not.toContain(NAME);

      const paid = async (code: string) => {
        const payment = await api.db.payment.findUniqueOrThrow({
          where: { mpesaReceiptCode: code },
          include: { deliveries: true },
        });
        return {
          farmerId: payment.farmerId,
          cents: payment.amountKesCents,
          deliveries: payment.deliveries.map(({ deliveryId }) => deliveryId).sort(),
        };
      };
      expect(await paid(ra!)).toEqual({
        farmerId: a.farmer.id,
        cents: 200_000,
        deliveries: [a1.id, a2.id].sort(),
      });
      expect(await paid(rb!)).toEqual({
        farmerId: b.farmer.id,
        cents: 50_050,
        deliveries: [b1.id],
      });
      expect(await paid(rd!)).toEqual({
        farmerId: d.farmer.id,
        cents: 75_000,
        deliveries: [d1.id],
      });
      expect(
        await api.db.paymentDelivery.count({ where: { deliveryId: { in: [a3.id, b2.id] } } }),
      ).toBe(0);

      // Importing the same statement again records nothing twice.
      const again = await api.ok<ImportBody>(manager, 'POST', '/payments/import', { csv });
      expect(again).toMatchObject({ recorded: 0, alreadyRecorded: 3 });
    });

    it('records each payment as an event, with an HMAC of the receipt code, and texts the farmer', async () => {
      const phone = randomPhone();
      const farmer = await farmerWith(phone);
      await deliver(farmer, minutesAgo(120), '12.5');
      const code = receipt();
      const csv = `Receipt No.,Completion Time,Transaction Status,Withdrawn,Other Party Info\n${code},${kenya(minutesAgo(10))},Completed,-1000,${phone.slice(1)} - ${NAME}`;
      // SMS needs a USSD code. Only this test sets one, so other tests' SMS don't pile up in the
      // queue that the SMS tests send from. Each harness signs its own tokens.
      const texting = await Harness.start({ AT_USSD_CODE: '*384*123#' });
      try {
        const importer = await texting.user('coop_manager', manager.organisationId);
        await texting.ok(importer, 'POST', '/payments/import', { csv });
      } finally {
        await texting.stop();
      }
      const payment = await api.db.payment.findUniqueOrThrow({ where: { mpesaReceiptCode: code } });

      const event = await api.db.event.findFirstOrThrow({
        where: { type: 'payment.recorded', entityId: payment.id },
      });
      const text = JSON.stringify(event.canonicalPayload);
      expect(text).not.toContain(code);
      expect(text).toContain(api.privacy.hmac(code));
      expect(event.canonicalPayload).toMatchObject({
        data: { amountKesCents: 100_000, matchMethod: 'up_to_payment_date' },
      });

      const sms = await api.db.smsMessage.findFirstOrThrow({ where: { paymentId: payment.id } });
      expect(sms.purpose).toBe('payment_receipt');
      expect(sms.body).toContain(`KES 1,000`);
      expect(sms.body).toContain(code);
      expect(sms.body).not.toContain(NAME);
      await api.db.smsMessage.update({ where: { id: sms.id }, data: { status: 'cancelled' } });
    });

    it('refuses a statement it can’t read', async () => {
      const response = await api.call(manager, 'POST', '/payments/import', {
        csv: 'not,a,statement',
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'statement_unreadable' } });
    });
  });

  describe('recording a payment by hand', () => {
    it('pays the chosen deliveries, once', async () => {
      const farmer = await farmerWith(randomPhone());
      const first = await deliver(farmer, minutesAgo(200));
      const second = await deliver(farmer, minutesAgo(100));
      const body = {
        farmerId: farmer.farmer.id,
        amountKes: '1500.5',
        mpesaReceiptCode: receipt().toLowerCase(),
        paidAt: minutesAgo(5).toISOString(),
        deliveryIds: [second.id],
      };
      const payment = await api.ok<PaymentBody>(manager, 'POST', '/payments', body);
      expect(payment).toMatchObject({
        amountKes: '1500.50',
        mpesaReceiptCode: body.mpesaReceiptCode.toUpperCase(),
        matchMethod: 'chosen',
        deliveryIds: [second.id],
        weightKg: '10.000',
        verificationStatus: 'unverified',
      });

      const sameReceipt = await api.call(manager, 'POST', '/payments', body);
      expect(sameReceipt.statusCode).toBe(409);
      const paidAgain = await api.call(manager, 'POST', '/payments', {
        ...body,
        mpesaReceiptCode: receipt(),
      });
      expect(paidAgain.statusCode).toBe(422);
      expect(paidAgain.json()).toMatchObject({ error: { code: 'deliveries_not_payable' } });

      // Without chosen deliveries, the rest up to the payment's time.
      const rest = await api.ok<PaymentBody>(manager, 'POST', '/payments', {
        ...body,
        mpesaReceiptCode: receipt(),
        deliveryIds: undefined,
      });
      expect(rest).toMatchObject({ matchMethod: 'up_to_payment_date', deliveryIds: [first.id] });
    });

    it('flags a payment with no unpaid deliveries', async () => {
      const farmer = await farmerWith(randomPhone());
      const payment = await api.ok<PaymentBody>(manager, 'POST', '/payments', {
        farmerId: farmer.farmer.id,
        amountKes: '100',
        mpesaReceiptCode: receipt(),
        paidAt: minutesAgo(5).toISOString(),
      });
      expect(payment.matchMethod).toBe('none');
      const flag = await api.db.flag.findFirstOrThrow({
        where: { entityType: 'payment', entityId: payment.id },
      });
      expect(flag).toMatchObject({ rule: 'payment_unmatched', severity: 'medium' });
    });

    it('is only for the farmer’s cooperative manager', async () => {
      const farmer = await farmerWith(randomPhone());
      const body = {
        farmerId: farmer.farmer.id,
        amountKes: '100',
        mpesaReceiptCode: receipt(),
        paidAt: minutesAgo(5).toISOString(),
      };
      expect((await api.call(otherManager, 'POST', '/payments', body)).statusCode).toBe(404);
      expect((await api.call(clerk, 'POST', '/payments', body)).statusCode).toBe(403);
      expect((await api.call(admin, 'POST', '/payments', body)).statusCode).toBe(403);
      const saved = await api.ok<PaymentBody>(manager, 'POST', '/payments', body);
      expect((await api.call(otherManager, 'GET', `/payments/${saved.id}`)).statusCode).toBe(404);
      expect((await api.call(admin, 'GET', `/payments/${saved.id}`)).statusCode).toBe(200);
    });

    it('can’t be changed, except for its verification', async () => {
      const farmer = await farmerWith(randomPhone());
      const payment = await api.ok<PaymentBody>(manager, 'POST', '/payments', {
        farmerId: farmer.farmer.id,
        amountKes: '100',
        mpesaReceiptCode: receipt(),
        paidAt: minutesAgo(5).toISOString(),
      });
      await expect(
        api.db
          .$executeRaw`UPDATE "payment" SET "amount_kes_cents" = 1 WHERE "id" = ${payment.id}::uuid`,
      ).rejects.toThrow(/only change its verification/);
      await expect(
        api.db.$executeRaw`DELETE FROM "payment" WHERE "id" = ${payment.id}::uuid`,
      ).rejects.toThrow(/only change its verification/);
      await api.db
        .$executeRaw`UPDATE "payment" SET "verification_attempts" = 1 WHERE "id" = ${payment.id}::uuid`;
    });
  });

  describe('checking payments with Daraja', () => {
    const secret = CALLBACK_SECRET.toString('base64url');
    const result = (originator: string, code: string, amount: string, status = 'Completed') => ({
      Result: {
        ConversationID: 'AG_20261209_synthetic',
        OriginatorConversationID: originator,
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        ResultType: 0,
        TransactionID: code,
        ResultParameters: {
          ResultParameter: [
            { Key: 'DebitPartyName', Value: '600782 - Synthetic Cooperative' },
            { Key: 'CreditPartyName', Value: `254712000001 - ${NAME}` },
            { Key: 'TransactionStatus', Value: status },
            { Key: 'Amount', Value: amount },
            { Key: 'ReceiptNo', Value: code },
          ],
        },
      },
    });

    async function pendingPayment(amountKes: string) {
      const farmer = await farmerWith(randomPhone());
      await deliver(farmer, minutesAgo(100));
      const payment = await api.ok<PaymentBody>(manager, 'POST', '/payments', {
        farmerId: farmer.farmer.id,
        amountKes,
        mpesaReceiptCode: receipt(),
        paidAt: minutesAgo(5).toISOString(),
      });
      const asked: string[] = [];
      const originator = `synthetic-${payment.id}`;
      const daraja: Daraja = {
        async queryTransactionStatus(code) {
          asked.push(code);
          return { originatorConversationId: originator, conversationId: 'AG_20261209_synthetic' };
        },
      };
      expect(
        await requestDueVerifications(api.db, daraja, api.app.log, { only: [payment.id] }),
      ).toBe(1);
      expect(asked).toEqual([payment.mpesaReceiptCode]);
      return { payment, originator };
    }

    it('verifies a payment when M-Pesa confirms its receipt and amount', async () => {
      const { payment, originator } = await pendingPayment('300');
      expect(
        (await api.db.payment.findUniqueOrThrow({ where: { id: payment.id } })).verificationStatus,
      ).toBe('pending');

      const response = await api.call(
        null,
        'POST',
        `/webhooks/mpesa/${secret}/transaction-status/result`,
        result(originator, payment.mpesaReceiptCode, '300'),
      );
      expect(response.statusCode).toBe(200);
      const saved = await api.db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(saved.verificationStatus).toBe('verified');
      expect(JSON.stringify(saved.verificationResult)).not.toContain(NAME);
      expect(JSON.stringify(saved.verificationResult)).not.toContain('Synthetic Cooperative');
      expect(
        await api.db.event.count({ where: { type: 'payment.verified', entityId: payment.id } }),
      ).toBe(1);
    });

    it('fails and flags a payment whose amount M-Pesa has differently', async () => {
      const { payment, originator } = await pendingPayment('300');
      await api.call(
        null,
        'POST',
        `/webhooks/mpesa/${secret}/transaction-status/result`,
        result(originator, payment.mpesaReceiptCode, '30'),
      );
      const saved = await api.db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(saved.verificationStatus).toBe('failed');
      expect(saved.verificationResult).toMatchObject({
        problem: 'The amount differs: M-Pesa has 30.',
      });
      const flag = await api.db.flag.findFirstOrThrow({
        where: { entityId: payment.id, rule: 'payment_not_verified' },
      });
      expect(flag.severity).toBe('high');
    });

    it('ignores callbacks without the secret, or for no waiting payment', async () => {
      const wrong = randomBytes(32).toString('base64url');
      expect(
        (
          await api.call(
            null,
            'POST',
            `/webhooks/mpesa/${wrong}/transaction-status/result`,
            result('x', 'SLAAAAAAAA', '1'),
          )
        ).statusCode,
      ).toBe(404);
      const unknown = await api.call(
        null,
        'POST',
        `/webhooks/mpesa/${secret}/transaction-status/result`,
        result('nobody-asked', 'SLAAAAAAAA', '1'),
      );
      expect(unknown.statusCode).toBe(200);
    });
  });

  it('shows the last payment in the USSD menu', async () => {
    const phone = randomPhone();
    const farmer = await farmerWith(phone);
    await deliver(farmer, minutesAgo(100));
    const code = receipt();
    await api.ok(manager, 'POST', '/payments', {
      farmerId: farmer.farmer.id,
      amountKes: '1250.5',
      mpesaReceiptCode: code,
      paidAt: minutesAgo(5).toISOString(),
    });
    const member = farmer.farmer.memberNumber;
    const response = await api.app.inject({
      method: 'POST',
      url: `/webhooks/africastalking/${AT_SECRET.toString('base64url')}/ussd`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        sessionId: 's',
        phoneNumber: phone,
        text: `${member}*3`,
      }).toString(),
    });
    expect(response.body).toContain('KES 1,250.50');
    expect(response.body).toContain(code);
  });
});
