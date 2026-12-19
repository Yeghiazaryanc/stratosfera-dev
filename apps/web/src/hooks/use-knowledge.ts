'use client';

import {
  type CreateTextSourceRequest,
  type ImportUrlRequest,
  IN_PROGRESS_INDEXING_STATUSES,
  KbDocumentResponseSchema,
  KbPreviewResponseSchema,
  type KnowledgeSearchRequest,
  KnowledgeSearchResponseSchema,
  KnowledgeSourceDetailSchema,
  type KnowledgeSourceDto,
  type KnowledgeSourcePage,
  KnowledgeSourcePageSchema,
  KnowledgeSourceSchema,
  PresignUploadResponseSchema,
  type UpdateKbDocumentRequest,
  type UploadContentType,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson, apiVoid } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { putPresigned } from '@/lib/upload';

export const KNOWLEDGE_POLL_INTERVAL_MS = 3_000;
const SOURCES_PAGE_SIZE = 100;

/**
 * A READY source being re-indexed in the background (old chunks keep serving).
 * A failed re-index keeps it READY with an `errorMessage` — that is NOT in
 * progress any more (the UI offers Retry instead of an endless spinner).
 */
export function isReindexInProgress(source: KnowledgeSourceDto): boolean {
  return source.reindexPending && source.errorMessage === null;
}

export function isReindexFailed(source: KnowledgeSourceDto): boolean {
  return source.reindexPending && source.errorMessage !== null;
}

/** Poll only while at least one source is still PENDING / INDEXING / re-indexing. */
export function knowledgePollInterval(page: KnowledgeSourcePage | undefined): number | false {
  const busy =
    page?.items.some(
      (s) => IN_PROGRESS_INDEXING_STATUSES.includes(s.status) || isReindexInProgress(s),
    ) ?? false;
  return busy ? KNOWLEDGE_POLL_INTERVAL_MS : false;
}

export function useKnowledgeSources() {
  return useQuery({
    queryKey: queryKeys.knowledgeSources,
    queryFn: ({ signal }) =>
      apiJson(
        `/api/v1/knowledge/sources?limit=${String(SOURCES_PAGE_SIZE)}`,
        KnowledgeSourcePageSchema,
        { signal },
      ),
    refetchInterval: (query) => knowledgePollInterval(query.state.data),
  });
}

export function useKnowledgeSource(id: string | null) {
  return useQuery({
    queryKey: queryKeys.knowledgeSource(id ?? 'none'),
    enabled: id !== null,
    queryFn: ({ signal }) =>
      apiJson(`/api/v1/knowledge/sources/${id ?? ''}`, KnowledgeSourceDetailSchema, { signal }),
  });
}

function useUpsertSource() {
  const queryClient = useQueryClient();
  return async (source: KnowledgeSourceDto) => {
    queryClient.setQueryData<KnowledgeSourcePage>(queryKeys.knowledgeSources, (prev) =>
      prev === undefined
        ? prev
        : {
            ...prev,
            items: prev.items.some((s) => s.id === source.id)
              ? prev.items.map((s) => (s.id === source.id ? source : s))
              : [source, ...prev.items],
          },
    );
    // Re-sync (and re-enable polling) from the server.
    await queryClient.invalidateQueries({ queryKey: queryKeys.knowledgeSources });
  };
}

export function useCreateTextSource() {
  const upsert = useUpsertSource();
  return useMutation({
    mutationFn: (input: CreateTextSourceRequest) =>
      apiJson('/api/v1/knowledge/sources/faq', KnowledgeSourceSchema, {
        method: 'POST',
        body: input,
      }),
    onSuccess: upsert,
  });
}

/** SSRF-safe 1-click import: the API fetches the page, the worker indexes it. */
export function useImportUrl() {
  const upsert = useUpsertSource();
  return useMutation({
    mutationFn: (input: ImportUrlRequest) =>
      apiJson('/api/v1/knowledge/url', KnowledgeSourceSchema, { method: 'POST', body: input }),
    onSuccess: upsert,
  });
}

export type UploadStage = 'preparing' | 'uploading' | 'confirming';

export interface UploadDocumentInput {
  title: string;
  file: File;
  contentType: UploadContentType;
  onStage: (stage: UploadStage, progress: number) => void;
  signal?: AbortSignal;
}

