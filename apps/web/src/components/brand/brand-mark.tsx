import { cn } from '@/lib/utils';

/** Stratosfera teal "S" emblem. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-base font-bold text-primary-foreground shadow-sm',
        className,
      )}
    >
      S
    </span>
  );
}

export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2 font-semibold tracking-tight', className)}>
      <BrandMark />
      <span>Stratosfera</span>
    </span>
  );
}
