'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Flame, Loader2, PowerOff, Trash2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ollamaModelName, type AiModelDto, type OllamaPullJobDto, type ProviderDto } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Input } from '@xy/ui/components/input';
import { Progress } from '@xy/ui/components/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@xy/ui/components/sheet';
import { Skeleton } from '@xy/ui/components/skeleton';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionTitle } from '@/components/common/page';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatBytes, formatRelative } from '@/lib/format';
import { useOllamaPulls, useOllamaStatus } from '@/lib/queries';
import { qk } from '@/lib/query-keys';

function PullJob({ job }: { job: OllamaPullJobDto }) {
  const pct = job.totalBytes && job.completedBytes != null ? (job.completedBytes / job.totalBytes) * 100 : null;
  return (
    <li className="space-y-1.5 rounded-md border px-3 py-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="truncate font-mono text-xs">{job.model}</span>
        {job.state === 'completed' ? (
          <Badge variant="success">
            <CheckCircle2 /> Done
          </Badge>
        ) : job.state === 'failed' ? (
          <Badge variant="destructive">
            <XCircle /> Failed
          </Badge>
        ) : (
          <Badge variant="accent">
            <Loader2 className="animate-spin" /> {job.state === 'waiting' ? 'Queued' : 'Pulling'}
          </Badge>
        )}
      </div>
      {(job.state === 'active' || job.state === 'waiting') && <Progress value={pct ?? 0} />}
      <p className="truncate text-xs text-muted-foreground">
        {job.error ??
          [
            job.status,
            pct != null ? `${formatBytes(job.completedBytes)} of ${formatBytes(job.totalBytes)} (${pct.toFixed(0)}%)` : null,
            formatRelative(job.finishedAt ?? job.createdAt),
          ]
            .filter(Boolean)
            .join(' · ')}
      </p>
    </li>
  );
}

