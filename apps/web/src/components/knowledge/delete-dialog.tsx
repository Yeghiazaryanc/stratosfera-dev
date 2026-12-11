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

export function DeleteSourceDialog({
  source,
  onOpenChange,
}: {
  source: KnowledgeSourceDto | null;
  onOpenChange: (open: boolean) => void;
}) {
  const remove = useDeleteSource();

  const confirm = async () => {
    if (source === null || remove.isPending) return;
    try {
      await remove.mutateAsync(source.id);
      toast.success('Source deleted');
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error('Could not delete the source', { description: errorMessage(err) });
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
          <AlertDialogTitle>Delete this knowledge source?</AlertDialogTitle>
          <AlertDialogDescription>
            “{source?.title}” and all of its indexed chunks will be permanently removed. The AI will
            stop using it immediately.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={() => void confirm()} disabled={remove.isPending}>
            {remove.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
