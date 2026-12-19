import { cn } from '@/lib/utils';

/** Geometric "S" stroke, shared with `app/icon.svg` (32×32 grid). */
export const BRAND_S_PATH =
  'M21 10.5C20 8.9 18.1 8 16 8c-2.9 0-5 1.6-5 4 0 5.3 10 2.7 10 8 0 2.4-2.2 4-5.2 4-2.3 0-4.3-1-5.3-2.7';

/** Stratosfera Emerald "S" emblem (crisp SVG, no font dependency). */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 32 32"
      className={cn('size-8 shrink-0 rounded-lg shadow-sm', className)}
    >
      <rect width="32" height="32" rx="7" className="fill-brand" />
      <path
        d={BRAND_S_PATH}
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-brand-foreground"
      />
    </svg>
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
