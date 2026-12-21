import type { Metadata } from 'next';
import { connection } from 'next/server';
import { verifierConfig } from '../../../lib/settings';
import { PublicPage } from '../../site';
import { EventCheck } from '../checks';

export const metadata: Metadata = { title: 'Check a record · Asili Trace' };

export default async function VerifyEventPage(props: PageProps<'/verify/[eventId]'>) {
  // The settings are read when the page is requested, not when the site is built.
  await connection();
  const { eventId } = await props.params;
  return (
    <PublicPage
      kicker="Independent check"
      icon="check"
      title="Check a record"
      intro="Your browser checks this record against Hedera’s public ledger itself, without trusting Asili Trace’s server."
    >
      <EventCheck eventId={eventId} config={verifierConfig()} />
    </PublicPage>
  );
}
