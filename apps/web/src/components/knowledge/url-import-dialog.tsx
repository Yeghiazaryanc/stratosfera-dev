'use client';

import { ImportUrlRequestSchema, toFieldErrors } from '@stratosfera/shared';
import { GlobeIcon, Loader2Icon } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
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
import { useImportUrl } from '@/hooks/use-knowledge';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';

type Errors = Partial<Record<'url' | 'title', string | undefined>>;

/** Accepts "example.com/prices" as typed by owners: assumes https:// when no scheme. */
function withScheme(raw: string): string {
  const trimmed = raw.trim();
  return trimmed === '' || /^[a-z][a-z0-9+.-]*:/iu.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function UrlImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const importUrl = useImportUrl();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const reset = () => {
    setUrl('');
    setTitle('');
    setErrors({});
  };

  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (importUrl.isPending) return;
    const parsed = ImportUrlRequestSchema.safeParse({
      url: withScheme(url),
      ...(title.trim() !== '' && { title: title.trim() }),
    });
    if (!parsed.success) {
      const fe = toFieldErrors(parsed.error);
      setErrors({ url: fe.url?.[0], title: fe.title?.[0] });
      return;
    }
    setErrors({});
    try {
      await importUrl.mutateAsync(parsed.data);
      toast.success(t.knowledge.urlImported);
      reset();
      onOpenChange(false);
    } catch (err: unknown) {
      const fe = isApiError(err) ? err.fieldErrors : undefined;
      if (fe !== undefined) {
        // Inline, user-safe reason (blocked address, timeout, too large, …).
        setErrors({ url: fe.url?.[0], title: fe.title?.[0] });
      } else {
        toast.error(t.knowledge.urlFailed, { description: errorMessage(err) });
      }
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (importUrl.isPending) return;
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.knowledge.urlTitle}</DialogTitle>
          <DialogDescription>{t.knowledge.urlDescription}</DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <FormField id="kb-url" label={t.knowledge.urlField} error={errors.url}>
            <Input
              {...fieldA11y('kb-url', errors.url)}
              type="url"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="none"
              spellCheck={false}
              value={url}
              maxLength={2048}
              placeholder="https://your-salon.am/prices"
              disabled={importUrl.isPending}
              onChange={(e) => {
                setUrl(e.target.value);
              }}
            />
          </FormField>
          <FormField
            id="kb-url-title"
            label={t.knowledge.urlTitleField}
            error={errors.title}
            description={t.knowledge.urlTitleHint}
          >
            <Input
              {...fieldA11y('kb-url-title', errors.title)}
              value={title}
              maxLength={200}
              disabled={importUrl.isPending}
              onChange={(e) => {
                setTitle(e.target.value);
              }}
            />
          </FormField>
          {importUrl.isPending && (
            <p className="text-xs text-muted-foreground" role="status">
              {t.knowledge.urlImporting}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                reset();
                onOpenChange(false);
              }}
              disabled={importUrl.isPending}
            >
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={importUrl.isPending}>
              {importUrl.isPending ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <GlobeIcon aria-hidden="true" />
              )}
              {t.knowledge.urlImport}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
