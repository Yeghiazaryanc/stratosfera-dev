'use client';

import { ErrorState, PageHeader } from '@/components/async-states';
import { Skeleton } from '@/components/ui/skeleton';
import { useAiConfig } from '@/hooks/use-ai-config';
import { useCanManage } from '@/hooks/use-session';
import { useI18n } from '@/lib/i18n/context';
import { AiConfigForm } from './ai-config-form';

export function AiConfigView() {
  const { t } = useI18n();
  const aiConfig = useAiConfig();
  const canManage = useCanManage();

  return (
    <div className="space-y-6">
      <PageHeader title={t.aiConfig.title} description={t.aiConfig.description} />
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
          title={t.aiConfig.loadError}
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
