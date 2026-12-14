'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Boxes, Pencil, Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { MODEL_CAPABILITIES, type AiModelDto, type ModelCapability } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Input } from '@xy/ui/components/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Switch } from '@xy/ui/components/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Page, PageHeader } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { DataLocationBadge, ModelStatusBadge } from '@/components/common/status-badges';
import { CAPABILITY_LABELS, ModelDialog } from '@/components/models/model-dialog';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatBytes, formatNumber, formatUsd } from '@/lib/format';
import { useAiModels } from '@/lib/queries';
import { qk } from '@/lib/query-keys';

const ALL = '__all__';

export default function ModelsPage() {
  const canRead = useCan('models:read');
  const canManage = useCan('models:manage');
  const canProviders = useCan('providers:manage');
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [capability, setCapability] = useState<string>(ALL);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<AiModelDto | null>(null);

  const models = useAiModels(
    { capability: capability === ALL ? undefined : (capability as ModelCapability), all: canManage },
    canRead,
  );
  const allForFallback = useAiModels({ all: canManage }, canManage);

  const toggle = useMutation({
    mutationFn: (m: AiModelDto) => api.patch<AiModelDto>(`/v1/ai-models/${m.id}`, { isEnabled: !m.isEnabled }),
    onSuccess: (m) => {
      toast.success(`${m.displayName} ${m.isEnabled ? 'enabled' : 'disabled'}`);
      void queryClient.invalidateQueries({ queryKey: qk.models(org) });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (models.data ?? []).filter(
      (m) => !q || [m.displayName, m.alias, m.name, m.providerName].some((f) => f.toLowerCase().includes(q)),
    );
  }, [models.data, search]);

  if (!canRead) {
    return (
      <Page>
        <PageHeader title="AI Models" />
        <NoAccess what="AI models" />
      </Page>
    );
  }

  return (
    <Page wide>
      <PageHeader
        title="AI Models"
        description="Models discovered from your providers. Aliases are the names API clients use."
      />

      <div className="mb-3 flex flex-col gap-2 sm:flex-row">
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter models" className="h-8 pl-8" aria-label="Filter models" />
        </div>
        <Select value={capability} onValueChange={setCapability}>
          <SelectTrigger size="sm" className="sm:w-48" aria-label="Capability">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All capabilities</SelectItem>
            {MODEL_CAPABILITIES.map((c) => (
              <SelectItem key={c} value={c}>
                {CAPABILITY_LABELS[c]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {models.isError ? (
        <ErrorState error={models.error} onRetry={() => void models.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          {models.isPending ? (
            <TableSkeleton rows={4} cols={6} />
          ) : rows.length === 0 ? (
            <EmptyState
              className="m-4"
              icon={Boxes}
              title={search || capability !== ALL ? 'No models match these filters' : 'No models yet'}
              description={
                search || capability !== ALL
                  ? 'Try a different search or capability.'
                  : 'Models appear after you sync them from a provider.'
              }
              action={
                !search && capability === ALL && canProviders ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href="/providers">Go to AI Providers</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Model</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead>Capabilities</TableHead>
                  <TableHead className="text-right">Context</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Cost / 1M (in · out)</TableHead>
                  {canManage && <TableHead>Enabled</TableHead>}
                  {canManage && (
                    <TableHead className="w-10">
                      <span className="sr-only">Edit</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((m) => (
                  <TableRow key={m.id} className={!m.isEnabled ? 'opacity-60' : undefined}>
                    <TableCell className="max-w-64">
                      <p className="truncate font-medium">{m.displayName}</p>
                      <p className="truncate font-mono text-xs text-muted-foreground">{m.alias}</p>
                      {!m.usable && m.unusableReason && <p className="truncate text-xs text-warning">{m.unusableReason}</p>}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <span className="text-sm">{m.providerName}</span>
                        <span className="flex gap-1">
                          <DataLocationBadge selfHosted={m.isSelfHosted} />
                          {m.providerScope === 'PLATFORM' && <Badge variant="muted">Platform</Badge>}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-56">
                      <div className="flex flex-wrap gap-1">
                        {m.capabilities.map((c) => (
                          <Badge key={c} variant="secondary" className="font-normal">
                            {CAPABILITY_LABELS[c]}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatNumber(m.contextWindow)}
                      {m.sizeBytes ? <p className="text-xs text-muted-foreground">{formatBytes(m.sizeBytes)}</p> : null}
                    </TableCell>
                    <TableCell>
                      <ModelStatusBadge status={m.status} />
                    </TableCell>
                    <TableCell className="text-right text-xs whitespace-nowrap tabular-nums">
                      {m.inputCostPer1M == null && m.outputCostPer1M == null
                        ? '—'
                        : `${formatUsd(m.inputCostPer1M ?? 0)} · ${formatUsd(m.outputCostPer1M ?? 0)}`}
                    </TableCell>
                    {canManage && (
                      <TableCell>
                        <Switch
                          checked={m.isEnabled}
                          disabled={!m.canManage || (toggle.isPending && toggle.variables?.id === m.id)}
                          onCheckedChange={() => toggle.mutate(m)}
                          aria-label={`${m.isEnabled ? 'Disable' : 'Enable'} ${m.displayName}`}
                        />
                      </TableCell>
                    )}
                    {canManage && (
                      <TableCell>
                        {m.canManage && (
                          <Button variant="ghost" size="icon-xs" onClick={() => setEditing(m)} aria-label={`Edit ${m.displayName}`}>
                            <Pencil />
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      <ModelDialog model={editing} candidates={allForFallback.data ?? []} onOpenChange={(o) => !o && setEditing(null)} />
    </Page>
  );
}
