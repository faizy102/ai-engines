import { CheckCircle2, ShieldCheck } from 'lucide-react';
import type { ValidationResult } from '@xy/shared';
import { cn } from '@xy/ui/lib/utils';
import { issueCounts, sortIssues } from '@/lib/translation';
import { SeverityBadge } from './badges';

const STRATEGY_LABELS: Record<ValidationResult['strategy'], string> = {
  none: 'No markup',
  placeholders: 'Placeholders',
  split: 'Split around markup',
  passthrough: 'Passed through',
};

export function IssueList({
  issues,
  className,
}: {
  issues: ReadonlyArray<{ severity: string; message: string; code?: string; span?: string; check?: string }>;
  className?: string;
}) {
  if (issues.length === 0) return null;
  return (
    <ul className={cn('space-y-1', className)}>
      {sortIssues(issues).map((i, idx) => (
        <li key={`${i.code ?? i.check ?? ''}-${idx}`} className="flex flex-wrap items-start gap-x-2 gap-y-0.5 text-xs">
          <SeverityBadge severity={i.severity} />
          <span className="min-w-0 flex-1 pt-0.5">
            {i.message}
            {i.span && (
              <code className="ml-1 rounded bg-muted px-1 font-mono text-[11px]" title="Affected text">
                {i.span}
              </code>
            )}
          </span>
          {(i.code || i.check) && <code className="pt-0.5 font-mono text-[11px] text-muted-foreground">{i.check ? `${i.check}/` : ''}{i.code}</code>}
        </li>
      ))}
    </ul>
  );
}

/** Markup-protection validation for one segment: strategy, protected spans and issues by severity. */
export function ValidationDetails({ validation, className }: { validation: ValidationResult | null; className?: string }) {
  if (!validation) return null;
  return (
    <div className={cn('space-y-1.5', className)}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {validation.valid ? (
          <span className="flex items-center gap-1 text-success">
            <CheckCircle2 className="size-3.5" aria-hidden /> Valid
          </span>
        ) : (
          <span className="font-medium text-destructive">Validation failed</span>
        )}
        {validation.protected_spans > 0 && (
          <span className="flex items-center gap-1">
            <ShieldCheck className="size-3.5" aria-hidden />
            {validation.protected_spans} protected {validation.protected_spans === 1 ? 'span' : 'spans'} · {STRATEGY_LABELS[validation.strategy]}
          </span>
        )}
      </p>
      <IssueList issues={validation.issues} />
    </div>
  );
}

/** One-line summary for tables, expandable to the full issue list. */
export function ValidationSummary({ validation }: { validation: ValidationResult | null }) {
  if (!validation) return <span className="text-xs text-muted-foreground">—</span>;
  const { errors, warnings, infos } = issueCounts(validation.issues);
  if (validation.issues.length === 0) {
    return validation.valid ? (
      <span className="flex items-center gap-1 text-xs text-success">
        <CheckCircle2 className="size-3.5" aria-hidden /> Valid
      </span>
    ) : (
      <span className="text-xs text-destructive">Invalid</span>
    );
  }
  const parts = [
    errors ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : null,
    warnings ? `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : null,
    infos ? `${infos} info` : null,
  ].filter(Boolean);
  return (
    <details className="group text-xs">
      <summary
        className={cn(
          'cursor-pointer rounded-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50',
          errors ? 'text-destructive' : warnings ? 'text-warning' : 'text-muted-foreground',
        )}
      >
        {parts.join(' · ')}
      </summary>
      <IssueList issues={validation.issues} className="mt-1.5 min-w-56" />
    </details>
  );
}
