'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Cpu, FileText, Flame, Loader2, MoreHorizontal, PackagePlus, PowerOff, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { MtModelDto } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { Progress } from '@xy/ui/components/progress';
import { Switch } from '@xy/ui/components/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { DataLocationBadge } from '@/components/common/status-badges';
import { CommercialUseBadge, MtModelStatusBadge } from '@/components/translation/badges';
import { familyLabel } from '@/components/translation/engine-select';
import { InstallModelDialog } from '@/components/translation/install-model-dialog';
import { LicenseDialog } from '@/components/translation/license-dialog';
import { LlmLanguagesCard } from '@/components/translation/llm-languages-card';
import { ServiceStatusPanel } from '@/components/translation/service-status';
import { useCan, useIsSuperAdmin, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatBytes, formatDate, formatNumber } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { useMtModels, useTranslationLanguages, useTranslationService } from '@/lib/translation-queries';

interface SyncResult {
  serviceReachable: boolean;
  added: string[];
  updated: string[];
  missing: string[];
  error: string | null;
}

function LanguagesCell({ m }: { m: MtModelDto }) {
  if (m.pairs && m.pairs.length > 0) {
    const label = m.pairs.length === 1 ? `${m.pairs[0]!.source} → ${m.pairs[0]!.target}` : `${m.pairs.length} pairs`;
    return (
      <SimpleTooltip label={m.pairs.slice(0, 40).map((p) => `${p.source}→${p.target}`).join(', ') + (m.pairs.length > 40 ? ' …' : '')}>
        <span tabIndex={0} className="font-mono text-xs underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          {label}
        </span>
      </SimpleTooltip>
    );
  }
  if (m.languages.length === 0) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <SimpleTooltip label={m.languages.slice(0, 80).join(', ') + (m.languages.length > 80 ? ' …' : '')}>
      <span tabIndex={0} className="text-xs underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        {formatNumber(m.languages.length)} languages
      </span>
    </SimpleTooltip>
  );
}

function InstallProgressCell({ m }: { m: MtModelDto }) {
  const p = m.installProgress;
  if (m.status !== 'INSTALLING') return <MtModelStatusBadge status={m.status} />;
  const pct = p && p.completed != null && p.total ? (p.completed / p.total) * 100 : null;
  return (
    <div className="w-32 space-y-1">
      <MtModelStatusBadge status={m.status} />
      <Progress value={pct ?? 0} aria-label={`Install progress ${pct?.toFixed(0) ?? 0}%`} />
      <p className="truncate text-[11px] text-muted-foreground">
        {p?.phase ?? 'installing'}
        {pct != null && ` · ${pct.toFixed(0)}%`}
      </p>
    </div>
  );
}

