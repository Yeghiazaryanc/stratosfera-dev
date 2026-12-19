'use client';

import {
  CATALOG_LOCALES,
  type CatalogLocale,
  type CategoryKey,
  type IndustryKey,
  type SubTemplateSummary,
  type TemplateApplyMode,
  type TemplateCatalogResponse,
  type TemplateCatalogService,
  type TemplateCategorySummary,
} from '@stratosfera/shared';
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState } from '@/components/async-states';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useApplyTemplate, useTemplateCatalog } from '@/hooks/use-dashboard';
import { errorMessage } from '@/lib/api-client';
import { servicePriceLabel } from '@/lib/format';
import { LOCALE_LABELS } from '@/lib/i18n/config';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';
import { CATEGORY_ICONS } from './industry-icons';

const MODES: readonly TemplateApplyMode[] = ['merge', 'replace'];

const CARD =
  'flex h-full min-h-11 w-full min-w-0 items-start gap-3 rounded-xl border bg-card p-3 text-left transition-colors outline-none hover:border-primary hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50';

function isApplied(catalog: TemplateCatalogResponse, key: IndustryKey): boolean {
  return catalog.appliedTemplateKey === key && catalog.appliedTemplateLocale === catalog.locale;
}

export function TemplateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  // null → the API picks the workspace default content language (echoed in `catalog.locale`).
  const [contentLocale, setContentLocale] = useState<CatalogLocale | null>(null);
  const catalog = useTemplateCatalog(contentLocale, open);
  const apply = useApplyTemplate();
  const [categoryKey, setCategoryKey] = useState<CategoryKey | null>(null);
  const [subKey, setSubKey] = useState<IndustryKey | null>(null);
  const [mode, setMode] = useState<TemplateApplyMode>('merge');
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Selections are keys, so switching the content language re-renders the same choice in the new copy.
  const category: TemplateCategorySummary | null =
    catalog.data?.categories.find((c) => c.key === categoryKey) ?? null;
  const selected: SubTemplateSummary | null =
    category?.subTemplates.find((s) => s.key === subKey) ?? null;

  const reset = () => {
    setCategoryKey(null);
    setSubKey(null);
    setMode('merge');
  };

  const close = (next: boolean) => {
    if (apply.isPending) return;
    if (!next) reset();
    onOpenChange(next);
  };

  const runApply = async () => {
    if (selected === null || catalog.data === undefined || apply.isPending) return;
    try {
      const result = await apply.mutateAsync({
        key: selected.key,
        mode,
        locale: catalog.data.locale,
      });
      toast.success(fmt(t.templates.applied, { name: selected.name }), {
        description: [
          fmt(t.templates.appliedBody, {
            services: result.servicesCount,
            chunks: result.chunksCreated,
          }),
          ...(result.knowledgePreserved ? [t.templates.preserved] : []),
        ].join(' '),
      });
      setConfirmOpen(false);
      reset();
      onOpenChange(false);
    } catch (err: unknown) {
      setConfirmOpen(false);
      toast.error(t.templates.applyFailed, { description: errorMessage(err) });
    }
  };

  const onApplyClick = () => {
    if (mode === 'replace') setConfirmOpen(true);
    else void runApply();
  };

  const title =
    selected !== null ? selected.name : category !== null ? category.name : t.templates.dialogTitle;
  const description =
    selected !== null
      ? selected.description
      : category !== null
        ? t.templates.subTitle
        : t.templates.dialogDescription;

  return (
    <>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          <LanguageSwitch
            value={catalog.data?.locale ?? contentLocale}
            disabled={apply.isPending || catalog.isFetching}
            onChange={setContentLocale}
          />

          {catalog.isPending ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2" aria-busy="true">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-24 w-full rounded-xl" />
              ))}
            </div>
          ) : catalog.isError ? (
            <ErrorState
              error={catalog.error}
              onRetry={() => void catalog.refetch()}
              retrying={catalog.isFetching}
              title={t.templates.loadError}
            />
          ) : catalog.data.categories.length === 0 ? (
            <EmptyState title={t.templates.emptyTitle} />
          ) : category === null ? (
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
              {catalog.data.categories.map((c) => {
                const Icon = CATEGORY_ICONS[c.key];
                return (
                  <li key={c.key} className="min-w-0">
                    <button
                      type="button"
                      className={CARD}
                      onClick={() => {
                        setCategoryKey(c.key);
                      }}
                    >
                      <span
                        className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
                        aria-hidden="true"
                      >
                        <Icon className="size-5" />
                      </span>
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="block font-medium break-words">{c.name}</span>
                        <span className="line-clamp-2 block text-xs text-muted-foreground">
                          {c.description}
                        </span>
                        <span className="flex flex-wrap gap-1 pt-1">
                          <Badge variant="secondary">
                            {fmt(t.templates.options, { n: c.subTemplates.length })}
                          </Badge>
                          {c.subTemplates.some((s) => isApplied(catalog.data, s.key)) && (
                            <Badge variant="success">{t.templates.appliedBadge}</Badge>
                          )}
                        </span>
                      </span>
                      <ChevronRightIcon
                        className="mt-2 size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : selected === null ? (
            <div className="min-w-0 space-y-4">
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
                {category.subTemplates.map((s) => (
                  <li key={s.key} className="min-w-0">
                    <button
                      type="button"
                      className={CARD}
                      onClick={() => {
                        setSubKey(s.key);
                      }}
                    >
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium break-words">{s.name}</span>
                          {isApplied(catalog.data, s.key) && (
                            <Badge variant="success">{t.templates.appliedBadge}</Badge>
                          )}
                        </span>
                        <span className="line-clamp-2 block text-xs text-muted-foreground">
                          {s.description}
                        </span>
                        <span className="flex flex-wrap gap-1 pt-1">
                          <Badge variant="secondary">
                            {fmt(t.templates.services, { n: s.services.length })}
                          </Badge>
                          <Badge variant="secondary">
                            {fmt(t.templates.persona, { name: s.personaName })}
                          </Badge>
                        </span>
                      </span>
                      <ChevronRightIcon
                        className="mt-2 size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                ))}
              </ul>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => {
                    setCategoryKey(null);
                  }}
                >
                  <ArrowLeftIcon className="rtl:rotate-180" aria-hidden="true" />
                  {t.templates.back}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="min-w-0 space-y-5">
              <SubTemplatePreview sub={selected} />

              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm font-semibold">{t.templates.modeLabel}</legend>
                <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
                  {MODES.map((m) => (
                    <label
                      key={m}
                      className={cn(
                        'flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
                        mode === m ? 'border-primary bg-accent' : 'hover:bg-muted',
                      )}
                    >
                      <input
                        type="radio"
                        name="template-mode"
                        value={m}
                        checked={mode === m}
                        disabled={apply.isPending}
                        onChange={() => {
                          setMode(m);
                        }}
                        className="mt-0.5 size-4 accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">
                          {m === 'merge' ? t.templates.modeMerge : t.templates.modeReplace}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {m === 'merge' ? t.templates.modeMergeHint : t.templates.modeReplaceHint}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => {
                    setSubKey(null);
                  }}
                  disabled={apply.isPending}
                >
                  <ArrowLeftIcon className="rtl:rotate-180" aria-hidden="true" />
                  {t.templates.back}
                </Button>
                <Button onClick={onApplyClick} disabled={apply.isPending || catalog.isFetching}>
                  {apply.isPending ? (
                    <Loader2Icon className="animate-spin" aria-hidden="true" />
                  ) : (
                    <CheckIcon aria-hidden="true" />
                  )}
                  {apply.isPending ? t.templates.applying : t.templates.apply}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(next) => {
          if (!apply.isPending) setConfirmOpen(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.templates.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {fmt(t.templates.confirmBody, { name: selected?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={apply.isPending}>{t.common.cancel}</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => void runApply()}
              disabled={apply.isPending}
            >
              {apply.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t.templates.confirmAction}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function LanguageSwitch({
  value,
  disabled,
  onChange,
}: {
  value: CatalogLocale | null;
  disabled: boolean;
  onChange: (locale: CatalogLocale) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span id="template-lang" className="text-sm font-medium">
          {t.templates.contentLanguage}
        </span>
        <div role="group" aria-labelledby="template-lang" className="flex gap-1">
          {CATALOG_LOCALES.map((l) => (
            <Button
              key={l}
              size="sm"
              variant={value === l ? 'default' : 'outline'}
              aria-pressed={value === l}
              disabled={disabled}
              onClick={() => {
                onChange(l);
              }}
            >
              <span lang={l}>{LOCALE_LABELS[l].native}</span>
            </Button>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t.templates.contentLanguageHint}</p>
    </div>
  );
}

function ServicePriceBadge({ svc }: { svc: TemplateCatalogService }) {
  const { t } = useI18n();
  const label = servicePriceLabel(svc.priceMinor, svc.priceStatus, svc.currency, {
    free: t.templates.priceFree,
    unset: t.templates.priceUnset,
  });
  if (svc.priceStatus === 'SET') {
    return <span className="font-medium text-foreground">{label}</span>;
  }
  return <Badge variant={svc.priceStatus === 'FREE' ? 'success' : 'warning'}>{label}</Badge>;
}

function SubTemplatePreview({ sub }: { sub: SubTemplateSummary }) {
  const { t } = useI18n();
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t.templates.preview}</h3>
        <Badge variant="success">{fmt(t.templates.persona, { name: sub.personaName })}</Badge>
      </div>
      <figure className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
        <figcaption className="text-xs text-muted-foreground">{t.templates.greeting}</figcaption>
        <p className="break-words whitespace-pre-line">{sub.greeting}</p>
      </figure>
      <ul className="divide-y rounded-lg border">
        {sub.services.map((svc) => (
          <li
            key={svc.name}
            className="flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-sm"
          >
            <span className="min-w-0 break-words">{svc.name}</span>
            <span className="flex shrink-0 items-center gap-2 text-right text-xs text-muted-foreground tabular-nums">
              {fmt(t.common.minutesShort, { n: svc.durationMinutes })}
              <ServicePriceBadge svc={svc} />
            </span>
          </li>
        ))}
      </ul>
      <ul className="flex flex-wrap gap-1 text-xs">
        <li>
          <Badge variant="secondary">{fmt(t.templates.kbVisible, { n: sub.kbVisibleLines })}</Badge>
        </li>
        {sub.kbHiddenLines > 0 && (
          <li>
            <Badge variant="muted">{fmt(t.templates.kbHidden, { n: sub.kbHiddenLines })}</Badge>
          </li>
        )}
        {sub.promoCount > 0 && (
          <li>
            <Badge variant="muted">{fmt(t.templates.kbPromos, { n: sub.promoCount })}</Badge>
          </li>
        )}
      </ul>
    </section>
  );
}
