'use client';

import {
  type FieldErrors,
  SERVICES_IMPORT_MAX_BYTES,
  type ServiceImportMode,
  type ServiceImportResult,
} from '@stratosfera/shared';
import { CheckCircle2Icon, FileSpreadsheetIcon, Loader2Icon, UploadIcon } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { useImportServices } from '@/hooks/use-services';
import { errorMessage, isApiError } from '@/lib/api-client';
import { formatBytes, formatInteger } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

const MODES: readonly ServiceImportMode[] = ['merge', 'replace'];
const ACCEPT =
  '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface ImportProblem {
  /** 1-based data row, or null for file-level problems. */
  row: number | null;
  messages: string[];
}

/** Groups `rows.<n>.<field>` / `file` field errors into per-row problems (row order). */
export function importProblems(fieldErrors: FieldErrors): ImportProblem[] {
  const byRow = new Map<number, string[]>();
  const fileLevel: string[] = [];
  for (const [key, messages] of Object.entries(fieldErrors)) {
    const match = /^rows\.(\d+)\.\w+$/u.exec(key);
    const row = match?.[1] === undefined ? null : Number(match[1]);
    if (row === null) fileLevel.push(...messages);
    else byRow.set(row, [...(byRow.get(row) ?? []), ...messages]);
  }
  const rows = [...byRow.entries()]
    .sort(([a], [b]) => a - b)
    .map(([row, messages]) => ({ row, messages }));
  return fileLevel.length > 0 ? [{ row: null, messages: fileLevel }, ...rows] : rows;
}

function isSpreadsheetName(name: string): boolean {
  return /\.(csv|xlsx)$/iu.test(name);
}

export function ServicesImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const importServices = useImportServices();
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ServiceImportMode>('merge');
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [problems, setProblems] = useState<ImportProblem[]>([]);
  const [result, setResult] = useState<ServiceImportResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const busy = importServices.isPending;

  const reset = () => {
    setFile(null);
    setMode('merge');
    setFileError(undefined);
    setProblems([]);
    setResult(null);
  };

  const close = () => {
    if (busy) return;
    reset();
    onOpenChange(false);
  };

  const pick = (picked: File | undefined) => {
    if (picked === undefined) return;
    setProblems([]);
    setResult(null);
    if (!isSpreadsheetName(picked.name)) {
      setFileError(t.services.importFileUnsupported);
      return;
    }
    if (picked.size > SERVICES_IMPORT_MAX_BYTES) {
      setFileError(fmt(t.services.importFileTooLarge, { size: formatBytes(picked.size) }));
      return;
    }
    setFileError(undefined);
    setFile(picked);
  };

  const runImport = async () => {
    if (busy || file === null) return;
    setProblems([]);
    try {
      const res = await importServices.mutateAsync({ file, mode });
      setConfirmOpen(false);
      setResult(res);
      toast.success(t.services.importDone, {
        description: fmt(t.services.importSummary, {
          created: formatInteger(res.created),
          updated: formatInteger(res.updated),
          deactivated: formatInteger(res.deactivated),
        }),
      });
    } catch (err: unknown) {
      setConfirmOpen(false);
      const fe = isApiError(err) ? err.fieldErrors : undefined;
      if (fe !== undefined && Object.keys(fe).length > 0) {
        setProblems(importProblems(fe));
      } else {
        toast.error(t.services.importFailed, { description: errorMessage(err) });
      }
    }
  };

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    if (file === null) {
      setFileError(t.services.importFileMissing);
      return;
    }
    if (mode === 'replace') setConfirmOpen(true);
    else void runImport();
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) onOpenChange(true);
          else close();
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t.services.importTitle}</DialogTitle>
            <DialogDescription>{t.services.importDescription}</DialogDescription>
          </DialogHeader>

          {result !== null ? (
            <div className="grid gap-4">
              <p
                className="flex items-start gap-2 rounded-lg bg-success-soft p-3 text-sm text-success-soft-foreground"
                role="status"
              >
                <CheckCircle2Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {fmt(t.services.importSummary, {
                    created: formatInteger(result.created),
                    updated: formatInteger(result.updated),
                    deactivated: formatInteger(result.deactivated),
                  })}
                </span>
              </p>
              <DialogFooter>
                <Button onClick={close}>{t.common.close}</Button>
              </DialogFooter>
            </div>
          ) : (
            <form className="grid min-w-0 gap-4" onSubmit={submit} noValidate>
              <FormField id="services-import-file" label={t.services.importFile} error={fileError}>
                <label
                  className={cn(
                    'flex min-h-16 min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-dashed p-3 text-sm transition-colors hover:bg-muted has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
                    fileError !== undefined && 'border-destructive',
                  )}
                >
                  <FileSpreadsheetIcon
                    className="size-5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {file === null
                      ? t.services.importChoose
                      : `${file.name} · ${formatBytes(file.size)}`}
                  </span>
                  <input
                    id="services-import-file"
                    type="file"
                    accept={ACCEPT}
                    className="sr-only"
                    disabled={busy}
                    aria-invalid={fileError !== undefined}
                    aria-describedby={
                      fileError === undefined ? undefined : 'services-import-file-error'
                    }
                    onChange={(e) => {
                      pick(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </FormField>

              <fieldset disabled={busy} className="min-w-0">
                <legend className="mb-2 text-sm font-semibold">{t.services.importModeLabel}</legend>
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
                        name="services-import-mode"
                        value={m}
                        checked={mode === m}
                        onChange={() => {
                          setMode(m);
                        }}
                        className="mt-0.5 size-4 accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">
                          {m === 'merge' ? t.services.importMerge : t.services.importReplace}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {m === 'merge'
                            ? t.services.importMergeHint
                            : t.services.importReplaceHint}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {problems.length > 0 && (
                <div
                  className="grid min-w-0 gap-2 rounded-lg border border-destructive/40 bg-danger-soft p-3 text-danger-soft-foreground"
                  role="alert"
                >
                  <p className="text-sm font-medium">{t.services.importRowErrors}</p>
                  <ul className="grid max-h-48 min-w-0 gap-1.5 overflow-y-auto text-xs">
                    {problems.map((p) => (
                      <li
                        key={p.row ?? 'file'}
                        className="grid min-w-0 gap-0.5 sm:grid-cols-[5rem_minmax(0,1fr)] sm:gap-2"
                      >
                        <span className="font-semibold">
                          {p.row === null
                            ? t.services.importFileProblem
                            : fmt(t.services.importRow, { n: p.row })}
                        </span>
                        <span className="min-w-0 break-words">{p.messages.join(' · ')}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <DialogFooter>
                <Button variant="outline" onClick={close} disabled={busy}>
                  {t.common.cancel}
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? (
                    <Loader2Icon className="animate-spin" aria-hidden="true" />
                  ) : (
                    <UploadIcon aria-hidden="true" />
                  )}
                  {busy ? t.services.importing : t.services.importAction}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(next) => {
          if (!busy) setConfirmOpen(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.services.importConfirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.services.importConfirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t.common.cancel}</AlertDialogCancel>
            <Button variant="destructive" onClick={() => void runImport()} disabled={busy}>
              {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t.services.importConfirmAction}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
