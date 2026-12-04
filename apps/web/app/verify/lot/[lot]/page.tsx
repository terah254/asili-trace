import type { Metadata } from 'next';
import { connection } from 'next/server';
import { verifierConfig } from '../../../../lib/settings';
import { LotCheck } from '../../checks';

export const metadata: Metadata = { title: 'Check a lot · Asili Trace' };

export default async function VerifyLotPage(props: PageProps<'/verify/lot/[lot]'>) {
  await connection();
  const { lot } = await props.params;
  return (
    <main>
      <h1>Check a lot’s history</h1>
      <LotCheck lot={lot} config={verifierConfig()} />
    </main>
  );
}
