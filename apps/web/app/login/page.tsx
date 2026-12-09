'use client';

import { useState, type FormEvent } from 'react';
import { CSRF_HEADER } from '../../lib/session';

/** Signs in to the dashboard. Clerks use the field app with their PIN instead. */
export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', [CSRF_HEADER]: '1' },
      body: JSON.stringify({ email: data.get('email'), password: data.get('password') }),
    }).catch(() => null);
    setBusy(false);
    if (response?.ok) {
      const next = new URLSearchParams(window.location.search).get('next');
      // Only paths on this site, so a link can't send someone elsewhere after signing in.
      window.location.assign(next?.startsWith('/dashboard') ? next : '/dashboard');
    } else {
      setError(
        response?.status === 401 || response?.status === 400
          ? 'The email address or password is wrong.'
          : 'Could not sign in. Try again later.',
      );
    }
  }

  return (
    <main>
      <h1>Sign in</h1>
      <form onSubmit={(event) => void submit(event)} className="form">
        <label>
          Email address
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
      </form>
    </main>
  );
}
