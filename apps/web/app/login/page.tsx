'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { CSRF_HEADER } from '../../lib/session';
import { BrandMark, Icon } from '../icons';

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
    <div className="auth">
      <aside className="auth-art">
        <Link href="/" className="brand">
          <BrandMark />
          Asili Trace
        </Link>
        <div>
          <p className="kicker">
            <Icon name="leaf" />
            Staff dashboard
          </p>
          <p className="auth-headline">
            From the farmer’s delivery to export, every step on record.
          </p>
          <ul className="auth-points">
            <li className="accent-sun">
              <span className="icon-badge">
                <Icon name="lots" />
              </span>
              Build lots, process them and send them on
            </li>
            <li className="accent-cherry">
              <span className="icon-badge">
                <Icon name="flags" />
              </span>
              Review deliveries the anomaly model flags
            </li>
            <li className="accent-sky">
              <span className="icon-badge">
                <Icon name="chain" />
              </span>
              Watch every record anchor on Hedera
            </li>
          </ul>
        </div>
        <p className="auth-foot">Clerks sign in on the field app with their PIN instead.</p>
      </aside>
      <main className="auth-main">
        <div className="auth-card">
          <h1>Sign in</h1>
          <p className="muted">For cooperative, mill, exporter, auditor and admin staff.</p>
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
          <Link href="/" className="auth-back">
            <Icon name="search" />
            Check a lot instead
          </Link>
        </div>
      </main>
    </div>
  );
}
