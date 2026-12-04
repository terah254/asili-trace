import type { Metadata } from 'next';
import { connection } from 'next/server';
import { verifierConfig } from '../../../lib/settings';
import { EventCheck } from '../checks';

export const metadata: Metadata = { title: 'Check a record · Asili Trace' };

export default async function VerifyEventPage(props: PageProps<'/verify/[eventId]'>) {
  // The settings are read when the page is requested, not when the site is built.
  await connection();
  const { eventId } = await props.params;
  return (
    <main>
      <h1>Check a record</h1>
      <EventCheck eventId={eventId} config={verifierConfig()} />
    </main>
  );
}
