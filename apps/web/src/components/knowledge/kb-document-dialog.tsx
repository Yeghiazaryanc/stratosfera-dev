'use client';

import {
  type KbDocument,
  KbDocumentSchema,
  type KbDocumentResponse,
  type KbLineStatus,
  type KnowledgeSourceDto,
  sanitizeKnowledgeDocument,
  sanitizeKnowledgeLine,
} from '@stratosfera/shared';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  Loader2Icon,
  RefreshCwIcon,
  RotateCwIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/async-states';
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
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  isReindexFailed,
  isReindexInProgress,
  useKbDocument,
  useKbPreview,
  useReindexSource,
  useSaveKbDocument,
} from '@/hooks/use-knowledge';
import { errorMessage, isApiError } from '@/lib/api-client';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

type EditorLabels = Dictionary['knowledge']['editor'];

const LINE_STATUS: Record<
  KbLineStatus,
  { label: keyof EditorLabels; variant: 'success' | 'muted' | 'warning' }
> = {
  visible: { label: 'lineVisible', variant: 'success' },
  free_stripped: { label: 'lineFreeStripped', variant: 'success' },
  hidden_placeholder: { label: 'lineHiddenPlaceholder', variant: 'warning' },
  hidden_disabled: { label: 'lineHiddenDisabled', variant: 'muted' },
  hidden_empty: { label: 'lineHiddenEmpty', variant: 'muted' },
};

/** Pure draft update: one line's text or enabled flag. */
function updateLine(
  doc: KbDocument,
  lineId: string,
  patch: { text?: string; enabled?: boolean },
): KbDocument {
  return {
    ...doc,
    sections: doc.sections.map((section) => ({
      ...section,
      lines: section.lines.map((line) => (line.id === lineId ? { ...line, ...patch } : line)),
    })),
  };
}

/**
 * Line-level editor for template (structured) knowledge sources with a client
 * Live Preview (the same shared sanitizer the indexer runs) and a
 * "What the AI reads" tab backed by the server preview.
 */
