'use client';

import Link from 'next/link';
import type { FormEvent } from 'react';
import { useMe } from '../layout';
import { api, formValues, kenyaTime, Pill, Show, Table, useAction, useApi } from '../ui';

export interface Lot {
  id: string;
  code: string;
  crop: string;
  productForm: string;
  status: string;
  organisationId: string;
  holderOrganisationId: string;
  availableKg: string;
  producedKg: string;
  createdAt: string;
}

const FORMS: Record<string, string[]> = {
  coffee: ['cherry', 'parchment', 'green'],
  macadamia: ['nuts_in_shell', 'kernel'],
};

/** Lots the organisation made, holds or was sent, and a form to start a new one. */
export default function Lots() {
  const me = useMe();
  const { result, reload } = useApi<{ items: Lot[] }>('lots?order=desc&limit=100');
  const { busy, run, feedback } = useAction();
  const canCreate = ['coop_manager', 'processor', 'exporter'].includes(me.role);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [crop, productForm] = (formValues(event.currentTarget).kind ?? '').split(':');
    const ok = await run(async () => {
      const lot = await api<Lot>('lots', 'POST', { crop, productForm });
      return `Lot ${lot.code} created. Open it to add inputs.`;
    });
    if (ok) reload();
  }

  return (
    <>
      <h1>Lots</h1>
      {canCreate ? (
        <form onSubmit={(event) => void create(event)} className="form inline">
          <label>
            New lot
            <select name="kind" required>
              {Object.entries(FORMS).flatMap(([crop, forms]) =>
                forms.map((form) => (
                  <option key={`${crop}:${form}`} value={`${crop}:${form}`}>
                    {crop}, {form.replace(/_/g, ' ')}
                  </option>
                )),
              )}
            </select>
          </label>
          <button type="submit" disabled={busy}>
            Create lot
          </button>
          {feedback}
        </form>
      ) : null}
      <Show result={result}>
        {({ items }) => (
          <Table
            rows={items}
            rowKey={(row) => row.id}
            empty="No lots yet."
            columns={[
              {
                title: 'Lot',
                cell: (row) => (
                  <Link href={`/dashboard/lots/${row.id}`} className="lot-code">
                    {row.code}
                  </Link>
                ),
              },
              {
                title: 'Crop',
                cell: (row) => `${row.crop}, ${row.productForm.replace(/_/g, ' ')}`,
              },
              { title: 'Status', cell: (row) => <Pill value={row.status} /> },
              { title: 'Available (kg)', cell: (row) => row.availableKg },
              {
                title: 'Held by',
                cell: (row) =>
                  row.holderOrganisationId === me.organisation?.id ? 'Us' : 'Another organisation',
              },
              { title: 'Created', cell: (row) => kenyaTime(row.createdAt) },
            ]}
          />
        )}
      </Show>
    </>
  );
}
