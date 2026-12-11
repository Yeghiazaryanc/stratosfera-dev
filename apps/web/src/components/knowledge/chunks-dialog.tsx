'use client';

import { KNOWLEDGE_CHUNK_PREVIEW_LIMIT } from '@stratosfera/shared';
import { ErrorState } from '@/components/async-states';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useKnowledgeSource } from '@/hooks/use-knowledge';
import { formatInteger } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

export function ChunksDialog({
  sourceId,
  onOpenChange,
}: {
  sourceId: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const detail = useKnowledgeSource(sourceId);
  return (
    <Dialog open={sourceId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="break-words">
            {detail.data?.title ?? t.knowledge.chunksTitle}
          </DialogTitle>
          <DialogDescription>
            {detail.data === undefined
              ? t.knowledge.chunksLoading
              : fmt(
                  detail.data.chunkCount > KNOWLEDGE_CHUNK_PREVIEW_LIMIT
                    ? t.knowledge.chunksCountLimited
                    : t.knowledge.chunksCount,
                  {
                    n: formatInteger(detail.data.chunkCount),
                    limit: KNOWLEDGE_CHUNK_PREVIEW_LIMIT,
                  },
                )}
          </DialogDescription>
        </DialogHeader>
        {detail.isPending ? (
          <div className="space-y-3" aria-busy="true">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : detail.isError ? (
          <ErrorState
            error={detail.error}
            onRetry={() => void detail.refetch()}
            retrying={detail.isFetching}
            title={t.knowledge.chunksError}
          />
        ) : detail.data.chunks.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {t.knowledge.chunksEmpty}
          </p>
        ) : (
          <ol className="space-y-3">
            {detail.data.chunks.map((chunk) => (
              <li key={chunk.id} className="rounded-lg border bg-muted/40 p-3">
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  {fmt(t.knowledge.chunkMeta, {
                    index: chunk.chunkIndex,
                    tokens: formatInteger(chunk.tokenCount),
                  })}
                </p>
                <p className="text-sm whitespace-pre-wrap break-words">{chunk.content}</p>
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
