import type { Metadata } from 'next';
import { z } from 'zod';
import { InboxView } from '@/components/inbox/inbox-view';

export const metadata: Metadata = { title: 'Live Inbox' };

/** `?conversation=<id>` is linked from the handoff manager email. */
export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { conversation } = await searchParams;
  const parsed = z.uuid().safeParse(conversation);
  return <InboxView initialConversationId={parsed.success ? parsed.data : null} />;
}
