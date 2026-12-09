'use client';

import { useMe } from '../layout';
import { Show, useApi } from '../ui';

type Metrics = Record<string, unknown> & {
  scope: { organisationId: string | null };
  generatedAt: string;
};

const LABELS: [string, string][] = [
  ['farmersWithConsent', 'Farmers with active consent'],
  ['farmers', 'Farmers registered'],
  ['plotsMapped', 'Plots mapped'],
  ['plotPolygons', 'Plots mapped as boundaries'],
  ['plotPoints', 'Plots mapped as points'],
  ['mappedAreaHa', 'Mapped area (ha)'],
  ['deliveries', 'Deliveries'],
  ['kgByCrop.coffee', 'Coffee traced (kg)'],
  ['kgByCrop.macadamia', 'Macadamia traced (kg)'],
  ['events', 'Records created'],
  ['eventsAnchored', 'Records anchored on Hedera'],
  ['flagsRaised', 'Flags raised'],
  ['flagsResolved', 'Flags resolved'],
  ['flagsExplained', 'Flags explained'],
  ['flagsOpen', 'Flags open'],
  ['payments', 'Payments recorded'],
  ['paymentsKes', 'Payments (KES)'],
  ['paymentsVerified', 'Payments confirmed by M-Pesa'],
  ['deliveriesPaid', 'Deliveries matched to a payment'],
  ['verifyPageViews.total', 'Verify and origin page requests (whole platform)'],
];

const get = (metrics: Metrics, path: string) =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) => (value as Record<string, unknown> | undefined)?.[key],
      metrics,
    );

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
      <p>
        <a href="/api/metrics.csv" download>
          Download as CSV
        </a>
      </p>
      <Show result={result}>
        {(metrics) => (
          <table className="metrics">
            <tbody>
              {LABELS.map(([path, label]) => (
                <tr key={path}>
                  <th scope="row">{label}</th>
                  <td data-metric={path}>{String(get(metrics, path) ?? '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Show>
    </>
  );
}
