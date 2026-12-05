import { describe, expect, it } from 'vitest';
import { mlScorer, type DeliveryFeatures } from '../src/anomaly.js';
import { loadConfig } from '../src/config.js';
import { testConfig, testEnv } from './support.js';

const features: DeliveryFeatures = {
  weightKg: 60,
  weightVsFarmerMedian: 2.4,
  deliveryKgPerHa: 60,
  hourOfDay: 9.5,
  clerkDeliveriesToday: 2,
  weightVsPointMedian: 2,
};

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

describe('mlScorer', () => {
  const answer = {
    score: 0.42,
    modelVersion: 'iforest-synthetic-1-168dd1f3f3bc',
    reasons: [],
  };

  it('posts the features to the ML service and reads its answer', async () => {
    const { calls, fetchImpl } = fakeFetch(200, answer);
    const result = await mlScorer('http://ml:8000/', fetchImpl).score(features);
    expect(result).toEqual(answer);
    expect(calls[0]?.url).toBe('http://ml:8000/anomaly/score');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(features);
  });

  it('fails on errors and unexpected answers, so the delivery is tried again later', async () => {
    await expect(
      mlScorer('http://ml:8000', fakeFetch(503, {}).fetchImpl).score(features),
    ).rejects.toThrow('HTTP 503');
    const tooHigh = fakeFetch(200, { ...answer, score: 1.5 });
    await expect(mlScorer('http://ml:8000', tooHigh.fetchImpl).score(features)).rejects.toThrow(
      'unexpected',
    );
  });
});

describe('ML settings', () => {
  it('leave scoring off by default, and check the address', () => {
    expect(testConfig().ML_URL).toBeUndefined();
    expect(testConfig().ANOMALY_WORKER_INTERVAL_SECONDS).toBe(30);
    expect(testConfig({ ML_URL: 'http://ml:8000' }).ML_URL).toBe('http://ml:8000');
    expect(() => loadConfig(testEnv({ ML_URL: 'ml:8000' }))).toThrow('ML_URL');
  });
});
