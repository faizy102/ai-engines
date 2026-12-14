'use client';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Circle,
  Clock,
  Gauge,
  MessageSquare,
  MessageSquarePlus,
  Network,
  Plus,
  Sparkles,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Skeleton } from '@xy/ui/components/skeleton';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { TimeSeriesChart, type Point } from '@/components/charts/time-series';
import { Page, SectionTitle } from '@/components/common/page';
import { StatTile } from '@/components/common/stat-tile';
import { ErrorState } from '@/components/common/states';
import { DataLocationBadge, HealthBadge } from '@/components/common/status-badges';
import { useCan } from '@/hooks/use-permission';
import { formatCompact, formatMs, formatPercent, formatRelative } from '@/lib/format';
import {
  useAiModels,
  useApiKeys,
  useConversations,
  useMembers,
  useOrganization,
  useProviders,
  useSystemStatus,
  useUsage,
  useUsageRecords,
} from '@/lib/queries';
import { useActiveMembership, useSession } from '@/lib/session-store';
import { rangeFor } from '@/lib/usage-range';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function Panel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border bg-card p-4 shadow-xs ${className}`}>{children}</div>;
}

function WelcomeBanner() {
  const params = useSearchParams();
  if (params.get('welcome') !== '1') return null;
  return (
    <div className="mb-6 flex items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4 text-sm">
      <Sparkles className="mt-0.5 size-4 text-primary" />
      <div>
        <p className="font-medium">Your workspace is ready.</p>
        <p className="text-muted-foreground">Follow the next steps below to connect a model and start chatting.</p>
      </div>
    </div>
  );
}

export default function OverviewPage() {
  const user = useSession((s) => s.user);
  const membership = useActiveMembership();
  const canChat = useCan('chat:use');
  const canUsage = useCan('usage:read');
  const canProvidersRead = useCan('providers:read');
  const canProvidersManage = useCan('providers:manage');
  const canModels = useCan('models:read');
  const canKeysRead = useCan('api_keys:read');
  const canKeysManage = useCan('api_keys:manage');
  const canMembersManage = useCan('members:manage');
  const canOrgUpdate = useCan('org:update');

  const range = useMemo(() => rangeFor('7d'), []);
  const usage = useUsage(range, canUsage);
  const models = useAiModels({ capability: 'chat' }, canModels);
  const providers = useProviders(canProvidersRead);
  const status = useSystemStatus();
  const conversations = useConversations({}, canChat);
  const errors = useUsageRecords({ status: 'FAILED', limit: 5 }, canUsage);
  const apiKeys = useApiKeys(canKeysRead);
  const members = useMembers(canMembersManage);
  const organization = useOrganization();

  const series = useMemo<Point[]>(
    () =>
      (usage.data?.series ?? []).map((p) => ({
        bucket: p.bucket,
        succeeded: Math.max(0, p.requests - p.failed),
        failed: p.failed,
        avgDurationMs: p.avgDurationMs,
        avgTtftMs: p.avgTtftMs,
      })),
    [usage.data],
  );

  const steps = [
    canProvidersRead && {
      done: (providers.data?.length ?? 0) > 0,
      loading: providers.isPending,
      title: 'Connect an AI provider',
      body: 'Self-hosted Ollama is registered automatically; add external providers only if your policy allows.',
      href: '/providers',
    },
    canModels && {
      done: (models.data?.some((m) => m.usable) ?? false),
      loading: models.isPending,
      title: 'Make a chat model available',
      body: 'Sync models from a provider and enable at least one chat model.',
      href: '/models',
    },
    canOrgUpdate && {
      done: !!organization.data?.settings.defaultModelId,
      loading: organization.isPending,
      title: 'Choose a default model',
      body: 'Used for new conversations and API requests without an explicit model.',
      href: '/settings',
    },
    canChat && {
      done: (conversations.data?.pages[0]?.data.length ?? 0) > 0,
      loading: conversations.isPending,
      title: 'Start your first conversation',
      body: 'Responses stream in real time from your selected model.',
      href: '/chat',
    },
    canKeysManage && {
      done: (apiKeys.data?.length ?? 0) > 0,
      loading: apiKeys.isPending,
      title: 'Create an API key',
      body: 'Connect external apps through the OpenAI-compatible /v1/chat/completions endpoint.',
      href: '/api-keys',
    },
    canMembersManage && {
      done: (members.data?.length ?? 0) > 1,
      loading: members.isPending,
      title: 'Invite your team',
      body: 'Give colleagues roles from Viewer to Admin.',
      href: '/team',
    },
  ].filter(Boolean) as { done: boolean; loading: boolean; title: string; body: string; href: string }[];

  const pendingSteps = steps.filter((s) => !s.done && !s.loading);
  const recentConversations = conversations.data?.pages[0]?.data.slice(0, 5) ?? [];
  const recentErrors = errors.data?.pages[0]?.data ?? [];
  const summary = usage.data?.summary;
  const chatModels = models.data ?? [];
  const pools = status.data?.inferencePools ?? [];

  return (
    <Page wide>
      <Suspense>
        <WelcomeBanner />
      </Suspense>

      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {greeting()}, {user?.name.split(' ')[0]}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {membership?.organizationName} · AI activity for the last 7 days
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canChat && (
            <Button asChild size="sm">
              <Link href="/chat">
                <MessageSquarePlus /> Start chat
              </Link>
            </Button>
          )}
          {canProvidersManage && (
            <Button asChild size="sm" variant="outline">
              <Link href="/providers?new=1">
                <Plus /> Add provider
              </Link>
            </Button>
          )}
          <SimpleTooltip label="AI Agent Studio arrives in Phase 2">
            <span>
              <Button size="sm" variant="outline" disabled>
                <Bot /> Create agent
              </Button>
            </span>
          </SimpleTooltip>
        </div>
      </div>

      {canUsage && (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            label="Requests"
            icon={Zap}
            loading={usage.isPending}
            value={formatCompact(summary?.requests)}
            hint={summary ? `${formatCompact(summary.failed)} failed` : undefined}
          />
          <StatTile
            label="Success rate"
            icon={CheckCircle2}
            loading={usage.isPending}
            value={formatPercent(summary?.successRate)}
            hint={summary ? `${formatCompact(summary.cancelled)} cancelled` : undefined}
          />
          <StatTile
            label="Tokens"
            icon={Sparkles}
            loading={usage.isPending}
            value={formatCompact(summary ? summary.inputTokens + summary.outputTokens : null)}
            hint={summary ? `${formatCompact(summary.inputTokens)} in · ${formatCompact(summary.outputTokens)} out` : undefined}
          />
          <StatTile
            label="Avg time to first token"
            icon={Clock}
            loading={usage.isPending}
            value={formatMs(summary?.avgTtftMs)}
            hint={summary ? `Queue wait ${formatMs(summary.avgQueueWaitMs)}` : undefined}
          />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {canUsage &&
            (usage.isError ? (
              <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />
            ) : usage.isPending ? (
              <Skeleton className="h-72 w-full" />
            ) : (
              <div className="grid gap-4 xl:grid-cols-2">
                <TimeSeriesChart
                  title="Requests per day"
                  description="Succeeded and failed requests"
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
                  title="Response latency"
                  description="Average per day, in milliseconds"
                  data={series}
                  interval={range.interval}
                  kind="line"
                  format={(v) => formatMs(v)}
                  axisFormat={(v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}s` : `${v}`)}
                  series={[
                    { key: 'avgDurationMs', label: 'Total duration', color: 'var(--chart-1)' },
                    { key: 'avgTtftMs', label: 'Time to first token', color: 'var(--chart-2)' },
                  ]}
                />
              </div>
            ))}

          {steps.length > 0 && (
            <Panel>
              <SectionTitle
                actions={
                  <span className="text-xs text-muted-foreground">
                    {steps.filter((s) => s.done).length} of {steps.length} done
                  </span>
                }
              >
                Recommended next steps
              </SectionTitle>
              {pendingSteps.length === 0 && steps.every((s) => !s.loading) ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CheckCircle2 className="size-4 text-success" /> All set. Your workspace is fully configured.
                </p>
              ) : (
                <ul className="divide-y">
                  {steps.map((s) => (
                    <li key={s.title} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                      {s.loading ? (
                        <Skeleton className="mt-0.5 size-4 rounded-full" />
                      ) : s.done ? (
                        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" />
                      ) : (
                        <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="To do" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className={`text-sm font-medium ${s.done ? 'text-muted-foreground line-through' : ''}`}>{s.title}</p>
                        {!s.done && <p className="text-xs text-muted-foreground">{s.body}</p>}
                      </div>
                      {!s.done && !s.loading && (
                        <Button asChild variant="ghost" size="xs">
                          <Link href={s.href}>
                            Open <ArrowRight />
                          </Link>
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}

          {canUsage && (
            <Panel>
              <SectionTitle
                actions={
                  <Button asChild variant="ghost" size="xs">
                    <Link href="/usage">
                      Request log <ArrowRight />
                    </Link>
                  </Button>
                }
              >
                Recent errors
              </SectionTitle>
              {errors.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : errors.isError ? (
                <p className="text-sm text-muted-foreground">Could not load errors.</p>
              ) : recentErrors.length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CheckCircle2 className="size-4 text-success" /> No failed requests recently.
                </p>
              ) : (
                <ul className="divide-y">
                  {recentErrors.map((r) => (
                    <li key={r.id} className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">
                          <span className="font-medium">{r.errorCode ?? 'Error'}</span>
                          <span className="text-muted-foreground"> · {r.modelName}</span>
                        </p>
                        {r.errorMessage && <p className="truncate text-xs text-muted-foreground">{r.errorMessage}</p>}
                      </div>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(r.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </div>

        <div className="space-y-6">
          {canModels && (
            <Panel>
              <SectionTitle
                actions={
                  <Button asChild variant="ghost" size="xs">
                    <Link href="/models">
                      Models <ArrowRight />
                    </Link>
                  </Button>
                }
              >
                Model availability
              </SectionTitle>
              {pools.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-2">
                  {pools.map((p) => (
                    <Badge key={p.pool} variant={p.waiting > 0 ? 'warning' : 'muted'} title={`Inference pool ${p.pool}`}>
                      <Gauge /> {p.pool}: {p.active}/{p.limit} busy{p.waiting > 0 ? ` · ${p.waiting} queued` : ''}
                    </Badge>
                  ))}
                </div>
              )}
              {models.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : models.isError ? (
                <p className="text-sm text-muted-foreground">Could not load models.</p>
              ) : chatModels.length === 0 ? (
                <div className="text-sm text-muted-foreground">
                  No chat models yet.{' '}
                  {canProvidersManage && (
                    <Link href="/providers" className="text-primary hover:underline">
                      Connect a provider
                    </Link>
                  )}
                </div>
              ) : (
                <ul className="space-y-2">
                  {chatModels.slice(0, 6).map((m) => (
                    <li key={m.id} className="flex items-center gap-2 rounded-md border px-2.5 py-2">
                      <span
                        className={`size-2 shrink-0 rounded-full ${m.usable ? 'bg-success' : 'bg-muted-foreground/40'}`}
                        aria-hidden
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{m.displayName}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {m.usable ? m.providerName : (m.unusableReason ?? 'Unavailable')}
                        </p>
                      </div>
                      <DataLocationBadge selfHosted={m.isSelfHosted} />
                    </li>
                  ))}
                </ul>
              )}
              {canProvidersRead && (providers.data?.length ?? 0) > 0 && (
                <div className="mt-3 space-y-1.5 border-t pt-3">
                  {providers.data!.slice(0, 4).map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                        <Network className="size-3.5" /> {p.name}
                      </span>
                      <HealthBadge status={p.healthStatus} />
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}

          {canChat && (
            <Panel>
              <SectionTitle
                actions={
                  <Button asChild variant="ghost" size="xs">
                    <Link href="/chat">
                      All chats <ArrowRight />
                    </Link>
                  </Button>
                }
              >
                Recent conversations
              </SectionTitle>
              {conversations.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : recentConversations.length === 0 ? (
                <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
                  No conversations yet.
                  <Button asChild size="xs" variant="outline">
                    <Link href="/chat">
                      <MessageSquarePlus /> Start one
                    </Link>
                  </Button>
                </div>
              ) : (
                <ul className="-mx-1.5">
                  {recentConversations.map((c) => (
                    <li key={c.id}>
                      <Link
                        href={`/chat/${c.id}`}
                        className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-sm transition-colors hover:bg-accent"
                      >
                        <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{c.title}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(c.lastMessageAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </div>
      </div>
    </Page>
  );
}
