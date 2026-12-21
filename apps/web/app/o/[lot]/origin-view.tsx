'use client';

import type { OriginStep, OriginSummary } from '@asili-trace/shared';
import Link from 'next/link';
import { useCallback } from 'react';
import type { VerifierConfig } from '../../../lib/settings';
import { kenyaTime } from '../../../lib/verification';
import { Icon, type IconName } from '../../icons';
import {
  lotSummary,
  lotVerdict,
  readApi,
  useCheck,
  useLotCheck,
  Verdict,
} from '../../verify/checks';

const words = (value: string) => value.replace(/_/g, ' ');

const kenyaDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

const STEP_ICONS: Record<OriginStep['step'], IconName> = {
  processed: 'processing',
  dispatched: 'dispatches',
  received: 'received',
};

function stepText(step: OriginStep) {
  switch (step.step) {
    case 'processed':
      return `${step.organisation}: ${words(step.process ?? 'processing')}`;
    case 'dispatched':
      return `${step.organisation} sent it to ${step.to ?? 'the next buyer'}`;
    case 'received':
      return `${step.organisation} received it`;
  }
}

/** The lot's origin, with a badge from checking its whole history in this browser. */
export function OriginView({ lot, config }: { lot: string; config: VerifierConfig }) {
  const load = useCallback(
    () =>
      readApi<OriginSummary>(
        `/api/origin/${encodeURIComponent(lot)}`,
        'There is no lot with this code.',
      ),
    [lot],
  );
  const origin = useCheck(load).result;
  const check = useLotCheck(lot, config).result;

  if (origin.state === 'loading')
    return (
      <p role="status" className="loading">
        Loading the lot…
      </p>
    );
  if (origin.state === 'error')
    return <Verdict tone="wait" title="Not found" text={origin.message} />;
  const summary = origin.value;
  const { counties, cooperatives } = summary.region;

  return (
    <>
      <p className="lead">
        Lot <strong>{summary.lot.code}</strong>: {words(summary.lot.crop)},{' '}
        {words(summary.lot.productForm)}.
      </p>
      <dl className="details facts">
        <div className="fact accent-leaf">
          <span className="icon-badge">
            <Icon name="pin" />
          </span>
          <dt>Grown in</dt>
          <dd>{counties.length > 0 ? `${counties.join(', ')}, Kenya` : 'Kenya'}</dd>
        </div>
        <div className="fact accent-sun">
          <span className="icon-badge">
            <Icon name="building" />
          </span>
          <dt>Delivered to</dt>
          <dd>{cooperatives.length > 0 ? cooperatives.join(', ') : 'Not recorded'}</dd>
        </div>
        <div className="fact accent-cherry">
          <span className="icon-badge">
            <Icon name="calendar" />
          </span>
          <dt>Harvest</dt>
          <dd>
            {summary.harvest
              ? summary.harvest.from === summary.harvest.to
                ? kenyaDay(summary.harvest.from)
                : `${kenyaDay(summary.harvest.from)} to ${kenyaDay(summary.harvest.to)}`
              : 'Not recorded'}
          </dd>
        </div>
      </dl>
      {summary.steps.length > 0 && (
        <>
          <h2>What happened to it</h2>
          <ol className="history journey">
            {summary.steps.map((step) => (
              <li
                key={`${step.step}-${step.at}-${step.organisation}`}
                className={`step-${step.step}`}
              >
                <span className="history-mark">
                  <Icon name={STEP_ICONS[step.step]} />
                </span>
                {stepText(step)}
                <span className="when"> · {kenyaTime(step.at)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      <h2>Is this record genuine?</h2>
      {check.state === 'loading' && (
        <p role="status" className="loading">
          Checking every record against Hedera…
        </p>
      )}
      {check.state === 'error' && <Verdict tone="wait" title="Can’t check" text={check.message} />}
      {check.state === 'done' && <Verdict {...lotVerdict(lotSummary(check.value.statuses))} />}
      <p className="actions">
        <Link href={`/verify/lot/${encodeURIComponent(summary.lot.code)}`} className="btn btn-sky">
          See every record, and how it was checked
          <Icon name="arrow" />
        </Link>
      </p>
    </>
  );
}
