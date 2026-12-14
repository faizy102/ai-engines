import * as React from 'react';
import { cn } from '../lib/utils';
import { Label } from './label';

/**
 * Label + control + hint/error, wired for accessibility. The control receives
 * `id`, `aria-invalid` and `aria-describedby` via the render prop.
 */
export function FormField({
  id,
  label,
  hint,
  error,
  className,
  required,
  children,
}: {
  id: string;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | undefined;
  className?: string;
  required?: boolean;
  children: (control: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => React.ReactNode;
}) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn('grid gap-1.5', className)}>
      {label && (
        <Label htmlFor={id}>
          {label}
          {required && <span className="text-destructive">*</span>}
        </Label>
      )}
      {children({ id, 'aria-invalid': Boolean(error), ...(describedBy ? { 'aria-describedby': describedBy } : {}) })}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
