import { describe, expect, it } from 'vitest';
import {
  africasTalkingSms,
  gsm7Length,
  kesText,
  paymentText,
  receiptText,
  SMS_MAX_LENGTH,
  toGsm7,
  type ReceiptDetails,
} from '../src/sms.js';

const details: ReceiptDetails = {
  cooperativeName: 'Synthetic Coffee Farmers Cooperative Society',
  deliveredAt: new Date('2026-12-01T21:30:00Z'), // 2 December in Kenya.
  crop: 'coffee',
  weightKg: '12.500',
  grade: 'AA',
  receiptCode: '04812345',
  ussdCode: '*384*123#',
};

describe('gsm7Length', () => {
  it('counts basic characters once and extension characters twice', () => {
    expect(gsm7Length('Hello @£$')).toBe(9);
    expect(gsm7Length('€[]')).toBe(6);
    expect(gsm7Length('*384*123#')).toBe(9);
  });

  it('returns null for characters GSM-7 cannot send', () => {
    expect(gsm7Length('Ng’ang’a')).toBeNull();
    expect(gsm7Length('😀')).toBeNull();
  });
});

describe('toGsm7', () => {
  it('replaces curly quotes, drops accents it cannot send, and keeps the rest', () => {
    expect(toGsm7('Ng’ang’a “coop” – ĩ é')).toBe(`Ng'ang'a "coop" - i é`);
    expect(toGsm7('crop 😀')).toBe('crop ?');
    expect(gsm7Length(toGsm7('Ng’ang’a “coop” – ĩ é 😀'))).not.toBeNull();
  });
});

describe('receiptText', () => {
  it('matches the agreed wording in English and Swahili', () => {
    expect(receiptText('en', details)).toBe(
      'Synthetic Coffee Farmers Cooperative Society: 02/12/2026 Coffee 12.5kg, grade AA. Receipt 04812345. Dispute? Dial *384*123#',
    );
    expect(receiptText('sw', details)).toBe(
      'Synthetic Coffee Farmers Cooperative Society: 02/12/2026 Kahawa kilo 12.5, daraja AA. Risiti 04812345. Kuna kosa? Piga *384*123#',
    );
  });

  // The longest values the API accepts, plus characters that would otherwise force Unicode.
  const worstCases: ReceiptDetails[] = [
    details,
    {
      ...details,
      cooperativeName: 'Ũ'.repeat(200),
      crop: 'macadamia',
      weightKg: '999999999.999',
      grade: '€'.repeat(50),
      ussdCode: '*384*12345*67890*1234#',
    },
    { ...details, cooperativeName: '€'.repeat(200), grade: 'Ĩ'.repeat(50) },
    { ...details, cooperativeName: 'x', grade: '😀😀' },
  ];

  it.each(['en', 'sw'] as const)(
    'always fits one GSM-7 SMS of %s, at most 160 places',
    (language) => {
      for (const receipt of worstCases) {
        const message = receiptText(language, receipt);
        const length = gsm7Length(message);
        expect(length, message).not.toBeNull();
        expect(length, message).toBeLessThanOrEqual(SMS_MAX_LENGTH);
        expect(message).toContain(receipt.receiptCode);
        expect(message).toContain(language === 'en' ? 'Dispute? Dial' : 'Kuna kosa? Piga');
      }
    },
  );

  it('shortens a long cooperative name instead of dropping the rest', () => {
    const message = receiptText('en', { ...details, cooperativeName: 'A'.repeat(200) });
    expect(gsm7Length(message)).toBe(SMS_MAX_LENGTH);
    expect(message).toMatch(/^A+: 02\/12\/2026 /);
  });
});

