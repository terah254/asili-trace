'use client';

import { useState } from 'react';
import { useMe } from '../layout';
import { api, kenyaTime, Pill, shortId, Show, Table, useAction, useApi } from '../ui';

interface Flag {
  id: string;
  entityType: string;
  entityId: string;
  rule: string;
  severity: string;
  message: string;
  status: string;
  explanation: string | null;
  createdAt: string;
}

/**
 * Flags and their review (SPEC section 7.4). Explaining a flag unblocks a lot. Resolving it closes
 * it. Both need a written reason, and both are anchored.
 */
export default function Flags() {
  const me = useMe();
  const [status, setStatus] = useState('open');
  const { result, reload } = useApi<{ items: Flag[] }>(`flags?status=${status}&limit=100`);
  const { busy, run, feedback } = useAction();
  const canReview = ['coop_manager', 'processor', 'exporter'].includes(me.role);

  function review(flag: Flag, action: 'explain' | 'resolve') {
    const explanation = window.prompt(
      action === 'explain' ? 'Why is this acceptable?' : 'What was done about it?',
      flag.explanation ?? '',
    );
    if (!explanation?.trim()) return;
    void run(async () => {
      await api(`flags/${flag.id}/${action}`, 'POST', { explanation: explanation.trim() });
      reload();
      return action === 'explain' ? 'Flag explained.' : 'Flag resolved.';
    });
  }

  return (
    <>
      <h1>Flags</h1>
      <label>
        Show{' '}
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="open">Open</option>
          <option value="explained">Explained</option>
          <option value="resolved">Resolved</option>
        </select>
      </label>
      {feedback}
      <Show result={result}>
        {({ items }) => (
          <Table
            rows={items}
            rowKey={(row) => row.id}
            empty={`No ${status} flags.`}
            columns={[
              { title: 'Raised', cell: (row) => kenyaTime(row.createdAt) },
              { title: 'Severity', cell: (row) => <Pill value={row.severity} /> },
              { title: 'On', cell: (row) => `${row.entityType} ${shortId(row.entityId)}` },
              { title: 'Problem', cell: (row) => row.message },
              {
                title: 'Review',
                cell: (row) =>
                  canReview && row.status !== 'resolved' ? (
                    <>
                      {row.status === 'open' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => review(row, 'explain')}
                        >
                          Explain
                        </button>
                      ) : null}{' '}
                      <button type="button" disabled={busy} onClick={() => review(row, 'resolve')}>
                        Resolve
                      </button>
                    </>
                  ) : (
                    (row.explanation ?? '')
                  ),
              },
            ]}
          />
        )}
      </Show>
    </>
  );
}
