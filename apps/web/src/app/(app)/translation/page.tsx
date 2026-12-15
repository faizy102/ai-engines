'use client';
import { AlertTriangle, ArrowRight, Database, FlaskConical, Gauge, Hash, Languages, Plus, Timer, Type, Zap } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Tabs, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { TimeSeriesChart, type Point } from '@/components/charts/time-series';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { StatTile } from '@/components/common/stat-tile';
import { ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { ServiceStatusPanel } from '@/components/translation/service-status';
import { useCan, useIsSuperAdmin } from '@/hooks/use-permission';
import { formatCompact, formatMs, formatNumber, formatPercent } from '@/lib/format';
import { JOB_STATUS_LABELS } from '@/lib/translation';
import { useTranslationService, useTranslationStats } from '@/lib/translation-queries';
import { RANGE_PRESETS, rangeFor, type RangePreset } from '@/lib/usage-range';

const JOB_COUNT_KEYS = [
  ['queued', 'QUEUED'],
  ['running', 'RUNNING'],
  ['completed', 'COMPLETED'],
  ['partial', 'PARTIAL'],
  ['failed', 'FAILED'],
  ['cancelled', 'CANCELLED'],
] as const;

export default function TranslationOverviewPage() {
  const canUse = useCan('translation:use');
  const isSuperAdmin = useIsSuperAdmin();
  const [preset, setPreset] = useState<RangePreset>('7d');
  const range = useMemo(() => rangeFor(preset), [preset]);
  const stats = useTranslationStats(range, canUse);
  const service = useTranslationService(canUse && isSuperAdmin);

  const series = useMemo<Point[]>(
    () =>
      (stats.data?.series ?? []).map((p) => ({
        bucket: p.bucket,
        translated: p.segments,
        failed: p.failedSegments,
        characters: p.characters,
        words: p.words,
      })),
    [stats.data],
  );

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Translation" />
        <NoAccess what="translation" />
      </Page>
    );
  }

  const s = stats.data?.summary;
  const per = range.interval === 'hour' ? 'hour' : 'day';
  const totalSegments = s ? s.segments + s.failedSegments : 0;
  const jobs = stats.data?.jobs;

  return (
    <Page wide>
      <PageHeader
        title="Translation"
        description="Machine and AI translation volume, throughput and failures for this organization."
        actions={
          <>
            <Tabs value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
              <TabsList>
                {RANGE_PRESETS.map((r) => (
                  <TabsTrigger key={r.value} value={r.value} className="text-xs" aria-label={r.label}>
                    {r.value}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Button asChild size="sm" variant="outline">
              <Link href="/translation/playground">
                <FlaskConical /> Playground
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link href="/translation/jobs?new=1">
                <Plus /> New batch job
              </Link>
            </Button>
          </>
        }
      />

      {stats.isError ? (
        <ErrorState error={stats.error} onRetry={() => void stats.refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
            <StatTile label="Segments" icon={Languages} loading={stats.isPending} value={formatCompact(s?.segments)} hint={s ? `${formatNumber(s.requests)} requests` : undefined} />
            <StatTile label="Characters" icon={Type} loading={stats.isPending} value={formatCompact(s?.characters)} />
            <StatTile label="Words" icon={Hash} loading={stats.isPending} value={formatCompact(s?.words)} />
            <StatTile
              label="Characters / second"
              icon={Zap}
              loading={stats.isPending}
              value={s?.charactersPerSecond == null ? '—' : formatNumber(s.charactersPerSecond)}
              hint="Translation time only"
            />
            <StatTile label="Words / minute" icon={Gauge} loading={stats.isPending} value={s?.wordsPerMinute == null ? '—' : formatCompact(s.wordsPerMinute)} />
            <StatTile label="Avg per segment" icon={Timer} loading={stats.isPending} value={formatMs(s?.avgMsPerSegment)} hint={s ? `Avg request ${formatMs(s.avgDurationMs)}` : undefined} />
            <StatTile
              label="Failed segments"
              icon={AlertTriangle}
              loading={stats.isPending}
              value={formatCompact(s?.failedSegments)}
              hint={s && totalSegments > 0 ? `${formatPercent(s.failedSegments / totalSegments)} of segments` : undefined}
            />
            <StatTile
              label="Cached segments"
              icon={Database}
              loading={stats.isPending}
              value={formatCompact(s?.cachedSegments)}
              hint={s && s.segments > 0 ? `${formatPercent(s.cachedSegments / s.segments)} cache hits` : undefined}
            />
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            {stats.isPending ? (
              <>
                <Skeleton className="h-72" />
                <Skeleton className="h-72" />
              </>
            ) : (
              <>
                <TimeSeriesChart
                  title={`Segments per ${per}`}
                  description="Translated and failed"
                  data={series}
                  interval={range.interval}
                  kind="bar"
                  stacked
                  emptyText="No translations in this period."
                  series={[
                    { key: 'translated', label: 'Translated', color: 'var(--chart-1)' },
                    { key: 'failed', label: 'Failed', color: 'var(--destructive)' },
                  ]}
                />
                <TimeSeriesChart
                  title={`Volume per ${per}`}
                  description="Characters and words translated"
                  data={series}
                  interval={range.interval}
                  kind="area"
                  emptyText="No translations in this period."
                  format={(v) => formatNumber(v)}
                  axisFormat={(v) => formatCompact(v)}
                  series={[
                    { key: 'characters', label: 'Characters', color: 'var(--chart-1)' },
                    { key: 'words', label: 'Words', color: 'var(--chart-2)' },
                  ]}
                />
              </>
            )}
          </div>

          <div className="mt-8 grid gap-6 xl:grid-cols-3">
            <section className="xl:col-span-2">
              <SectionTitle>Model comparison</SectionTitle>
              <div className="rounded-lg border bg-card shadow-xs">
                {stats.isPending ? (
                  <TableSkeleton rows={3} cols={6} />
                ) : (stats.data?.byModel.length ?? 0) === 0 ? (
                  <p className="p-4 text-sm text-muted-foreground">No translations in this period.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Model</TableHead>
                        <TableHead className="text-right">Segments</TableHead>
                        <TableHead className="text-right">Characters</TableHead>
                        <TableHead className="text-right">Chars / s</TableHead>
                        <TableHead className="text-right">Avg / segment</TableHead>
                        <TableHead className="text-right">Failed</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {stats.data!.byModel.map((m) => {
                        const total = m.segments + m.failedSegments;
                        return (
                          <TableRow key={`${m.kind}-${m.model}`}>
                            <TableCell className="max-w-56">
                              <p className="truncate font-mono text-xs">{m.model}</p>
                              <p className="text-xs text-muted-foreground">
                                {m.kind === 'AI_TRANSLATION' ? 'AI translation' : 'Machine translation'} · {formatNumber(m.requests)} requests
                              </p>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{formatNumber(m.segments)}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatNumber(m.characters)}</TableCell>
                            <TableCell className="text-right tabular-nums">{m.charactersPerSecond == null ? '—' : formatNumber(m.charactersPerSecond)}</TableCell>
                            <TableCell className="text-right tabular-nums">{formatMs(m.avgMsPerSegment)}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatNumber(m.failedSegments)}
                              {total > 0 && m.failedSegments > 0 && (
                                <span className="block text-xs text-destructive">{formatPercent(m.failedSegments / total)}</span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </div>
            </section>

            <section>
              <SectionTitle
                actions={
                  <Button asChild size="xs" variant="ghost">
                    <Link href="/translation/jobs">
                      All jobs <ArrowRight />
                    </Link>
                  </Button>
                }
              >
                Batch jobs
              </SectionTitle>
              <div className="rounded-lg border bg-card p-4 shadow-xs">
                {stats.isPending || !jobs ? (
                  <Skeleton className="h-32" />
                ) : (
                  <>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums">{formatNumber(jobs.total)}</p>
                    <p className="text-xs text-muted-foreground">jobs created in this period</p>
                    <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                      {JOB_COUNT_KEYS.map(([key, status]) => (
                        <div key={key} className="flex items-center justify-between gap-2">
                          <dt className="text-muted-foreground">
                            <Link href={`/translation/jobs?status=${status}`} className="rounded-sm hover:text-foreground hover:underline">
                              {JOB_STATUS_LABELS[status]}
                            </Link>
                          </dt>
                          <dd className="tabular-nums">
                            {jobs[key] > 0 && (key === 'failed' || key === 'partial') ? (
                              <Badge variant={key === 'failed' ? 'destructive' : 'warning'}>{formatNumber(jobs[key])}</Badge>
                            ) : (
                              formatNumber(jobs[key])
                            )}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </>
                )}
              </div>
            </section>
          </div>
        </>
      )}

      {isSuperAdmin && (
        <section className="mt-8">
          <SectionTitle
            actions={
              <Button asChild size="xs" variant="ghost">
                <Link href="/translation/engines">
                  Manage engines <ArrowRight />
                </Link>
              </Button>
            }
          >
            Platform · translation service
          </SectionTitle>
          <div className="rounded-lg border bg-card p-4 shadow-xs">
            <ServiceStatusPanel
              status={service.data}
              isPending={service.isPending}
              error={service.error}
              onRetry={() => void service.refetch()}
            />
          </div>
        </section>
      )}
    </Page>
  );
}
