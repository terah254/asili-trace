import type { Metadata } from 'next';
import { connection } from 'next/server';
import { verifierConfig } from '../../../lib/settings';
import { PublicPage } from '../../site';
import { OriginView } from './origin-view';

export const metadata: Metadata = { title: 'Where this lot came from · Asili Trace' };

/** The page a lot's QR code opens. It shows no personal data. */
export default async function OriginPage(props: PageProps<'/o/[lot]'>) {
  await connection();
  const { lot } = await props.params;
  return (
    <PublicPage
      kicker="Origin record"
      icon="pin"
      title="Where this lot came from"
      intro="Where it was grown, who handled it on the way, and proof that its record hasn’t changed."
    >
      <OriginView lot={lot} config={verifierConfig()} />
    </PublicPage>
  );
}
