import { connection } from 'next/server';
import { verifierConfig } from '../lib/settings';
import { Icon, type IconName } from './icons';
import { LotLookup } from './lot-lookup';
import { SiteFooter, SiteHeader } from './site';

type Accent = 'leaf' | 'sun' | 'cherry' | 'sky';

interface Card {
  icon: IconName;
  accent: Accent;
  title: string;
  text: string;
}

const JOURNEY: Card[] = [
  {
    icon: 'farmers',
    accent: 'leaf',
    title: 'A farmer delivers cherry',
    text: 'Weighed and recorded by the clerk',
  },
  {
    icon: 'building',
    accent: 'sun',
    title: 'The cooperative builds a lot',
    text: 'Deliveries grouped, weights checked',
  },
  {
    icon: 'processing',
    accent: 'cherry',
    title: 'Mills and exporters process it',
    text: 'Cherry to parchment to green coffee',
  },
  {
    icon: 'dispatches',
    accent: 'sky',
    title: 'It ships to the buyer',
    text: 'With an EUDR GeoJSON file of its plots',
  },
  {
    icon: 'check',
    accent: 'leaf',
    title: 'Anyone checks it on Hedera',
    text: 'By scanning the lot’s QR code',
  },
];

const STEPS: Card[] = [
  {
    icon: 'deliveries',
    accent: 'leaf',
    title: 'Record every delivery',
    text: 'Clerks record deliveries in the field app, even offline, and each farmer gets an SMS receipt.',
  },
  {
    icon: 'lots',
    accent: 'sun',
    title: 'Follow every lot',
    text: 'Cooperatives, mills and exporters group deliveries into lots, process them and send them on, with weight checks at each step.',
  },
  {
    icon: 'chain',
    accent: 'cherry',
    title: 'Anchor it on Hedera',
    text: 'Every change gets a SHA-256 fingerprint, and batches of fingerprints are anchored on Hedera’s public ledger.',
  },
  {
    icon: 'qr',
    accent: 'sky',
    title: 'Let anyone check',
    text: 'A lot’s QR code opens its origin page, and the reader’s own browser checks every record against Hedera.',
  },
];

const TRUST: Card[] = [
  {
    icon: 'lock',
    accent: 'cherry',
    title: 'No personal data on the ledger',
    text: 'Only fingerprints and batch roots go to Hedera. Names, phone numbers and locations never do.',
  },
  {
    icon: 'browser',
    accent: 'sky',
    title: 'Your browser does the checking',
    text: 'The verify pages hash each record and read Hedera’s mirror node themselves, without trusting our server.',
  },
  {
    icon: 'leaf',
    accent: 'sun',
    title: 'Deforestation risk, signed',
    text: 'A compliance agent checks each plot’s deforestation risk and signs the result: a risk assessment for due diligence, not a claim of EUDR compliance.',
  },
];

export default async function HomePage() {
  await connection();
  const { network } = verifierConfig();
  return (
    <div className="site">
      <SiteHeader />
      <main className="site-main">
        <div className="hero home-hero">
          <div className="hero-inner">
            <div>
              <p className="kicker">
                <Icon name="leaf" />
                Kenyan coffee and macadamia
              </p>
              <h1>Asili Trace</h1>
              <p className="tagline">Proof of origin, from farm to export.</p>
              <p className="intro">
                Every delivery, lot and shipment is fingerprinted and anchored on Hedera, so a buyer
                can check where their coffee came from without taking anyone’s word for it.
              </p>
              <LotLookup />
              <ul className="badge-row">
                <li>
                  <span className="live-dot" aria-hidden="true" />
                  Anchoring on Hedera {network}
                </li>
                <li>Open source</li>
                <li>In early development</li>
              </ul>
            </div>
            <ol className="ribbon" aria-label="A lot’s journey">
              {JOURNEY.map((step) => (
                <li key={step.title} className={`accent-${step.accent}`}>
                  <span className="icon-badge">
                    <Icon name={step.icon} />
                  </span>
                  <span>
                    {step.title}
                    <small>{step.text}</small>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <section className="home-section home-steps" aria-labelledby="how">
          <h2 id="how" className="sr-only">
            How it works
          </h2>
          <ol className="steps">
            {STEPS.map((step, index) => (
              <li key={step.title} className={`step accent-${step.accent}`}>
                <span className="step-num" aria-hidden="true">
                  {index + 1}
                </span>
                <span className="icon-badge">
                  <Icon name={step.icon} />
                </span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="home-section" aria-labelledby="trust">
          <h2 id="trust" className="section-title">
            Why you can trust it
          </h2>
          <p className="section-sub">
            The checks don’t depend on Asili Trace. Anyone can repeat them with public data.
          </p>
          <div className="trust">
            {TRUST.map((card) => (
              <div key={card.title} className={`trust-card accent-${card.accent}`}>
                <Icon name={card.icon} />
                <h3>{card.title}</h3>
                <p>{card.text}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
