'use client';

import { FEEDBACK_MAX_LENGTH, FEEDBACK_MIN_LENGTH } from '@stratosfera/shared';
import { Loader2Icon, SendIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { type SubmitEvent, useId, useState } from 'react';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useSubmitFeedback } from '@/hooks/use-billing';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

/** "Feedback & Ideas" modal: sends a plain-text email to the product team. */
export function FeedbackDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const pathname = usePathname();
  const submit = useSubmitFeedback();
  const [message, setMessage] = useState('');
  const [touched, setTouched] = useState(false);
  const fieldId = useId();
  const hintId = useId();

  const length = message.trim().length;
  const tooShort = length < FEEDBACK_MIN_LENGTH;
  const showError = touched && tooShort;

  const close = (next: boolean) => {
    if (submit.isPending) return;
    onOpenChange(next);
    if (!next) {
      setMessage('');
      setTouched(false);
      submit.reset();
    }
  };

  const onSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    // Double-submit guard: one request in flight at most.
    if (tooShort || submit.isPending) return;
    submit.mutate(
      { message: message.trim(), page: pathname.slice(0, 120) },
      {
        onSuccess: () => {
          toast.success(t.feedback.sent);
          setMessage('');
          setTouched(false);
          onOpenChange(false);
        },
        onError: (err) => {
          toast.error(t.feedback.failed, { description: errorMessage(err) });
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t.feedback.title}</DialogTitle>
            <DialogDescription>{t.feedback.prompt}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor={fieldId} className="sr-only">
              {t.feedback.label}
            </Label>
            <Textarea
              id={fieldId}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
              }}
              onBlur={() => {
                if (message !== '') setTouched(true);
              }}
              placeholder={t.feedback.placeholder}
              maxLength={FEEDBACK_MAX_LENGTH}
              rows={6}
              className="max-h-[50dvh] min-h-32"
              aria-invalid={showError}
              aria-describedby={hintId}
              disabled={submit.isPending}
              autoFocus
            />
            <div
              id={hintId}
              className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
            >
              <span className={cn(showError && 'text-destructive')} aria-live="polite">
                {showError ? fmt(t.feedback.tooShort, { min: FEEDBACK_MIN_LENGTH }) : ''}
              </span>
              <span className="shrink-0 tabular-nums">
                {fmt(t.feedback.counter, { n: message.length, max: FEEDBACK_MAX_LENGTH })}
              </span>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submit.isPending}
              onClick={() => {
                close(false);
              }}
            >
              {t.feedback.cancel}
            </Button>
            <Button type="submit" disabled={submit.isPending || (touched && tooShort)}>
              {submit.isPending ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <SendIcon aria-hidden="true" />
              )}
              {submit.isPending ? t.feedback.sending : t.feedback.send}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
