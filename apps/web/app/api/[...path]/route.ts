import type { NextRequest } from 'next/server';
import { apiUrl } from '../../../lib/settings';

// Passes the browser's requests for public verification data to the API, so the browser only talks
// to this site and to Hedera's mirror node. Only these read-only paths are passed on.
const PUBLIC_PATHS = [
  /^verify\/[0-9a-f-]{36}$/i,
  /^verify\/lot\/[0-9A-Za-z-]{1,40}$/,
  /^origin\/[0-9A-Za-z-]{1,40}$/,
];

const notFound = () =>
  Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });

export async function GET(_request: NextRequest, context: RouteContext<'/api/[...path]'>) {
  const { path } = await context.params;
  const target = path.join('/');
  if (!PUBLIC_PATHS.some((pattern) => pattern.test(target))) return notFound();

  try {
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
  } catch {
    return Response.json(
      { error: { code: 'api_unavailable', message: 'The Asili Trace API is not reachable' } },
      { status: 502 },
    );
  }
}
