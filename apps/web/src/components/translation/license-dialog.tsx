'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, ShieldAlert, ShieldQuestion } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { MtModelDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { useOrgId } from '@/hooks/use-permission';
import { api, ApiError, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { CommercialUseBadge } from './badges';
import { familyLabel } from './engine-select';

/**
 * License review before an MT model can be enabled. The API refuses to enable a model whose
 * license was not acknowledged (409 LICENSE_REVIEW_REQUIRED), so the acknowledgement is an
 * explicit, separate checkbox here, never implied by the enable action.
 */
export function LicenseDialog({ model, onOpenChange }: { model: MtModelDto | null; onOpenChange: (open: boolean) => void }) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [reviewed, setReviewed] = useState(false);
  const [nonCommercial, setNonCommercial] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setReviewed(false);
    setNonCommercial(false);
    setError(null);
  }, [model]);

  const save = useMutation({
    mutationFn: (enable: boolean) =>
      api.patch<MtModelDto>(`/v1/translation/models/${model!.id}`, {
        acknowledgeLicense: true,
        ...(enable ? { isEnabled: true } : {}),
      }),
    onSuccess: (m, enable) => {
      toast.success(enable ? `${m.displayName} enabled` : `License acknowledged for ${m.displayName}`);
      void queryClient.invalidateQueries({ queryKey: qk.mtModels(org) });
      void queryClient.invalidateQueries({ queryKey: qk.translation(org) });
      onOpenChange(false);
    },
    onError: (err) => {
      // The license may have been acknowledged even if enabling was refused; reload either way.
      void queryClient.invalidateQueries({ queryKey: qk.mtModels(org) });
      setError(err instanceof ApiError && err.code === 'LICENSE_REVIEW_REQUIRED' ? `Not enabled: ${err.message}` : errorMessage(err));
    },
  });

  const blocked = model?.commercialUse === false;
  const unknown = model?.commercialUse == null;
  const canSubmit = reviewed && (!blocked || nonCommercial);
  const installed = model?.status === 'INSTALLED';

  return (
    <Dialog open={!!model} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Review license</DialogTitle>
          <DialogDescription>
            {model?.displayName} · {model ? familyLabel(model.family) : ''}
          </DialogDescription>
        </DialogHeader>
        {model && (
          <div className="grid gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md border p-3 text-sm">
              <dt className="text-muted-foreground">Repository</dt>
              <dd className="min-w-0">
                <a
                  href={`https://huggingface.co/${model.repo}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
                >
                  {model.repo}
                  <ExternalLink className="size-3" aria-hidden />
                  <span className="sr-only">(opens the model card in a new tab)</span>
                </a>
                {model.revision && <span className="ml-1 font-mono text-xs text-muted-foreground">@{model.revision.slice(0, 12)}</span>}
              </dd>
              <dt className="text-muted-foreground">License</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{model.license ?? 'Unknown'}</span>
                <CommercialUseBadge commercialUse={model.commercialUse} />
              </dd>
              <dt className="text-muted-foreground">Status</dt>
              <dd>{model.licenseAcknowledged ? 'License already acknowledged' : 'Not acknowledged yet'}</dd>
            </dl>

            {blocked && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
                <div>
                  <p className="font-medium text-destructive">Commercial use is not permitted</p>
                  <p className="mt-1 text-muted-foreground">
                    The {model.license ?? 'model'} license forbids commercial use. The platform refuses to enable this model unless it runs with
                    <code className="mx-1 rounded bg-muted px-1 text-xs">ALLOW_NON_COMMERCIAL_MT_MODELS=true</code>, which is only appropriate for a
                    strictly non-commercial deployment.
                  </p>
                </div>
              </div>
            )}
            {unknown && (
              <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                <ShieldQuestion className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <p>The license terms of this model are unknown. Read the model card and confirm the terms before enabling it.</p>
              </div>
            )}

            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={reviewed} onCheckedChange={(c) => setReviewed(c === true)} className="mt-0.5" />
              <span>
                I have reviewed the license terms{model.license ? ` (${model.license})` : ''} on the model card and confirm that our use of this model
                complies with them.
              </span>
            </label>
            {blocked && (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={nonCommercial} onCheckedChange={(c) => setNonCommercial(c === true)} className="mt-0.5" />
                <span>This deployment is strictly non-commercial.</span>
              </label>
            )}

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
                Cancel
              </Button>
              {!model.licenseAcknowledged && (
                <Button type="button" variant="outline" disabled={!canSubmit || save.isPending} onClick={() => save.mutate(false)}>
                  Acknowledge only
                </Button>
              )}
              {!model.isEnabled && (
                <Button
                  type="button"
                  disabled={!canSubmit || !installed || save.isPending}
                  title={!installed ? 'Only installed models can be enabled' : undefined}
                  onClick={() => save.mutate(true)}
                >
                  {save.isPending && <Loader2 className="animate-spin" />}
                  Acknowledge and enable
                </Button>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
