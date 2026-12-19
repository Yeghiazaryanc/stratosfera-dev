'use client';

import type { KnowledgeSourceDto } from '@stratosfera/shared';
import { BookOpenIcon, GlobeIcon, PlusIcon, UploadCloudIcon } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useKnowledgeSources } from '@/hooks/use-knowledge';
import { useCanManage } from '@/hooks/use-session';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { ChunksDialog } from './chunks-dialog';
import { DeleteSourceDialog } from './delete-dialog';
import { KbDocumentDialog } from './kb-document-dialog';
import { SearchPanel } from './search-panel';
import { SourcesList } from './sources-list';
import { TextSourceDialog } from './text-source-dialog';
import { UploadDialog } from './upload-dialog';
import { UrlImportDialog } from './url-import-dialog';

export function KnowledgeView() {
  const { t } = useI18n();
  const sources = useKnowledgeSources();
  const canManage = useCanManage();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<KnowledgeSourceDto | null>(null);
  // The live (polling) row, so re-index state updates while the editor is open.
  const editing = sources.data?.items.find((s) => s.id === editingId) ?? null;

  const handlers = {
    onPreview: (s: KnowledgeSourceDto) => {
      setPreviewId(s.id);
    },
    onEdit: (s: KnowledgeSourceDto) => {
      setEditingId(s.id);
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
        {t.knowledge.addFaq}
      </Button>
      <Button
        variant="outline"
        data-tour="url-import"
        onClick={() => {
          setUrlOpen(true);
        }}
      >
        <GlobeIcon aria-hidden="true" />
        {t.knowledge.importUrl}
      </Button>
      <Button
        onClick={() => {
          setUploadOpen(true);
        }}
      >
        <UploadCloudIcon aria-hidden="true" />
        {t.knowledge.upload}
      </Button>
    </div>
  ) : undefined;

  const busyCount =
    sources.data?.items.filter((s) => s.status === 'PENDING' || s.status === 'INDEXING').length ??
    0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.knowledge.title}
        description={t.knowledge.description}
        actions={actions}
      />

      <Tabs defaultValue="sources">
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="sources">{t.knowledge.tabSources}</TabsTrigger>
          <TabsTrigger value="search">{t.knowledge.tabSearch}</TabsTrigger>
        </TabsList>

        <TabsContent value="sources" className="mt-4 space-y-3">
          {busyCount > 0 && (
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {fmt(t.knowledge.indexing, { n: busyCount })}
            </p>
          )}
          {sources.isPending ? (
            <div className="space-y-3" aria-busy="true" aria-label={t.knowledge.loadingSources}>
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-xl" />
              ))}
            </div>
          ) : sources.isError ? (
            <ErrorState
              error={sources.error}
              onRetry={() => void sources.refetch()}
              retrying={sources.isFetching}
              title={t.knowledge.loadError}
            />
          ) : sources.data.items.length === 0 ? (
            <EmptyState
              icon={<BookOpenIcon className="size-8" />}
              title={t.knowledge.emptyTitle}
              description={canManage ? t.knowledge.emptyManager : t.knowledge.emptyAgent}
              action={
                canManage ? (
                  <Button
                    onClick={() => {
                      setTextOpen(true);
                    }}
                  >
                    <PlusIcon aria-hidden="true" />
                    {t.knowledge.addFirst}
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
      <UrlImportDialog open={urlOpen} onOpenChange={setUrlOpen} />
      <ChunksDialog
        sourceId={previewId}
        onOpenChange={(open) => {
          if (!open) setPreviewId(null);
        }}
      />
      <KbDocumentDialog
        source={editing}
        canManage={canManage}
        onOpenChange={(open) => {
          if (!open) setEditingId(null);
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
