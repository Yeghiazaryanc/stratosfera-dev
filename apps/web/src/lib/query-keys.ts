export const queryKeys = {
  me: ['me'] as const,
  workspace: ['workspace'] as const,
  aiConfig: ['ai-config'] as const,
  services: ['services'] as const,
  sandboxConversations: ['sandbox', 'conversations'] as const,
  sandboxMessages: (id: string) => ['sandbox', 'messages', id] as const,
  knowledgeSources: ['knowledge', 'sources'] as const,
  knowledgeSource: (id: string) => ['knowledge', 'source', id] as const,
  dashboardSummary: ['dashboard', 'summary'] as const,
  templates: (locale: string) => ['templates', locale] as const,
  publicSession: ['public-session'] as const,
};
