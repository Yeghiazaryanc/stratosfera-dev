'use client';

import type { IndustryTemplateSummary, TemplateApplyMode } from '@stratosfera/shared';
import { ArrowLeftIcon, CheckIcon, Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/async-states';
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
import { useApplyTemplate, useTemplates } from '@/hooks/use-dashboard';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatMoney } from '@/lib/i18n/number';
import { cn } from '@/lib/utils';
import { INDUSTRY_ICONS } from './industry-icons';

const MODES: readonly TemplateApplyMode[] = ['merge', 'replace'];

export function TemplateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const templates = useTemplates(locale, open);
  const apply = useApplyTemplate();
  const [selected, setSelected] = useState<IndustryTemplateSummary | null>(null);
  const [mode, setMode] = useState<TemplateApplyMode>('merge');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const close = (next: boolean) => {
    if (apply.isPending) return;
    if (!next) {
      setSelected(null);
      setMode('merge');
    }
    onOpenChange(next);
  };

  const runApply = async () => {
    if (selected === null || apply.isPending) return;
    try {
      const result = await apply.mutateAsync({ slug: selected.slug, mode, locale });
      toast.success(fmt(t.templates.applied, { name: selected.name }), {
        description: fmt(t.templates.appliedBody, {
          services: result.servicesCount,
          chunks: result.chunksCreated,
        }),
      });
      setConfirmOpen(false);
      setSelected(null);
      setMode('merge');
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

  return (
    <>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{selected === null ? t.templates.dialogTitle : selected.name}</DialogTitle>
            <DialogDescription>
              {selected === null ? t.templates.dialogDescription : selected.description}
            </DialogDescription>
          </DialogHeader>

          {selected === null ? (
            templates.isPending ? (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2" aria-busy="true">
                {Array.from({ length: 6 }, (_, i) => (
                  <Skeleton key={i} className="h-24 w-full rounded-xl" />
                ))}
              </div>
            ) : templates.isError ? (
              <ErrorState
                error={templates.error}
                onRetry={() => void templates.refetch()}
                retrying={templates.isFetching}
                title={t.templates.loadError}
              />
            ) : (
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
                {templates.data.items.map((item) => {
                  const Icon = INDUSTRY_ICONS[item.slug];
                  return (
                    <li key={item.slug} className="min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSelected(item);
                        }}
                        className="flex h-full min-h-11 w-full min-w-0 items-start gap-3 rounded-xl border bg-card p-3 text-left transition-colors outline-none hover:border-primary hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      >
                        <span
                          className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
                          aria-hidden="true"
                        >
                          <Icon className="size-5" />
                        </span>
                        <span className="min-w-0 space-y-1">
                          <span className="block font-medium break-words">{item.name}</span>
                          <span className="line-clamp-2 block text-xs text-muted-foreground">
                            {item.description}
                          </span>
                          <span className="flex flex-wrap gap-1 pt-1">
                            <Badge variant="secondary">
                              {fmt(t.templates.services, { n: item.servicesCount })}
                            </Badge>
                            <Badge variant="secondary">
                              {fmt(t.templates.faqs, { n: item.faqCount })}
                            </Badge>
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <div className="min-w-0 space-y-5">
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">{t.templates.preview}</h3>
                  <Badge variant="success">
                    {fmt(t.templates.persona, { name: selected.personaName })}
                  </Badge>
                </div>
                <ul className="divide-y rounded-lg border">
                  {selected.sampleServices.map((svc) => (
                    <li
                      key={svc.name}
                      className="flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-sm"
                    >
                      <span className="min-w-0 break-words">{svc.name}</span>
                      <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                        {fmt(t.common.minutesShort, { n: svc.durationMinutes })} ·{' '}
                        <span className="font-medium text-foreground">
                          {formatMoney(locale, svc.priceMinor, 'AMD')}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  {fmt(t.templates.faqs, { n: selected.faqCount })} · HY / EN / RU
                </p>
              </section>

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
                    setSelected(null);
                  }}
                  disabled={apply.isPending}
                >
                  <ArrowLeftIcon aria-hidden="true" />
                  {t.templates.back}
                </Button>
                <Button onClick={onApplyClick} disabled={apply.isPending}>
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
