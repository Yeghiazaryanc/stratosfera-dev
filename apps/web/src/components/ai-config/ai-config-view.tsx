'use client';

import { ErrorState, PageHeader } from '@/components/async-states';
import { Skeleton } from '@/components/ui/skeleton';
import { useAiConfig } from '@/hooks/use-ai-config';
import { useCanManage } from '@/hooks/use-session';
import { AiConfigForm } from './ai-config-form';

export function AiConfigView() {
  const aiConfig = useAiConfig();
  const canManage = useCanManage();

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Persona & Hours"
        description="Configure how your assistant speaks, which languages it handles and when you are open."
      />
      {aiConfig.isPending ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2" aria-busy="true">
          <Skeleton className="h-[520px] rounded-xl" />
          <Skeleton className="h-[520px] rounded-xl" />
        </div>
      ) : aiConfig.isError ? (
        <ErrorState
          error={aiConfig.error}
          onRetry={() => void aiConfig.refetch()}
          retrying={aiConfig.isFetching}
        />
      ) : (
        <AiConfigForm
          config={aiConfig.data.config}
          monthTokensUsed={aiConfig.data.usage.monthTokensUsed}
          canManage={canManage}
        />
      )}
    </div>
  );
}
