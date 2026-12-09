'use client';

import { kenyaTime, shortId, Show, Table, useApi } from '../ui';

interface Delivery {
  id: string;
  farmerId: string;
  crop: string;
  weightKg: string;
  grade: string;
  collectionPoint: string;
  deliveredAt: string;
  receiptCode: string;
  receiptSmsStatus: string;
}

/** The cooperative's latest deliveries. */
export default function Deliveries() {
  const { result } = useApi<{ items: Delivery[] }>('deliveries?order=desc&limit=100');
  return (
    <>
      <h1>Deliveries</h1>
      <p>The latest 100, newest first.</p>
      <Show result={result}>
        {({ items }) => (
          <Table
            rows={items}
            rowKey={(row) => row.id}
            empty="No deliveries yet."
            columns={[
              { title: 'Delivered', cell: (row) => kenyaTime(row.deliveredAt) },
              { title: 'Crop', cell: (row) => row.crop },
              { title: 'Weight (kg)', cell: (row) => row.weightKg },
              { title: 'Grade', cell: (row) => row.grade },
              { title: 'Collection point', cell: (row) => row.collectionPoint },
              { title: 'Receipt', cell: (row) => row.receiptCode },
              { title: 'SMS', cell: (row) => row.receiptSmsStatus.replace(/_/g, ' ') },
              { title: 'Farmer', cell: (row) => <code>{shortId(row.farmerId)}</code> },
            ]}
          />
        )}
      </Show>
    </>
  );
}
