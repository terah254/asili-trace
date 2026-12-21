'use client';

import {
  COMPLIANCE_DISCLAIMER,
  type VerifiableEvent,
  type VerifiableLot,
} from '@asili-trace/shared';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type { VerifierConfig } from '../../lib/settings';
import {
  CHECK_TITLES,
  checkEvents,
  complianceRecord,
  eventLabel,
  failureText,
  kenyaTime,
  signatureValid,
  type ComplianceRecord,
  type EventStatus,
} from '../../lib/verification';

type Loaded<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'error'; readonly message: string }
  | { readonly state: 'done'; readonly value: T };

/** Reads our API through this site. A 404 means the record doesn't exist. */
export async function readApi<T>(path: string, missing: string): Promise<T> {
  const response = await fetch(path, {
    cache: 'no-store',
    headers: { accept: 'application/json' },
  });
  if (response.status === 404 || response.status === 400) throw new Error(missing);
  if (!response.ok)
    throw new Error('The Asili Trace server could not be reached. Try again later.');
  return (await response.json()) as T;
}

/** Loads and checks, and lets the reader check again. */
export function useCheck<T>(load: () => Promise<T>) {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // Ignores the answer if the page has moved on, for example after "Check again".
    let current = true;
    load().then(
      (value) => {
        if (current) setResult({ state: 'done', value });
      },
      (error: unknown) => {
        if (current) {
          setResult({
            state: 'error',
            message: error instanceof Error ? error.message : 'Something went wrong.',
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [load, attempt]);
  const run = useCallback(() => {
    setResult({ state: 'loading' });
    setAttempt((count) => count + 1);
  }, []);
  return { result, run };
}

/** The headline for one record. */
export function verdict(status: EventStatus, config: VerifierConfig) {
  switch (status.kind) {
    case 'checked': {
      if (status.result.ok) {
        return {
          tone: 'pass',
          title: 'Verified',
          text: `This record has not changed since Hedera recorded it on ${kenyaTime(status.result.anchoredAt ?? '')}.`,
        } as const;
      }
      const failed = status.result.checks.find((check) => !check.ok);
      return {
        tone: 'fail',
        title: 'Not verified',
        text: failed?.reason ? failureText(failed.reason, config) : 'A check failed.',
      } as const;
    }
    case 'not_anchored':
      return {
        tone: 'wait',
        title: 'Not anchored yet',
        text: 'Records are added to Hedera in batches every few minutes. Check again later.',
      } as const;
    case 'waiting':
      return {
        tone: 'wait',
        title: 'Waiting for Hedera',
        text: 'This record is in a batch that Hedera has not accepted yet. Check again later.',
      } as const;
    case 'not_configured':
      return {
        tone: 'wait',
        title: 'Can’t check',
        text: 'This site has not been told which Hedera account publishes Asili Trace’s records.',
      } as const;
    case 'mirror_unavailable':
      return {
        tone: 'wait',
        title: 'Can’t reach Hedera',
        text: 'Hedera’s mirror node did not answer. This says nothing about the record. Try again.',
      } as const;
  }
}

const SYMBOLS = { pass: '✓', fail: '✗', wait: '…' } as const;

export function Verdict(props: { tone: 'pass' | 'fail' | 'wait'; title: string; text: string }) {
  return (
    <section className={`verdict verdict-${props.tone}`} role="status" aria-live="polite">
      <span className="verdict-icon" aria-hidden="true">
        {SYMBOLS[props.tone]}
      </span>
      <p className="verdict-title">{props.title}</p>
      <p>{props.text}</p>
    </section>
  );
}

function Checks({
  item,
  status,
  config,
}: {
  item: VerifiableEvent;
  status: EventStatus;
  config: VerifierConfig;
}) {
  if (status.kind !== 'checked' || !item.anchor) return null;
  const anchor = item.anchor;
  const passed: Record<string, string> = {
    contents: `Its SHA-256 fingerprint is ${item.event.hash}.`,
    batch: `It is record ${anchor.leafIndex + 1} of ${anchor.eventCount} in batch ${anchor.batchId}.`,
    hedera: `Message ${anchor.sequenceNumber} in topic ${anchor.topicId}, on Hedera ${config.network}, recorded on ${kenyaTime(status.result.anchoredAt ?? anchor.to)}.`,
    publisher: `It was paid for by Asili Trace’s account, ${config.publisherAccountId}.`,
  };
  return (
    <section>
      <h2>What was checked</h2>
      <ul className="checks">
        {status.result.checks.map((check) => (
          <li key={check.name} className={check.ok ? 'pass' : 'fail'}>
            <span className="check-mark" aria-hidden="true">
              {check.ok ? '✓' : '✗'}
            </span>
            <span className="check-body">
              <strong>{CHECK_TITLES[check.name]}.</strong>{' '}
              {check.ok
                ? passed[check.name]
                : check.reason
                  ? failureText(check.reason, config)
                  : ''}
            </span>
          </li>
        ))}
      </ul>
      <p className="note">
        Your browser did these checks itself. It hashed the record, followed its proof to the
        batch’s root, and read the root from{' '}
        <a href={status.mirrorUrl} rel="noreferrer" target="_blank">
          Hedera’s public mirror node
        </a>
        , not from Asili Trace’s server.
      </p>
    </section>
  );
}

function Details({ item }: { item: VerifiableEvent }) {
  return (
    <section>
      <h2>The record</h2>
      <dl className="details">
        <dt>What happened</dt>
        <dd>{eventLabel(item.event.type)}</dd>
        <dt>When</dt>
        <dd>{kenyaTime(item.event.at)}</dd>
        <dt>Record ID</dt>
        <dd>
          <code>{item.event.id}</code>
        </dd>
      </dl>
      <details>
        <summary>Show the record’s contents</summary>
        <p className="note">
          Personal details, such as names and phone numbers, are never in records. Only keyed hashes
          of them are.
        </p>
        <pre>{JSON.stringify(item.event.payload, null, 2)}</pre>
      </details>
    </section>
  );
}

/** A deforestation risk check: its result, whether the agent's signature holds, and what it means. */
function ComplianceDetails({ record }: { record: ComplianceRecord }) {
  const [valid, setValid] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    void signatureValid(record).then((ok) => {
      if (current) setValid(ok);
    });
    return () => {
      current = false;
    };
  }, [record]);
  const { verdict } = record;
  return (
    <section>
      <h2>Deforestation risk check</h2>
      <dl className="details">
        <dt>Result</dt>
        <dd>{record.label}</dd>
        <dt>Tool</dt>
        <dd>
          {verdict.tool} {verdict.tool_version}
        </dd>
        <dt>Checked</dt>
        <dd>{kenyaTime(verdict.checked_at)}</dd>
        <dt>Signature</dt>
        <dd className={valid === false ? 'fail' : undefined}>
          {valid === null
            ? 'Checking…'
            : valid
              ? '✓ Signed by the compliance agent. Your browser checked the signature.'
              : '✗ The signature does not match the result, so it has been changed.'}
        </dd>
      </dl>
      {record.test ? (
        <p className="note">
          <strong>Test result.</strong> This was made up by the agent’s test mode. It is not a real
          assessment.
        </p>
      ) : null}
      <p className="note">{COMPLIANCE_DISCLAIMER}</p>
    </section>
  );
}

/** The page for one record. */
export function EventCheck({ eventId, config }: { eventId: string; config: VerifierConfig }) {
  const load = useCallback(async () => {
    const item = await readApi<VerifiableEvent>(
      `/api/verify/${encodeURIComponent(eventId)}`,
      'There is no record with this ID.',
    );
    const [status] = await checkEvents([item], config);
    return { item, status: status! };
  }, [eventId, config]);
  const { result, run } = useCheck(load);

  if (result.state === 'loading')
    return (
      <p role="status" className="loading">
        Checking the record against Hedera…
      </p>
    );
  if (result.state === 'error')
    return <Verdict tone="wait" title="Can’t check" text={result.message} />;
  const { item, status } = result.value;
  return (
    <>
      <Verdict {...verdict(status, config)} />
      <Checks item={item} status={status} config={config} />
      {complianceRecord(item) ? <ComplianceDetails record={complianceRecord(item)!} /> : null}
      <Details item={item} />
      <button type="button" className="btn-sky" onClick={run}>
        Check again
      </button>
    </>
  );
}

/** Counts for a lot's records. */
export function lotSummary(statuses: readonly EventStatus[]) {
  const verified = statuses.filter((s) => s.kind === 'checked' && s.result.ok).length;
  const failed = statuses.filter((s) => s.kind === 'checked' && !s.result.ok).length;
  return { verified, failed, waiting: statuses.length - verified - failed, total: statuses.length };
}

export function lotVerdict(summary: ReturnType<typeof lotSummary>) {
  if (summary.failed > 0) {
    return {
      tone: 'fail',
      title: 'Not verified',
      text: `${summary.failed} of ${summary.total} records in this lot’s history failed the check.`,
    } as const;
  }
  if (summary.waiting > 0) {
    return {
      tone: 'wait',
      title: 'Partly verified',
      text: `${summary.verified} of ${summary.total} records are verified. The others are waiting to be anchored on Hedera.`,
    } as const;
  }
  return {
    tone: 'pass',
    title: 'Verified',
    text: `All ${summary.total} records in this lot’s history match what was anchored on Hedera.`,
  } as const;
}

/** Loads a lot's history and checks every record. */
export function useLotCheck(lot: string, config: VerifierConfig) {
  const load = useCallback(async () => {
    const body = await readApi<VerifiableLot>(
      `/api/verify/lot/${encodeURIComponent(lot)}`,
      'There is no lot with this code.',
    );
    return { body, statuses: await checkEvents(body.events, config) };
  }, [lot, config]);
  return useCheck(load);
}

/** The page for a lot's whole history. */
export function LotCheck({ lot, config }: { lot: string; config: VerifierConfig }) {
  const { result, run } = useLotCheck(lot, config);
  if (result.state === 'loading')
    return (
      <p role="status" className="loading">
        Checking the lot’s history against Hedera…
      </p>
    );
  if (result.state === 'error')
    return <Verdict tone="wait" title="Can’t check" text={result.message} />;
  const { body, statuses } = result.value;
  const risks = body.events.map(complianceRecord);
  return (
    <>
      <p className="lead">
        Lot <strong>{body.lot.code}</strong>: {body.lot.crop},{' '}
        {body.lot.productForm.replace(/_/g, ' ')}.
      </p>
      <Verdict {...lotVerdict(lotSummary(statuses))} />
      <h2>Its history, oldest first</h2>
      <ol className="history">
        {body.events.map((item, index) => {
          const shown = verdict(statuses[index]!, config);
          return (
            <li key={item.event.id} className={`history-${shown.tone}`}>
              <span className="history-mark" aria-hidden="true">
                {SYMBOLS[shown.tone]}
              </span>
              <Link href={`/verify/${item.event.id}`}>{eventLabel(item.event.type)}</Link>
              {risks[index] ? (
                <span className="risk">
                  {' '}
                  · {risks[index].label}
                  {risks[index].test ? ' (test result)' : ''}
                </span>
              ) : null}
              <span className="when"> · {kenyaTime(item.event.at)}</span>
              <span className="state"> · {shown.title}</span>
            </li>
          );
        })}
      </ol>
      {risks.some(Boolean) ? <p className="note">{COMPLIANCE_DISCLAIMER}</p> : null}
      <button type="button" className="btn-sky" onClick={run}>
        Check again
      </button>
    </>
  );
}
