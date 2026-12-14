import { cn } from '@xy/ui/lib/utils';

/**
 * Resource meter (CPU/RAM/disk). Magnitude uses the primary hue; crossing a threshold switches to
 * the reserved status colors and always shows a text label, so state is never color-alone.
 */
export function Meter({
  label,
  value,
  detail,
  warnAt = 0.8,
  criticalAt = 0.92,
}: {
  label: string;
  /** 0–1, or null when unknown. */
  value: number | null;
  detail?: string;
  warnAt?: number;
  criticalAt?: number;
}) {
  const pct = value == null ? null : Math.min(1, Math.max(0, value));
  const state = pct == null ? 'unknown' : pct >= criticalAt ? 'critical' : pct >= warnAt ? 'warning' : 'ok';
  return (
    <div className="rounded-lg border bg-card px-4 py-3 shadow-xs">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        {state === 'warning' && <span className="text-[11px] font-medium text-warning">High</span>}
        {state === 'critical' && <span className="text-[11px] font-medium text-destructive">Critical</span>}
      </div>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{pct == null ? '—' : `${(pct * 100).toFixed(0)}%`}</p>
      <div
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct == null ? undefined : Math.round(pct * 100)}
        aria-label={label}
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            state === 'critical' ? 'bg-destructive' : state === 'warning' ? 'bg-warning' : 'bg-primary',
          )}
          style={{ width: `${(pct ?? 0) * 100}%` }}
        />
      </div>
      {detail && <p className="mt-1.5 truncate text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}
