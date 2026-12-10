import { describe, expect, it } from 'vitest';
import {
  ACCESS_COOKIE,
  CSRF_HEADER,
  proxySignedIn,
  readCookies,
  REFRESH_COOKIE,
  sessionCookies,
} from '../lib/session';

// The dashboard's session: tokens in httpOnly cookies, added by this site's server. The API is
// a fake that records what it was sent. Tokens are made up.

const API = 'http://api.test';

function fakeApi(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, fetchImpl };
}

const request = (path: string, init: RequestInit & { cookies?: string } = {}) =>
  new Request(`https://asili.example.test/api/${path}`, {
    ...init,
    headers: {
      ...(init.cookies ? { cookie: init.cookies } : {}),
      ...(init.headers as Record<string, string>),
    },
  });

const signedIn = `${ACCESS_COOKIE}=access-1; ${REFRESH_COOKIE}=refresh-1`;
const authorization = (init: RequestInit) => (init.headers as Record<string, string>).authorization;

describe('the dashboard proxy', () => {
  it('adds the access token and passes the query and body on', async () => {
    const { calls, fetchImpl } = fakeApi(() => Response.json({ ok: true }, { status: 201 }));
    const response = await proxySignedIn(
      request('payments?order=desc', {
        method: 'POST',
        cookies: signedIn,
        headers: { [CSRF_HEADER]: '1', 'content-type': 'application/json' },
        body: '{"amountKes":"10"}',
      }),
      'payments',
      API,
      fetchImpl,
    );
    expect(response.status).toBe(201);
    expect(calls[0]?.url).toBe('http://api.test/payments?order=desc');
    expect(authorization(calls[0]!.init)).toBe('Bearer access-1');
    expect(new TextDecoder().decode(calls[0]?.init.body as ArrayBuffer)).toBe('{"amountKes":"10"}');
  });

  it('refreshes an expired token once, retries, and stores the new tokens', async () => {
    const { calls, fetchImpl } = fakeApi((url, init) => {
      if (url.endsWith('/auth/refresh')) {
        return Response.json({
          accessToken: 'access-2',
          expiresIn: 900,
          refreshToken: 'refresh-2',
        });
      }
      return authorization(init) === 'Bearer access-2'
        ? Response.json({ id: 'me' })
        : new Response('', { status: 401 });
    });
    const response = await proxySignedIn(
      request('me', { cookies: signedIn }),
      'me',
      API,
      fetchImpl,
    );
    expect(response.status).toBe(200);
    expect(calls.map(({ url }) => url)).toEqual([
      'http://api.test/me',
      'http://api.test/auth/refresh',
      'http://api.test/me',
    ]);
    const cookies = response.headers.getSetCookie();
    expect(cookies[0]).toMatch(
      /^asili_access=access-2; Path=\/; Max-Age=900; HttpOnly; SameSite=Strict; Secure$/,
    );
    expect(cookies[1]).toMatch(/^asili_refresh=refresh-2;/);
  });

  it('ends the session when the refresh token is refused', async () => {
    const { fetchImpl } = fakeApi(() => new Response('', { status: 401 }));
    const response = await proxySignedIn(
      request('me', { cookies: signedIn }),
      'me',
      API,
      fetchImpl,
    );
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie().every((cookie) => cookie.includes('Max-Age=0'))).toBe(
      true,
    );
  });

  it('refuses changes without the header this site sends, which other sites cannot add', async () => {
    const { calls, fetchImpl } = fakeApi(() => Response.json({}));
    const response = await proxySignedIn(
      request('payments', { method: 'POST', cookies: signedIn, body: '{}' }),
      'payments',
      API,
      fetchImpl,
    );
    expect(response.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('needs a session, and never passes sign-in or callback paths on', async () => {
    const { calls, fetchImpl } = fakeApi(() => Response.json({}));
    expect((await proxySignedIn(request('me'), 'me', API, fetchImpl)).status).toBe(401);
    for (const path of [
      'auth/login',
      'webhooks/mpesa/x/transaction-status/result',
      'lots/../auth/login',
    ]) {
      expect(
        (await proxySignedIn(request(path, { cookies: signedIn }), path, API, fetchImpl)).status,
      ).toBe(404);
    }
    expect(
      (
        await proxySignedIn(
          request('me', { method: 'DELETE', cookies: signedIn, headers: { [CSRF_HEADER]: '1' } }),
          'me',
          API,
          fetchImpl,
        )
      ).status,
    ).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('passes files through with their name, and drops the API’s own cookies', async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const { fetchImpl } = fakeApi(
      () =>
        new Response(zip, {
          headers: {
            'content-type': 'application/zip',
            'content-disposition': 'attachment; filename="L-1-evidence-pack.zip"',
            'set-cookie': 'other=1',
          },
        }),
    );
    const response = await proxySignedIn(
      request('lots/x/evidence-pack', { cookies: signedIn }),
      'lots/x/evidence-pack',
      API,
      fetchImpl,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(zip);
    expect(response.headers.get('content-disposition')).toContain('evidence-pack.zip');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('session cookies', () => {
  it('are httpOnly and SameSite=Strict, and Secure over https', () => {
    const [access, refresh] = sessionCookies(
      { accessToken: 'a', expiresIn: 60, refreshToken: 'r' },
      false,
    );
    expect(access).toBe('asili_access=a; Path=/; Max-Age=60; HttpOnly; SameSite=Strict');
    expect(refresh).toContain('HttpOnly; SameSite=Strict');
  });

  it('are read back, ignoring ones that aren’t valid', () => {
    expect(readCookies('a=1; b=%E2%9C%93; c=%E0%A4%A')).toEqual({ a: '1', b: '✓' });
  });
});
