import type { ReactNode } from 'react';

export function AuthCard({ title, description, children, footer }: { title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="rounded-xl border bg-card p-6 shadow-sm">
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      <div className="mt-5">{children}</div>
      {footer && <div className="mt-5 border-t pt-4 text-center text-sm text-muted-foreground">{footer}</div>}
    </div>
  );
}
