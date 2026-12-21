import Link from 'next/link';
import type { ReactNode } from 'react';
import { BrandMark, Icon, type IconName } from './icons';

// The frame of the public pages: a header, a coloured band with the page's title, and a footer.

export function SiteHeader({ signIn = true }: { signIn?: boolean }) {
  return (
    <header className="site-header">
      <Link href="/" className="brand">
        <BrandMark />
        Asili Trace
      </Link>
      <nav aria-label="Site" className="site-nav">
        <Link href="/#check">Check a lot</Link>
        {signIn ? (
          <Link href="/login" className="cta">
            Staff sign in
          </Link>
        ) : null}
      </nav>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <Link href="/" className="brand">
        <BrandMark />
        Asili Trace
      </Link>
      <p>Origin records for Kenyan coffee and macadamia, anchored on Hedera.</p>
      <p className="site-footer-small">Open source under the Apache License 2.0.</p>
    </footer>
  );
}

/** A public page: its title in the coloured band, and its content on a card below. */
export function PublicPage({
  kicker,
  icon,
  title,
  intro,
  children,
}: {
  kicker: string;
  icon: IconName;
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  return (
    <div className="site">
      <SiteHeader />
      <main className="site-main">
        <div className="hero">
          <div className="hero-inner">
            <p className="kicker">
              <Icon name={icon} />
              {kicker}
            </p>
            <h1>{title}</h1>
            {intro ? <p className="intro">{intro}</p> : null}
          </div>
        </div>
        <div className="page-body">
          <div className="panel">{children}</div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
