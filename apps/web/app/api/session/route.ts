import {
  clearedCookies,
  isSecure,
  readCookies,
  REFRESH_COOKIE,
  sessionCookies,
  CSRF_HEADER,
  type Tokens,
} from '../../../lib/session';
import { apiUrl } from '../../../lib/settings';

// Signs in to the dashboard with an email address and password, and signs out. The API's tokens
// go into httpOnly cookies (lib/session.ts), never into the page.

const failed = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

export async function POST(request: Request) {
  if (request.headers.get(CSRF_HEADER) !== '1') return failed(403, 'forbidden', 'Forbidden');
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return failed(400, 'invalid_request', 'Invalid request');
  }
  try {
    const response = await fetch(`${apiUrl()}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return new Response(await response.text(), {
        status: response.status,
        headers: { 'content-type': 'application/json' },
      });
    }
    const tokens = (await response.json()) as Tokens;
    const reply = Response.json({ ok: true });
    for (const value of sessionCookies(tokens, isSecure(request))) {
      reply.headers.append('set-cookie', value);
    }
    return reply;
  } catch {
    return failed(502, 'api_unavailable', 'The Asili Trace API is not reachable');
  }
}

export async function DELETE(request: Request) {
  if (request.headers.get(CSRF_HEADER) !== '1') return failed(403, 'forbidden', 'Forbidden');
  const refreshToken = readCookies(request.headers.get('cookie'))[REFRESH_COOKIE];
  if (refreshToken) {
    // Ends the session on the API too. Signing out here still works if that fails.
    await fetch(`${apiUrl()}/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }
  const reply = new Response(null, { status: 204 });
  for (const value of clearedCookies(isSecure(request))) reply.headers.append('set-cookie', value);
  return reply;
}
