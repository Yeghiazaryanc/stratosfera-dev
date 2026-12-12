import type { MetaChannelType } from '@stratosfera/shared';
import { CameraIcon, MessageCircleIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function ChannelIcon({
  channel,
  className,
}: {
  channel: MetaChannelType;
  className?: string;
}) {
  const Icon = channel === 'WHATSAPP' ? MessageCircleIcon : CameraIcon;
  return (
    <Icon
      className={cn(
        'size-3.5 shrink-0',
        channel === 'WHATSAPP' ? 'text-success' : 'text-primary',
        className,
      )}
      aria-hidden="true"
    />
  );
}
