// Security headers for every page (OWASP ASVS 14.4). Set per request by proxy.ts, because the
// Content Security Policy needs a new nonce each time, and the mirror node address is read from
// this server's settings when it starts, not when it's built.

import { verifierConfig } from './settings';

/** A random nonce, so only scripts this server rendered can run. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function securityHeaders(
  nonce: string,
  { https, development }: { https: boolean; development: boolean },
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  // The verify pages read anchor messages from Hedera's mirror node in the browser.
  const mirror = new URL(verifierConfig(env).mirrorUrl).origin;
  const csp = [
    "default-src 'self'",
    // 'strict-dynamic' lets the nonce'd scripts load Next.js's own chunks. React needs eval only
    // in development.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${mirror}${development ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
  return {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'cross-origin-opener-policy': 'same-origin',
    ...(https ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
  };
}
