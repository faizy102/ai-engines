'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Cpu, MoreHorizontal, Network, Pencil, PlugZap, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { PROVIDER_PRESETS, type ProviderDto, type SyncModelsResponse, type TestProviderResponse } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { Switch } from '@xy/ui/components/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { DataLocationBadge, HealthBadge } from '@/components/common/status-badges';
import { OllamaPanel } from '@/components/providers/ollama-panel';
import { ProviderDialog } from '@/components/providers/provider-dialog';
import { useCan, useIsSuperAdmin, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatMs, formatRelative } from '@/lib/format';
import { useAiModels, useProviders } from '@/lib/queries';
import { qk } from '@/lib/query-keys';

function ProvidersPageInner() {
  const canRead = useCan('providers:read');
  const canManage = useCan('providers:manage');
  const canManageModels = useCan('models:manage');
  const isSuperAdmin = useIsSuperAdmin();
  const org = useOrgId();
  const queryClient = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const providers = useProviders(canRead);
  const models = useAiModels({ all: true }, canRead && canManageModels);
  const visibleModels = useAiModels({}, canRead && !canManageModels);
  const allModels = models.data ?? visibleModels.data ?? [];

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProviderDto | null>(null);
  const [deleting, setDeleting] = useState<ProviderDto | null>(null);
  const [ollamaFor, setOllamaFor] = useState<ProviderDto | null>(null);

  useEffect(() => {
    if (params.get('new') === '1' && canManage) {
      setEditing(null);
      setDialogOpen(true);
      router.replace('/providers');
    }
  }, [params, canManage, router]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.providers(org) });
    void queryClient.invalidateQueries({ queryKey: qk.models(org) });
  };

  const toggle = useMutation({
    mutationFn: (p: ProviderDto) => api.patch<ProviderDto>(`/v1/ai-providers/${p.id}`, { isEnabled: !p.isEnabled }),
    onSuccess: (p) => {
      toast.success(`${p.name} ${p.isEnabled ? 'enabled' : 'disabled'}`);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const test = useMutation({
    mutationFn: (p: ProviderDto) => api.post<TestProviderResponse>(`/v1/ai-providers/${p.id}/test`),
    onSuccess: (r, p) => {
      const detail = [
        r.version ? `version ${r.version}` : null,
        r.modelsDiscovered != null ? `${r.modelsDiscovered} models found` : null,
        formatMs(r.latencyMs),
      ]
        .filter(Boolean)
        .join(' · ');
      if (r.ok) toast.success(`${p.name}: connection OK`, { description: detail || r.message });
      else toast.error(`${p.name}: connection failed`, { description: r.message });
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const sync = useMutation({
    mutationFn: (p: ProviderDto) => api.post<SyncModelsResponse>(`/v1/ai-providers/${p.id}/sync-models`),
    onSuccess: (r, p) => {
      toast.success(`Synced ${p.name}`, {
        description: `${r.added} added · ${r.updated} updated${r.markedMissing ? ` · ${r.markedMissing} no longer installed` : ''} · ${r.total} total`,
      });
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!canRead) {
    return (
      <Page>
        <PageHeader title="AI Providers" />
        <NoAccess what="AI providers" />
      </Page>
    );
  }

  const list = providers.data ?? [];

  return (
    <Page wide>
      <PageHeader
        title="AI Providers"
        description="Inference backends available to this organization. Self-hosted providers keep data on your infrastructure."
        actions={
          canManage && (
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus /> Add provider
            </Button>
          )
        }
      />

      {providers.isError ? (
        <ErrorState error={providers.error} onRetry={() => void providers.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          {providers.isPending ? (
            <TableSkeleton rows={3} cols={5} />
          ) : list.length === 0 ? (
            <EmptyState
              className="m-4"
              icon={Network}
              title="No providers yet"
              description="The platform's local Ollama appears here automatically once configured. You can also connect an OpenAI-compatible, Anthropic or Gemini endpoint."
              action={
                canManage && (
                  <Button size="sm" onClick={() => setDialogOpen(true)}>
                    <Plus /> Add provider
                  </Button>
                )
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Health</TableHead>
                  <TableHead className="text-right">Models</TableHead>
                  <TableHead>Enabled</TableHead>
                  <TableHead className="w-10">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((p) => {
                  const busy =
                    (test.isPending && test.variables?.id === p.id) || (sync.isPending && sync.variables?.id === p.id);
                  const isOllamaAdmin = isSuperAdmin && p.type === 'OLLAMA' && p.scope === 'PLATFORM';
                  return (
                    <TableRow key={p.id}>
                      <TableCell className="max-w-72">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{p.name}</span>
                          <DataLocationBadge selfHosted={p.isSelfHosted} />
                          {p.usesHostPool && (
                            <SimpleTooltip label="Shares the host CPU inference pool">
                              <Cpu className="size-3.5 text-muted-foreground" />
                            </SimpleTooltip>
                          )}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {PROVIDER_PRESETS[p.type].label} · {p.baseUrl}
                          {p.hasApiKey && ` · key ••••${p.apiKeyHint ?? ''}`}
                        </p>
                      </TableCell>
                      <TableCell>
                        <Badge variant={p.scope === 'PLATFORM' ? 'secondary' : 'outline'}>
                          {p.scope === 'PLATFORM' ? 'Platform' : 'Organization'}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-0.5">
                          {p.lastHealthError ? (
                            <SimpleTooltip label={p.lastHealthError}>
                              <span className="w-fit">
                                <HealthBadge status={p.healthStatus} />
                              </span>
                            </SimpleTooltip>
                          ) : (
                            <HealthBadge status={p.healthStatus} />
                          )}
                          <span className="text-[11px] text-muted-foreground">
                            {p.lastHealthCheckAt ? `checked ${formatRelative(p.lastHealthCheckAt)}` : 'not checked yet'}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{p.modelCount}</TableCell>
                      <TableCell>
                        <Switch
                          checked={p.isEnabled}
                          disabled={!p.canManage || (toggle.isPending && toggle.variables?.id === p.id)}
                          onCheckedChange={() => toggle.mutate(p)}
                          aria-label={`${p.isEnabled ? 'Disable' : 'Enable'} ${p.name}`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1">
                          {isOllamaAdmin && (
                            <Button size="xs" variant="outline" onClick={() => setOllamaFor(p)}>
                              Ollama
                            </Button>
                          )}
                          {p.canManage && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${p.name}`} disabled={busy}>
                                  {busy ? <RefreshCw className="animate-spin" /> : <MoreHorizontal />}
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-48">
                                <DropdownMenuItem onSelect={() => test.mutate(p)}>
                                  <PlugZap /> Test connection
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => sync.mutate(p)}>
                                  <RefreshCw /> Sync models
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => {
                                    setEditing(p);
                                    setDialogOpen(true);
                                  }}
                                >
                                  <Pencil /> Edit
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(p)}>
                                  <Trash2 /> Delete
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {canManage && (
        <ProviderDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          provider={editing}
          isSuperAdmin={isSuperAdmin}
          providerModels={editing ? allModels.filter((m) => m.providerId === editing.id) : []}
        />
      )}

      {ollamaFor && (
        <OllamaPanel
          provider={ollamaFor}
          models={allModels}
          open={!!ollamaFor}
          onOpenChange={(o) => !o && setOllamaFor(null)}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'provider'}?`}
        description="Its models are removed from the catalog. Conversations keep their history. This cannot be undone."
        confirmLabel="Delete provider"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.delete(`/v1/ai-providers/${deleting.id}`);
            toast.success(`Deleted ${deleting.name}`);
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

export default function ProvidersPage() {
  return (
    <Suspense>
      <ProvidersPageInner />
    </Suspense>
  );
}
