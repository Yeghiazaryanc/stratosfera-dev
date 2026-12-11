'use client';

import type { Telemetry } from '@stratosfera/shared';
import { PanelRightIcon } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/async-states';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { LiveChatPanel } from './live-chat-panel';
import { TelemetryInspector } from './telemetry-inspector';

export function SandboxView() {
  const { t } = useI18n();
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const citationCount = telemetry?.citations.length ?? 0;

  const inspectorButton = (
    <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
      <SheetTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="relative min-h-11 md:min-h-8 lg:hidden"
          aria-label={fmt(t.sandbox.openInspector, { n: citationCount })}
        >
          <PanelRightIcon aria-hidden="true" />
          <span className="hidden sm:inline">{t.sandbox.inspector}</span>
          {citationCount > 0 && (
            <span className="absolute -top-1.5 -right-1.5 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] leading-5 font-semibold text-primary-foreground">
              {citationCount}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent side="right">
        <SheetHeader className="border-b">
          <SheetTitle>{t.sandbox.inspectorTitle}</SheetTitle>
          <SheetDescription>{t.sandbox.inspectorDescription}</SheetDescription>
        </SheetHeader>
        <TelemetryInspector telemetry={telemetry} embedded />
      </SheetContent>
    </Sheet>
  );

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] max-w-full min-w-0 flex-col gap-3 overflow-x-hidden md:h-[calc(100dvh-3.5rem-2rem)]">
      <div className="hidden items-end justify-between gap-4 md:flex">
        <PageHeader title={t.sandbox.title} description={t.sandbox.description} />
      </div>

      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <LiveChatPanel
          className="min-h-0 rounded-none border-x-0 border-t-0 shadow-none md:rounded-xl md:border md:shadow-sm"
          onTelemetry={setTelemetry}
          headerActions={inspectorButton}
        />
        <aside
          className="hidden min-h-0 overflow-y-auto lg:block"
          aria-label={t.sandbox.inspectorAside}
        >
          <TelemetryInspector telemetry={telemetry} />
        </aside>
      </div>
    </div>
  );
}
