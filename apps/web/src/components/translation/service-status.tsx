'use client';
import { CheckCircle2, Loader2, Server, XCircle } from 'lucide-react';
import type { TranslationServiceStatusDto } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Progress } from '@xy/ui/components/progress';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Meter } from '@/components/charts/meter';
import { StatTile } from '@/components/common/stat-tile';
import { ErrorState } from '@/components/common/states';
import { formatBytes, formatCompact, formatRelative } from '@/lib/format';
import { isActiveInstall } from '@/lib/translation-queries';

type Install = TranslationServiceStatusDto['installs'][number];

function installPercent(i: Install): number | null {
  if (i.completed == null || !i.total) return null;
  return Math.min(100, (i.completed / i.total) * 100);
}

export function InstallList({ installs }: { installs: Install[] }) {
  if (installs.length === 0) return <p className="text-sm text-muted-foreground">No model installs yet.</p>;
  return (
    <ul className="space-y-2">
      {installs.map((i) => {
        const pct = installPercent(i);
        const active = isActiveInstall(i.state);
        return (
          <li key={i.jobId} className="space-y-1.5 rounded-md border px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate font-mono text-xs">{i.repo}</span>
              {i.state === 'completed' ? (
                <Badge variant="success">
                  <CheckCircle2 /> Installed
                </Badge>
              ) : i.state === 'failed' ? (
                <Badge variant="destructive">
                  <XCircle /> Failed
                </Badge>
              ) : (
                <Badge variant="accent">
                  <Loader2 className="animate-spin" /> {i.state === 'active' ? 'Installing' : 'Queued'}
                </Badge>
              )}
            </div>
            {active && <Progress value={pct ?? 0} aria-label={`Install progress for ${i.repo}`} />}
            <p className="truncate text-xs text-muted-foreground" title={i.error ?? undefined}>
              {i.error ??
                [i.phase, pct != null ? `${pct.toFixed(0)}%` : null, formatRelative(i.createdAt)].filter(Boolean).join(' · ')}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** Translation service (CTranslate2) health and resources. Super admins only. */
export function ServiceStatusPanel({
  status,
  isPending,
  error,
  onRetry,
  showInstalls = true,
}: {
  status: TranslationServiceStatusDto | undefined;
  isPending: boolean;
  error: unknown;
  onRetry: () => void;
  showInstalls?: boolean;
}) {
  if (isPending) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
    );
  }
  if (!status) return <ErrorState error={error} onRetry={onRetry} title="Could not load the translation service status" />;
  const m = status.metrics;
  const activeInstalls = status.installs.filter((i) => isActiveInstall(i.state));
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Server className="size-4 text-muted-foreground" aria-hidden />
        <span className="font-medium">Translation service</span>
        {!status.configured ? (
          <Badge variant="muted">Not configured</Badge>
        ) : status.reachable ? (
          <Badge variant="success">
            <CheckCircle2 /> Reachable
          </Badge>
        ) : (
          <Badge variant="destructive">
            <XCircle /> Unreachable
          </Badge>
        )}
        {status.version && <Badge variant="muted">v{status.version}</Badge>}
        {status.error && <span className="text-xs text-destructive">{status.error}</span>}
      </div>
      {m && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Meter label="CPU (service process)" value={m.cpuPercent == null ? null : m.cpuPercent / 100} warnAt={0.85} criticalAt={0.97} />
          {m.memoryLimitBytes ? (
            <Meter
              label="Memory (container limit)"
              value={m.rssBytes == null ? null : m.rssBytes / m.memoryLimitBytes}
              detail={`${formatBytes(m.rssBytes)} of ${formatBytes(m.memoryLimitBytes)}`}
            />
          ) : (
            <StatTile label="Memory (RSS)" value={formatBytes(m.rssBytes)} />
          )}
          <StatTile
            label="Loaded models"
            value={m.loadedModels.length}
            hint={m.loadedModels.length ? m.loadedModels.join(', ') : 'Models load on first use'}
          />
          <StatTile
            label="Since service start"
            value={formatCompact(m.segments)}
            hint={`segments · ${formatCompact(m.characters)} chars · ${formatCompact(m.requests)} requests · ${formatCompact(m.errors)} errors`}
          />
        </div>
      )}
      {showInstalls && (status.installs.length > 0 || activeInstalls.length > 0) && (
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">Model installs</p>
          <InstallList installs={status.installs} />
        </div>
      )}
    </div>
  );
}
