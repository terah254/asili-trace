'use client';

import { useState, type FormEvent } from 'react';
import { useMe } from '../layout';
import { api, formValues, kenyaTime, Pill, Show, Table, useAction, useApi } from '../ui';

interface Payment {
  id: string;
  memberNumber: string;
  amountKes: string;
  mpesaReceiptCode: string;
  paidAt: string;
  source: string;
  matchMethod: string;
  deliveryIds: string[];
  weightKg: string;
  verificationStatus: string;
}

interface ImportResult {
  preview: boolean;
  recorded: number;
  alreadyRecorded: number;
  skipped: number;
  rows: {
    line: number;
    outcome: string;
    reason?: string;
    amountKesCents?: number;
    deliveries?: number;
  }[];
}

const MATCHES: Record<string, string> = {
  chosen: 'Chosen deliveries',
  receipt_codes: 'Receipt codes in the statement',
  up_to_payment_date: 'Unpaid deliveries up to the payment',
  none: 'None: check it',
};

/**
 * Payments made on M-Pesa (SPEC section 7.9): record one, or import the M-Pesa statement. The
 * platform never moves money. Payments are checked with Daraja when it's set up.
 */
export default function Payments() {
  const me = useMe();
  const { result, reload } = useApi<{ items: Payment[] }>('payments?order=desc&limit=100');
  const manual = useAction();
  const upload = useAction();
  const [statement, setStatement] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const isManager = me.role === 'coop_manager';

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = formValues(form);
    const deliveryIds = (values.deliveryIds ?? '').split(/[\s,]+/).filter(Boolean);
    const ok = await manual.run(async () => {
      const payment = await api<Payment>('payments', 'POST', {
        farmerId: values.farmerId,
        amountKes: values.amountKes,
        mpesaReceiptCode: values.mpesaReceiptCode,
        paidAt: new Date(values.paidAt ?? '').toISOString(),
        ...(deliveryIds.length > 0 ? { deliveryIds } : {}),
      });
      return `Recorded ${payment.mpesaReceiptCode}, for ${payment.deliveryIds.length} deliveries.`;
    });
    if (ok) {
      form.reset();
      reload();
    }
  }

  async function check(file: File | undefined) {
    setPreview(null);
    if (!file) return;
    const text = await file.text();
    setStatement(text);
    await upload.run(async () => {
      const answer = await api<ImportResult>('payments/import', 'POST', {
        csv: text,
        preview: true,
      });
      setPreview(answer);
      return `Checked: ${answer.recorded} to record, ${answer.alreadyRecorded} already recorded, ${answer.skipped} skipped.`;
    });
  }

  async function confirmImport() {
    if (!statement) return;
    const ok = await upload.run(async () => {
      const answer = await api<ImportResult>('payments/import', 'POST', { csv: statement });
      setPreview(answer);
      return `Imported: ${answer.recorded} recorded, ${answer.alreadyRecorded} already recorded, ${answer.skipped} skipped.`;
    });
    if (ok) {
      setStatement(null);
      reload();
    }
  }

  return (
    <>
      <h1>Payments</h1>
      {isManager ? (
        <>
          <h2>Import the M-Pesa statement</h2>
          <p>
            Export the statement from the M-Pesa business portal as CSV. Each payment out is matched
            to a farmer by phone number. If several farmers share a phone, put the member number in
            A/C No. Delivery receipt codes in the account or details pick the deliveries. Names in
            the statement are never stored.
          </p>
          <input
            type="file"
            accept=".csv,text/csv"
            aria-label="M-Pesa statement (CSV)"
            onChange={(event) => void check(event.target.files?.[0])}
          />
          {upload.feedback}
          {preview ? (
            <Table
              rows={preview.rows}
              rowKey={(row) => String(row.line)}
              empty="The statement has no transactions."
              columns={[
                { title: 'Line', cell: (row) => row.line },
                { title: 'Outcome', cell: (row) => row.outcome.replace(/_/g, ' ') },
                {
                  title: 'KES',
                  cell: (row) => (row.amountKesCents ? (row.amountKesCents / 100).toFixed(2) : ''),
                },
                { title: 'Deliveries', cell: (row) => row.deliveries ?? '' },
                { title: 'Why skipped', cell: (row) => row.reason ?? '' },
              ]}
            />
          ) : null}
          {preview?.preview && preview.recorded > 0 ? (
            <button type="button" disabled={upload.busy} onClick={() => void confirmImport()}>
              Record {preview.recorded} payments
            </button>
          ) : null}

          <h2>Record a payment</h2>
          <form onSubmit={(event) => void record(event)} className="form">
            <label>
              Farmer ID
              <input name="farmerId" required pattern="[0-9a-fA-F-]{36}" />
            </label>
            <label>
              Amount (KES)
              <input name="amountKes" required inputMode="decimal" pattern="\d+(\.\d{1,2})?" />
            </label>
            <label>
              M-Pesa receipt code
              <input name="mpesaReceiptCode" required pattern="[A-Za-z0-9]{10}" />
            </label>
            <label>
              Paid at
              <input name="paidAt" type="datetime-local" required />
            </label>
            <label>
              Delivery IDs, if not all unpaid ones up to the payment
              <textarea name="deliveryIds" rows={2} />
            </label>
            <button type="submit" disabled={manual.busy}>
              Record payment
            </button>
            {manual.feedback}
          </form>
        </>
      ) : null}

      <h2>Recorded payments</h2>
      <Show result={result}>
        {({ items }) => (
          <Table
            rows={items}
            rowKey={(row) => row.id}
            empty="No payments recorded yet."
            columns={[
              { title: 'Paid', cell: (row) => kenyaTime(row.paidAt) },
              { title: 'Member', cell: (row) => row.memberNumber },
              { title: 'KES', cell: (row) => row.amountKes },
              { title: 'M-Pesa', cell: (row) => row.mpesaReceiptCode },
              {
                title: 'Deliveries',
                cell: (row) => `${row.deliveryIds.length} (${row.weightKg} kg)`,
              },
              { title: 'Matched by', cell: (row) => MATCHES[row.matchMethod] ?? row.matchMethod },
              { title: 'M-Pesa check', cell: (row) => <Pill value={row.verificationStatus} /> },
            ]}
          />
        )}
      </Show>
    </>
  );
}
