import type { NextRequest } from 'next/server';
import { proxySignedIn } from '../../../lib/session';
import { apiUrl } from '../../../lib/settings';

// Passes the browser's requests to the API, so the browser only talks to this site and to Hedera's
// mirror node. Public verification data needs no account. Everything else needs the dashboard
// session (lib/session.ts).
const PUBLIC_PATHS = [
  /^verify\/[0-9a-f-]{36}$/i,
  /^verify\/lot\/[0-9A-Za-z-]{1,40}$/,
  /^origin\/[0-9A-Za-z-]{1,40}$/,
];

const unavailable = () =>
  Response.json(
    { error: { code: 'api_unavailable', message: 'The Asili Trace API is not reachable' } },
    { status: 502 },
  );

async function publicGet(target: string): Promise<Response> {
  const response = await fetch(`${apiUrl()}/${target}`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  return new Response(await response.text(), {
    status: response.status,
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}

async function handle(request: NextRequest, context: RouteContext<'/api/[...path]'>) {
  const { path } = await context.params;
  const target = path.join('/');
  try {
    if (request.method === 'GET' && PUBLIC_PATHS.some((pattern) => pattern.test(target))) {
      return await publicGet(target);
    }
    return await proxySignedIn(request, target, apiUrl());
  } catch {
    return unavailable();
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
