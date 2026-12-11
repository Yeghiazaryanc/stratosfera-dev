'use client';

import type { KnowledgeSourceDto } from '@stratosfera/shared';
import { BookOpenIcon, PlusIcon, UploadCloudIcon } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useKnowledgeSources } from '@/hooks/use-knowledge';
import { useCanManage } from '@/hooks/use-session';
import { ChunksDialog } from './chunks-dialog';
import { DeleteSourceDialog } from './delete-dialog';
import { SearchPanel } from './search-panel';
import { SourcesList } from './sources-list';
import { TextSourceDialog } from './text-source-dialog';
import { UploadDialog } from './upload-dialog';

export function KnowledgeView() {
  const sources = useKnowledgeSources();
  const canManage = useCanManage();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<KnowledgeSourceDto | null>(null);

  const handlers = {
    onPreview: (s: KnowledgeSourceDto) => {
      setPreviewId(s.id);
    },
    onDelete: (s: KnowledgeSourceDto) => {
      setDeleting(s);
    },
  };

  const actions = canManage ? (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
      <Button
        variant="outline"
        onClick={() => {
          setTextOpen(true);
        }}
      >
        <PlusIcon aria-hidden="true" />
        Add FAQ / Policy
      </Button>
      <Button
        onClick={() => {
          setUploadOpen(true);
        }}
      >
        <UploadCloudIcon aria-hidden="true" />
        Upload Document (PDF / DOCX)
      </Button>
    </div>
  ) : undefined;

  const busyCount =
    sources.data?.items.filter((s) => s.status === 'PENDING' || s.status === 'INDEXING').length ??
    0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Knowledge Base"
        description="Documents, FAQs and policies your AI administrator uses to answer customers. Retrieval is hybrid (semantic vectors + keyword trigrams) and strictly isolated to your workspace."
        actions={actions}
      />

      <Tabs defaultValue="sources">
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="sources">Sources</TabsTrigger>
          <TabsTrigger value="search">Test Knowledge Search</TabsTrigger>
        </TabsList>

        <TabsContent value="sources" className="mt-4 space-y-3">
          {busyCount > 0 && (
            <p className="text-xs text-muted-foreground" aria-live="polite">
              Indexing {busyCount} {busyCount === 1 ? 'source' : 'sources'} — this list refreshes
              automatically.
            </p>
          )}
          {sources.isPending ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading sources">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-xl" />
              ))}
            </div>
          ) : sources.isError ? (
            <ErrorState
              error={sources.error}
              onRetry={() => void sources.refetch()}
              retrying={sources.isFetching}
              title="Could not load knowledge sources"
            />
          ) : sources.data.items.length === 0 ? (
            <EmptyState
              icon={<BookOpenIcon className="size-8" />}
              title="No knowledge yet"
              description={
                canManage
                  ? 'Upload a price list, policy PDF or add FAQs so the AI can answer beyond your catalog.'
                  : 'An owner or admin can add documents and FAQs here.'
              }
              action={
                canManage ? (
                  <Button
                    onClick={() => {
                      setTextOpen(true);
                    }}
                  >
                    <PlusIcon aria-hidden="true" />
                    Add your first FAQ
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <SourcesList sources={sources.data.items} canManage={canManage} handlers={handlers} />
          )}
        </TabsContent>

        <TabsContent value="search" className="mt-4">
          <SearchPanel />
        </TabsContent>
      </Tabs>

      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} />
      <TextSourceDialog open={textOpen} onOpenChange={setTextOpen} />
      <ChunksDialog
        sourceId={previewId}
        onOpenChange={(open) => {
          if (!open) setPreviewId(null);
        }}
      />
      <DeleteSourceDialog
        source={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      />
    </div>
  );
}
