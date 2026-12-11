'use client';

import type { KnowledgeSourceDto } from '@stratosfera/shared';
import { FileTextIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate, formatInteger } from '@/lib/format';
import { SOURCE_TYPE_LABEL } from './source-meta';
import { SourceActions, type SourceActionHandlers } from './source-actions';
import { StatusPill } from './status-pill';

interface ListProps {
  sources: readonly KnowledgeSourceDto[];
  canManage: boolean;
  handlers: SourceActionHandlers;
}

function SourceCards({ sources, canManage, handlers }: ListProps) {
  return (
    <ul className="grid gap-3 md:hidden" aria-label="Knowledge sources">
      {sources.map((s) => (
        <li key={s.id} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex items-start gap-3">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
              aria-hidden="true"
            >
              <FileTextIcon className="size-4" />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-medium break-words">{s.title}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusPill status={s.status} errorMessage={s.errorMessage} />
                <Badge variant="outline">{SOURCE_TYPE_LABEL[s.type]}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {formatInteger(s.chunkCount)} chunks · added {formatDate(s.createdAt)}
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
  return (
    <div className="hidden overflow-hidden rounded-xl border bg-card shadow-sm md:block">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Source</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Chunks</TableHead>
            <TableHead>Added</TableHead>
            <TableHead className="text-right">
              <span className="sr-only">Actions</span>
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
              </TableCell>
              <TableCell>
                <Badge variant="outline">{SOURCE_TYPE_LABEL[s.type]}</Badge>
              </TableCell>
              <TableCell>
                <StatusPill status={s.status} errorMessage={s.errorMessage} />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatInteger(s.chunkCount)}
              </TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">
                {formatDate(s.createdAt)}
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
