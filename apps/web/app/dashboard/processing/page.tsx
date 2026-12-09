'use client';

import type { FormEvent } from 'react';
import { api, formValues, useAction } from '../ui';

const PROCESSES = ['pulping', 'drying', 'milling', 'cracking', 'sorting'];
const FORMS = ['cherry', 'parchment', 'green', 'nuts_in_shell', 'kernel'];

/**
 * Records processing: weight taken from one lot the organisation holds, and the new lot it
 * becomes. The API checks the weights against the conversion ratios and flags any breach.
 */
export default function Processing() {
  const { busy, run, feedback } = useAction();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = formValues(form);
    const ok = await run(async () => {
      const result = await api<{ outputs: { id: string; code?: string }[] }>(
        'transformations',
        'POST',
        {
          process: values.process,
          performedAt: new Date().toISOString(),
          inputs: [{ lotId: values.inputLot, weightKg: values.inputKg }],
          outputs: [{ productForm: values.outputForm, weightKg: values.outputKg }],
        },
      );
      return `Recorded. New lot ${result.outputs.map((output) => output.code ?? output.id).join(', ')}.`;
    });
    if (ok) form.reset();
  }

  return (
    <>
      <h1>Processing</h1>
      <form onSubmit={(event) => void submit(event)} className="form">
        <label>
          Process
          <select name="process" required>
            {PROCESSES.map((process) => (
              <option key={process}>{process}</option>
            ))}
          </select>
        </label>
        <label>
          Input lot ID
          <input name="inputLot" required pattern="[0-9a-fA-F-]{36}" />
        </label>
        <label>
          Weight taken from it (kg)
          <input name="inputKg" required inputMode="decimal" pattern="\d+(\.\d{1,3})?" />
        </label>
        <label>
          Output form
          <select name="outputForm" required>
            {FORMS.map((form) => (
              <option key={form} value={form}>
                {form.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </label>
        <label>
          Output weight (kg)
          <input name="outputKg" required inputMode="decimal" pattern="\d+(\.\d{1,3})?" />
        </label>
        <button type="submit" disabled={busy}>
          Record processing
        </button>
        {feedback}
      </form>
    </>
  );
}
