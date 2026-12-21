import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db.js';
import { errorReportingHook, toReport, type ErrorReport } from '../src/monitoring.js';
import { testConfig } from './support.js';

// Error reports (SPEC Milestone 8) carry only fixed messages, codes and IDs, never data.

describe('toReport', () => {
  it('keeps the message and allow-listed fields only', () => {
    const report = toReport(
      [
        {
          error: 'ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE',
          batchId: '0190a0b0-0000-7000-8000-000000000001',
          phone: '+254700000000',
          body: { fullName: 'Synthetic Farmer' },
        },
        'anchoring failed',
      ],
      50,
      'pilot',
      'req-1',
    );
    expect(report).toMatchObject({
      service: 'api',
      environment: 'pilot',
      level: 'error',
      message: 'anchoring failed',
      requestId: 'req-1',
      fields: {
        error: 'ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE',
        batchId: '0190a0b0-0000-7000-8000-000000000001',
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/254700000000|Synthetic Farmer/);
  });

  it('sends an error’s name, never its message or stack', () => {
    const error = new TypeError('fetch failed for +254700000000');
    const report = toReport([{ err: error }, 'request failed'], 50, 'local', null);
    expect(report.fields).toEqual({ errorName: 'TypeError' });
    expect(JSON.stringify(report)).not.toContain('254700000000');
    expect(toReport([error, 'failed to start'], 60, 'local', null)).toMatchObject({
      level: 'fatal',
      fields: { errorName: 'TypeError' },
    });
  });
});

describe('errorReportingHook', () => {
  it('logs everything, reports only errors, and at most 30 a minute', () => {
    const sent: ErrorReport[] = [];
    const logged: unknown[][] = [];
    let clock = 0;
    const hook = errorReportingHook(
      async (report) => void sent.push(report),
      'local',
      () => clock,
    );
    const method = (...args: unknown[]) => void logged.push(args);
    hook.call({}, ['all fine'], method, 30);
    for (let index = 0; index < 40; index += 1)
      hook.call({}, [{ step: 'post' }, 'boom'], method, 50);
    expect(logged).toHaveLength(41);
    expect(sent).toHaveLength(30);
    clock = 60_000;
    hook.call({}, ['again'], method, 50);
    expect(sent).toHaveLength(31);
  });

  it('never breaks logging when sending fails', () => {
    const hook = errorReportingHook(async () => Promise.reject(new Error('down')), 'local');
    expect(() => hook.call({}, ['boom'], () => undefined, 50)).not.toThrow();
  });
});

describe('the API', () => {
  it('reports an unexpected request failure, with its request ID', async () => {
    const sent: ErrorReport[] = [];
    // Reports follow the log level: with logging off, nothing is logged or reported.
    const config = testConfig({
      DATABASE_URL: 'postgresql://user:password@127.0.0.1:1/none',
      LOG_LEVEL: 'error',
    });
    const db = createDb(config.DATABASE_URL);
    const app = await buildApp(config, db, {
      errorReport: async (report) => void sent.push(report),
    });
    app.get('/boom', { config: { access: 'public' } }, async () => {
      throw new Error('a message that could hold data');
    });
    const response = await app.inject({ method: 'GET', url: '/boom' });
    await app.close();
    expect(response.statusCode).toBe(500);
    expect(sent).toEqual([
      expect.objectContaining({
        message: 'request failed',
        fields: { errorName: 'Error' },
        requestId: expect.any(String),
      }),
    ]);
    expect(JSON.stringify(sent)).not.toContain('could hold data');
  });
});
