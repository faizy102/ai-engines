'use client';
import { AlertOctagon, AlertTriangle, CheckCircle2, Clock, Cpu, Gauge, Hourglass, Server, XCircle, Zap } from 'lucide-react';
import type { MonitoringOverviewDto } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Meter } from '@/components/charts/meter';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { StatTile } from '@/components/common/stat-tile';
import { ErrorState } from '@/components/common/states';
import { useIsSuperAdmin } from '@/hooks/use-permission';
import { formatBytes, formatDuration, formatMs, formatNumber, formatRelative, formatTps } from '@/lib/format';
import { useMonitoring } from '@/lib/queries';

function ratio(used: number | null | undefined, total: number | null | undefined): number | null {
  if (used == null || total == null || total <= 0) return null;
  return used / total;
}

export default function MonitoringPage() {
  const isSuperAdmin = useIsSuperAdmin();
  const monitoring = useMonitoring(isSuperAdmin);

  if (!isSuperAdmin) {
    return (
      <Page>
        <PageHeader title="Monitoring" />
        <div className="rounded-lg border bg-muted/30 px-6 py-10 text-center">
          <p className="text-sm font-medium">Platform monitoring is available to super admins only</p>
          <p className="mt-1 text-sm text-muted-foreground">Organization-level usage is available under Usage &amp; Analytics.</p>
        </div>
      </Page>
    );
  }

  const d = monitoring.data;
  return (
    <Page wide>
      <PageHeader
        title="Monitoring"
        description="Host resources, local inference and background jobs for this server. Refreshes every 10 seconds."
        actions={
          d && (
            <span className="text-xs text-muted-foreground">
              Updated {new Date(d.collectedAt).toLocaleTimeString()}
              {monitoring.isRefetchError && <span className="ml-2 text-destructive">· refresh failed</span>}
            </span>
          )
        }
      />
      {monitoring.isPending ? (
        <MonitoringSkeleton />
      ) : monitoring.isError && !d ? (
        <ErrorState error={monitoring.error} onRetry={() => void monitoring.refetch()} />
      ) : d ? (
        <Overview data={d} />
      ) : null}
    </Page>
  );
}

function MonitoringSkeleton() {
  return (
    <div className="grid gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-40" />
      <Skeleton className="h-40" />
    </div>
  );
}

