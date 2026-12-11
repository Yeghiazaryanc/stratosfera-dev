'use client';

import type { KnowledgeSourceDto } from '@stratosfera/shared';
import { EyeIcon, Loader2Icon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useReindexSource } from '@/hooks/use-knowledge';
import { errorMessage } from '@/lib/api-client';
import { cn } from '@/lib/utils';

export interface SourceActionHandlers {
  onPreview: (source: KnowledgeSourceDto) => void;
  onDelete: (source: KnowledgeSourceDto) => void;
}

export function SourceActions({
  source,
  canManage,
  handlers,
  className,
}: {
  source: KnowledgeSourceDto;
  canManage: boolean;
  handlers: SourceActionHandlers;
  className?: string;
}) {
  const reindex = useReindexSource();
  const busy = source.status === 'PENDING' || source.status === 'INDEXING';
  const reindexing = reindex.isPending && reindex.variables === source.id;

  const runReindex = async () => {
    if (reindex.isPending) return;
    try {
      await reindex.mutateAsync(source.id);
      toast.success('Re-indexing started');
    } catch (err: unknown) {
      toast.error('Could not re-index', { description: errorMessage(err) });
    }
  };

  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          handlers.onPreview(source);
        }}
        aria-label={`Preview chunks of ${source.title}`}
      >
        <EyeIcon aria-hidden="true" />
        <span>Chunks</span>
      </Button>
      {canManage && (
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void runReindex()}
            disabled={busy || reindexing || !source.hasFile}
            title={source.hasFile ? undefined : 'Seeded sources have no stored file to re-index'}
            aria-label={`Re-index ${source.title}`}
          >
            {reindexing ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCwIcon aria-hidden="true" />
            )}
            <span>Re-index</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:bg-danger-soft hover:text-destructive"
            onClick={() => {
              handlers.onDelete(source);
            }}
            aria-label={`Delete ${source.title}`}
          >
            <Trash2Icon aria-hidden="true" />
            <span className="md:sr-only lg:not-sr-only">Delete</span>
          </Button>
        </>
      )}
    </div>
  );
}
