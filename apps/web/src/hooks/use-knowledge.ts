'use client';

import {
  type CreateTextSourceRequest,
  type ImportUrlRequest,
  IN_PROGRESS_INDEXING_STATUSES,
  type KnowledgeSearchRequest,
  KnowledgeSearchResponseSchema,
  KnowledgeSourceDetailSchema,
  type KnowledgeSourceDto,
  type KnowledgeSourcePage,
  KnowledgeSourcePageSchema,
  KnowledgeSourceSchema,
  PresignUploadResponseSchema,
  type UploadContentType,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson, apiVoid } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { putPresigned } from '@/lib/upload';

export const KNOWLEDGE_POLL_INTERVAL_MS = 3_000;
const SOURCES_PAGE_SIZE = 100;

/** Poll only while at least one source is still PENDING / INDEXING. */
export function knowledgePollInterval(page: KnowledgeSourcePage | undefined): number | false {
  const busy = page?.items.some((s) => IN_PROGRESS_INDEXING_STATUSES.includes(s.status)) ?? false;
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
  return useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/v1/knowledge/sources/${id}/reindex`, KnowledgeSourceSchema, {
        method: 'POST',
      }),
    onSuccess: upsert,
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
