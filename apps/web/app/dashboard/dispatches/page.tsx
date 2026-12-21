'use client';

import { useMe } from '../layout';
import { api, kenyaTime, Pill, Show, Table, useAction, useApi } from '../ui';

interface Dispatch {
  id: string;
  fromOrganisationId: string;
  toOrganisationId: string;
  dispatchedWeightKg: string;
  receivedWeightKg: string | null;
  dispatchedAt: string;
  receivedAt: string | null;
  lot: { code: string; crop: string; productForm: string };
}

/** Dispatches sent and received. Incoming ones can be received in full or with their weight. */
export default function Dispatches() {
  const me = useMe();
  const { result, reload } = useApi<{ items: Dispatch[] }>('dispatches?order=desc&limit=100');
  const { busy, run, feedback } = useAction();
  const canReceive = ['coop_manager', 'processor', 'exporter'].includes(me.role);

  function receive(dispatch: Dispatch) {
    const weight = window.prompt('Weight received, in kg', dispatch.dispatchedWeightKg);
    if (!weight) return;
    void run(async () => {
      await api(`dispatches/${dispatch.id}/receive`, 'POST', {
        receivedWeightKg: weight.trim(),
        receivedAt: new Date().toISOString(),
      });
      reload();
      return `Lot ${dispatch.lot.code} received.`;
    });
  }

  return (
    <>
      <h1>Dispatches</h1>
      {feedback}
      <Show result={result}>
        {({ items }) => (
          <Table
            rows={items}
            rowKey={(row) => row.id}
            empty="No dispatches yet."
            columns={[
              {
                title: 'Lot',
                cell: (row) =>
                  `${row.lot.code} (${row.lot.crop}, ${row.lot.productForm.replace(/_/g, ' ')})`,
              },
              {
                title: 'Direction',
                cell: (row) => (
                  <Pill
                    value={row.toOrganisationId === me.organisation?.id ? 'incoming' : 'outgoing'}
                  />
                ),
              },
              { title: 'Sent (kg)', cell: (row) => row.dispatchedWeightKg },
              { title: 'Sent', cell: (row) => kenyaTime(row.dispatchedAt) },
              {
                title: 'Received',
                cell: (row) =>
                  row.receivedAt ? (
                    `${row.receivedWeightKg ?? ''} kg, ${kenyaTime(row.receivedAt)}`
                  ) : canReceive && row.toOrganisationId === me.organisation?.id ? (
                    <button type="button" disabled={busy} onClick={() => receive(row)}>
                      Receive
                    </button>
                  ) : (
                    'Not yet'
                  ),
              },
            ]}
          />
        )}
      </Show>
    </>
  );
}
