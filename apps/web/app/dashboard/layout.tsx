'use client';

import Link from 'next/link';
import { createContext, useContext, type ReactNode } from 'react';
import { api, Show, useApi } from './ui';

// The signed-in dashboard (SPEC section 7.11). Each role sees the pages it can use. The API
// checks every request, so hiding a link is only for convenience.

export interface Me {
  id: string;
  name: string;
  role: 'clerk' | 'coop_manager' | 'processor' | 'exporter' | 'auditor' | 'admin';
  organisation: { id: string; type: string; name: string; county: string } | null;
}

const MeContext = createContext<Me | null>(null);

/** The signed-in user. Only inside the dashboard. */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe outside the dashboard');
  return me;
}

const PAGES: { href: string; label: string; roles: readonly Me['role'][] }[] = [
  {
    href: '/dashboard',
    label: 'Overview',
    roles: ['clerk', 'coop_manager', 'processor', 'exporter', 'auditor', 'admin'],
  },
  { href: '/dashboard/deliveries', label: 'Deliveries', roles: ['clerk', 'coop_manager', 'admin'] },
  { href: '/dashboard/farmers', label: 'Farmers', roles: ['clerk', 'coop_manager', 'admin'] },
  { href: '/dashboard/plots', label: 'Plots map', roles: ['clerk', 'coop_manager', 'admin'] },
  {
    href: '/dashboard/lots',
    label: 'Lots',
    roles: ['coop_manager', 'processor', 'exporter', 'auditor', 'admin'],
  },
  {
    href: '/dashboard/dispatches',
    label: 'Dispatches',
    roles: ['coop_manager', 'processor', 'exporter', 'auditor', 'admin'],
  },
  {
    href: '/dashboard/processing',
    label: 'Processing',
    roles: ['coop_manager', 'processor', 'exporter'],
  },
  {
    href: '/dashboard/flags',
    label: 'Flags',
    roles: ['coop_manager', 'processor', 'exporter', 'admin'],
  },
  { href: '/dashboard/payments', label: 'Payments', roles: ['coop_manager', 'admin'] },
  {
    href: '/dashboard/metrics',
    label: 'Metrics',
    roles: ['coop_manager', 'processor', 'exporter', 'admin'],
  },
];

export const pagesFor = (role: Me['role']) => PAGES.filter((page) => page.roles.includes(role));

async function signOut() {
  await api('session', 'DELETE');
  window.location.assign('/login');
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const { result } = useApi<Me>('me');
  return (
    <div className="dashboard">
      <Show result={result}>
        {(me) => (
          <MeContext.Provider value={me}>
            <header className="dashboard-header">
              <strong>Asili Trace</strong>
              <span>
                {me.name} · {me.role.replace('_', ' ')}
                {me.organisation ? ` · ${me.organisation.name}` : ''}
              </span>
              <button type="button" onClick={() => void signOut()}>
                Sign out
              </button>
            </header>
            <nav aria-label="Dashboard" className="dashboard-nav">
              {pagesFor(me.role).map((page) => (
                <Link key={page.href} href={page.href}>
                  {page.label}
                </Link>
              ))}
            </nav>
            <main className="dashboard-main">{children}</main>
          </MeContext.Provider>
        )}
      </Show>
    </div>
  );
}
