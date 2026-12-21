'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { CSRF_HEADER } from '../../lib/session';

// Shared pieces of the dashboard. Every request goes to this site's /api, which adds the session.

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Calls the API through this site. Sends JSON, and the header that marks it as from this site. */
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      ...(method === 'GET' ? {} : { [CSRF_HEADER]: '1' }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 401) {
    window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    throw new ApiFailure(401, 'Sign in again');
  }
  if (response.status === 204) return undefined as T;
  const json = (await response.json().catch(() => null)) as
    (T & { error?: { message?: string; issues?: { path: string; message: string }[] } }) | null;
  if (!response.ok) {
    const issues = json?.error?.issues?.map((issue) => `${issue.path}: ${issue.message}`) ?? [];
    throw new ApiFailure(
      response.status,
      [json?.error?.message ?? `The request failed (HTTP ${response.status})`, ...issues].join(
        '. ',
      ),
    );
  }
  return json as T;
}

export type Loaded<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'error'; readonly message: string }
  | { readonly state: 'done'; readonly value: T };

/** Loads a path, and reloads it on request, for example after a change. */
export function useApi<T>(path: string | null) {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    let current = true;
    api<T>(path).then(
      (value) => current && setResult({ state: 'done', value }),
      (error: unknown) =>
        current &&
        setResult({ state: 'error', message: error instanceof Error ? error.message : 'Failed' }),
    );
    return () => {
      current = false;
    };
  }, [path, attempt]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  return { result, reload };
}

/** Shows a loading or error state, or the content. */
export function Show<T>({
  result,
  children,
}: {
  result: Loaded<T>;
  children: (value: T) => ReactNode;
}) {
  if (result.state === 'loading')
    return (
      <p role="status" className="loading">
        Loading…
      </p>
    );
  if (result.state === 'error')
    return (
      <p role="alert" className="error">
        {result.message}
      </p>
    );
  return <>{children(result.value)}</>;
}

const PILL_ACCENTS: Record<string, 'leaf' | 'sun' | 'cherry' | 'sky'> = {
  // Lots and dispatches
  open: 'sun',
  closed: 'sky',
  dispatched: 'cherry',
  received: 'leaf',
  // Flags
  low: 'leaf',
  medium: 'sun',
  high: 'cherry',
  explained: 'sky',
  resolved: 'leaf',
  incoming: 'leaf',
  outgoing: 'sun',
  // Consent and M-Pesa checks
  active: 'leaf',
  withdrawn: 'cherry',
  verified: 'leaf',
  unverified: 'sun',
  failed: 'cherry',
  // Roles
  admin: 'cherry',
  coop_manager: 'leaf',
  clerk: 'leaf',
  processor: 'sun',
  exporter: 'sky',
  auditor: 'sky',
};

/** A status, severity or role as a coloured pill. The word is always shown as well. */
export function Pill({ value }: { value: string }) {
  const accent = PILL_ACCENTS[value];
  return (
    <span className={accent ? `pill accent-${accent}` : 'pill'}>{value.replace(/_/g, ' ')}</span>
  );
}

export interface Column<T> {
  readonly title: string;
  readonly cell: (row: T) => ReactNode;
}

export function Table<T>({
  columns,
  rows,
  empty,
  rowKey,
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  empty: string;
  rowKey: (row: T) => string;
}) {
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.title} scope="col">
                {column.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td key={column.title}>{column.cell(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Runs an action from a form, and shows what happened. */
export function useAction() {
  const [state, setState] = useState<{ busy: boolean; message: string | null; failed: boolean }>({
    busy: false,
    message: null,
    failed: false,
  });
  const run = useCallback(async (action: () => Promise<string>) => {
    setState({ busy: true, message: null, failed: false });
    try {
      setState({ busy: false, message: await action(), failed: false });
      return true;
    } catch (error) {
      setState({
        busy: false,
        message: error instanceof Error ? error.message : 'Something went wrong',
        failed: true,
      });
      return false;
    }
  }, []);
  const feedback = state.message ? (
    <p role={state.failed ? 'alert' : 'status'} className={state.failed ? 'error' : 'done'}>
      {state.message}
    </p>
  ) : null;
  return { busy: state.busy, run, feedback };
}

/** A time in Kenya, which is always UTC+3. */
export const kenyaTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Nairobi',
  }).format(new Date(iso));

export const shortId = (id: string) => id.slice(-8);

export function formValues(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries(
    [...new FormData(form).entries()].map(([key, value]) => [key, String(value).trim()]),
  );
}
