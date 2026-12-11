'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { BrandLogo } from '@/components/brand/brand-mark';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { LEGAL_CONFIG } from '@/lib/legal-config';
import { LANDING_SECTIONS } from './landing-nav';

const linkClass =
  'inline-flex min-h-11 items-center text-sm text-muted-foreground transition-colors hover:text-foreground md:min-h-8';

export function SiteFooter() {
  const { t } = useI18n();
  const f = t.landing.footer;
  const columns: readonly { title: string; links: readonly { href: Route; label: string }[] }[] = [
    {
      title: f.legal,
      links: [
        { href: '/privacy', label: f.privacy },
        { href: '/terms', label: f.terms },
      ],
    },
    {
      title: f.account,
      links: [
        { href: '/login', label: t.landing.nav.signIn },
        { href: '/register', label: t.landing.nav.startTrial },
      ],
    },
  ];

  return (
    <footer className="border-t bg-card px-4 py-12">
      <div className="mx-auto grid max-w-6xl min-w-0 grid-cols-[minmax(0,1fr)] gap-8 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 space-y-3">
          <BrandLogo />
          <p className="text-sm text-muted-foreground">{f.tagline}</p>
        </div>
        <nav aria-label={f.product} className="min-w-0">
          <p className="mb-2 text-sm font-semibold">{f.product}</p>
          <ul>
            {LANDING_SECTIONS.map((id) => (
              <li key={id}>
                <a href={`#${id}`} className={linkClass}>
                  {t.landing.nav[id]}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        {columns.map((col) => (
          <nav key={col.title} aria-label={col.title} className="min-w-0">
            <p className="mb-2 text-sm font-semibold">{col.title}</p>
            <ul>
              {col.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className={linkClass}>
                    {l.label}
                  </Link>
                </li>
              ))}
              {col.title === f.legal && (
                <li>
                  <a
                    href={`mailto:${LEGAL_CONFIG.supportEmail}`}
                    className={`${linkClass} break-all`}
                  >
                    {LEGAL_CONFIG.supportEmail}
                  </a>
                </li>
              )}
            </ul>
          </nav>
        ))}
      </div>
      <p className="mx-auto mt-10 max-w-6xl text-xs text-muted-foreground">
        {fmt(f.rights, { year: LEGAL_CONFIG.lastUpdated.slice(0, 4) })}
      </p>
    </footer>
  );
}
