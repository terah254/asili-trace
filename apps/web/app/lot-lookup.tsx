'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Icon } from './icons';

/** Opens a lot's origin page from its code, as its QR code would. */
export function LotLookup() {
  const router = useRouter();
  const [code, setCode] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lot = code.trim().toUpperCase();
    if (lot) router.push(`/o/${encodeURIComponent(lot)}`);
  }

  return (
    <form id="check" className="lookup" role="search" onSubmit={submit}>
      <label htmlFor="lot-code" className="sr-only">
        Lot code
      </label>
      <input
        id="lot-code"
        name="lot"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        placeholder="Lot code, like L-2N81GTBD"
        autoComplete="off"
        spellCheck={false}
        required
      />
      <button type="submit" className="btn-sun">
        <Icon name="search" />
        Check a lot
      </button>
    </form>
  );
}
