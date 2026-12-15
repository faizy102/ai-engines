'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { installMtModelBody } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { SectionTitle } from '@/components/common/page';
import { ErrorState, TableSkeleton } from '@/components/common/states';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatNumber } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { useMtCatalog } from '@/lib/translation-queries';
import { CommercialUseBadge } from './badges';
import { familyLabel } from './engine-select';

/** Install a CTranslate2 model from the service catalog or any supported Hugging Face repository. */
export function InstallModelDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const catalog = useMtCatalog(open);
  const [repo, setRepo] = useState('');
  const [revision, setRevision] = useState('');
  const [force, setForce] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const install = useMutation({
    mutationFn: async (body: { repo: string; revision?: string; force?: boolean }) => {
      const parsed = installMtModelBody.safeParse(body);
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[0] ?? 'repo')] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      return api.post<{ jobId: string; modelId: string }>('/v1/translation/models/install', parsed.data);
    },
    onSuccess: (r, body) => {
      toast.success(`Installing ${body.repo}`, {
        description: 'The download runs in the background. The model starts disabled: review its license and enable it when the install finishes.',
      });
      setRepo('');
      setRevision('');
      setForce(false);
      setErrors({});
      void queryClient.invalidateQueries({ queryKey: qk.mtModels(org) });
      void queryClient.invalidateQueries({ queryKey: qk.translationService() });
      void queryClient.invalidateQueries({ queryKey: qk.mtCatalog() });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const busyRepo = install.isPending ? install.variables?.repo : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Install a machine translation model</DialogTitle>
          <DialogDescription>
            CTranslate2 models run in the self-hosted translation service. Installed models start disabled until their license is reviewed.
          </DialogDescription>
        </DialogHeader>

        <section>
          <SectionTitle>Catalog</SectionTitle>
          {catalog.isPending ? (
            <TableSkeleton rows={4} cols={4} />
          ) : catalog.isError ? (
            <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} title="Could not load the model catalog" />
          ) : catalog.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">The translation service offers no catalog entries.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {catalog.data.map((c) => (
                <li key={c.repo} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {c.name}
                      <Badge variant="secondary">{familyLabel(c.family)}</Badge>
                      <CommercialUseBadge commercialUse={c.commercialUse} />
                    </p>
                    <p className="truncate font-mono text-xs text-muted-foreground">{c.repo}</p>
                    <p className="text-xs text-muted-foreground">
                      {c.description}
                      {c.license && ` · ${c.license}`}
                      {c.languages != null && ` · ${formatNumber(c.languages)} languages`}
                      {c.approxDownloadMb != null && ` · ~${formatNumber(c.approxDownloadMb)} MB`}
                    </p>
                    {c.blockedReason && <p className="text-xs text-destructive">{c.blockedReason}</p>}
                  </div>
                  <div className="shrink-0">
                    {c.installed ? (
                      <Badge variant="success">
                        <CheckCircle2 /> Installed
                      </Badge>
                    ) : !c.allowed ? (
                      <SimpleTooltip label={c.blockedReason ?? 'Not allowed on this platform'}>
                        <span tabIndex={0} className="inline-flex rounded-md focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                          <Button size="xs" variant="outline" disabled>
                            <Download /> Install
                          </Button>
                        </span>
                      </SimpleTooltip>
                    ) : (
                      <Button size="xs" variant="outline" disabled={install.isPending} onClick={() => install.mutate({ repo: c.repo })}>
                        {busyRepo === c.repo ? <Loader2 className="animate-spin" /> : <Download />} Install
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <SectionTitle>Other repository</SectionTitle>
          <form
            className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-start"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setErrors({});
              install.mutate({ repo: repo.trim(), ...(revision.trim() ? { revision: revision.trim() } : {}), force });
            }}
          >
            <FormField id="install-repo" label="Hugging Face repository" error={errors.repo} hint="M2M100, OPUS-MT (Marian) or NLLB in CTranslate2 format.">
              {(p) => <Input {...p} className="font-mono text-sm" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/model-name" />}
            </FormField>
            <FormField id="install-rev" label="Revision" error={errors.revision}>
              {(p) => <Input {...p} className="font-mono text-sm" value={revision} onChange={(e) => setRevision(e.target.value)} placeholder="main" />}
            </FormField>
            <div className="grid gap-2 sm:pt-6">
              <Button type="submit" disabled={!repo.trim() || install.isPending}>
                {busyRepo === repo.trim() && busyRepo ? <Loader2 className="animate-spin" /> : <Download />} Install
              </Button>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox checked={force} onCheckedChange={(c) => setForce(c === true)} />
                Reinstall if present
              </label>
            </div>
          </form>
        </section>
      </DialogContent>
    </Dialog>
  );
}