describe('paymentText', () => {
  const payment = {
    cooperativeName: 'Synthetic Coffee Farmers Cooperative Society',
    paidAt: new Date('2026-12-05T07:15:00Z'),
    amountKesCents: 125_050,
    mpesaReceiptCode: 'SLA1B2C3D4',
    deliveries: 3,
    weightKg: '37.500',
    ussdCode: '*384*123#',
  };

  it('gives the amount, date, M-Pesa receipt and deliveries in both languages', () => {
    expect(paymentText('en', payment)).toBe(
      'Synthetic Coffee Farmers Cooperative Society: Paid KES 1,250.50 on 05/12/2026, M-Pesa SLA1B2C3D4, for 3 deliveries (37.5kg). Query? Dial *384*123#',
    );
    expect(paymentText('sw', payment)).toContain(
      'Malipo KES 1,250.50 05/12/2026, M-Pesa SLA1B2C3D4',
    );
  });

  it('fits in one SMS even with the largest values, by shortening the cooperative name', () => {
    const largest = {
      ...payment,
      amountKesCents: 9_999_999_999,
      deliveries: 500,
      weightKg: '99999.999',
      ussdCode: '*384*12345#',
    };
    for (const language of ['en', 'sw'] as const) {
      expect(gsm7Length(paymentText(language, largest))).toBeLessThanOrEqual(SMS_MAX_LENGTH);
    }
  });

  it('writes shillings with thousands separators and cents only when there are some', () => {
    expect(kesText(100_000)).toBe('1,000');
    expect(kesText(5)).toBe('0.05');
  });
});

describe("Africa's Talking client", () => {
  function fakeServer(body: unknown, status = 201) {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return Response.json(body, { status });
    };
    return { requests, fetch };
  }

  it('is not created without an API key', () => {
    expect(
      africasTalkingSms({ AT_USERNAME: 'sandbox', AT_API_KEY: undefined, AT_SENDER_ID: undefined }),
    ).toBeNull();
  });

  it('sends a form-encoded request to the sandbox, as in the documentation', async () => {
    const server = fakeServer({
      SMSMessageData: {
        Message: 'Sent to 1/1 Total Cost: KES 0.8000',
        Recipients: [
          {
            statusCode: 101,
            number: '+254700000001',
            status: 'Success',
            cost: 'KES 0.8000',
            messageId: 'ATPid_Synthetic1',
          },
        ],
      },
    });
    const gateway = africasTalkingSms(
      { AT_USERNAME: 'sandbox', AT_API_KEY: 'synthetic-key', AT_SENDER_ID: 'ASILI' },
      server.fetch,
    );

    const result = await gateway?.send('+254700000001', 'Hello');
    expect(result).toEqual({ accepted: true, messageId: 'ATPid_Synthetic1', status: 'Success' });

    const [request] = server.requests;
    expect(request?.url).toBe('https://api.sandbox.africastalking.com/version1/messaging');
    expect(request?.init.headers).toMatchObject({
      apiKey: 'synthetic-key',
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(Object.fromEntries(new URLSearchParams(String(request?.init.body)))).toEqual({
      username: 'sandbox',
      to: '+254700000001',
      message: 'Hello',
      bulkSMSMode: '1',
      enqueue: '1',
      from: 'ASILI',
    });
  });

  it('uses the live address for other usernames, and reports refused messages', async () => {
    const server = fakeServer({
      SMSMessageData: {
        Recipients: [{ statusCode: 403, status: 'InvalidPhoneNumber', messageId: 'None' }],
      },
    });
    const gateway = africasTalkingSms(
      { AT_USERNAME: 'asili', AT_API_KEY: 'key', AT_SENDER_ID: undefined },
      server.fetch,
    );
    expect(await gateway?.send('+254700000001', 'Hi')).toEqual({
      accepted: false,
      messageId: null,
      status: 'InvalidPhoneNumber',
    });
    expect(server.requests[0]?.url).toBe('https://api.africastalking.com/version1/messaging');
  });

  it('throws for an HTTP error, so the message is tried again', async () => {
    const server = fakeServer({}, 500);
    const gateway = africasTalkingSms(
      { AT_USERNAME: 'sandbox', AT_API_KEY: 'key', AT_SENDER_ID: undefined },
      server.fetch,
    );
    await expect(gateway?.send('+254700000001', 'Hi')).rejects.toThrow('HTTP 500');
  });
});
