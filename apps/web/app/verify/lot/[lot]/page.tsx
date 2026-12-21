import type { Metadata } from 'next';
import { connection } from 'next/server';
import { verifierConfig } from '../../../../lib/settings';
import { PublicPage } from '../../../site';
import { LotCheck } from '../../checks';

export const metadata: Metadata = { title: 'Check a lot · Asili Trace' };

export default async function VerifyLotPage(props: PageProps<'/verify/lot/[lot]'>) {
  await connection();
  const { lot } = await props.params;
  return (
    <PublicPage
      kicker="Independent check"
      icon="check"
      title="Check a lot’s history"
      intro="Every record in the lot’s history, from the farmers’ deliveries onwards, checked against Hedera in your browser."
    >
      <LotCheck lot={lot} config={verifierConfig()} />
    </PublicPage>
  );
}
