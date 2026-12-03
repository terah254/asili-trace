import { randomBytes, randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, randomPhone, type TestFarmer, type TestUser } from './harness.js';

// Requests shaped like the ones Africa's Talking's simulator sends: a form POST, where `text` holds
// every key press of the session so far, joined by "*".

describe('farmer USSD menu', () => {
  const secret = randomBytes(32);
  let api: Harness;
  let clerk: TestUser;

  beforeAll(async () => {
    api = await Harness.start({
      AT_USSD_CODE: '*384*123#',
      AT_CALLBACK_SECRET: secret.toString('base64'),
    });
    clerk = await api.user('clerk', await api.organisation());
  });
  afterAll(() => api.stop());

  interface Member {
    farmer: TestFarmer;
    phone: string;
    digits: string;
  }

  async function member(language: 'en' | 'sw' = 'en'): Promise<Member> {
    const phone = randomPhone();
    const digits = String(randomInt(100_000, 1_000_000_000));
    const farmer = await api.farmer(clerk, {
      phone,
      preferredLanguage: language,
      memberNumber: `KCS/${digits}`,
    });
    return { farmer, phone, digits };
  }

  /** One simulator request. Returns the plain-text reply. */
  async function dial(phone: string, keys: string[], sessionId = 'ATUid_synthetic') {
    const response = await api.app.inject({
      method: 'POST',
      url: `/webhooks/africastalking/${secret.toString('base64url')}/ussd`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        sessionId,
        serviceCode: '*384*123#',
        phoneNumber: phone,
        networkCode: '99999',
        text: keys.join('*'),
      }).toString(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    return response.body;
  }

  async function deliver(farmer: TestFarmer, weightKg: string) {
    const plot = await api.plot(clerk, farmer);
    return api.ok<{ id: string; receiptCode: string }>(
      clerk,
      'POST',
      '/deliveries',
      api.deliveryInput(farmer, plot, { weightKg }),
    );
  }

  it('asks for the member number in both languages, then shows the menu', async () => {
    const { phone, digits } = await member('en');
    expect(await dial(phone, [])).toMatch(/^CON .*member number.*\n.*uanachama/s);
    expect(await dial(phone, [digits])).toMatch(/^CON Asili Trace\n1\. Last 5 deliveries/);
  });

  it('uses Swahili for farmers who prefer it', async () => {
    const { phone, digits } = await member('sw');
    expect(await dial(phone, [digits])).toContain('1. Mavuno 5 ya mwisho');
  });

  it('refuses a member number that is not on this phone', async () => {
    const one = await member();
    const other = await member();
    expect(await dial(one.phone, [other.digits])).toMatch(/^END Member number not found/);
    expect(await dial(randomPhone(), [one.digits])).toMatch(/^END Member number not found/);
  });

  it('lists the last deliveries and the season total', async () => {
    const { farmer, phone, digits } = await member();
    expect(await dial(phone, [digits, '1'])).toBe('END No deliveries yet.');
    const first = await deliver(farmer, '12.5');
    const second = await deliver(farmer, '7');

    const last = await dial(phone, [digits, '1']);
    expect(last).toMatch(/^END Last deliveries:/);
    expect(last).toContain(`Coffee 12.5kg`);
    expect(last).toContain(`#${first.receiptCode}`);
    expect(last).toContain(`#${second.receiptCode}`);

    expect(await dial(phone, [digits, '2'])).toBe('END This season:\nCoffee: 19.5kg');
    expect(await dial(phone, [digits, '3'])).toBe('END No payments recorded yet.');
    expect(await dial(phone, [digits, '9'])).toBe('END Invalid choice.');
  });

  it('lets a farmer report a wrong record once, which raises a flag', async () => {
    const { farmer, phone, digits } = await member();
    const delivery = await deliver(farmer, '10');

    expect(await dial(phone, [digits, '4'])).toMatch(/^CON Enter the receipt code/);
    expect(await dial(phone, [digits, '4', '00000000'])).toBe(
      'END That receipt code was not found.',
    );
    expect(await dial(phone, [digits, '4', delivery.receiptCode])).toMatch(/^END Thank you/);
    expect(await dial(phone, [digits, '4', delivery.receiptCode])).toBe(
      'END This delivery has already been reported.',
    );

    const flags = await api.db.flag.findMany({
      where: { entityType: 'delivery', entityId: delivery.id, rule: 'farmer_dispute' },
    });
    expect(flags).toEqual([expect.objectContaining({ severity: 'medium', status: 'open' })]);
  });

  it("cannot report another farmer's delivery", async () => {
    const owner = await member();
    const other = await member();
    const delivery = await deliver(owner.farmer, '10');
    expect(await dial(other.phone, [other.digits, '4', delivery.receiptCode])).toBe(
      'END That receipt code was not found.',
    );
  });

  it('shows consent and lets the farmer withdraw it', async () => {
    const { farmer, phone, digits } = await member();
    expect(await dial(phone, [digits, '5'])).toMatch(/^CON Consent given on \d{2}\/\d{2}\/\d{4}/);
    expect(await dial(phone, [digits, '5', '0'])).toBe('END Nothing was changed.');
    expect(await dial(phone, [digits, '5', '1'])).toMatch(/^CON Withdraw consent\?/);
    expect(await dial(phone, [digits, '5', '1', '2'])).toBe('END Nothing was changed.');
    expect(await api.db.consent.count({ where: { farmerId: farmer.id, withdrawnAt: null } })).toBe(
      1,
    );

    expect(await dial(phone, [digits, '5', '1', '1'])).toMatch(/^END Your consent is withdrawn/);
    const consent = await api.db.consent.findFirstOrThrow({ where: { farmerId: farmer.id } });
    expect(consent.withdrawnAt).not.toBeNull();
    expect(consent).toMatchObject({ withdrawalChannel: 'ussd' });
    expect(await dial(phone, [digits, '5'])).toMatch(/^END You have no active consent/);
  });

  it('answers 404 for a wrong secret', async () => {
    const response = await api.app.inject({
      method: 'POST',
      url: `/webhooks/africastalking/${randomBytes(32).toString('base64url')}/ussd`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'sessionId=x&phoneNumber=%2B254700000001&text=',
    });
    expect(response.statusCode).toBe(404);
  });
});
