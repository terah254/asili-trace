'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, type ReactNode } from 'react';
import { BrandMark, Icon, type IconName } from '../icons';
import { api, Pill, Show, useApi } from './ui';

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

interface DashboardPage {
  href: string;
  label: string;
  icon: IconName;
  /** A few words for the overview's tiles. */
  blurb: string;
  roles: readonly Me['role'][];
}

const PAGES: DashboardPage[] = [
  {
    href: '/dashboard',
    label: 'Overview',
    icon: 'overview',
    blurb: 'Anchoring and flags at a glance',
    roles: ['clerk', 'coop_manager', 'processor', 'exporter', 'auditor', 'admin'],
  },
  {
    href: '/dashboard/deliveries',
    label: 'Deliveries',
    icon: 'deliveries',
    blurb: 'The latest deliveries from farmers',
    roles: ['clerk', 'coop_manager', 'admin'],
  },
  {
    href: '/dashboard/farmers',
    label: 'Farmers',
    icon: 'farmers',
    blurb: 'Farmers and their consent',
    roles: ['clerk', 'coop_manager', 'admin'],
  },
  {
    href: '/dashboard/plots',
    label: 'Plots map',
    icon: 'plots',
    blurb: 'Mapped plots, coloured by status',
    roles: ['clerk', 'coop_manager', 'admin'],
  },
  {
    href: '/dashboard/lots',
    label: 'Lots',
    icon: 'lots',
    blurb: 'Build, close and dispatch lots',
    roles: ['coop_manager', 'processor', 'exporter', 'auditor', 'admin'],
  },
  {
    href: '/dashboard/dispatches',
    label: 'Dispatches',
    icon: 'dispatches',
    blurb: 'Lots sent and received',
    roles: ['coop_manager', 'processor', 'exporter', 'auditor', 'admin'],
  },
  {
    href: '/dashboard/processing',
    label: 'Processing',
    icon: 'processing',
    blurb: 'Record pulping, milling and more',
    roles: ['coop_manager', 'processor', 'exporter'],
  },
  {
    href: '/dashboard/flags',
    label: 'Flags',
    icon: 'flags',
    blurb: 'Explain and resolve flags',
    roles: ['coop_manager', 'processor', 'exporter', 'admin'],
  },
  {
    href: '/dashboard/payments',
    label: 'Payments',
    icon: 'payments',
    blurb: 'M-Pesa payments to farmers',
    roles: ['coop_manager', 'admin'],
  },
  {
    href: '/dashboard/metrics',
    label: 'Metrics',
    icon: 'metrics',
    blurb: 'Every count, with a CSV download',
    roles: ['coop_manager', 'processor', 'exporter', 'admin'],
  },
];

export const pagesFor = (role: Me['role']) => PAGES.filter((page) => page.roles.includes(role));

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');

async function signOut() {
  await api('session', 'DELETE');
  window.location.assign('/login');
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const { result } = useApi<Me>('me');
  const pathname = usePathname();
  const isCurrent = (href: string) =>
    href === '/dashboard'
      ? pathname === href
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <div className="dashboard">
      <Show result={result}>
        {(me) => (
          <MeContext.Provider value={me}>
            <div className="dashboard-shell">
              <aside className="dash-side">
                <Link href="/dashboard" className="brand">
                  <BrandMark />
                  Asili Trace
                </Link>
                <nav aria-label="Dashboard" className="dashboard-nav">
                  {pagesFor(me.role).map((page) => (
                    <Link
                      key={page.href}
                      href={page.href}
                      aria-current={isCurrent(page.href) ? 'page' : undefined}
                    >
                      <Icon name={page.icon} />
                      {page.label}
                    </Link>
                  ))}
                </nav>
                <p className="side-note">
                  <span className="live-dot" aria-hidden="true" />
                  Every change is fingerprinted and anchored on Hedera.
                </p>
              </aside>
              <div className="dash-body">
                <header className="dashboard-header">
                  <div className="who">
                    <span className="avatar" aria-hidden="true">
                      {initials(me.name)}
                    </span>
                    <span>
                      <span className="who-name">{me.name}</span>
                      <span className="who-detail">
                        <Pill value={me.role} />
                        {me.organisation ? me.organisation.name : null}
                      </span>
                    </span>
                  </div>
                  <button type="button" className="btn-ghost" onClick={() => void signOut()}>
                    <Icon name="signout" />
                    Sign out
                  </button>
                </header>
                <main className="dashboard-main">{children}</main>
              </div>
            </div>
          </MeContext.Provider>
        )}
      </Show>
    </div>
  );
}