function Overview({ data: d }: { data: MonitoringOverviewDto }) {
  const h = d.host;
  const container = h.containerMemoryLimitBytes != null;
  const memUsed = container ? h.containerMemoryUsedBytes : h.memoryUsedBytes;
  const memTotal = container ? h.containerMemoryLimitBytes : h.memoryTotalBytes;
  const r = d.recentInference;

  return (
    <div className="grid gap-8">
      <Alerts alerts={d.alerts} />

      <section>
        <SectionTitle>
          <span className="flex items-center gap-2">
            <Server className="size-4 text-muted-foreground" aria-hidden />
            Host · <span className="font-normal text-muted-foreground">{h.hostname} ({h.platform}), up {formatDuration(h.uptimeSec)}</span>
          </span>
        </SectionTitle>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Meter
            label="CPU"
            value={h.cpuUtilizationPct / 100}
            detail={`${h.cpuCount} vCPU · load ${h.loadAverage.map((l) => l.toFixed(2)).join(' / ')}`}
            warnAt={0.85}
            criticalAt={0.97}
          />
          <Meter
            label={container ? 'Memory (container limit)' : 'Memory'}
            value={ratio(memUsed, memTotal)}
            detail={`${formatBytes(memUsed)} of ${formatBytes(memTotal)}`}
          />
          <Meter
            label="Disk"
            value={ratio(h.diskUsedBytes, h.diskTotalBytes)}
            detail={h.diskTotalBytes != null ? `${formatBytes(h.diskUsedBytes)} of ${formatBytes(h.diskTotalBytes)}` : 'Not available'}
            warnAt={0.8}
            criticalAt={0.9}
          />
          <StatTile
            label="API process"
            icon={Cpu}
            value={formatBytes(d.process.rssBytes)}
            hint={`Heap ${formatBytes(d.process.heapUsedBytes)} · up ${formatDuration(d.process.uptimeSec)}`}
          />
        </div>
        {container && (
          <p className="mt-2 text-xs text-muted-foreground">
            Host memory: {formatBytes(h.memoryUsedBytes)} of {formatBytes(h.memoryTotalBytes)} ({h.memoryUtilizationPct.toFixed(0)}%).
          </p>
        )}
      </section>

      <section>
        <SectionTitle>Inference in the last {r.windowMinutes} minutes</SectionTitle>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <StatTile label="Requests" icon={Zap} value={formatNumber(r.requests)} hint={`${formatNumber(r.failed)} failed`} />
          <StatTile label="Avg queue wait" icon={Hourglass} value={formatMs(r.avgQueueWaitMs)} />
          <StatTile label="Avg time to first token" icon={Clock} value={formatMs(r.avgTtftMs)} />
          <StatTile label="Avg throughput" icon={Gauge} value={formatTps(r.avgTokensPerSecond)} />
          <StatTile
            label="Inference slots in use"
            icon={Cpu}
            value={`${d.inferencePools.reduce((a, p) => a + p.active, 0)} / ${d.inferencePools.reduce((a, p) => a + p.limit, 0)}`}
            hint={`${formatNumber(d.inferencePools.reduce((a, p) => a + p.waiting, 0))} waiting`}
          />
        </div>
      </section>

      <div className="grid gap-8 lg:grid-cols-2">
        <section>
          <SectionTitle>Inference pools</SectionTitle>
          <div className="rounded-lg border bg-card shadow-xs">
            {d.inferencePools.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No pools have been used yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Pool</TableHead>
                    <TableHead className="text-right">Active</TableHead>
                    <TableHead className="text-right">Limit</TableHead>
                    <TableHead className="text-right">Waiting</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d.inferencePools.map((p) => (
                    <TableRow key={p.pool}>
                      <TableCell className="font-mono text-xs">{p.pool}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.active}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.limit}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {p.waiting > 0 ? <Badge variant="warning">{p.waiting} queued</Badge> : 0}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Self-hosted CPU providers share the <span className="font-mono">host</span> pool so concurrent requests queue instead of
            overloading the server.
          </p>
        </section>

        <section>
          <SectionTitle>Background jobs</SectionTitle>
          <div className="rounded-lg border bg-card shadow-xs">
            {d.jobQueues.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No job queues registered.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Queue</TableHead>
                    <TableHead className="text-right">Waiting</TableHead>
                    <TableHead className="text-right">Active</TableHead>
                    <TableHead className="text-right">Delayed</TableHead>
                    <TableHead className="text-right">Failed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d.jobQueues.map((q) => (
                    <TableRow key={q.queue}>
                      <TableCell className="font-mono text-xs">{q.queue}</TableCell>
                      <TableCell className="text-right tabular-nums">{q.waiting}</TableCell>
                      <TableCell className="text-right tabular-nums">{q.active}</TableCell>
                      <TableCell className="text-right tabular-nums">{q.delayed}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {q.failed > 0 ? <span className="font-medium text-destructive">{q.failed}</span> : 0}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </section>
      </div>

      <section>
        <SectionTitle>Workers</SectionTitle>
        <div className="rounded-lg border bg-card shadow-xs">
          {d.workers.length === 0 ? (
            <div className="flex items-center gap-2 p-4 text-sm">
              <AlertTriangle className="size-4 text-warning" aria-hidden />
              <span>No worker has reported in. Background jobs (model pulls, health checks, cleanup) will not run.</span>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Worker</TableHead>
                  <TableHead>Host</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Last heartbeat</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {d.workers.map((w) => (
                  <TableRow key={w.id}>
                    <TableCell className="max-w-48 truncate font-mono text-xs">{w.id}</TableCell>
                    <TableCell className="text-sm">{w.hostname}</TableCell>
                    <TableCell>
                      {w.online ? (
                        <Badge variant="success">
                          <CheckCircle2 /> Online
                        </Badge>
                      ) : (
                        <Badge variant="destructive">
                          <XCircle /> Offline
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground">{formatRelative(w.lastHeartbeatAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </section>

      <section>
        <SectionTitle>Ollama</SectionTitle>
        {d.ollama.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground shadow-xs">No Ollama providers are configured.</p>
        ) : (
          <div className="grid gap-4">
            {d.ollama.map((o) => (
              <div key={o.providerId} className="rounded-lg border bg-card shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{o.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {o.version ? `Version ${o.version}` : 'Version unknown'}
                      {o.latencyMs != null && ` · ${formatMs(o.latencyMs)} response`}
                    </p>
                  </div>
                  {o.reachable ? (
                    <Badge variant="success">
                      <CheckCircle2 /> Reachable
                    </Badge>
                  ) : (
                    <Badge variant="destructive">
                      <XCircle /> Unreachable
                    </Badge>
                  )}
                </div>
                {o.error && <p className="border-b px-4 py-2 text-xs text-destructive">{o.error}</p>}
                {o.running.length === 0 ? (
                  <p className="px-4 py-3 text-sm text-muted-foreground">
                    No models loaded in memory. The first request loads its model, which can take a while on CPU.
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Loaded model</TableHead>
                        <TableHead className="text-right">Memory</TableHead>
                        <TableHead className="text-right">Context</TableHead>
                        <TableHead className="text-right">Unloads</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {o.running.map((m) => (
                        <TableRow key={m.name}>
                          <TableCell className="font-mono text-xs">{m.name}</TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {formatBytes(m.sizeBytes)}
                            {m.sizeVramBytes > 0 && <span className="text-muted-foreground"> ({formatBytes(m.sizeVramBytes)} GPU)</span>}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {m.contextLength != null ? formatNumber(m.contextLength) : '—'}
                          </TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground">{formatRelative(m.expiresAt)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Alerts({ alerts }: { alerts: MonitoringOverviewDto['alerts'] }) {
  if (alerts.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm shadow-xs">
        <CheckCircle2 className="size-4 text-success" aria-hidden />
        No active alerts.
      </div>
    );
  }
  return (
    <ul className="grid gap-2" aria-label="Active alerts">
      {alerts.map((a) => (
        <li
          key={a.code}
          className={
            a.severity === 'critical'
              ? 'flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3'
              : 'flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3'
          }
        >
          {a.severity === 'critical' ? (
            <AlertOctagon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          ) : (
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {a.severity === 'critical' ? 'Critical' : 'Warning'}
              <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{a.code}</span>
            </p>
            <p className="text-sm text-muted-foreground">{a.message}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
