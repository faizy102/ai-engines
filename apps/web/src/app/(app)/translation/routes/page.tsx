'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, ArrowRight, CheckCircle2, Loader2, MoreHorizontal, Pencil, Plus, Route, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { EngineChoice, TranslationRouteDto } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { Label } from '@xy/ui/components/label';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Switch } from '@xy/ui/components/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { EngineTypeBadge } from '@/components/translation/badges';
import { EngineChoiceSelect, familyLabel } from '@/components/translation/engine-select';
import { LanguageSelect, useLanguageNames } from '@/components/translation/language-select';
import { RouteDialog } from '@/components/translation/route-dialog';
import { useCan, useIsSuperAdmin, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { languageLabel } from '@/lib/translation';
import { useTranslationLanguages, useTranslationRoutes } from '@/lib/translation-queries';

function PairChecker({ routes }: { routes: TranslationRouteDto[] }) {
  const canUseLlm = useCan('ai_translation:use');
  const [source, setSource] = useState('en');
  const [target, setTarget] = useState('de');
  const [engine, setEngine] = useState<EngineChoice>(canUseLlm ? 'auto' : 'mt');
  const all = useTranslationLanguages({});
  const ready = !!source && !!target && source !== target;
  const pair = useTranslationLanguages({ source, target, engine }, ready);
  const names = useLanguageNames(all.data?.languages);
  const engines = new Map((all.data?.engines ?? []).map((e) => [`${e.type.toLowerCase()}:${e.id}`, e]));
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const p = pair.data?.pair;

  return (
    <div className="rounded-lg border bg-card p-4 shadow-xs">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr_14rem] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="pc-source">Source</Label>
          <LanguageSelect id="pc-source" className="w-full" value={source} onChange={setSource} languages={all.data?.languages ?? []} />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Swap languages"
          onClick={() => {
            setSource(target);
            setTarget(source);
          }}
        >
          <ArrowLeftRight />
        </Button>
        <div className="grid gap-1.5">
          <Label htmlFor="pc-target">Target</Label>
          <LanguageSelect id="pc-target" className="w-full" value={target} onChange={setTarget} languages={all.data?.languages ?? []} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pc-engine">Engine</Label>
          <EngineChoiceSelect id="pc-engine" value={engine} onChange={setEngine} canUseLlm={canUseLlm} />
        </div>
      </div>

      <div className="mt-4" aria-live="polite">
        {!ready ? (
          <p className="text-sm text-muted-foreground">Choose two different languages.</p>
        ) : pair.isPending ? (
          <Skeleton className="h-16" />
        ) : pair.isError ? (
          <p className="text-sm text-destructive">{errorMessage(pair.error)}</p>
        ) : !p ? null : (
          <>
            <p className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              {p.available ? (
                <Badge variant="success">
                  <CheckCircle2 /> Supported
                </Badge>
              ) : (
                <Badge variant="destructive">
                  <XCircle /> No engine available
                </Badge>
              )}
              <span>
                {languageLabel(p.source, names)} <ArrowRight className="inline size-3.5 text-muted-foreground" aria-label="to" /> {languageLabel(p.target, names)}
              </span>
            </p>
            {p.candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No enabled engine translates this pair{engine !== 'auto' ? ' with this engine type' : ''}. Install or enable an MT model that covers it, add the
                languages to the LLM language list, or add a route.
              </p>
            ) : (
              <ol className="divide-y rounded-md border">
                {p.candidates.map((c, i) => {
                  const e = engines.get(`${c.engine}:${c.model}`);
                  const r = c.route_id ? routeById.get(c.route_id) : undefined;
                  return (
                    <li key={`${c.engine}:${c.model}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                      <span className="w-5 text-right font-medium text-muted-foreground tabular-nums">{i + 1}.</span>
                      <EngineTypeBadge engine={c.engine} />
                      <span className="font-medium">{e?.name ?? c.model}</span>
                      <span className="font-mono text-xs text-muted-foreground">{c.model}</span>
                      <Badge variant="secondary">{familyLabel(c.family)}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {c.via === 'route'
                          ? `via ${r ? (r.scope === 'PLATFORM' ? 'platform' : 'organization') : ''} route ${r ? `${r.sourceLang} → ${r.targetLang} (priority ${r.priority})` : ''}`
                          : 'automatic: engine covers the pair'}
                      </span>
                      <span className="ml-auto font-mono text-xs text-muted-foreground" title="Codes sent to the engine">
                        {c.source_code} → {c.target_code}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              Requests try these engines in order and fall back to the next one if an engine fails. A request that names a model uses only that model.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export default function RoutesPage() {
  const canUse = useCan('translation:use');
  const canManageOrg = useCan('translation:manage');
  const isSuperAdmin = useIsSuperAdmin();
  const org = useOrgId();
  const queryClient = useQueryClient();
  const routes = useTranslationRoutes(canUse);
  const languages = useTranslationLanguages({}, canUse);
  const names = useLanguageNames(languages.data?.languages);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<TranslationRouteDto | null>(null);
  const [deleting, setDeleting] = useState<TranslationRouteDto | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.translationRoutes(org) });
    void queryClient.invalidateQueries({ queryKey: qk.translation(org) });
  };

  const toggle = useMutation({
    mutationFn: (r: TranslationRouteDto) => api.patch<TranslationRouteDto>(`/v1/translation/routes/${r.id}`, { isEnabled: !r.isEnabled }),
    onSuccess: (r) => {
      toast.success(`Route ${r.isEnabled ? 'enabled' : 'disabled'}`);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Language pairs" />
        <NoAccess what="translation routes" />
      </Page>
    );
  }

  const canCreate = canManageOrg || isSuperAdmin;
  const list = routes.data ?? [];

  return (
    <Page wide>
      <PageHeader
        title="Language pairs"
        description="Check which engines serve a language pair and route pairs to specific engines."
        actions={
          canCreate && (
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus /> New route
            </Button>
          )
        }
      />

      <section>
        <SectionTitle>Pair checker</SectionTitle>
        <PairChecker routes={list} />
      </section>

      <section className="mt-8">
        <SectionTitle>Routes</SectionTitle>
        {routes.isError ? (
          <ErrorState error={routes.error} onRetry={() => void routes.refetch()} />
        ) : (
          <div className="rounded-lg border bg-card shadow-xs">
            {routes.isPending ? (
              <TableSkeleton rows={3} cols={6} />
            ) : list.length === 0 ? (
              <EmptyState
                className="m-4"
                icon={Route}
                title="No routes"
                description="Without routes, MT models that cover a pair are used first, then the default LLM (engine auto). Add a route to prefer a specific engine."
                action={
                  canCreate && (
                    <Button size="sm" onClick={() => setDialogOpen(true)}>
                      <Plus /> New route
                    </Button>
                  )
                }
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Scope</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Target</TableHead>
                    <TableHead>Engine</TableHead>
                    <TableHead className="text-right">Priority</TableHead>
                    <TableHead>Availability</TableHead>
                    <TableHead>Enabled</TableHead>
                    <TableHead className="w-10">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((r) => (
                    <TableRow key={r.id} className={!r.isEnabled ? 'opacity-60' : undefined}>
                      <TableCell>
                        <Badge variant={r.scope === 'PLATFORM' ? 'secondary' : 'outline'}>{r.scope === 'PLATFORM' ? 'Platform' : 'Organization'}</Badge>
                      </TableCell>
                      <TableCell className="text-sm">{languageLabel(r.sourceLang, names)}</TableCell>
                      <TableCell className="text-sm">{languageLabel(r.targetLang, names)}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <EngineTypeBadge engine={r.engine} />
                          <span className="max-w-48 truncate font-mono text-xs text-muted-foreground">{r.model ?? 'default'}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{r.priority}</TableCell>
                      <TableCell>
                        {r.available ? (
                          <Badge variant="success">Available</Badge>
                        ) : (
                          <span className="text-xs text-warning">{r.unavailableReason ?? 'Unavailable'}</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={r.isEnabled}
                          disabled={!r.canManage || (toggle.isPending && toggle.variables?.id === r.id)}
                          onCheckedChange={() => toggle.mutate(r)}
                          aria-label={`${r.isEnabled ? 'Disable' : 'Enable'} route ${r.sourceLang} to ${r.targetLang}`}
                        />
                      </TableCell>
                      <TableCell>
                        {r.canManage && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon-xs" aria-label={`Actions for route ${r.sourceLang} to ${r.targetLang}`}>
                                {toggle.isPending && toggle.variables?.id === r.id ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onSelect={() => {
                                  setEditing(r);
                                  setDialogOpen(true);
                                }}
                              >
                                <Pencil /> Edit
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(r)}>
                                <Trash2 /> Delete
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Platform routes apply to every organization and are managed by platform administrators. Organization routes need the translation management permission.
        </p>
      </section>

      {canCreate && (
        <RouteDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          route={editing}
          languages={languages.data?.languages ?? []}
          engines={languages.data?.engines ?? []}
          canManageOrg={canManageOrg}
          isSuperAdmin={isSuperAdmin}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this route?"
        description={deleting ? `${languageLabel(deleting.sourceLang, names)} → ${languageLabel(deleting.targetLang, names)} stops using this route immediately.` : undefined}
        confirmLabel="Delete route"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.delete(`/v1/translation/routes/${deleting.id}`);
            toast.success('Route deleted');
            invalidate();
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />
    </Page>
  );
}
