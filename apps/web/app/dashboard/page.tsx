'use client';

import Link from 'next/link';
import { Icon } from '../icons';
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
const TILE_ACCENTS = ['cherry', 'sun', 'leaf', 'sky'] as const;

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
      <p>{me.organisation ? me.organisation.name : 'The whole platform'}, at a glance.</p>
      <div className="stat-grid">
        {ANCHORING_ROLES.includes(me.role) ? (
          <section className="stat-card accent-sky">
            <h2>
              <Icon name="chain" />
              Anchoring on Hedera
            </h2>
            <Show result={anchoring.result}>
              {(status) => (
                <>
                  {status.alerts.length > 0 ? (
                    <p role="alert" className="banner">
                      {status.alerts.length} batch{status.alerts.length === 1 ? '' : 'es'} not
                      confirmed after 30 minutes. They are retried automatically.
                    </p>
                  ) : null}
                  <div className="stat-figures">
                    <div className="stat-figure">
                      <strong>{status.batches.confirmed ?? 0}</strong>
                      <span>Batches on Hedera</span>
                    </div>
                    <div className="stat-figure">
                      <strong>{status.unanchoredEvents.count}</strong>
                      <span>Waiting for a batch</span>
                    </div>
                  </div>
                  <p className="status-line">
                    {status.enabled ? <span className="live-dot" aria-hidden="true" /> : null}
                    <span>
                      {status.enabled
                        ? `Anchoring on ${status.network}.`
                        : 'Anchoring is not set up.'}{' '}
                      {status.batches.confirmed ?? 0} batches confirmed,{' '}
                      {status.unanchoredEvents.count} records waiting for a batch.
                    </span>
                  </p>
                </>
              )}
            </Show>
          </section>
        ) : null}
        {me.role !== 'clerk' && me.role !== 'auditor' ? (
          <section className="stat-card accent-cherry">
            <h2>
              <Icon name="flags" />
              Flags
            </h2>
            <Show result={flags.result}>
              {(value) => (
                <>
                  <div className="stat-figures">
                    <div className="stat-figure">
                      <strong>{value.items.length === 100 ? '100+' : value.items.length}</strong>
                      <span>Open flags</span>
                    </div>
                  </div>
                  <p>
                    <Link href="/dashboard/flags">
                      {value.items.length === 100 ? '100 or more' : value.items.length} open flags
                      to review
                    </Link>
                  </p>
                </>
              )}
            </Show>
          </section>
        ) : null}
      </div>
      <section>
        <h2>Pages</h2>
        <ul className="tile-grid">
          {pagesFor(me.role)
            .slice(1)
            .map((page, index) => (
              <li key={page.href} className={`accent-${TILE_ACCENTS[index % TILE_ACCENTS.length]}`}>
                <Link href={page.href} className="tile">
                  <span className="icon-badge">
                    <Icon name={page.icon} />
                  </span>
                  <span>
                    <strong>{page.label}</strong>
                    <span className="tile-desc">{page.blurb}</span>
                  </span>
                </Link>
              </li>
            ))}
        </ul>
      </section>
    </>
  );
}
