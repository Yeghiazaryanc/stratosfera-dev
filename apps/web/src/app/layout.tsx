import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { getLocaleDirection } from '@/lib/i18n/config';
import { getServerLocale } from '@/lib/i18n/server';
import { Providers } from './providers';
import './globals.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f8fafc' },
    { media: '(prefers-color-scheme: dark)', color: '#0b1120' },
  ],
};

export const metadata: Metadata = {
  title: { default: 'Stratosfera', template: '%s · Stratosfera' },
  description: 'AI Administrator for service businesses',
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const locale = await getServerLocale();
  return (
    <html lang={locale} dir={getLocaleDirection(locale)} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="only light" />
      </head>
      <body className="min-h-dvh overflow-x-hidden font-sans antialiased">
        <Providers initialLocale={locale}>{children}</Providers>
      </body>
    </html>
  );
}
