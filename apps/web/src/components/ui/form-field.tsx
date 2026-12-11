import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Label } from './label';

/** Label + control + inline error/description, wired with aria-describedby. */
export function FormField({
  id,
  label,
  error,
  description,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  error?: string | undefined;
  description?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('grid min-w-0 grid-cols-1 gap-2', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {description !== undefined && error === undefined && (
        <p id={`${id}-description`} className="text-xs text-muted-foreground">
          {description}
        </p>
      )}
      {error !== undefined && (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function fieldA11y(id: string, error: string | undefined) {
  return {
    id,
    'aria-invalid': error !== undefined,
    'aria-describedby': error !== undefined ? `${id}-error` : `${id}-description`,
  } as const;
}
