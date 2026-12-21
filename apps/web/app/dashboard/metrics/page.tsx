'use client';

import { Icon, type IconName } from '../../icons';
import { useMe } from '../layout';
import { Show, useApi } from '../ui';

type Metrics = Record<string, unknown> & {
  scope: { organisationId: string | null };
  generatedAt: string;
};

const GROUPS: {
  title: string;
  icon: IconName;
  accent: 'leaf' | 'sun' | 'cherry' | 'sky';
  items: [string, string][];
}[] = [
  {
    title: 'Farmers',
    icon: 'farmers',
    accent: 'leaf',
    items: [
      ['farmersWithConsent', 'Farmers with active consent'],
      ['farmers', 'Farmers registered'],
    ],
  },
  {
    title: 'Plots',
    icon: 'plots',
    accent: 'leaf',
    items: [
      ['plotsMapped', 'Plots mapped'],
      ['plotPolygons', 'Plots mapped as boundaries'],
      ['plotPoints', 'Plots mapped as points'],
      ['mappedAreaHa', 'Mapped area (ha)'],
    ],
  },
  {
    title: 'Deliveries',
    icon: 'deliveries',
    accent: 'sun',
    items: [
      ['deliveries', 'Deliveries'],
      ['kgByCrop.coffee', 'Coffee traced (kg)'],
      ['kgByCrop.macadamia', 'Macadamia traced (kg)'],
    ],
  },
  {
    title: 'Records on Hedera',
    icon: 'chain',
    accent: 'sky',
    items: [
      ['events', 'Records created'],
      ['eventsAnchored', 'Records anchored on Hedera'],
    ],
  },
  {
    title: 'Flags',
    icon: 'flags',
    accent: 'cherry',
    items: [
      ['flagsRaised', 'Flags raised'],
      ['flagsResolved', 'Flags resolved'],
      ['flagsExplained', 'Flags explained'],
      ['flagsOpen', 'Flags open'],
    ],
  },
  {
    title: 'Payments',
    icon: 'payments',
    accent: 'sun',
    items: [
      ['payments', 'Payments recorded'],
      ['paymentsKes', 'Payments (KES)'],
      ['paymentsVerified', 'Payments confirmed by M-Pesa'],
      ['deliveriesPaid', 'Deliveries matched to a payment'],
    ],
  },
  {
    title: 'Public checks',
    icon: 'qr',
    accent: 'sky',
    items: [['verifyPageViews.total', 'Verify and origin page requests (whole platform)']],
  },
];

const get = (metrics: Metrics, path: string) =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) => (value as Record<string, unknown> | undefined)?.[key],
      metrics,
    );

/** How much of the record is on Hedera, when both counts are known. */
function AnchoredMeter({ metrics }: { metrics: Metrics }) {
  const total = Number(metrics.events);
  const anchored = Number(metrics.eventsAnchored);
  if (!Number.isFinite(total) || !Number.isFinite(anchored) || total <= 0) return null;
  const percent = Math.round((anchored / total) * 100);
  return (
    <label className="meter">
      {percent}% of records are anchored on Hedera
      <progress max={total} value={anchored} />
    </label>
  );
}

/** The metrics page for the grant application (SPEC section 7.11), with a CSV download. */
export default function MetricsPage() {
  const me = useMe();
  const { result } = useApi<Metrics>('metrics');
  return (
    <>
      <h1>Metrics</h1>
      <p>
        {me.role === 'admin'
          ? 'The whole platform.'
          : `${me.organisation?.name ?? 'Your organisation'} only.`}{' '}
        Every number is counted directly from the database.
      </p>
      <p className="actions">
        <a href="/api/metrics.csv" download className="btn btn-sun">
          <Icon name="download" />
          Download as CSV
        </a>
      </p>
      <Show result={result}>
        {(metrics) => (
          <>
            <AnchoredMeter metrics={metrics} />
            <div className="metric-groups">
              {GROUPS.map((group) => (
                <section key={group.title} className={`metric-group accent-${group.accent}`}>
                  <h2>
                    <span className="icon-badge">
                      <Icon name={group.icon} />
                    </span>
                    {group.title}
                  </h2>
                  <dl className="metric-list">
                    {group.items.map(([path, label]) => (
                      <div key={path} className="metric">
                        <dt>{label}</dt>
                        <dd data-metric={path}>{String(get(metrics, path) ?? '')}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </>
        )}
      </Show>
    </>
  );
}
