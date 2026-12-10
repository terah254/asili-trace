'use client';

import Link from 'next/link';
import { pagesFor, useMe } from './layout';
import { Show, useApi } from './ui';

interface AnchoringStatus {
  enabled: boolean;
  network: string;
  unanchoredEvents: { count: number; oldestAt: string | null };
  batches: Record<string, number>;
  alerts: { batchId: string; status: string; attempts: number; createdAt: string }[];
}

const ANCHORING_ROLES = ['coop_manager', 'processor', 'exporter', 'admin'];

/** The dashboard's first page: anchoring status, open flags and links. */
export default function Overview() {
  const me = useMe();
  const anchoring = useApi<AnchoringStatus>(
    ANCHORING_ROLES.includes(me.role) ? 'anchoring/status' : null,
  );
  const flags = useApi<{ items: unknown[] }>(
    me.role === 'clerk' || me.role === 'auditor' ? null : 'flags?status=open&limit=100',
  );
  return (
    <>
      <h1>Overview</h1>
      {ANCHORING_ROLES.includes(me.role) ? (
        <section>
          <h2>Anchoring on Hedera</h2>
          <Show result={anchoring.result}>
            {(status) => (
              <>
                {status.alerts.length > 0 ? (
                  <p role="alert" className="banner">
                    {status.alerts.length} batch{status.alerts.length === 1 ? '' : 'es'} not
                    confirmed after 30 minutes. They are retried automatically.
                  </p>
                ) : null}
                <p>
                  {status.enabled ? `Anchoring on ${status.network}.` : 'Anchoring is not set up.'}{' '}
                  {status.batches.confirmed ?? 0} batches confirmed, {status.unanchoredEvents.count}{' '}
                  records waiting for a batch.
                </p>
              </>
            )}
          </Show>
        </section>
      ) : null}
      {me.role !== 'clerk' && me.role !== 'auditor' ? (
        <section>
          <h2>Flags</h2>
          <Show result={flags.result}>
            {(value) => (
              <p>
                <Link href="/dashboard/flags">
                  {value.items.length === 100 ? '100 or more' : value.items.length} open flags
                </Link>
              </p>
            )}
          </Show>
        </section>
      ) : null}
      <section>
        <h2>Pages</h2>
        <ul>
          {pagesFor(me.role)
            .slice(1)
            .map((page) => (
              <li key={page.href}>
                <Link href={page.href}>{page.label}</Link>
              </li>
            ))}
        </ul>
      </section>
    </>
  );
}
