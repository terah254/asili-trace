import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Asili Trace',
  description: 'Origin records for Kenyan coffee and macadamia',
};

export const viewport: Viewport = { themeColor: '#0b3d2c' };

/**
 * Every page is rendered per request, so its scripts get that request's nonce (proxy.ts). A page
 * rendered once at build time would have scripts that the Content Security Policy blocks.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