export default function EnginesPage() {
  const canUse = useCan('translation:use');
  const canUseLlm = useCan('ai_translation:use');
  const isSuperAdmin = useIsSuperAdmin();
  const org = useOrgId();
  const queryClient = useQueryClient();
  const models = useMtModels(canUse);
  const service = useTranslationService(canUse && isSuperAdmin);
  const languages = useTranslationLanguages({}, canUse);
  const [installOpen, setInstallOpen] = useState(false);
  const [licenseFor, setLicenseFor] = useState<MtModelDto | null>(null);
  const [deleting, setDeleting] = useState<MtModelDto | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.mtModels(org) });
    void queryClient.invalidateQueries({ queryKey: qk.translation(org) });
    void queryClient.invalidateQueries({ queryKey: qk.translationService() });
  };

  const toggle = useMutation({
    mutationFn: (m: MtModelDto) => api.patch<MtModelDto>(`/v1/translation/models/${m.id}`, { isEnabled: !m.isEnabled }),
    onSuccess: (m) => {
      toast.success(`${m.displayName} ${m.isEnabled ? 'enabled' : 'disabled'}`);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const memory = useMutation({
    mutationFn: ({ m, action }: { m: MtModelDto; action: 'load' | 'unload' }) => api.post(`/v1/translation/models/${m.id}/${action}`),
    onSuccess: (_r, { m, action }) => {
      toast.success(action === 'load' ? `${m.displayName} is loaded` : `${m.displayName} was unloaded`);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const reinstall = useMutation({
    mutationFn: (m: MtModelDto) => api.post(`/v1/translation/models/install`, { repo: m.repo, ...(m.revision ? { revision: m.revision } : {}), force: true }),
    onSuccess: (_r, m) => {
      toast.success(`Reinstalling ${m.displayName} in the background`);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const sync = useMutation({
    mutationFn: () => api.post<SyncResult>('/v1/translation/models/sync'),
    onSuccess: (r) => {
      if (!r.serviceReachable) toast.error('Translation service unreachable', { description: r.error ?? undefined });
      else
        toast.success('Models synced', {
          description: `${r.added.length} added · ${r.updated.length} updated${r.missing.length ? ` · ${r.missing.length} missing` : ''}`,
        });
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const onToggle = (m: MtModelDto) => {
    // Enabling needs an explicit license review first (the API answers 409 otherwise).
    if (!m.isEnabled && (!m.licenseAcknowledged || m.commercialUse === false)) setLicenseFor(m);
    else toggle.mutate(m);
  };

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Translation engines" />
        <NoAccess what="translation engines" />
      </Page>
    );
  }

  const list = models.data ?? [];
  const llms = (languages.data?.engines ?? []).filter((e) => e.type === 'LLM');

  return (
    <Page wide>
      <PageHeader
        title="Translation engines"
        description="Self-hosted machine translation models and the LLMs available for AI translation."
        actions={
          isSuperAdmin ? (
            <>
              <Button size="sm" variant="outline" onClick={() => sync.mutate()} disabled={sync.isPending}>
                {sync.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Sync models
              </Button>
              <Button size="sm" onClick={() => setInstallOpen(true)}>
                <PackagePlus /> Install model
              </Button>
            </>
          ) : (
            <SimpleTooltip label="MT models are installed and licensed by platform administrators">
              <span tabIndex={0} className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <Button size="sm" disabled>
                  <PackagePlus /> Install model
                </Button>
              </span>
            </SimpleTooltip>
          )
        }
      />

      {isSuperAdmin && (
        <section className="mb-8">
          <SectionTitle>Translation service</SectionTitle>
          <div className="rounded-lg border bg-card p-4 shadow-xs">
            <ServiceStatusPanel status={service.data} isPending={service.isPending} error={service.error} onRetry={() => void service.refetch()} />
          </div>
        </section>
      )}

      <section>
        <SectionTitle>Machine translation models</SectionTitle>
        {models.isError ? (
          <ErrorState error={models.error} onRetry={() => void models.refetch()} />
        ) : (
          <div className="rounded-lg border bg-card shadow-xs">
            {models.isPending ? (
              <TableSkeleton rows={4} cols={7} />
            ) : list.length === 0 ? (
              <EmptyState
                className="m-4"
                icon={Cpu}
                title="No MT models installed"
                description={
                  isSuperAdmin
                    ? 'Install a model from the catalog. Models start disabled until their license is reviewed.'
                    : 'A platform administrator installs and enables machine translation models.'
                }
                action={
                  isSuperAdmin && (
                    <Button size="sm" onClick={() => setInstallOpen(true)}>
                      <PackagePlus /> Install model
                    </Button>
                  )
                }
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Model</TableHead>
                    <TableHead>Family</TableHead>
                    <TableHead>Languages</TableHead>
                    <TableHead>License</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Loaded</TableHead>
                    <TableHead className="text-right">Size</TableHead>
                    <TableHead>Enabled</TableHead>
                    {isSuperAdmin && (
                      <TableHead className="w-10">
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((m) => {
                    const gemma = m.family === 'TRANSLATEGEMMA';
                    const busy =
                      (memory.isPending && memory.variables?.m.id === m.id) ||
                      (reinstall.isPending && reinstall.variables?.id === m.id) ||
                      (toggle.isPending && toggle.variables?.id === m.id);
                    return (
                      <TableRow key={m.id} className={!m.isEnabled ? 'opacity-75' : undefined}>
                        <TableCell className="max-w-64">
                          <p className="truncate font-medium">{m.displayName}</p>
                          <p className="truncate font-mono text-xs text-muted-foreground" title={m.repo}>
                            {m.id} · v{m.version}
                            {m.revision ? ` · ${m.revision.slice(0, 10)}` : ''}
                          </p>
                          {m.error && <p className="truncate text-xs text-destructive" title={m.error}>{m.error}</p>}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{familyLabel(m.family)}</Badge>
                        </TableCell>
                        <TableCell>
                          <LanguagesCell m={m} />
                        </TableCell>
                        <TableCell className="max-w-44">
                          <div className="flex flex-col items-start gap-1">
                            <span className="truncate text-xs" title={m.license ?? undefined}>
                              {m.license ?? 'Unknown license'}
                            </span>
                            <CommercialUseBadge commercialUse={m.commercialUse} />
                            {m.licenseAcknowledged ? (
                              <span className="text-[11px] text-success">Acknowledged</span>
                            ) : (
                              <span className="text-[11px] text-warning">Review pending</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <InstallProgressCell m={m} />
                          {m.installedAt && m.status === 'INSTALLED' && (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">{formatDate(m.installedAt)}</p>
                          )}
                        </TableCell>
                        <TableCell className="text-sm">
                          {m.loaded == null ? <span className="text-muted-foreground">—</span> : m.loaded ? <Badge variant="success">Loaded</Badge> : <span className="text-xs text-muted-foreground">No</span>}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{formatBytes(m.sizeBytes)}</TableCell>
                        <TableCell>
                          <Switch
                            checked={m.isEnabled}
                            disabled={!isSuperAdmin || busy || (!m.isEnabled && m.status !== 'INSTALLED')}
                            onCheckedChange={() => onToggle(m)}
                            aria-label={`${m.isEnabled ? 'Disable' : 'Enable'} ${m.displayName}`}
                          />
                        </TableCell>
                        {isSuperAdmin && (
                          <TableCell>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${m.displayName}`} disabled={busy}>
                                  {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-52">
                                <DropdownMenuItem onSelect={() => setLicenseFor(m)}>
                                  <FileText /> Review license
                                </DropdownMenuItem>
                                {!gemma && m.status === 'INSTALLED' && (
                                  <>
                                    {m.loaded ? (
                                      <DropdownMenuItem onSelect={() => memory.mutate({ m, action: 'unload' })}>
                                        <PowerOff /> Unload from memory
                                      </DropdownMenuItem>
                                    ) : (
                                      <DropdownMenuItem onSelect={() => memory.mutate({ m, action: 'load' })}>
                                        <Flame /> Load into memory
                                      </DropdownMenuItem>
                                    )}
                                  </>
                                )}
                                {!gemma && (m.status === 'FAILED' || m.status === 'MISSING') && (
                                  <DropdownMenuItem onSelect={() => reinstall.mutate(m)}>
                                    <RotateCcw /> Reinstall
                                  </DropdownMenuItem>
                                )}
                                {!gemma && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(m)}>
                                      <Trash2 /> Delete
                                    </DropdownMenuItem>
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          {isSuperAdmin
            ? 'A model can be enabled only after its license has been acknowledged. TranslateGemma models are managed on the Ollama provider page.'
            : 'MT models are installed, licensed and enabled by platform administrators for every organization.'}
        </p>
      </section>

      <section className="mt-8">
        <SectionTitle>LLM engines</SectionTitle>
        {!canUseLlm ? (
          <p className="rounded-lg border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
            Your role cannot use AI translation, so LLM engines are not listed.
          </p>
        ) : languages.isError ? (
          <ErrorState error={languages.error} onRetry={() => void languages.refetch()} />
        ) : (
          <div className="rounded-lg border bg-card shadow-xs">
            {languages.isPending ? (
              <TableSkeleton rows={3} cols={4} />
            ) : llms.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No chat models are available for AI translation. Add or sync models under AI Models.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Model</TableHead>
                    <TableHead>Version</TableHead>
                    <TableHead>Location</TableHead>
                    <TableHead className="text-right">Languages</TableHead>
                    <TableHead>Availability</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {llms.map((e) => (
                    <TableRow key={e.id} className={!e.available ? 'opacity-75' : undefined}>
                      <TableCell className="max-w-64">
                        <p className="truncate font-medium">{e.name}</p>
                        <p className="truncate font-mono text-xs text-muted-foreground">{e.id}</p>
                      </TableCell>
                      <TableCell className="max-w-48 truncate font-mono text-xs text-muted-foreground">{e.version ?? '—'}</TableCell>
                      <TableCell>
                        <DataLocationBadge selfHosted={e.self_hosted} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(e.languages.length)}</TableCell>
                      <TableCell>
                        {e.available ? (
                          <Badge variant="success">Available</Badge>
                        ) : (
                          <span className="text-xs text-warning">{e.unavailable_reason ?? 'Unavailable'}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        )}
      </section>

      <section className="mt-8">
        <SectionTitle>LLM translation languages</SectionTitle>
        <div className="rounded-lg border bg-card p-4 shadow-xs">
          <p className="mb-3 text-sm text-muted-foreground">
            Languages offered for AI translation on this platform. {isSuperAdmin ? 'Applies to every organization.' : 'Managed by platform administrators.'}
          </p>
          <LlmLanguagesCard canEdit={isSuperAdmin} />
        </div>
      </section>

      {isSuperAdmin && <InstallModelDialog open={installOpen} onOpenChange={setInstallOpen} />}
      <LicenseDialog model={licenseFor} onOpenChange={(o) => !o && setLicenseFor(null)} />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.displayName ?? 'model'}?`}
        description="The model files are removed from the translation service for every organization. Routes that name this model stop matching until it is installed again."
        confirmLabel="Delete model"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.delete(`/v1/translation/models/${deleting.id}`);
            toast.success(`Deleted ${deleting.displayName}`);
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
