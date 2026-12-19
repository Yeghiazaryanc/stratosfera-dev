'use client';

import type { KnowledgeSourceDto } from '@stratosfera/shared';
import { ExternalLinkIcon, FileTextIcon, GlobeIcon, SheetIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatInteger } from '@/lib/format';
import { formatDate } from '@/lib/i18n/date-format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { sourceHost, sourceTypeLabel } from './source-meta';
import { SourceActions, type SourceActionHandlers } from './source-actions';
import { StatusPill } from './status-pill';

function SourceIcon({ type }: { type: KnowledgeSourceDto['type'] }) {
  if (type === 'URL') return <GlobeIcon className="size-4" />;
  if (type === 'SPREADSHEET') return <SheetIcon className="size-4" />;
  return <FileTextIcon className="size-4" />;
}

/** External link to the imported page (never rendered as HTML, only as an href). */
function SourceUrlLink({ url }: { url: string | null }) {
  const { t } = useI18n();
  if (url === null) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex max-w-full min-w-0 items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
      title={url}
    >
      <span className="truncate">{sourceHost(url)}</span>
      <ExternalLinkIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">{t.knowledge.openSource}</span>
    </a>
  );
}

interface ListProps {
  sources: readonly KnowledgeSourceDto[];
  canManage: boolean;
  handlers: SourceActionHandlers;
}

function SourceCards({ sources, canManage, handlers }: ListProps) {
  const { t, locale } = useI18n();
  return (
    <ul className="grid gap-3 md:hidden" aria-label={t.knowledge.sourcesLabel}>
      {sources.map((s) => (
        <li key={s.id} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex items-start gap-3">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
              aria-hidden="true"
            >
              <SourceIcon type={s.type} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-medium break-words">{s.title}</p>
              <SourceUrlLink url={s.sourceUrl} />
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusPill status={s.status} errorMessage={s.errorMessage} />
                <Badge variant="outline">{sourceTypeLabel(s.type, t)}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {fmt(t.knowledge.chunksAdded, {
                  n: formatInteger(s.chunkCount),
                  date: formatDate(locale, s.createdAt),
                })}
              </p>
              {s.status === 'FAILED' && s.errorMessage !== null && (
                <p className="text-xs break-words text-danger-soft-foreground">{s.errorMessage}</p>
              )}
            </div>
          </div>
          <SourceActions
            source={s}
            canManage={canManage}
            handlers={handlers}
            className="mt-3 border-t pt-2"
          />
        </li>
      ))}
    </ul>
  );
}

function SourceTable({ sources, canManage, handlers }: ListProps) {
  const { t, locale } = useI18n();
  return (
    <div className="hidden overflow-hidden rounded-xl border bg-card shadow-sm md:block">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{t.knowledge.colSource}</TableHead>
            <TableHead>{t.knowledge.colType}</TableHead>
            <TableHead>{t.knowledge.colStatus}</TableHead>
            <TableHead className="text-right">{t.knowledge.colChunks}</TableHead>
            <TableHead>{t.knowledge.colAdded}</TableHead>
            <TableHead className="text-right">
              <span className="sr-only">{t.knowledge.colActions}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sources.map((s) => (
            <TableRow key={s.id}>
              <TableCell className="max-w-72">
                <p className="truncate font-medium" title={s.title}>
                  {s.title}
                </p>
                <SourceUrlLink url={s.sourceUrl} />
              </TableCell>
              <TableCell>
                <Badge variant="outline">{sourceTypeLabel(s.type, t)}</Badge>
              </TableCell>
              <TableCell>
                <StatusPill status={s.status} errorMessage={s.errorMessage} />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatInteger(s.chunkCount)}
              </TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">
                {formatDate(locale, s.createdAt)}
              </TableCell>
              <TableCell>
                <SourceActions
                  source={s}
                  canManage={canManage}
                  handlers={handlers}
                  className="justify-end"
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function SourcesList(props: ListProps) {
  return (
    <>
      <SourceCards {...props} />
      <SourceTable {...props} />
    </>
  );
}