/** presign → PUT (with progress) → confirm-upload. */
export function useUploadDocument() {
  const upsert = useUpsertSource();
  return useMutation({
    mutationFn: async ({ title, file, contentType, onStage, signal }: UploadDocumentInput) => {
      onStage('preparing', 0);
      const { source, upload } = await apiJson(
        '/api/v1/knowledge/sources/presign',
        PresignUploadResponseSchema,
        {
          method: 'POST',
          body: { title, fileName: file.name, contentType, sizeBytes: file.size },
          signal,
        },
      );
      await upsert(source);
      onStage('uploading', 0);
      await putPresigned(
        upload,
        file,
        (p) => {
          onStage('uploading', p);
        },
        signal,
      );
      onStage('confirming', 1);
      return apiJson(
        `/api/v1/knowledge/sources/${source.id}/confirm-upload`,
        KnowledgeSourceSchema,
        { method: 'POST' },
      );
    },
    onSuccess: upsert,
  });
}

export function useReindexSource() {
  const upsert = useUpsertSource();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/v1/knowledge/sources/${id}/reindex`, KnowledgeSourceSchema, {
        method: 'POST',
      }),
    onSuccess: async (source) => {
      await Promise.all([
        upsert(source),
        queryClient.invalidateQueries({ queryKey: queryKeys.kbDocument(source.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.kbPreview(source.id) }),
      ]);
    },
  });
}

/** Structured (template) KB document — editable line by line. */
export function useKbDocument(id: string | null) {
  return useQuery({
    queryKey: queryKeys.kbDocument(id ?? 'none'),
    enabled: id !== null,
    // A refetch would reset an in-progress draft; conflicts surface as 409 on save instead.
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      apiJson(`/api/v1/knowledge/sources/${id ?? ''}/document`, KbDocumentResponseSchema, {
        signal,
      }),
  });
}

/** "What the AI reads": sanitized text; polls until the chunks catch up (unless it failed). */
export function useKbPreview(id: string | null, { reindexFailed }: { reindexFailed: boolean }) {
  return useQuery({
    queryKey: queryKeys.kbPreview(id ?? 'none'),
    enabled: id !== null,
    queryFn: ({ signal }) =>
      apiJson(`/api/v1/knowledge/sources/${id ?? ''}/preview`, KbPreviewResponseSchema, {
        signal,
      }),
    refetchInterval: (query) =>
      query.state.data !== undefined && !query.state.data.upToDate && !reindexFailed
        ? KNOWLEDGE_POLL_INTERVAL_MS
        : false,
  });
}

function useAfterDocumentChange() {
  const upsert = useUpsertSource();
  const queryClient = useQueryClient();
  return async (source: KnowledgeSourceDto) => {
    await Promise.all([
      upsert(source),
      queryClient.invalidateQueries({ queryKey: queryKeys.kbDocument(source.id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.kbPreview(source.id) }),
      queryClient.invalidateQueries({ queryKey: ['templates'] }),
    ]);
  };
}

/** Optimistic concurrency: a stale `expectedGeneration` → 409 CONFLICT. */
export function useSaveKbDocument() {
  const after = useAfterDocumentChange();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateKbDocumentRequest & { id: string }) =>
      apiJson(`/api/v1/knowledge/sources/${id}/document`, KnowledgeSourceSchema, {
        method: 'PUT',
        body,
      }),
    onSuccess: after,
  });
}

export function useDeleteSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiVoid(`/api/v1/knowledge/sources/${id}`, { method: 'DELETE' }),
    onSuccess: async (_data, id) => {
      queryClient.setQueryData<KnowledgeSourcePage>(queryKeys.knowledgeSources, (prev) =>
        prev === undefined ? prev : { ...prev, items: prev.items.filter((s) => s.id !== id) },
      );
      queryClient.removeQueries({ queryKey: queryKeys.knowledgeSource(id) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.knowledgeSources });
    },
  });
}

export function useKnowledgeSearch() {
  return useMutation({
    mutationFn: (input: KnowledgeSearchRequest) =>
      apiJson('/api/v1/knowledge/search', KnowledgeSearchResponseSchema, {
        method: 'POST',
        body: input,
      }),
  });
}
