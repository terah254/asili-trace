'use client';

import { Pill, Show, Table, useApi } from '../ui';

interface Farmer {
  id: string;
  memberNumber: string;
  fullName: string;
  hasActiveConsent: boolean;
}

/** The cooperative's farmers. Names are decrypted by the API for the cooperative's own staff. */
export default function Farmers() {
  const { result } = useApi<{ items: Farmer[] }>('farmers?order=desc&limit=100');
  return (
    <>
      <h1>Farmers</h1>
      <p>The 100 most recently registered.</p>
      <Show result={result}>
        {({ items }) => (
          <Table
            rows={items}
            rowKey={(row) => row.id}
            empty="No farmers registered yet."
            columns={[
              { title: 'Member number', cell: (row) => row.memberNumber },
              { title: 'Name', cell: (row) => row.fullName },
              {
                title: 'Consent',
                cell: (row) => <Pill value={row.hasActiveConsent ? 'active' : 'withdrawn'} />,
              },
            ]}
          />
        )}
      </Show>
    </>
  );
}
