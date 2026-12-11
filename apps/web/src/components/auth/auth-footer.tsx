'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n/context';

export function AuthFooter() {
  const { t } = useI18n();
  return (
    <nav aria-label={t.landing.footer.legal} className="flex gap-2 text-xs text-muted-foreground">
      <Link
        href="/privacy"
        className="inline-flex min-h-11 items-center px-2 hover:text-foreground md:min-h-8"
      >
        {t.landing.footer.privacy}
      </Link>
      <Link
        href="/terms"
        className="inline-flex min-h-11 items-center px-2 hover:text-foreground md:min-h-8"
      >
        {t.landing.footer.terms}
      </Link>
    </nav>
  );
}
