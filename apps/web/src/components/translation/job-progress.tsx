import type { TranslationJobDto } from '@xy/shared';
import { Progress } from '@xy/ui/components/progress';
import { formatNumber } from '@/lib/format';

export function JobProgress({ job, className }: { job: TranslationJobDto; className?: string }) {
  const p = job.progress;
  const failedPct = p.total_units ? (p.failed_units / p.total_units) * 100 : 0;
  return (
    <div className={className}>
      <Progress
        value={p.percent}
        aria-label={`Job progress ${p.percent.toFixed(0)}%`}
        indicatorClassName={job.status === 'FAILED' ? 'bg-destructive' : job.status === 'CANCELLED' ? 'bg-muted-foreground' : undefined}
      />
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">
        {p.percent.toFixed(0)}% · {formatNumber(p.done_units)}/{formatNumber(p.total_units)}
        {p.failed_units > 0 && <span className="text-destructive"> · {formatNumber(p.failed_units)} failed{failedPct >= 1 ? ` (${failedPct.toFixed(0)}%)` : ''}</span>}
      </p>
    </div>
  );
}
