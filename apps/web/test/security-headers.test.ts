import { describe, expect, it } from 'vitest';
import { newNonce, securityHeaders } from '../lib/security-headers';

describe('security headers', () => {
  it('only let this page’s scripts run, and only connect to this site and the mirror node', () => {
    const headers = securityHeaders(
      'abc',
      { https: false, development: false },
      { HEDERA_NETWORK: 'testnet' },
    );
    const csp = headers['content-security-policy'] ?? '';
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("connect-src 'self' https://testnet.mirrornode.hedera.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    });
    expect(headers['strict-transport-security']).toBeUndefined();
  });

  it('use the configured mirror node, and add HSTS over https', () => {
    const headers = securityHeaders(
      'abc',
      { https: true, development: false },
      { HEDERA_MIRROR_URL: 'https://mirror.example.test/' },
    );
    expect(headers['content-security-policy']).toContain(
      "connect-src 'self' https://mirror.example.test;",
    );
    expect(headers['content-security-policy']).toContain('upgrade-insecure-requests');
    expect(headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
  });

  it('make a new random nonce each time', () => {
    const nonces = new Set(Array.from({ length: 50 }, newNonce));
    expect(nonces.size).toBe(50);
    expect([...nonces][0]).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});
