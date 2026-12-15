'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Ban, Download, FileJson, Inbox, Loader2, Radio, RefreshCw, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  TRANSLATION_UNIT_STATUSES,
  type JobResultsResponse,
  type JobUnitResult,
  type TranslationJobDto,
  type TranslationUnitStatus,
} from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { CopyButton } from '@/components/common/copy-button';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { StatTile } from '@/components/common/stat-tile';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { EngineTypeBadge, JobStatusBadge, UnitStatusBadge } from '@/components/translation/badges';
import { JobProgress } from '@/components/translation/job-progress';
import { ValidationSummary } from '@/components/translation/validation';
import { useJobEvents, type LiveState } from '@/hooks/use-job-events';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatDateTime, formatMs, formatNumber } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { canRetryJob, downloadText, isActiveJob, jobResultsToCsv, shortId, UNIT_STATUS_LABELS } from '@/lib/translation';
import { useJobResults, useTranslationJob } from '@/lib/translation-queries';

const ALL = '__all__';

async function fetchAllResults(jobId: string, onProgress: (n: number) => void): Promise<JobUnitResult[]> {
  const all: JobUnitResult[] = [];
  let cursor: string | null = null;
  do {
    const page: JobResultsResponse = await api.get<JobResultsResponse>(`/v1/jobs/${jobId}/results`, {
      query: { include_source: 'true', limit: 1000, cursor: cursor ?? undefined },
    });
    all.push(...page.data);
    cursor = page.next_cursor;
    onProgress(all.length);
  } while (cursor);
  return all;
}

function LiveIndicator({ state }: { state: LiveState }) {
  if (state === 'live')
    return (
      <Badge variant="success" title="Receiving live progress">
        <Radio /> Live
      </Badge>
    );
  if (state === 'connecting' || state === 'reconnecting')
    return (
      <Badge variant="muted">
        <Loader2 className="animate-spin" /> {state === 'connecting' ? 'Connecting' : 'Reconnecting'}
      </Badge>
    );
  if (state === 'failed')
    return (
      <Badge variant="warning" title="The live stream is unavailable; refreshing every few seconds instead">
        Polling
      </Badge>
    );
  return null;
}

function duration(job: TranslationJobDto): string {
  if (!job.started_at) return '—';
  const end = job.finished_at ? new Date(job.finished_at).getTime() : Date.now();
  return formatMs(end - new Date(job.started_at).getTime());
}

