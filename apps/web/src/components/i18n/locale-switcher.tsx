'use client';

import { GlobeIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ACTIVE_LOCALES, LOCALE_LABELS, isActiveLocale } from '@/lib/i18n/config';
import { useI18n } from '@/lib/i18n/context';
import { cn } from '@/lib/utils';

/** `🌐 EN / HY` language menu (≥ 44 px touch target on mobile). */
export function LocaleSwitcher({ className }: { className?: string }) {
  const { locale, setLocale, t } = useI18n();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn('min-h-11 min-w-11 gap-1.5 px-2 md:min-h-9', className)}
          aria-label={`${t.locale.switchTo} (${LOCALE_LABELS[locale].native})`}
        >
          <GlobeIcon aria-hidden="true" />
          <span className="text-xs font-semibold tracking-wide">{LOCALE_LABELS[locale].short}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t.locale.label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(value) => {
            if (isActiveLocale(value)) setLocale(value);
          }}
        >
          {ACTIVE_LOCALES.map((code) => (
            <DropdownMenuRadioItem
              key={code}
              value={code}
              lang={code}
              className="min-h-11 md:min-h-8"
            >
              <span className="w-7 text-xs font-semibold text-muted-foreground">
                {LOCALE_LABELS[code].short}
              </span>
              {LOCALE_LABELS[code].native}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
