import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses safe local defaults', () => {
    expect(loadConfig({})).toEqual({ API_HOST: '127.0.0.1', API_PORT: 4000, LOG_LEVEL: 'info' });
  });

  it('reads values from the environment', () => {
    expect(loadConfig({ API_HOST: '0.0.0.0', API_PORT: '4100', LOG_LEVEL: 'debug' })).toEqual({
      API_HOST: '0.0.0.0',
      API_PORT: 4100,
      LOG_LEVEL: 'debug',
    });
  });

  it.each(['0', '65536', '40.5', 'not-a-port'])('rejects API_PORT=%s', (port) => {
    expect(() => loadConfig({ API_PORT: port })).toThrow('API_PORT');
  });

  it('does not leak the rejected value in the error message', () => {
    expect(() => loadConfig({ LOG_LEVEL: 'super-secret-value' })).toThrow(
      /^Invalid environment variables: LOG_LEVEL$/,
    );
  });
});