export function OllamaPanel({
  provider,
  models,
  open,
  onOpenChange,
}: {
  provider: ProviderDto;
  models: AiModelDto[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const status = useOllamaStatus(provider.id, open);
  const pulls = useOllamaPulls(provider.id, open);
  const [pullName, setPullName] = useState('');
  const [pullError, setPullError] = useState<string | null>(null);
  const [warmModel, setWarmModel] = useState<string>('');
  const [deleting, setDeleting] = useState<string | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: qk.ollama(org, provider.id) });
    void queryClient.invalidateQueries({ queryKey: qk.models(org) });
  };

  // The worker syncs the model catalog before it marks a download completed, so when a download
  // this panel watched finishes, reload the installed models and the server status.
  const runningPulls = useRef(new Set<string>());
  useEffect(() => {
    const jobs = pulls.data ?? [];
    const finished = jobs.some((j) => j.state === 'completed' && runningPulls.current.has(j.id));
    runningPulls.current = new Set(jobs.filter((j) => j.state === 'active' || j.state === 'waiting').map((j) => j.id));
    if (finished) {
      void queryClient.invalidateQueries({ queryKey: qk.ollama(org, provider.id) });
      void queryClient.invalidateQueries({ queryKey: qk.models(org) });
    }
  }, [pulls.data, queryClient, org, provider.id]);

  const unload = useMutation({
    mutationFn: (model: string) => api.post(`/v1/ai-providers/${provider.id}/ollama/unload`, { model }),
    onSuccess: (_d, model) => {
      toast.success(`Unloaded ${model} from memory`);
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const load = useMutation({
    mutationFn: (model: string) => api.post(`/v1/ai-providers/${provider.id}/ollama/load`, { model }),
    onSuccess: (_d, model) => {
      toast.success(`${model} is loaded and ready`);
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const pull = useMutation({
    mutationFn: (model: string) => api.post<OllamaPullJobDto>(`/v1/ai-providers/${provider.id}/ollama/pull`, { model }),
    onSuccess: (job) => {
      toast.success(`Downloading ${job.model} in the background`);
      setPullName('');
      void queryClient.invalidateQueries({ queryKey: qk.ollamaPulls(org, provider.id) });
    },
    onError: (err) => setPullError(errorMessage(err)),
  });

  const installed = models.filter((m) => m.providerId === provider.id && m.status !== 'NOT_INSTALLED');
  const allowlist = status.data?.pullAllowlist ?? [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle>Ollama · {provider.name}</SheetTitle>
          <SheetDescription>
            Restricted administrative operations for this self-hosted inference server.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 p-4">
          <section>
            <SectionTitle>Server</SectionTitle>
            {status.isPending ? (
              <Skeleton className="h-10 w-full" />
            ) : status.isError ? (
              <p className="text-sm text-destructive">{errorMessage(status.error)}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {status.data.reachable ? (
                  <Badge variant="success">
                    <CheckCircle2 /> Reachable
                  </Badge>
                ) : (
                  <Badge variant="destructive">
                    <XCircle /> Unreachable
                  </Badge>
                )}
                {status.data.version && <Badge variant="muted">v{status.data.version}</Badge>}
                {status.data.error && <span className="text-xs text-destructive">{status.data.error}</span>}
              </div>
            )}
          </section>

          <section>
            <SectionTitle>Loaded in memory</SectionTitle>
            {status.data?.running.length ? (
              <ul className="space-y-2">
                {status.data.running.map((r) => (
                  <li key={r.name} className="flex items-center gap-3 rounded-md border px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs">{r.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatBytes(r.sizeBytes)} RAM
                        {r.sizeVramBytes ? ` · ${formatBytes(r.sizeVramBytes)} VRAM` : ''}
                        {r.contextLength ? ` · ctx ${r.contextLength.toLocaleString()}` : ''}
                        {r.expiresAt ? ` · unloads ${formatRelative(r.expiresAt)}` : ''}
                      </p>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={unload.isPending}
                      onClick={() => unload.mutate(r.name)}
                    >
                      <PowerOff /> Unload
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No model is loaded. The first request loads one, which takes longer.</p>
            )}
            {installed.length > 0 && (
              <div className="mt-3 flex gap-2">
                <Select value={warmModel} onValueChange={setWarmModel}>
                  <SelectTrigger size="sm" className="min-w-0 flex-1">
                    <SelectValue placeholder="Select a model to warm up" />
                  </SelectTrigger>
                  <SelectContent>
                    {installed.map((m) => (
                      <SelectItem key={m.id} value={m.name}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" variant="outline" disabled={!warmModel || load.isPending} onClick={() => load.mutate(warmModel)}>
                  {load.isPending ? <Loader2 className="animate-spin" /> : <Flame />} Load
                </Button>
              </div>
            )}
          </section>

          <section>
            <SectionTitle>Download a model</SectionTitle>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setPullError(null);
                const parsed = ollamaModelName.safeParse(pullName);
                if (!parsed.success) {
                  setPullError(parsed.error.issues[0]?.message ?? 'Invalid model name');
                  return;
                }
                pull.mutate(parsed.data);
              }}
            >
              <Input
                value={pullName}
                onChange={(e) => setPullName(e.target.value)}
                placeholder="e.g. qwen3.5:4b"
                aria-label="Model to download"
                className="font-mono text-sm"
              />
              <Button type="submit" size="default" disabled={!pullName.trim() || pull.isPending}>
                {pull.isPending ? <Loader2 className="animate-spin" /> : <Download />} Pull
              </Button>
            </form>
            {pullError && <p className="mt-1.5 text-xs text-destructive">{pullError}</p>}
            {allowlist.length > 0 && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                Allowed: {allowlist.map((a) => <code key={a} className="mr-1 rounded bg-muted px-1">{a}</code>)}
              </p>
            )}
            {pulls.data && pulls.data.length > 0 && (
              <ul className="mt-3 space-y-2">
                {pulls.data.map((j) => (
                  <PullJob key={j.id} job={j} />
                ))}
              </ul>
            )}
          </section>

          <section>
            <SectionTitle>Installed models</SectionTitle>
            {installed.length === 0 ? (
              <p className="text-sm text-muted-foreground">No installed models are registered. Sync models after a download completes.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {installed.map((m) => (
                  <li key={m.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs">{m.name}</p>
                      <p className="text-xs text-muted-foreground">{formatBytes(m.sizeBytes)}</p>
                    </div>
                    <Button size="icon-xs" variant="ghost" aria-label={`Delete ${m.name}`} onClick={() => setDeleting(m.name)}>
                      <Trash2 />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <ConfirmDialog
          open={!!deleting}
          onOpenChange={(o) => !o && setDeleting(null)}
          title={`Delete ${deleting ?? ''} from disk?`}
          description="The model files are removed from the Ollama server. Conversations keep their history, but the model can no longer answer until it is downloaded again."
          confirmLabel="Delete model"
          destructive
          onConfirm={async () => {
            if (!deleting) return;
            try {
              await api.delete(`/v1/ai-providers/${provider.id}/ollama/models`, { model: deleting });
              toast.success(`Deleted ${deleting}`);
              refresh();
            } catch (err) {
              toast.error(errorMessage(err));
              throw err;
            }
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
