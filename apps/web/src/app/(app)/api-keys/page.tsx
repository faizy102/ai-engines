'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, KeyRound, Loader2, MoreHorizontal, Plus, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  API_KEY_SCOPE_LABELS,
  API_KEY_SCOPES,
  createApiKeyBody,
  type ApiKeyDto,
  type ApiKeyScope,
  type CreateApiKeyResponse,
} from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { CopyButton } from '@/components/common/copy-button';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { API_URL } from '@/lib/env';
import { formatDate, formatRelative } from '@/lib/format';
import { useAiModels, useApiKeys } from '@/lib/queries';
import { qk } from '@/lib/query-keys';

const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never' },
];

function SecretReveal({ result, onClose }: { result: CreateApiKeyResponse; onClose: () => void }) {
  return (
    <div className="grid gap-4">
      <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
        <p>Copy this key now. It is stored only as a hash and will never be shown again.</p>
      </div>
      <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
        <code className="min-w-0 flex-1 truncate font-mono text-xs" data-testid="api-key-secret">
          {result.secret}
        </code>
        <CopyButton value={result.secret} label="Copy key" showLabel variant="outline" />
      </div>
      <DialogFooter>
        <Button onClick={onClose}>I have saved the key</Button>
      </DialogFooter>
    </div>
  );
}

function CreateKeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiKeyScope[]>(['chat', 'models:read']);
  const [expiry, setExpiry] = useState('90');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<CreateApiKeyResponse | null>(null);

  const close = (o: boolean) => {
    if (!o) {
      setResult(null);
      setName('');
      setScopes(['chat', 'models:read']);
      setExpiry('90');
      setErrors({});
    }
    onOpenChange(o);
  };

  const create = useMutation({
    mutationFn: async () => {
      const parsed = createApiKeyBody.safeParse({
        name,
        scopes,
        expiresInDays: expiry === 'never' ? null : Number(expiry),
      });
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[0])] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      return api.post<CreateApiKeyResponse>('/v1/api-keys', parsed.data);
    },
    onSuccess: (r) => {
      setResult(r);
      void queryClient.invalidateQueries({ queryKey: qk.apiKeys(org) });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !create.isPending && close(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{result ? 'Your new API key' : 'Create API key'}</DialogTitle>
          <DialogDescription>
            {result ? result.apiKey.name : 'Keys belong to this organization and carry only the scopes you grant.'}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <SecretReveal result={result} onClose={() => close(false)} />
        ) : (
          <form
            className="grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <FormField id="key-name" label="Name" hint="e.g. the application that will use it" error={errors.name}>
              {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="LingoFlow production" />}
            </FormField>
            <div className="grid gap-2">
              <Label>Scopes</Label>
              {API_KEY_SCOPES.map((s) => (
                <label key={s} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={scopes.includes(s)}
                    onCheckedChange={(c) => setScopes((prev) => (c === true ? [...prev, s] : prev.filter((x) => x !== s)))}
                  />
                  {API_KEY_SCOPE_LABELS[s]} <code className="text-xs text-muted-foreground">{s}</code>
                </label>
              ))}
              {errors.scopes && <p className="text-xs text-destructive">Select at least one scope</p>}
            </div>
            <FormField id="key-exp" label="Expires">
              {(p) => (
                <Select value={expiry} onValueChange={setExpiry}>
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRY_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending && <Loader2 className="animate-spin" />}
                Create key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function keyState(k: ApiKeyDto): { label: string; variant: 'success' | 'muted' | 'destructive' | 'warning' } {
  if (k.revokedAt) return { label: 'Revoked', variant: 'muted' };
  if (k.expiresAt && new Date(k.expiresAt).getTime() < Date.now()) return { label: 'Expired', variant: 'warning' };
  return { label: 'Active', variant: 'success' };
}

export default function ApiKeysPage() {
  const canRead = useCan('api_keys:read');
  const canManage = useCan('api_keys:manage');
  const org = useOrgId();
  const queryClient = useQueryClient();
  const keys = useApiKeys(canRead);
  const models = useAiModels({ capability: 'chat' }, canRead);
  const [createOpen, setCreateOpen] = useState(false);
  const [revoking, setRevoking] = useState<ApiKeyDto | null>(null);
  const [rotating, setRotating] = useState<ApiKeyDto | null>(null);
  const [rotated, setRotated] = useState<CreateApiKeyResponse | null>(null);

  if (!canRead) {
    return (
      <Page>
        <PageHeader title="API Keys" />
        <NoAccess what="API keys" />
      </Page>
    );
  }

  const exampleModel = models.data?.find((m) => m.usable)?.alias ?? 'qwen3.5:4b';
  const base = API_URL || (typeof window !== 'undefined' ? window.location.origin : '');
  const curl = `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $XYAI_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${exampleModel}","messages":[{"role":"user","content":"Hello"}],"stream":true}'`;

  const list = keys.data ?? [];

  return (
    <Page>
      <PageHeader
        title="API Keys"
        description="Authenticate external applications against the OpenAI-compatible and translation APIs."
        actions={
          canManage && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus /> Create key
            </Button>
          )
        }
      />

      {keys.isError ? (
        <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          {keys.isPending ? (
            <TableSkeleton rows={3} cols={5} />
          ) : list.length === 0 ? (
            <EmptyState
              className="m-4"
              icon={KeyRound}
              title="No API keys"
              description="Create a key to call /v1/chat/completions, /v1/embeddings, /v1/models or the /v1/translate endpoints from your applications."
              action={
                canManage && (
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus /> Create key
                  </Button>
                )
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Scopes</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Status</TableHead>
                  {canManage && (
                    <TableHead className="w-10">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((k) => {
                  const state = keyState(k);
                  return (
                    <TableRow key={k.id} className={k.revokedAt ? 'opacity-60' : undefined}>
                      <TableCell>
                        <p className="font-medium">{k.name}</p>
                        <p className="font-mono text-xs text-muted-foreground">{k.prefix}…</p>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {k.scopes.map((s) => (
                            <Badge key={s} variant="secondary" className="font-mono font-normal">
                              {s}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(k.createdAt)}
                        {k.createdBy && <p className="text-xs">by {k.createdBy.name}</p>}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{k.lastUsedAt ? formatRelative(k.lastUsedAt) : 'Never'}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{k.expiresAt ? formatDate(k.expiresAt) : 'Never'}</TableCell>
                      <TableCell>
                        <Badge variant={state.variant}>{state.label}</Badge>
                      </TableCell>
                      {canManage && (
                        <TableCell>
                          {!k.revokedAt && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${k.name}`}>
                                  <MoreHorizontal />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => setRotating(k)}>
                                  <RotateCw /> Rotate
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem variant="destructive" onSelect={() => setRevoking(k)}>
                                  <Trash2 /> Revoke
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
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

      <section className="mt-8">
        <SectionTitle actions={<CopyButton value={curl} label="Copy example" />}>Quick start</SectionTitle>
        <pre className="overflow-x-auto rounded-lg border bg-code p-4 font-mono text-xs leading-relaxed">{curl}</pre>
        <p className="mt-2 text-xs text-muted-foreground">
          Works with OpenAI SDKs: set the base URL to <code>{base}/v1</code> and use your XY AI key. Full reference at{' '}
          <a href={`${API_URL}/docs`} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            /docs
          </a>
          .
        </p>
      </section>

      {canManage && <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} />}

      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={`Revoke ${revoking?.name ?? 'key'}?`}
        description="Applications using this key will start receiving 401 errors immediately."
        confirmLabel="Revoke key"
        destructive
        onConfirm={async () => {
          if (!revoking) return;
          try {
            await api.delete(`/v1/api-keys/${revoking.id}`);
            toast.success('Key revoked');
            void queryClient.invalidateQueries({ queryKey: qk.apiKeys(org) });
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />

      <ConfirmDialog
        open={!!rotating}
        onOpenChange={(o) => !o && setRotating(null)}
        title={`Rotate ${rotating?.name ?? 'key'}?`}
        description="A new secret is issued with the same scopes and the current one is revoked immediately. Update your applications right away."
        confirmLabel="Rotate key"
        onConfirm={async () => {
          if (!rotating) return;
          try {
            const r = await api.post<CreateApiKeyResponse>(`/v1/api-keys/${rotating.id}/rotate`);
            setRotated(r);
            void queryClient.invalidateQueries({ queryKey: qk.apiKeys(org) });
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />

      <Dialog open={!!rotated} onOpenChange={(o) => !o && setRotated(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rotated key</DialogTitle>
            <DialogDescription>{rotated?.apiKey.name}</DialogDescription>
          </DialogHeader>
          {rotated && <SecretReveal result={rotated} onClose={() => setRotated(null)} />}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
