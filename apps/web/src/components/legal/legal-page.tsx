'use client';

import { ArrowLeftIcon, MailIcon } from 'lucide-react';
import Link from 'next/link';
import { BrandLogo } from '@/components/brand/brand-mark';
import { LocaleSwitcher } from '@/components/i18n/locale-switcher';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { LEGAL_DOCUMENTS } from '@/lib/i18n/legal';
import { formatIsoDate } from '@/lib/i18n/number';
import { LEGAL_CONFIG } from '@/lib/legal-config';

export type LegalDocKind = 'privacy' | 'terms';

/** Shared layout for /privacy and /terms (header, TOC, sections, contact). */
export function LegalPage({ kind }: { kind: LegalDocKind }) {
  const { t, locale } = useI18n();
  const doc = LEGAL_DOCUMENTS[locale][kind];
  const other: { href: '/privacy' | '/terms'; label: string } =
    kind === 'privacy'
      ? { href: '/terms', label: t.legal.termsTitle }
      : { href: '/privacy', label: t.legal.privacyTitle };

  return (
    <div className="min-h-dvh overflow-x-hidden bg-background">
      <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4">
          <Link
            href="/"
            className="flex min-h-11 min-w-0 items-center gap-2 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            aria-label={t.legal.back}
          >
            <BrandLogo />
          </Link>
          <div className="flex-1" />
          <LocaleSwitcher />
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-8 px-4 py-8 md:py-12 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <Link
            href="/"
            className="mb-4 inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground md:min-h-8"
          >
            <ArrowLeftIcon className="size-4" aria-hidden="true" />
            {t.legal.back}
          </Link>
          <nav aria-label={t.legal.contents} className="rounded-xl border bg-card p-4">
            <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t.legal.contents}
            </p>
            <ol className="space-y-0.5 text-sm">
              {doc.sections.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    className="flex min-h-11 items-center rounded-md px-2 text-subtle-foreground hover:bg-muted hover:text-foreground md:min-h-8"
                  >
                    <span className="min-w-0 break-words">{section.title}</span>
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </aside>

        <article className="min-w-0 space-y-8">
          <header className="space-y-3">
            <h1 className="text-2xl font-semibold tracking-tight break-words md:text-3xl">
              {doc.title}
            </h1>
            <p className="text-sm text-muted-foreground">
              {fmt(t.legal.lastUpdated, { date: formatIsoDate(locale, LEGAL_CONFIG.lastUpdated) })}
            </p>
            <p className="leading-relaxed break-words text-subtle-foreground">{doc.intro}</p>
          </header>

          {doc.sections.map((section) => (
            <section key={section.id} id={section.id} className="scroll-mt-24 space-y-3">
              <h2 className="text-lg font-semibold break-words">{section.title}</h2>
              {section.paragraphs.map((p) => (
                <p key={p} className="leading-relaxed break-words text-subtle-foreground">
                  {p}
                </p>
              ))}
              {section.bullets !== undefined && (
                <ul className="list-disc space-y-1.5 pl-5 text-subtle-foreground marker:text-primary">
                  {section.bullets.map((b) =>
                    typeof b === 'string' ? (
                      <li key={b} className="leading-relaxed break-words">
                        {b}
                      </li>
                    ) : (
                      <li key={b.term} className="leading-relaxed break-words">
                        <strong className="font-semibold text-foreground">{b.term}:</strong>{' '}
                        {b.text}
                      </li>
                    ),
                  )}
                </ul>
              )}
              {section.after?.map((p) => (
                <p key={p} className="leading-relaxed break-words text-subtle-foreground">
                  {p}
                </p>
              ))}
            </section>
          ))}

          <footer className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
            <a
              href={`mailto:${LEGAL_CONFIG.contactEmail}`}
              className="inline-flex min-h-11 items-center gap-2 font-medium text-primary hover:underline md:min-h-8"
            >
              <MailIcon className="size-4" aria-hidden="true" />
              {fmt(t.legal.questions, { email: LEGAL_CONFIG.contactEmail })}
            </a>
            <Link
              href={other.href}
              className="inline-flex min-h-11 items-center text-muted-foreground hover:text-foreground md:min-h-8"
            >
              {t.legal.otherDoc}: {other.label}
            </Link>
          </footer>
        </article>
      </main>
    </div>
  );
}
