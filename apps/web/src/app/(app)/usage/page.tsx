'use client';
import { Activity, CheckCircle2, Clock, Coins, Gauge, Hourglass, Loader2, Timer, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PROVIDER_PRESETS, type UsageStatus } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Tabs, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { TimeSeriesChart, type Point } from '@/components/charts/time-series';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { StatTile } from '@/components/common/stat-tile';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { UsageStatusBadge } from '@/components/common/status-badges';
import { useCan } from '@/hooks/use-permission';
import { formatCompact, formatDateTime, formatMs, formatNumber, formatPercent, formatTps, formatUsd } from '@/lib/format';
import { useUsage, useUsageRecords } from '@/lib/queries';
import { RANGE_PRESETS, rangeFor, type RangePreset } from '@/lib/usage-range';

const ALL = '__all__';

export default function UsagePage() {
  const canRead = useCan('usage:read');
  const [preset, setPreset] = useState<RangePreset>('7d');
  const [status, setStatus] = useState<string>(ALL);
  const range = useMemo(() => rangeFor(preset), [preset]);
  const usage = useUsage(range, canRead);
  const records = useUsageRecords({ status: status === ALL ? undefined : (status as UsageStatus), limit: 25 }, canRead);

  const series = useMemo<Point[]>(
    () =>
      (usage.data?.series ?? []).map((p) => ({
        bucket: p.bucket,
        succeeded: Math.max(0, p.requests - p.failed),
        failed: p.failed,
        inputTokens: p.inputTokens,
        outputTokens: p.outputTokens,
        avgDurationMs: p.avgDurationMs,
        avgTtftMs: p.avgTtftMs,
      })),
    [usage.data],
  );

  if (!canRead) {
    return (
      <Page>
        <PageHeader title="Usage & Analytics" />
        <NoAccess what="usage analytics" />
      </Page>
    );
  }

  const s = usage.data?.summary;
  const per = range.interval === 'hour' ? 'hour' : 'day';
  const rows = records.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <Page wide>
      <PageHeader
        title="Usage & Analytics"
        description="Requests, tokens and latency for this organization, from the usage ledger."
        actions={
          <Tabs value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
            <TabsList>
              {RANGE_PRESETS.map((r) => (
                <TabsTrigger key={r.value} value={r.value} className="text-xs">
                  {r.value}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
      />

      {usage.isError ? (
        <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
            <StatTile label="Requests" icon={Zap} loading={usage.isPending} value={formatCompact(s?.requests)} hint={s ? `${formatNumber(s.failed)} failed` : undefined} />
            <StatTile label="Success rate" icon={CheckCircle2} loading={usage.isPending} value={formatPercent(s?.successRate)} hint={s ? `${formatNumber(s.cancelled)} cancelled` : undefined} />
            <StatTile label="Input tokens" icon={Activity} loading={usage.isPending} value={formatCompact(s?.inputTokens)} />
            <StatTile label="Output tokens" icon={Activity} loading={usage.isPending} value={formatCompact(s?.outputTokens)} />
            <StatTile label="Avg latency" icon={Timer} loading={usage.isPending} value={formatMs(s?.avgDurationMs)} />
            <StatTile label="Avg time to first token" icon={Clock} loading={usage.isPending} value={formatMs(s?.avgTtftMs)} />
            <StatTile label="Avg throughput" icon={Gauge} loading={usage.isPending} value={formatTps(s?.avgTokensPerSecond)} />
            <StatTile
              label="Avg queue wait"
              icon={Hourglass}
              loading={usage.isPending}
              value={formatMs(s?.avgQueueWaitMs)}
              hint={s ? `Est. cost ${formatUsd(s.estimatedCostUsd)}` : undefined}
            />
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            {usage.isPending ? (
              <>
                <Skeleton className="h-72" />
                <Skeleton className="h-72" />
              </>
            ) : (
              <>
                <TimeSeriesChart
                  title={`Requests per ${per}`}
                  description="Succeeded and failed"
                  data={series}
                  interval={range.interval}
                  kind="bar"
                  stacked
                  series={[
                    { key: 'succeeded', label: 'Succeeded', color: 'var(--chart-1)' },
                    { key: 'failed', label: 'Failed', color: 'var(--destructive)' },
                  ]}
                />
                <TimeSeriesChart
                  title={`Tokens per ${per}`}
                  description="Input (prompt) and output (completion)"
                  data={series}
                  interval={range.interval}
                  kind="area"
                  format={(v) => formatNumber(v)}
                  axisFormat={(v) => formatCompact(v)}
                  series={[
                    { key: 'inputTokens', label: 'Input', color: 'var(--chart-1)' },
                    { key: 'outputTokens', label: 'Output', color: 'var(--chart-2)' },
                  ]}
                />
                <div className="lg:col-span-2">
                  <TimeSeriesChart
                    title="Latency"
                    description={`Average per ${per}, in milliseconds`}
                    data={series}
                    interval={range.interval}
                    kind="line"
                    height={200}
                    format={(v) => formatMs(v)}
                    axisFormat={(v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}s` : `${v}`)}
                    series={[
                      { key: 'avgDurationMs', label: 'Total duration', color: 'var(--chart-1)' },
                      { key: 'avgTtftMs', label: 'Time to first token', color: 'var(--chart-2)' },
                    ]}
                  />
                </div>
              </>
            )}
          </div>

          <section className="mt-8">
            <SectionTitle>By model</SectionTitle>
            <div className="rounded-lg border bg-card shadow-xs">
              {usage.isPending ? (
                <TableSkeleton rows={3} cols={5} />
              ) : (usage.data?.byModel.length ?? 0) === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">No model usage in this period.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Model</TableHead>
                      <TableHead>Provider</TableHead>
                      <TableHead className="text-right">Requests</TableHead>
                      <TableHead className="text-right">Input tokens</TableHead>
                      <TableHead className="text-right">Output tokens</TableHead>
                      <TableHead className="text-right">Avg throughput</TableHead>
                      <TableHead className="text-right">Est. cost</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usage.data!.byModel.map((m) => (
                      <TableRow key={`${m.modelName}-${m.providerType}`}>
                        <TableCell className="font-mono text-xs">{m.modelName}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {m.providerType ? PROVIDER_PRESETS[m.providerType].label : '—'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(m.requests)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(m.inputTokens)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(m.outputTokens)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatTps(m.avgTokensPerSecond)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatUsd(m.estimatedCostUsd)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </section>
        </>
      )}

      <section className="mt-8">
        <SectionTitle
          actions={
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger size="sm" className="w-36" aria-label="Status filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All statuses</SelectItem>
                <SelectItem value="SUCCEEDED">Succeeded</SelectItem>
                <SelectItem value="FAILED">Failed</SelectItem>
                <SelectItem value="CANCELLED">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          }
        >
          Request log
        </SectionTitle>
        <div className="rounded-lg border bg-card shadow-xs">
          {records.isPending ? (
            <TableSkeleton rows={5} cols={6} />
          ) : records.isError ? (
            <ErrorState className="m-4" error={records.error} onRetry={() => void records.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState className="m-4" icon={Coins} title="No requests recorded" description="Requests from chat and the API appear here." />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Model</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Tokens (in · out)</TableHead>
                    <TableHead className="text-right">Queue</TableHead>
                    <TableHead className="text-right">TTFT</TableHead>
                    <TableHead className="text-right">Duration</TableHead>
                    <TableHead>By</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(r.createdAt)}</TableCell>
                      <TableCell className="text-xs">
                        {r.source === 'API' ? 'API' : 'Dashboard'} · {r.kind.toLowerCase()}
                      </TableCell>
                      <TableCell className="max-w-48">
                        <p className="truncate font-mono text-xs">{r.modelName}</p>
                        {r.providerName && <p className="truncate text-xs text-muted-foreground">{r.providerName}</p>}
                      </TableCell>
                      <TableCell>
                        <UsageStatusBadge status={r.status} />
                        {r.errorCode && (
                          <p className="mt-0.5 max-w-48 truncate text-xs text-muted-foreground" title={r.errorMessage ?? undefined}>
                            {r.errorCode}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {formatNumber(r.inputTokens)} · {formatNumber(r.outputTokens)}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{formatMs(r.queueWaitMs)}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{formatMs(r.ttftMs)}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{formatMs(r.durationMs)}</TableCell>
                      <TableCell className="max-w-32 truncate text-xs text-muted-foreground">{r.actorName ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {records.hasNextPage && (
                <div className="flex justify-center border-t p-2">
                  <Button variant="ghost" size="sm" onClick={() => void records.fetchNextPage()} disabled={records.isFetchingNextPage}>
                    {records.isFetchingNextPage && <Loader2 className="animate-spin" />}
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </Page>
  );
}
