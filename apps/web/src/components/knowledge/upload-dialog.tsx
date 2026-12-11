'use client';

import {
  PresignUploadRequestSchema,
  type UploadContentType,
  maxUploadBytesFor,
} from '@stratosfera/shared';
import { CheckIcon, FileTextIcon, Loader2Icon, UploadCloudIcon } from 'lucide-react';
import { type DragEvent, type SubmitEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField, fieldA11y } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { type UploadStage, useUploadDocument } from '@/hooks/use-knowledge';
import { errorMessage } from '@/lib/api-client';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

const TYPE_BY_EXT: Readonly<Record<string, UploadContentType>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const ACCEPT =
  '.pdf,.docx,.txt,.md,.csv,.xlsx,application/pdf,text/plain,text/markdown,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Content type from the extension (browsers often report "" for .md). */
export function detectUploadType(fileName: string): UploadContentType | null {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  return TYPE_BY_EXT[ext] ?? null;
}

function titleFromFileName(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .slice(0, 200);
}

const STAGE_KEY = {
  preparing: 'stagePreparing',
  uploading: 'stageUploading',
  confirming: 'stageConfirming',
} as const satisfies Readonly<Record<UploadStage, string>>;

export function UploadDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const upload = useUploadDocument();
  const abortRef = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [titleError, setTitleError] = useState<string | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [stage, setStage] = useState<{ stage: UploadStage; progress: number } | null>(null);

  const reset = () => {
    setFile(null);
    setTitle('');
    setFileError(undefined);
    setTitleError(undefined);
    setStage(null);
  };

  const pick = (picked: File | undefined) => {
    if (picked === undefined) return;
    const pickedType = detectUploadType(picked.name);
    if (pickedType === null) {
      setFileError(t.knowledge.fileUnsupported);
      return;
    }
    const limit = maxUploadBytesFor(pickedType);
    if (picked.size > limit) {
      setFileError(
        fmt(t.knowledge.fileTooLarge, {
          size: formatBytes(picked.size),
          limit: formatBytes(limit),
        }),
      );
      return;
    }
    if (picked.size === 0) {
      setFileError(t.knowledge.fileEmpty);
      return;
    }
    setFileError(undefined);
    setFile(picked);
    if (title.trim() === '') setTitle(titleFromFileName(picked.name));
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    if (!upload.isPending) pick(e.dataTransfer.files[0]);
  };

  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (upload.isPending) return;
    if (file === null) {
      setFileError(t.knowledge.fileMissing);
      return;
    }
    const contentType = detectUploadType(file.name);
    if (contentType === null) return;
    const check = PresignUploadRequestSchema.safeParse({
      title,
      fileName: file.name,
      contentType,
      sizeBytes: file.size,
    });
    if (!check.success) {
      const titleIssue = check.error.issues.find((i) => i.path[0] === 'title');
      setTitleError(titleIssue?.message);
      if (titleIssue === undefined) setFileError(check.error.issues[0]?.message);
      return;
    }
    setTitleError(undefined);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await upload.mutateAsync({
        title: check.data.title,
        file,
        contentType,
        signal: controller.signal,
        onStage: (s, progress) => {
          setStage({ stage: s, progress });
        },
      });
      toast.success(t.knowledge.uploaded);
      reset();
      onOpenChange(false);
    } catch (err: unknown) {
      setStage(null);
      if (err instanceof DOMException && err.name === 'AbortError') {
        toast.info(t.knowledge.uploadCancelled);
        return;
      }
      toast.error(t.knowledge.uploadFailed, { description: errorMessage(err) });
    } finally {
      abortRef.current = null;
    }
  };

  const percent = stage === null ? 0 : Math.round(stage.progress * 100);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (upload.isPending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.knowledge.uploadTitle}</DialogTitle>
          <DialogDescription>{t.knowledge.uploadDescription}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <div className="grid gap-2">
            <label
              htmlFor="kb-file"
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => {
                setDragging(false);
              }}
              onDrop={onDrop}
              className={cn(
                'flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-4 text-center transition-colors focus-within:ring-[3px] focus-within:ring-ring/50',
                dragging ? 'border-primary bg-accent' : 'border-input hover:bg-muted/60',
                upload.isPending && 'pointer-events-none opacity-60',
                fileError !== undefined && 'border-destructive',
              )}
            >
              {file === null ? (
                <>
                  <UploadCloudIcon className="size-8 text-primary" aria-hidden="true" />
                  <span className="text-sm font-medium">{t.knowledge.dropzone}</span>
                  <span className="text-xs text-muted-foreground">PDF · DOCX · TXT · MD</span>
                </>
              ) : (
                <>
                  <FileTextIcon className="size-8 text-primary" aria-hidden="true" />
                  <span className="max-w-full text-sm font-medium break-all">{file.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatBytes(file.size)} · tap to choose another file
                  </span>
                </>
              )}
              <input
                id="kb-file"
                type="file"
                accept={ACCEPT}
                className="sr-only"
                disabled={upload.isPending}
                aria-invalid={fileError !== undefined}
                aria-describedby={fileError !== undefined ? 'kb-file-error' : undefined}
                onChange={(e) => {
                  pick(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            {fileError !== undefined && (
              <p id="kb-file-error" role="alert" className="text-xs font-medium text-destructive">
                {fileError}
              </p>
            )}
          </div>

          <FormField id="kb-upload-title" label={t.knowledge.fieldTitle} error={titleError}>
            <Input
              {...fieldA11y('kb-upload-title', titleError)}
              value={title}
              maxLength={200}
              disabled={upload.isPending}
              placeholder="Studio handbook"
              onChange={(e) => {
                setTitle(e.target.value);
              }}
            />
          </FormField>

          {stage !== null && (
            <div className="grid gap-2" aria-live="polite">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  {stage.stage === 'confirming' ? (
                    <CheckIcon className="size-3.5 text-success" aria-hidden="true" />
                  ) : (
                    <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
                  )}
                  {t.knowledge[STAGE_KEY[stage.stage]]}
                </span>
                {stage.stage === 'uploading' && <span className="tabular-nums">{percent}%</span>}
              </div>
              <Progress
                value={
                  stage.stage === 'preparing' ? 5 : stage.stage === 'confirming' ? 100 : percent
                }
                aria-label={t.knowledge.uploadProgress}
              />
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (upload.isPending) {
                  abortRef.current?.abort();
                  return;
                }
                reset();
                onOpenChange(false);
              }}
            >
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={upload.isPending || file === null}>
              {upload.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t.knowledge.uploadAndIndex}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
