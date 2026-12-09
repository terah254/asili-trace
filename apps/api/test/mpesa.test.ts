import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { callbackUrls, darajaClient, darajaConfig, type DarajaConfig } from '../src/mpesa.js';
import { loadConfig } from '../src/config.js';
import { testEnv } from './support.js';

// Requests are checked against Safaricom's Daraja documentation (developer.safaricom.co.ke,
// "Authorization" and "Transaction Status"). Every credential here is made up.

const settings: DarajaConfig = {
  MPESA_ENV: 'sandbox',
  MPESA_CONSUMER_KEY: 'synthetic-key',
  MPESA_CONSUMER_SECRET: 'synthetic-secret',
  MPESA_SHORTCODE: '600782',
  MPESA_INITIATOR_NAME: 'testapiuser',
  MPESA_SECURITY_CREDENTIAL: 'U3ludGhldGljIGVuY3J5cHRlZCBjcmVkZW50aWFs',
  MPESA_CALLBACK_URL: 'https://api.example.test',
  MPESA_CALLBACK_SECRET: Buffer.alloc(32, 7),
};

function fakeFetch(answers: Record<string, unknown>) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    const path = new URL(url).pathname;
    return Response.json(answers[path] ?? {}, { status: answers[path] ? 200 : 404 });
  };
  return { requests, fetchImpl };
}

const accepted = {
  OriginatorConversationID: '1236-7134259-1',
  ConversationID: 'AG_20210709_1234409f86436c583e3f',
  ResponseCode: '0',
  ResponseDescription: 'Accept the service request successfully.',
};

describe('the Daraja client', () => {
  it('gets a token with Basic auth, then asks for a transaction status as documented', async () => {
    const { requests, fetchImpl } = fakeFetch({
      '/oauth/v1/generate': { access_token: 'synthetic-token', expires_in: '3599' },
      '/mpesa/transactionstatus/v1/query': accepted,
    });
    const daraja = darajaClient(settings, fetchImpl);
    expect(await daraja.queryTransactionStatus('NEF61H8J60')).toEqual({
      originatorConversationId: '1236-7134259-1',
      conversationId: 'AG_20210709_1234409f86436c583e3f',
    });

    const [token, query] = requests;
    expect(token?.url).toBe(
      'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials',
    );
    expect(token?.init.method).toBe('GET');
    expect((token?.init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('synthetic-key:synthetic-secret').toString('base64')}`,
    );
    expect(query?.url).toBe('https://sandbox.safaricom.co.ke/mpesa/transactionstatus/v1/query');
    expect((query?.init.headers as Record<string, string>).authorization).toBe(
      'Bearer synthetic-token',
    );
    const urls = callbackUrls(settings);
    expect(JSON.parse(String(query?.init.body))).toEqual({
      Initiator: 'testapiuser',
      SecurityCredential: settings.MPESA_SECURITY_CREDENTIAL,
      CommandID: 'TransactionStatusQuery',
      TransactionID: 'NEF61H8J60',
      PartyA: '600782',
      IdentifierType: '4',
      ResultURL: urls.result,
      QueueTimeOutURL: urls.timeout,
      Remarks: 'Asili Trace payment check',
      Occasion: 'Payment check',
    });
  });

  it('reuses its token until it is about to expire', async () => {
    const { requests, fetchImpl } = fakeFetch({
      '/oauth/v1/generate': { access_token: 'synthetic-token', expires_in: 3599 },
      '/mpesa/transactionstatus/v1/query': accepted,
    });
    const daraja = darajaClient(settings, fetchImpl);
    await daraja.queryTransactionStatus('NEF61H8J60');
    await daraja.queryTransactionStatus('NEF61H8J61');
    expect(requests.filter(({ url }) => url.includes('/oauth/'))).toHaveLength(1);
  });

  it('fails when Daraja refuses, so the payment is asked about again later', async () => {
    const { fetchImpl } = fakeFetch({
      '/oauth/v1/generate': { access_token: 'synthetic-token', expires_in: 3599 },
      '/mpesa/transactionstatus/v1/query': { ...accepted, ResponseCode: '1' },
    });
    await expect(
      darajaClient(settings, fetchImpl).queryTransactionStatus('NEF61H8J60'),
    ).rejects.toThrow('did not accept');
  });

  it('puts the callback secret in the result addresses, base64url-encoded', () => {
    const secret = settings.MPESA_CALLBACK_SECRET.toString('base64url');
    expect(callbackUrls(settings)).toEqual({
      result: `https://api.example.test/webhooks/mpesa/${secret}/transaction-status/result`,
      timeout: `https://api.example.test/webhooks/mpesa/${secret}/transaction-status/timeout`,
    });
  });
});

describe('Daraja settings', () => {
  const all = {
    MPESA_CONSUMER_KEY: 'synthetic-key',
    MPESA_CONSUMER_SECRET: 'synthetic-secret',
    MPESA_SHORTCODE: '600782',
    MPESA_INITIATOR_NAME: 'testapiuser',
    MPESA_SECURITY_CREDENTIAL: 'U3ludGhldGljIGVuY3J5cHRlZCBjcmVkZW50aWFs',
    MPESA_CALLBACK_URL: 'https://api.example.test',
    MPESA_CALLBACK_SECRET: randomBytes(32).toString('base64'),
  };

  it('turns Daraja on only when every setting is there', () => {
    expect(darajaConfig(loadConfig(testEnv()))).toBeNull();
    expect(darajaConfig(loadConfig(testEnv(all)))).toMatchObject({ MPESA_SHORTCODE: '600782' });
  });

  it('refuses some settings without the others', () => {
    expect(() => loadConfig(testEnv({ MPESA_CONSUMER_KEY: 'synthetic-key' }))).toThrow(
      'MPESA_CONSUMER_SECRET',
    );
  });

  it('only sends results to an https address', () => {
    expect(() =>
      loadConfig(testEnv({ ...all, MPESA_CALLBACK_URL: 'http://api.example.test' })),
    ).toThrow('MPESA_CALLBACK_URL');
  });
});
