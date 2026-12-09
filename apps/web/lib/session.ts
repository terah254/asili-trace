// Signing in to the dashboard. The API's tokens are kept in httpOnly cookies, which page scripts
// can't read, and this site's server adds them to requests it passes to the API. Cookies are
// SameSite=Strict, and every request that changes something must also carry a header that other
// sites can't send without permission (CSRF_HEADER), so another site can't act for a signed-in user.

export const ACCESS_COOKIE = 'asili_access';
export const REFRESH_COOKIE = 'asili_refresh';
/** Sent by this site's pages with every request that changes something. */
export const CSRF_HEADER = 'x-asili-request';
/** How long the refresh cookie lasts. The API decides how long the refresh token itself lasts. */
const REFRESH_MAX_AGE_SECONDS = 30 * 24 * 3600;

export interface Tokens {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly refreshToken: string;
}

export function readCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) {
      const name = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      try {
        cookies[name] = decodeURIComponent(value);
      } catch {
        // A cookie this site didn't write. Ignore it.
      }
    }
  }
  return cookies;
}

function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

/** Set-Cookie values for a new session. */
export function sessionCookies(tokens: Tokens, secure: boolean): string[] {
  return [
    cookie(ACCESS_COOKIE, tokens.accessToken, tokens.expiresIn, secure),
    cookie(REFRESH_COOKIE, tokens.refreshToken, REFRESH_MAX_AGE_SECONDS, secure),
  ];
}

/** Set-Cookie values that end the session. */
export function clearedCookies(secure: boolean): string[] {
  return [cookie(ACCESS_COOKIE, '', 0, secure), cookie(REFRESH_COOKIE, '', 0, secure)];
}

/** True if the page was asked for over https, directly or through a proxy. */
export function isSecure(request: Request): boolean {
  return (
    new URL(request.url).protocol === 'https:' ||
    request.headers.get('x-forwarded-proto') === 'https'
  );
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

function isTokens(value: unknown): value is Tokens {
  const tokens = value as Partial<Tokens> | null;
  return (
    typeof tokens?.accessToken === 'string' &&
    typeof tokens.refreshToken === 'string' &&
    typeof tokens.expiresIn === 'number'
  );
}

export async function refresh(
  api: string,
  refreshToken: string,
  fetchImpl: Fetch,
): Promise<Tokens | null> {
  const response = await fetchImpl(`${api}/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ refreshToken }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const body: unknown = await response.json();
  return isTokens(body) ? body : null;
}

const error = (status: number, code: string, message: string, setCookies: string[] = []) => {
  const response = Response.json({ error: { code, message } }, { status });
  for (const value of setCookies) response.headers.append('set-cookie', value);
  return response;
};

/** API paths the dashboard can't use through this site: sign-in has its own route here. */
const BLOCKED = /^(auth|webhooks)(\/|$)/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH']);
/** Headers passed back to the browser. Others, such as the API's own cookies, are dropped. */
const PASSED_HEADERS = ['content-type', 'content-disposition'];

/**
 * Passes a signed-in request to the API with the access token. If the token has expired, it's
 * refreshed once and the request is tried again. The body is passed as bytes, so files work.
 */
export async function proxySignedIn(
  request: Request,
  path: string,
  api: string,
  fetchImpl: Fetch = fetch,
): Promise<Response> {
  if (!METHODS.has(request.method) || BLOCKED.test(path) || path.includes('..')) {
    return error(404, 'not_found', 'Not found');
  }
  if (request.method !== 'GET' && request.headers.get(CSRF_HEADER) !== '1') {
    return error(403, 'forbidden', 'Missing the request header this site sends');
  }
  const secure = isSecure(request);
  const cookies = readCookies(request.headers.get('cookie'));
  let access = cookies[ACCESS_COOKIE];
  const refreshToken = cookies[REFRESH_COOKIE];
  if (!access && !refreshToken) return error(401, 'unauthenticated', 'Sign in first');

  const query = new URL(request.url).search;
  const body = request.method === 'GET' ? undefined : await request.arrayBuffer();
  const send = (token: string | undefined) =>
    fetchImpl(`${api}/${path}${query}`, {
      method: request.method,
      headers: {
        accept: request.headers.get('accept') ?? 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body
          ? { 'content-type': request.headers.get('content-type') ?? 'application/json' }
          : {}),
      },
      ...(body ? { body } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(120_000),
    });

  let setCookies: string[] = [];
  let response = access ? await send(access) : null;
  if ((!response || response.status === 401) && refreshToken) {
    const tokens = await refresh(api, refreshToken, fetchImpl);
    if (!tokens) return error(401, 'unauthenticated', 'Sign in again', clearedCookies(secure));
    access = tokens.accessToken;
    setCookies = sessionCookies(tokens, secure);
    response = await send(access);
  }
  if (!response) return error(401, 'unauthenticated', 'Sign in first');

  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const name of PASSED_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  for (const value of setCookies) headers.append('set-cookie', value);
  return new Response(await response.arrayBuffer(), { status: response.status, headers });
}
