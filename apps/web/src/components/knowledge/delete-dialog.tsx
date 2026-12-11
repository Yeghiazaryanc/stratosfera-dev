'use client';

import type { KnowledgeSourceDto } from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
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
import { useDeleteSource } from '@/hooks/use-knowledge';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

export function DeleteSourceDialog({
  source,
  onOpenChange,
}: {
  source: KnowledgeSourceDto | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const remove = useDeleteSource();

  const confirm = async () => {
    if (source === null || remove.isPending) return;
    try {
      await remove.mutateAsync(source.id);
      toast.success(t.knowledge.deleted);
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(t.knowledge.deleteFailed, { description: errorMessage(err) });
    }
  };

  return (
    <AlertDialog
      open={source !== null}
      onOpenChange={(open) => {
        if (!remove.isPending) onOpenChange(open);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t.knowledge.deleteTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {fmt(t.knowledge.deleteBody, { title: source?.title ?? '' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>{t.common.cancel}</AlertDialogCancel>
          <Button variant="destructive" onClick={() => void confirm()} disabled={remove.isPending}>
            {remove.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {t.common.delete}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
