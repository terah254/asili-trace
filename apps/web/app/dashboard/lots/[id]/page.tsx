'use client';

import { COMPLIANCE_DISCLAIMER } from '@asili-trace/shared';
import { useParams } from 'next/navigation';
import type { FormEvent } from 'react';
import { useMe } from '../../layout';
import { api, formValues, kenyaTime, shortId, Show, Table, useAction, useApi } from '../../ui';
import type { Lot } from '../page';

interface LotDetail extends Lot {
  inputs: {
    id: string;
    sourceDeliveryId: string | null;
    sourceLotId: string | null;
    weightKg: string;
  }[];
  dispatches: {
    id: string;
    toOrganisationId: string;
    dispatchedWeightKg: string;
    dispatchedAt: string;
    receivedAt: string | null;
  }[];
  flags: { id: string; rule: string; severity: string; message: string; status: string }[];
}

interface CheckRun {
  checks: { plotId: string; riskLevel: string }[];
  notRun: { plotId: string; reason: string }[];
  remaining: number;
}

/**
 * One lot: its inputs, dispatches and flags, and what the user can do with it. Building an export
 * lot means adding parts of received lots, then closing it and dispatching it.
 */
export default function LotPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const { result, reload } = useApi<LotDetail>(`lots/${id}`);
  const { busy, run, feedback } = useAction();
  const holds = (lot: LotDetail) => lot.holderOrganisationId === me.organisation?.id;
  const canDownload = ['coop_manager', 'auditor', 'admin'].includes(me.role);
  const canCheck = ['coop_manager', 'auditor'].includes(me.role);

  async function act(
    event: FormEvent<HTMLFormElement>,
    action: (values: Record<string, string>) => Promise<string>,
  ) {
    event.preventDefault();
    const values = formValues(event.currentTarget);
    if (await run(() => action(values))) reload();
  }

  return (
    <Show result={result}>
      {(lot) => (
        <>
          <h1>Lot {lot.code}</h1>
          <p className="lead">
            {lot.crop}, {lot.productForm.replace(/_/g, ' ')} · {lot.status} · {lot.availableKg} kg
            available of {lot.producedKg} kg
          </p>
          {feedback}

          <h2>Inputs</h2>
          <Table
            rows={lot.inputs}
            rowKey={(row) => row.id}
            empty="No inputs yet."
            columns={[
              {
                title: 'From',
                cell: (row) =>
                  row.sourceDeliveryId
                    ? `Delivery ${shortId(row.sourceDeliveryId)}`
                    : `Lot ${shortId(row.sourceLotId ?? '')}`,
              },
              { title: 'Weight (kg)', cell: (row) => row.weightKg },
            ]}
          />

          {holds(lot) && lot.status === 'open' ? (
            <form
              className="form inline"
              onSubmit={(event) =>
                void act(event, async ({ source, weightKg }) => {
                  const input = weightKg ? { lotId: source, weightKg } : { deliveryId: source };
                  await api(`lots/${lot.id}/inputs`, 'POST', { inputs: [input] });
                  return 'Input added.';
                })
              }
            >
              <label>
                Delivery or lot ID
                <input name="source" required pattern="[0-9a-fA-F-]{36}" />
              </label>
              <label>
                Weight (kg), for part of a lot
                <input name="weightKg" inputMode="decimal" pattern="\d+(\.\d{1,3})?" />
              </label>
              <button type="submit" disabled={busy}>
                Add input
              </button>
            </form>
          ) : null}

          {holds(lot) && lot.status === 'open' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api(`lots/${lot.id}/close`, 'POST');
                  reload();
                  return 'Lot closed.';
                })
              }
            >
              Close the lot
            </button>
          ) : null}

          <h2>Dispatches</h2>
          <Table
            rows={lot.dispatches}
            rowKey={(row) => row.id}
            empty="Not dispatched."
            columns={[
              { title: 'To', cell: (row) => <code>{shortId(row.toOrganisationId)}</code> },
              { title: 'Weight (kg)', cell: (row) => row.dispatchedWeightKg },
              { title: 'Sent', cell: (row) => kenyaTime(row.dispatchedAt) },
              {
                title: 'Received',
                cell: (row) => (row.receivedAt ? kenyaTime(row.receivedAt) : 'Not yet'),
              },
            ]}
          />
          {holds(lot) && lot.status === 'closed' ? (
            <form
              className="form inline"
              onSubmit={(event) =>
                void act(event, async ({ toOrganisationId }) => {
                  await api(`lots/${lot.id}/dispatch`, 'POST', {
                    toOrganisationId,
                    dispatchedAt: new Date().toISOString(),
                  });
                  return 'Dispatched.';
                })
              }
            >
              <label>
                Receiving organisation ID
                <input name="toOrganisationId" required pattern="[0-9a-fA-F-]{36}" />
              </label>
              <button type="submit" disabled={busy}>
                Dispatch
              </button>
            </form>
          ) : null}

          <h2>Flags</h2>
          <Table
            rows={lot.flags}
            rowKey={(row) => row.id}
            empty="No flags."
            columns={[
              { title: 'Severity', cell: (row) => row.severity },
              { title: 'Problem', cell: (row) => row.message },
              { title: 'Status', cell: (row) => row.status },
            ]}
          />

          {canCheck || canDownload ? <h2>Deforestation risk and EUDR files</h2> : null}
          {canCheck ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const answer = await api<CheckRun>(
                    `lots/${lot.id}/compliance-checks`,
                    'POST',
                    {},
                  );
                  const levels = answer.checks.map((check) => check.riskLevel.replace(/_/g, ' '));
                  return `${answer.checks.length} plots checked (${levels.join(', ') || 'none'}), ${answer.notRun.length} not run${answer.remaining ? `, ${answer.remaining} left` : ''}.`;
                })
              }
            >
              Check the plots’ deforestation risk
            </button>
          ) : null}
          {canDownload ? (
            <p>
              <a href={`/api/lots/${lot.id}/eudr-geojson`} download>
                Download the EUDR GeoJSON file
              </a>{' '}
              ·{' '}
              <a href={`/api/lots/${lot.id}/evidence-pack`} download>
                Download the evidence pack (ZIP)
              </a>
            </p>
          ) : null}
          {canCheck || canDownload ? <p className="note">{COMPLIANCE_DISCLAIMER}</p> : null}
          <p>
            <a href={`/verify/lot/${lot.code}`}>Check this lot’s history against Hedera</a>
          </p>
        </>
      )}
    </Show>
  );
}
