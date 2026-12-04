import type { Metadata } from 'next';
import { connection } from 'next/server';
import { verifierConfig } from '../../../lib/settings';
import { OriginView } from './origin-view';

export const metadata: Metadata = { title: 'Where this lot came from · Asili Trace' };

/** The page a lot's QR code opens. It shows no personal data. */
export default async function OriginPage(props: PageProps<'/o/[lot]'>) {
  await connection();
  const { lot } = await props.params;
  return (
    <main>
      <h1>Where this lot came from</h1>
      <OriginView lot={lot} config={verifierConfig()} />
    </main>
  );
}
