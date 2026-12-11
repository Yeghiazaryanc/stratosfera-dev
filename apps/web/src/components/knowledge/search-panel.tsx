'use client';

import { KnowledgeSearchRequestSchema } from '@stratosfera/shared';
import { Loader2Icon, SearchIcon } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useKnowledgeSearch } from '@/hooks/use-knowledge';
import { formatInteger } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

const EXAMPLES = [
  'Do you have parking?',
  'կայանատեղի կա՞',
  'Нужно ли мыть голову перед окрашиванием?',
];

const MATCH_LABEL = { hybrid: 'Hybrid', vector: 'Vector', trigram: 'Keyword' } as const;

export function SearchPanel() {
  const { t } = useI18n();
  const search = useKnowledgeSearch();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);

  const run = (q: string) => {
    if (search.isPending) return;
    const parsed = KnowledgeSearchRequestSchema.safeParse({ query: q, topN: 5 });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    setError(undefined);
    search.mutate(parsed.data);
  };

  const onSubmit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    run(query);
  };

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row" role="search">
        <label htmlFor="kb-search" className="sr-only">
          {t.knowledge.searchLabel}
        </label>
        <Input
          id="kb-search"
          value={query}
          maxLength={500}
          placeholder={t.knowledge.searchPlaceholder}
          aria-invalid={error !== undefined}
          aria-describedby={error !== undefined ? 'kb-search-error' : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
        />
        <Button type="submit" disabled={search.isPending} className="sm:w-auto">
          {search.isPending ? (
            <Loader2Icon className="animate-spin" aria-hidden="true" />
          ) : (
            <SearchIcon aria-hidden="true" />
          )}
          {t.knowledge.search}
        </Button>
      </form>
      {error !== undefined && (
        <p id="kb-search-error" role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((ex) => (
          <Button
            key={ex}
            variant="outline"
            size="sm"
            className="max-w-full"
            disabled={search.isPending}
            onClick={() => {
              setQuery(ex);
              run(ex);
            }}
          >
            <span className="truncate">{ex}</span>
          </Button>
        ))}
      </div>

      <div aria-live="polite">
        {search.isError ? (
          <ErrorState
            error={search.error}
            onRetry={() => {
              run(query);
            }}
            retrying={search.isPending}
            title={t.knowledge.searchFailed}
          />
        ) : search.data === undefined ? (
          <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">
            {t.knowledge.searchIntro}
          </p>
        ) : search.data.items.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card p-6 text-center text-sm text-muted-foreground">
            {t.knowledge.searchEmpty}
          </p>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {fmt(t.knowledge.searchResults, {
                n: formatInteger(search.data.items.length),
                ms: formatInteger(search.data.tookMs),
              })}
            </p>
            <ol className="space-y-3">
              {search.data.items.map((hit, i) => (
                <li key={hit.id} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-muted-foreground">#{i + 1}</span>
                    <p
                      className="min-w-0 flex-1 truncate text-sm font-medium"
                      title={hit.sourceTitle}
                    >
                      {hit.sourceTitle}
                    </p>
                    <Badge variant={hit.matchType === 'hybrid' ? 'success' : 'secondary'}>
                      {MATCH_LABEL[hit.matchType]}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      {hit.score.toFixed(4)}
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-6 text-sm whitespace-pre-wrap break-words text-subtle-foreground">
                    {hit.content}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {fmt(t.knowledge.chunkIndex, { index: hit.chunkIndex })}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
