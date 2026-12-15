'use client';
import { ArrowRight, ListChecks, Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { TRANSLATION_JOB_STATUSES, type TranslationJobStatus } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Page, PageHeader } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { EngineTypeBadge, JobStatusBadge } from '@/components/translation/badges';
import { JobProgress } from '@/components/translation/job-progress';
import { NewJobDialog } from '@/components/translation/new-job-dialog';
import { useCan } from '@/hooks/use-permission';
import { formatNumber, formatRelative } from '@/lib/format';
import { isActiveJob, JOB_STATUS_LABELS, shortId } from '@/lib/translation';
import { useTranslationJobs } from '@/lib/translation-queries';

const ALL = '__all__';

function JobsPageInner() {
  const canUse = useCan('translation:use');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const rawStatus = params.get('status');
  const status = TRANSLATION_JOB_STATUSES.includes(rawStatus as TranslationJobStatus) ? (rawStatus as TranslationJobStatus) : undefined;
  const [dialogOpen, setDialogOpen] = useState(false);
  const jobs = useTranslationJobs({ status }, canUse);

  useEffect(() => {
    if (params.get('new') === '1' && canUse) {
      setDialogOpen(true);
      router.replace(pathname);
    }
  }, [params, canUse, router, pathname]);

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Translation jobs" />
        <NoAccess what="translation jobs" />
      </Page>
    );
  }

  const rows = jobs.data?.pages.flatMap((p) => p.data) ?? [];
  const setStatus = (v: string) => router.replace(v === ALL ? pathname : `${pathname}?status=${v}`, { scroll: false });

  return (
    <Page wide>
      <PageHeader
        title="Translation jobs"
        description="Asynchronous batch translations from the dashboard and the API. Running jobs update automatically."
        actions={
          <Button size="sm" onClick={() => setDialogOpen(true)}>
            <Plus /> New batch job
          </Button>
        }
      />

      <div className="mb-3 flex items-center gap-2">
        <Select value={status ?? ALL} onValueChange={setStatus}>
          <SelectTrigger size="sm" className="w-40" aria-label="Status filter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {TRANSLATION_JOB_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {JOB_STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {jobs.isFetching && !jobs.isPending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Refreshing" />}
      </div>

      {jobs.isError ? (
        <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          {jobs.isPending ? (
            <TableSkeleton rows={5} cols={6} />
          ) : rows.length === 0 ? (
            <EmptyState
              className="m-4"
              icon={ListChecks}
              title={status ? `No ${JOB_STATUS_LABELS[status].toLowerCase()} jobs` : 'No translation jobs yet'}
              description={status ? 'Try another status.' : 'Create a batch job here or call POST /v1/translate/batch from your application.'}
              action={
                !status && (
                  <Button size="sm" onClick={() => setDialogOpen(true)}>
                    <Plus /> New batch job
                  </Button>
                )
              }
            />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Job</TableHead>
                    <TableHead>Languages</TableHead>
                    <TableHead>Engine</TableHead>
                    <TableHead className="text-right">Segments</TableHead>
                    <TableHead className="w-56">Progress</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="w-10">
                      <span className="sr-only">Open</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((j) => (
                    <TableRow key={j.id} className="cursor-pointer" onClick={() => router.push(`/translation/jobs/${j.id}`)}>
                      <TableCell className="max-w-56">
                        <Link
                          href={`/translation/jobs/${j.id}`}
                          className="rounded-sm font-mono text-xs font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {shortId(j.id)}
                        </Link>
                        {j.external_id && <p className="truncate text-xs text-muted-foreground" title={j.external_id}>{j.external_id}</p>}
                        <p className="text-xs text-muted-foreground">
                          {formatRelative(j.created_at)} · {j.source === 'API' ? 'API' : 'Dashboard'}
                        </p>
                      </TableCell>
                      <TableCell className="max-w-48 text-sm">
                        <span className="font-mono text-xs">{j.source_lang ?? 'auto'}</span>
                        <span className="text-muted-foreground"> → </span>
                        <span className="font-mono text-xs" title={j.target_langs.join(', ')}>
                          {j.target_langs.slice(0, 3).join(', ')}
                          {j.target_langs.length > 3 && ` +${j.target_langs.length - 3}`}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <EngineTypeBadge engine={j.engine} />
                          {j.model && <span className="max-w-32 truncate font-mono text-xs text-muted-foreground">{j.model}</span>}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatNumber(j.segment_count)}
                        <p className="text-xs text-muted-foreground">{formatNumber(j.source_characters)} chars</p>
                      </TableCell>
                      <TableCell>
                        <JobProgress job={j} />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          <JobStatusBadge status={j.status} />
                          {j.purged && <Badge variant="muted">Results purged</Badge>}
                          {isActiveJob(j.status) && j.progress.cached_units > 0 && (
                            <span className="text-[11px] text-muted-foreground">{formatNumber(j.progress.cached_units)} from cache</span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {jobs.hasNextPage && (
                <div className="flex justify-center border-t p-2">
                  <Button variant="ghost" size="sm" onClick={() => void jobs.fetchNextPage()} disabled={jobs.isFetchingNextPage}>
                    {jobs.isFetchingNextPage && <Loader2 className="animate-spin" />}
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <NewJobDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </Page>
  );
}

export default function JobsPage() {
  return (
    <Suspense>
      <JobsPageInner />
    </Suspense>
  );
}
