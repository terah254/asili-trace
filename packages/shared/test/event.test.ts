import { describe, expect, it } from 'vitest';
import { hashEvent, type EventPayload, type JsonValue } from '../src/index.js';

const payload: EventPayload = {
  v: 1,
  id: '01939c5e-7a00-7000-8000-000000000001',
  type: 'delivery.recorded',
  at: '2026-12-01T09:30:00.000Z',
  org: '01939c5e-7a00-7000-8000-000000000002',
  entity: { type: 'delivery', id: '01939c5e-7a00-7000-8000-000000000003' },
  actor: { user: '01939c5e-7a00-7000-8000-000000000004', device: null },
  data: { weightKg: '12.500', grade: 'AA €', bags: 2 },
};

describe('hashEvent', () => {
  it('matches a hash calculated independently with Python (json + hashlib)', () => {
    expect(hashEvent(payload)).toEqual({
      canonical:
        '{"actor":{"device":null,"user":"01939c5e-7a00-7000-8000-000000000004"},"at":"2026-12-01T09:30:00.000Z","data":{"bags":2,"grade":"AA €","weightKg":"12.500"},"entity":{"id":"01939c5e-7a00-7000-8000-000000000003","type":"delivery"},"id":"01939c5e-7a00-7000-8000-000000000001","org":"01939c5e-7a00-7000-8000-000000000002","type":"delivery.recorded","v":1}',
      hash: '965ed1f7444435ced6c0290b75034c40745b952d47b48ec58bf664c26066ef46',
    });
  });

  it('does not depend on property order', () => {
    const reordered = {
      ...Object.fromEntries(Object.entries(payload).reverse()),
      data: { grade: 'AA €', bags: 2, weightKg: '12.500' },
    } as unknown as EventPayload;

    expect(hashEvent(reordered).hash).toBe(hashEvent(payload).hash);
  });

  it('changes when any value changes', () => {
    const changed = { ...payload, data: { ...payload.data, weightKg: '12.501' } };
    expect(hashEvent(changed).hash).not.toBe(hashEvent(payload).hash);
  });

  it.each<[string, JsonValue]>([
    ['a decimal', 12.5],
    ['an unsafe integer', 2 ** 53],
    ['a nested decimal', { list: [1, { value: 0.1 }] }],
  ])('rejects %s in the data', (_name, value) => {
    expect(() => hashEvent({ ...payload, data: { value } })).toThrow('safe integer');
  });

  it.each([
    ['a time without milliseconds', { at: '2026-12-01T09:30:00Z' }],
    ['a time that is not UTC', { at: '2026-12-01T12:30:00.000+03:00' }],
    ['an unknown event type', { type: 'delivery.deleted' }],
    ['an unknown field', { farmerName: 'Synthetic Farmer' }],
    ['data that is not an object', { data: ['a'] }],
  ])('rejects %s', (_name, change) => {
    expect(() => hashEvent({ ...payload, ...change } as EventPayload)).toThrow();
  });
});