export function KbDocumentDialog({
  source,
  canManage,
  onOpenChange,
}: {
  /** Live row from the (polling) sources list; null → closed. */
  source: KnowledgeSourceDto | null;
  canManage: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const id = source?.id ?? null;
  const doc = useKbDocument(id);
  const failed = source !== null && isReindexFailed(source);
  const preview = useKbPreview(id, { reindexFailed: failed });
  const save = useSaveKbDocument();

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(next) => {
        if (!save.isPending) onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">
            {source?.title ?? t.knowledge.editor.title}
          </DialogTitle>
          <DialogDescription>
            {canManage ? t.knowledge.editor.description : t.knowledge.editor.readOnly}
          </DialogDescription>
        </DialogHeader>

        {source !== null && <ReindexState source={source} canManage={canManage} />}

        <Tabs defaultValue={canManage ? 'edit' : 'ai'}>
          <TabsList className="w-full sm:w-fit">
            {canManage && <TabsTrigger value="edit">{t.knowledge.editor.tabEdit}</TabsTrigger>}
            <TabsTrigger value="ai">{t.knowledge.editor.tabAiReads}</TabsTrigger>
          </TabsList>

          {canManage && (
            <TabsContent value="edit" className="mt-4">
              {doc.isPending ? (
                <Skeleton className="h-64 w-full" aria-busy="true" />
              ) : doc.isError ? (
                <ErrorState
                  error={doc.error}
                  onRetry={() => void doc.refetch()}
                  retrying={doc.isFetching}
                  title={t.knowledge.editor.loadError}
                />
              ) : (
                // Remount on a new server generation: the draft restarts from the saved document.
                <DocumentEditor
                  key={`${doc.data.sourceId}-${String(doc.data.generation)}`}
                  initial={doc.data}
                  saving={save.isPending}
                  reloading={doc.isFetching}
                  onReload={() => void doc.refetch()}
                  onSave={(document) =>
                    save.mutateAsync({
                      id: doc.data.sourceId,
                      document,
                      expectedGeneration: doc.data.generation,
                    })
                  }
                />
              )}
            </TabsContent>
          )}

          <TabsContent value="ai" className="mt-4 space-y-3">
            {preview.isPending ? (
              <Skeleton className="h-40 w-full" aria-busy="true" />
            ) : preview.isError ? (
              <ErrorState
                error={preview.error}
                onRetry={() => void preview.refetch()}
                retrying={preview.isFetching}
                title={t.knowledge.editor.loadError}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>
                    {fmt(t.knowledge.editor.counts, {
                      visible: preview.data.counts.visible + preview.data.counts.freeStripped,
                      hidden: preview.data.hiddenCount,
                    })}
                  </span>
                </div>
                <PreviewText text={preview.data.text} />
              </>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** Up to date / re-indexing (old chunks still serve) / failed + Retry — never an endless spinner. */
function ReindexState({ source, canManage }: { source: KnowledgeSourceDto; canManage: boolean }) {
  const { t } = useI18n();
  const reindex = useReindexSource();

  if (isReindexFailed(source)) {
    const retry = async () => {
      if (reindex.isPending) return;
      try {
        await reindex.mutateAsync(source.id);
        toast.success(t.knowledge.reindexStarted);
      } catch (err: unknown) {
        toast.error(t.knowledge.reindexFailed, { description: errorMessage(err) });
      }
    };
    return (
      <div
        role="alert"
        className="flex flex-col gap-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 gap-2">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-medium">{t.knowledge.editor.reindexFailedTitle}</p>
            <p className="break-words">{source.errorMessage}</p>
            <p className="text-xs">{t.knowledge.editor.reindexFailedBody}</p>
          </div>
        </div>
        {canManage && (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => void retry()}
            disabled={reindex.isPending}
          >
            {reindex.isPending ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : (
              <RotateCwIcon aria-hidden="true" />
            )}
            {t.knowledge.editor.retry}
          </Button>
        )}
      </div>
    );
  }

  if (isReindexInProgress(source)) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
        <Badge variant="info">
          <Loader2Icon className="animate-spin" aria-hidden="true" />
          {t.knowledge.editor.reindexing}
        </Badge>
        {t.knowledge.editor.reindexingHint}
      </p>
    );
  }

  return (
    <p aria-live="polite">
      <Badge variant="success">
        <CheckCircle2Icon aria-hidden="true" />
        {t.knowledge.editor.upToDate}
      </Badge>
    </p>
  );
}

function PreviewText({ text }: { text: string }) {
  const { t } = useI18n();
  if (text === '') {
    return (
      <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        {t.knowledge.editor.previewEmpty}
      </p>
    );
  }
  return (
    <pre className="max-h-80 overflow-y-auto rounded-lg border bg-muted/40 p-3 font-sans text-sm break-words whitespace-pre-wrap">
      {text}
    </pre>
  );
}

function DocumentEditor({
  initial,
  saving,
  reloading,
  onReload,
  onSave,
}: {
  initial: KbDocumentResponse;
  saving: boolean;
  reloading: boolean;
  onReload: () => void;
  onSave: (document: KbDocument) => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<KbDocument>(initial.document);
  const [conflict, setConflict] = useState(false);
  const [formError, setFormError] = useState('');
  const sanitized = useMemo(() => sanitizeKnowledgeDocument(draft), [draft]);
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(initial.document),
    [draft, initial.document],
  );

  const submit = async () => {
    if (saving || !dirty || conflict) return;
    const parsed = KbDocumentSchema.safeParse(draft);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? t.knowledge.editor.saveFailed);
      return;
    }
    setFormError('');
    try {
      await onSave(parsed.data);
      toast.success(t.knowledge.editor.saved);
    } catch (err: unknown) {
      if (isApiError(err) && err.status === 409) {
        setConflict(true);
        return;
      }
      setFormError(errorMessage(err));
      toast.error(t.knowledge.editor.saveFailed, { description: errorMessage(err) });
    }
  };

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0 space-y-4">
        {draft.sections.map((section) => (
          <fieldset key={section.id} className="min-w-0 space-y-2 rounded-lg border p-3">
            <legend className="px-1 text-sm font-semibold break-words">
              {section.heading === '' ? t.knowledge.editor.section : section.heading}
            </legend>
            {section.lines.map((line, index) => {
              const status = sanitizeKnowledgeLine(line.text, line.enabled).status;
              const meta = LINE_STATUS[status];
              const inputId = `kb-line-${line.id}`;
              return (
                <div key={line.id} className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor={inputId} className="text-xs text-muted-foreground">
                      {line.kind === 'promo'
                        ? t.knowledge.editor.promo
                        : fmt(t.knowledge.editor.lineLabel, { n: index + 1 })}
                    </label>
                    <div className="flex items-center gap-2">
                      <Badge variant={meta.variant}>{t.knowledge.editor[meta.label]}</Badge>
                      {line.kind === 'promo' && (
                        <Switch
                          checked={line.enabled}
                          disabled={saving}
                          aria-label={`${t.knowledge.editor.promoToggle}: ${line.text}`}
                          onCheckedChange={(enabled) => {
                            setDraft((d) => updateLine(d, line.id, { enabled }));
                          }}
                        />
                      )}
                    </div>
                  </div>
                  <Input
                    id={inputId}
                    value={line.text}
                    maxLength={1000}
                    disabled={saving}
                    className={cn(status === 'hidden_placeholder' && 'border-warning')}
                    onChange={(e) => {
                      const text = e.target.value;
                      setDraft((d) => updateLine(d, line.id, { text }));
                    }}
                  />
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>

      <aside className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:self-start">
        <h3 className="text-sm font-semibold">{t.knowledge.editor.livePreview}</h3>
        <p className="text-xs text-muted-foreground">
          {t.knowledge.editor.livePreviewHint}{' '}
          {fmt(t.knowledge.editor.counts, {
            visible: sanitized.counts.visible + sanitized.counts.freeStripped,
            hidden: sanitized.hiddenCount,
          })}
        </p>
        <PreviewText text={sanitized.text} />
      </aside>

      <div className="space-y-3 lg:col-span-2">
        {conflict && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-soft-foreground sm:flex-row sm:items-center sm:justify-between"
          >
            <div>
              <p className="font-medium">{t.knowledge.editor.conflictTitle}</p>
              <p className="text-xs">{t.knowledge.editor.conflictBody}</p>
            </div>
            <Button size="sm" variant="outline" onClick={onReload} disabled={reloading}>
              {reloading ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCwIcon aria-hidden="true" />
              )}
              {t.knowledge.editor.reload}
            </Button>
          </div>
        )}
        {formError !== '' && (
          <p
            role="alert"
            className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {formError}
          </p>
        )}
        <DialogFooter>
          <Button onClick={() => void submit()} disabled={saving || !dirty || conflict}>
            {saving && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {saving ? t.knowledge.editor.saving : t.knowledge.editor.save}
          </Button>
        </DialogFooter>
      </div>
    </div>
  );
}