export default function JobDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const canUse = useCan('translation:use');
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [liveFailed, setLiveFailed] = useState(false);
  const job = useTranslationJob(id, { enabled: canUse, poll: liveFailed });
  const active = !!job.data && isActiveJob(job.data.status);
  const live = useJobEvents(id, canUse && active);
  useEffect(() => {
    if (live === 'failed') setLiveFailed(true);
  }, [live]);

  const [targetLang, setTargetLang] = useState(ALL);
  const [unitStatus, setUnitStatus] = useState(ALL);
  const results = useJobResults(
    id,
    { targetLang: targetLang === ALL ? undefined : targetLang, status: unitStatus === ALL ? undefined : (unitStatus as TranslationUnitStatus) },
    canUse && !!job.data && !job.data.purged,
  );
  const [cancelOpen, setCancelOpen] = useState(false);
  const [downloading, setDownloading] = useState<'json' | 'csv' | null>(null);

  const setJob = (j: TranslationJobDto) => {
    queryClient.setQueryData(qk.translationJob(org, id), j);
    void queryClient.invalidateQueries({ queryKey: qk.translationJobLists(org) });
  };

  const retry = useMutation({
    mutationFn: () => api.post<TranslationJobDto>(`/v1/jobs/${id}/retry`),
    onSuccess: (j) => {
      setJob(j);
      setLiveFailed(false);
      toast.success('Retrying failed segments');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const download = async (kind: 'json' | 'csv') => {
    if (!job.data) return;
    setDownloading(kind);
    const toastId = toast.loading('Fetching results…');
    try {
      const units = await fetchAllResults(id, (n) => toast.loading(`Fetched ${formatNumber(n)} of ${formatNumber(job.data!.progress.total_units)} results…`, { id: toastId }));
      const base = `translation-job-${job.data.external_id?.replace(/[^\w.-]+/g, '_').slice(0, 60) || shortId(id)}`;
      if (kind === 'json') {
        downloadText(JSON.stringify({ job: job.data, results: units }, null, 2), `${base}.json`, 'application/json');
      } else {
        downloadText(jobResultsToCsv(units), `${base}.csv`, 'text/csv;charset=utf-8');
      }
      toast.success(`Downloaded ${formatNumber(units.length)} results`, { id: toastId });
    } catch (err) {
      toast.error(errorMessage(err), { id: toastId });
    } finally {
      setDownloading(null);
    }
  };

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Translation job" />
        <NoAccess what="translation jobs" />
      </Page>
    );
  }

  const back = (
    <Button asChild variant="ghost" size="xs" className="mb-2 -ml-2">
      <Link href="/translation/jobs">
        <ArrowLeft /> Jobs
      </Link>
    </Button>
  );

  if (job.isPending) {
    return (
      <Page wide>
        {back}
        <Skeleton className="mb-6 h-10 w-72" />
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-40 lg:col-span-2" />
          <Skeleton className="h-40" />
        </div>
      </Page>
    );
  }
  if (job.isError) {
    return (
      <Page wide>
        {back}
        <ErrorState error={job.error} onRetry={() => void job.refetch()} title="Could not load this job" />
      </Page>
    );
  }

  const j = job.data;
  const p = j.progress;
  const rows = results.data?.pages.flatMap((pg) => pg.data) ?? [];
  const filtered = targetLang !== ALL || unitStatus !== ALL;

  return (
    <Page wide>
      {back}
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            Job <span className="font-mono">{shortId(j.id)}</span>
            <JobStatusBadge status={j.status} />
            {active && <LiveIndicator state={live} />}
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono text-xs">{j.id}</span>
            <CopyButton value={j.id} label="Copy job ID" />
            {j.external_id && <span>· external ID {j.external_id}</span>}
          </span>
        }
        actions={
          <>
            {active && (
              <Button size="sm" variant="outline" onClick={() => setCancelOpen(true)}>
                <Ban /> Cancel
              </Button>
            )}
            {canRetryJob(j) && (
              <Button size="sm" variant="outline" onClick={() => retry.mutate()} disabled={retry.isPending}>
                {retry.isPending ? <Loader2 className="animate-spin" /> : <RotateCcw />} Retry failed
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void download('json')} disabled={j.purged || downloading !== null}>
              {downloading === 'json' ? <Loader2 className="animate-spin" /> : <FileJson />} JSON
            </Button>
            <Button size="sm" variant="outline" onClick={() => void download('csv')} disabled={j.purged || downloading !== null}>
              {downloading === 'csv' ? <Loader2 className="animate-spin" /> : <Download />} CSV
            </Button>
          </>
        }
      />

      {j.error && (
        <div role="alert" className="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
          <span className="font-medium text-destructive">{j.error.code}</span>: {j.error.message}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-lg border bg-card p-4 shadow-xs lg:col-span-2">
          <SectionTitle>Progress</SectionTitle>
          <JobProgress job={j} />
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatTile label="Done" value={formatNumber(p.done_units)} hint={`of ${formatNumber(p.total_units)} units`} />
            <StatTile label="Failed" value={formatNumber(p.failed_units)} className={p.failed_units > 0 ? 'border-destructive/40' : undefined} />
            <StatTile label="From cache" value={formatNumber(p.cached_units)} />
            <StatTile label="Pending" value={formatNumber(p.pending_units)} hint={active ? `Running for ${duration(j)}` : `Took ${duration(j)}`} />
          </div>
        </div>
        <div className="rounded-lg border bg-card p-4 shadow-xs">
          <SectionTitle>Details</SectionTitle>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Languages</dt>
            <dd className="font-mono text-xs">
              {j.source_lang ?? 'auto'} → {j.target_langs.join(', ')}
            </dd>
            <dt className="text-muted-foreground">Engine</dt>
            <dd className="flex items-center gap-1.5">
              <EngineTypeBadge engine={j.engine} />
              <span className="truncate font-mono text-xs">{j.model ?? 'routing'}</span>
            </dd>
            <dt className="text-muted-foreground">Input</dt>
            <dd>
              {formatNumber(j.segment_count)} segments · {formatNumber(j.source_characters)} chars · {formatNumber(j.source_words)} words
            </dd>
            <dt className="text-muted-foreground">Created</dt>
            <dd>
              {formatDateTime(j.created_at)} · {j.source === 'API' ? 'API' : 'Dashboard'}
            </dd>
            <dt className="text-muted-foreground">Started</dt>
            <dd>{formatDateTime(j.started_at)}</dd>
            <dt className="text-muted-foreground">Finished</dt>
            <dd>{formatDateTime(j.finished_at)}</dd>
            {j.callback && (
              <>
                <dt className="text-muted-foreground">Callback</dt>
                <dd className="min-w-0">
                  <p className="truncate font-mono text-xs" title={j.callback.url}>
                    {j.callback.url}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {j.callback.status ?? 'pending'} · {j.callback.attempts} {j.callback.attempts === 1 ? 'attempt' : 'attempts'}
                  </p>
                  {j.callback.last_error && <p className="text-xs text-destructive">{j.callback.last_error}</p>}
                </dd>
              </>
            )}
          </dl>
        </div>
      </div>

      <section className="mt-8">
        <SectionTitle
          actions={
            <div className="flex items-center gap-2">
              <Select value={targetLang} onValueChange={setTargetLang}>
                <SelectTrigger size="sm" className="w-36" aria-label="Target language filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All languages</SelectItem>
                  {j.target_langs.map((l) => (
                    <SelectItem key={l} value={l}>
                      {l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={unitStatus} onValueChange={setUnitStatus}>
                <SelectTrigger size="sm" className="w-32" aria-label="Unit status filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All statuses</SelectItem>
                  {TRANSLATION_UNIT_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {UNIT_STATUS_LABELS[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <SimpleTooltip label="Refresh results">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Refresh results"
                  disabled={j.purged || results.isFetching}
                  onClick={() => void results.refetch()}
                >
                  <RefreshCw className={results.isFetching ? 'animate-spin' : undefined} />
                </Button>
              </SimpleTooltip>
            </div>
          }
        >
          Results
        </SectionTitle>
        <div className="rounded-lg border bg-card shadow-xs">
          {j.purged ? (
            <EmptyState className="m-4" icon={Inbox} title="Results were removed" description="The organization's job retention period has passed for this job." />
          ) : results.isPending ? (
            <TableSkeleton rows={5} cols={6} />
          ) : results.isError ? (
            <ErrorState className="m-4" error={results.error} onRetry={() => void results.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              className="m-4"
              icon={Inbox}
              title={filtered ? 'No results match these filters' : 'No results yet'}
              description={filtered ? 'Try another language or status.' : 'Results appear as segments are translated.'}
            />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Segment</TableHead>
                    <TableHead>Target</TableHead>
                    <TableHead className="min-w-56">Source</TableHead>
                    <TableHead className="min-w-56">Translation</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Engine</TableHead>
                    <TableHead>Validation</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((u) => (
                    <TableRow key={`${u.segment_id}-${u.target_lang}`} className="align-top">
                      <TableCell className="max-w-32">
                        <p className="truncate font-mono text-xs" title={u.segment_id}>
                          {u.segment_id}
                        </p>
                        <p className="text-[11px] text-muted-foreground">#{u.position + 1}</p>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{u.target_lang}</TableCell>
                      <TableCell className="max-w-80 text-sm whitespace-pre-wrap break-words">
                        {u.source_text}
                        {u.detected_source_lang && <p className="text-[11px] text-muted-foreground">detected {u.detected_source_lang}</p>}
                      </TableCell>
                      <TableCell className="max-w-80 text-sm whitespace-pre-wrap break-words">
                        {u.translation ?? <span className="text-muted-foreground">—</span>}
                        {u.error && (
                          <p className="mt-1 text-xs text-destructive">
                            {u.error.code}: {u.error.message}
                          </p>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          <UnitStatusBadge status={u.status} />
                          {u.cached && <Badge variant="muted">Cached</Badge>}
                          {u.attempts > 1 && <span className="text-[11px] text-muted-foreground">{u.attempts} attempts</span>}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-40">
                        <EngineTypeBadge engine={u.engine} />
                        {u.model && (
                          <p className="truncate font-mono text-[11px] text-muted-foreground" title={u.model_version ?? undefined}>
                            {u.model}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="max-w-64">
                        <ValidationSummary validation={u.validation} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {results.hasNextPage && (
                <div className="flex justify-center border-t p-2">
                  <Button variant="ghost" size="sm" onClick={() => void results.fetchNextPage()} disabled={results.isFetchingNextPage}>
                    {results.isFetchingNextPage && <Loader2 className="animate-spin" />}
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
        {!j.purged && (
          <p className="mt-2 text-xs text-muted-foreground">
            {active ? 'Results load as they are translated; use refresh to see the latest. ' : ''}
            Downloads include every result of the job, regardless of the filters.
          </p>
        )}
      </section>

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancel this job?"
        description="Segments that are not translated yet are cancelled. Finished translations are kept, and you can retry the cancelled segments later."
        confirmLabel="Cancel job"
        destructive
        onConfirm={async () => {
          try {
            const updated = await api.post<TranslationJobDto>(`/v1/jobs/${id}/cancel`);
            setJob(updated);
            toast.success('Job cancelled');
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />
    </Page>
  );
}
