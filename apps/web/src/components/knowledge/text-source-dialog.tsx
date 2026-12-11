'use client';

import {
  type CreateTextSourceRequest,
  CreateTextSourceRequestSchema,
  KNOWLEDGE_TEXT_MAX_CHARS,
  toFieldErrors,
} from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useCreateTextSource } from '@/hooks/use-knowledge';
import { errorMessage, isApiError } from '@/lib/api-client';
import { formatInteger } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

const PLACEHOLDER = `Q: Do you have parking?
A: Yes — free parking behind the studio for up to 2 hours.

Q: Կայանատեղի ունե՞ք։
A: Այո, անվճար կայանատեղի կա ստուդիայի հետևում։`;

type Errors = Partial<Record<'title' | 'type' | 'content', string | undefined>>;

export function TextSourceDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const create = useCreateTextSource();
  const [title, setTitle] = useState('');
  const [type, setType] = useState<CreateTextSourceRequest['type']>('FAQ');
  const [content, setContent] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const reset = () => {
    setTitle('');
    setType('FAQ');
    setContent('');
    setErrors({});
  };

  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (create.isPending) return;
    const parsed = CreateTextSourceRequestSchema.safeParse({ title, type, content });
    if (!parsed.success) {
      const fe = toFieldErrors(parsed.error);
      setErrors({ title: fe.title?.[0], type: fe.type?.[0], content: fe.content?.[0] });
      return;
    }
    setErrors({});
    try {
      await create.mutateAsync(parsed.data);
      toast.success(t.knowledge.added);
      reset();
      onOpenChange(false);
    } catch (err: unknown) {
      const fe = isApiError(err) ? err.fieldErrors : undefined;
      if (fe !== undefined) {
        setErrors({ title: fe.title?.[0], type: fe.type?.[0], content: fe.content?.[0] });
      }
      toast.error(t.knowledge.addFailed, { description: errorMessage(err) });
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!create.isPending) onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.knowledge.textTitle}</DialogTitle>
          <DialogDescription>{t.knowledge.textDescription}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <FormField id="kb-title" label={t.knowledge.fieldTitle} error={errors.title}>
            <Input
              {...fieldA11y('kb-title', errors.title)}
              value={title}
              maxLength={200}
              placeholder="Studio Policies & Parking"
              onChange={(e) => {
                setTitle(e.target.value);
              }}
            />
          </FormField>
          <FormField id="kb-type" label={t.knowledge.fieldType} error={errors.type}>
            <Select
              value={type}
              onValueChange={(v) => {
                setType(v === 'MANUAL' ? 'MANUAL' : 'FAQ');
              }}
            >
              <SelectTrigger {...fieldA11y('kb-type', errors.type)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="FAQ">{t.knowledge.typeFaqOption}</SelectItem>
                <SelectItem value="MANUAL">{t.knowledge.typeManualOption}</SelectItem>
              </SelectContent>
            </Select>
          </FormField>
          <FormField
            id="kb-content"
            label={t.knowledge.fieldContent}
            error={errors.content}
            description={fmt(t.knowledge.characters, {
              n: formatInteger(content.length),
              max: formatInteger(KNOWLEDGE_TEXT_MAX_CHARS),
            })}
          >
            <Textarea
              {...fieldA11y('kb-content', errors.content)}
              value={content}
              maxLength={KNOWLEDGE_TEXT_MAX_CHARS}
              placeholder={PLACEHOLDER}
              className="max-h-[45dvh] min-h-40"
              onChange={(e) => {
                setContent(e.target.value);
              }}
            />
          </FormField>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                onOpenChange(false);
              }}
              disabled={create.isPending}
            >
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t.knowledge.addAndIndex}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
