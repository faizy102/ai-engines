'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  createProviderBody,
  PROVIDER_PRESETS,
  PROVIDER_TYPES,
  updateProviderBody,
  type AiModelDto,
  type ProviderDto,
  type ProviderScope,
  type ProviderType,
} from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Switch } from '@xy/ui/components/switch';
import { useOrgId } from '@/hooks/use-permission';
import { api, ApiError, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';

interface HeaderRow {
  key: string;
  value: string;
}

interface FormState {
  scope: ProviderScope;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  removeApiKey: boolean;
  isEnabled: boolean;
  isSelfHosted: boolean;
  usesHostPool: boolean;
  timeoutSec: string;
  maxConcurrency: string;
  replaceHeaders: boolean;
  headers: HeaderRow[];
  defaultModelId: string;
  fallbackModelId: string;
}

const NONE = '__none__';

function initialState(provider: ProviderDto | null): FormState {
  if (provider) {
    return {
      scope: provider.scope,
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl,
      apiKey: '',
      removeApiKey: false,
      isEnabled: provider.isEnabled,
      isSelfHosted: provider.isSelfHosted,
      usesHostPool: provider.usesHostPool,
      timeoutSec: String(Math.round(provider.timeoutMs / 1000)),
      maxConcurrency: String(provider.maxConcurrency),
      replaceHeaders: false,
      headers: [],
      defaultModelId: provider.defaultModelId ?? NONE,
      fallbackModelId: provider.fallbackModelId ?? NONE,
    };
  }
  const preset = PROVIDER_PRESETS.OPENAI;
  return {
    scope: 'ORGANIZATION',
    name: '',
    type: 'OPENAI',
    baseUrl: preset.defaultBaseUrl,
    apiKey: '',
    removeApiKey: false,
    isEnabled: true,
    isSelfHosted: preset.selfHostedByDefault,
    usesHostPool: false,
    timeoutSec: '120',
    maxConcurrency: '4',
    replaceHeaders: true,
    headers: [],
    defaultModelId: NONE,
    fallbackModelId: NONE,
  };
}

function issuesByPath(err: { issues: { path: PropertyKey[]; message: string }[] }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of err.issues) {
    const k = String(i.path[0] ?? 'form');
    out[k] ??= i.message;
  }
  return out;
}

export function ProviderDialog({
  open,
  onOpenChange,
  provider,
  isSuperAdmin,
  providerModels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: ProviderDto | null;
  isSuperAdmin: boolean;
  providerModels: AiModelDto[];
}) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(() => initialState(provider));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const editing = !!provider;
  const preset = PROVIDER_PRESETS[form.type];

  useEffect(() => {
    if (open) {
      setForm(initialState(provider));
      setErrors({});
    }
  }, [open, provider]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const onTypeChange = (type: ProviderType) => {
    setForm((f) => {
      const prev = PROVIDER_PRESETS[f.type];
      const next = PROVIDER_PRESETS[type];
      const keepUrl = f.baseUrl && f.baseUrl !== prev.defaultBaseUrl;
      return {
        ...f,
        type,
        baseUrl: keepUrl ? f.baseUrl : next.defaultBaseUrl,
        isSelfHosted: next.selfHostedByDefault,
        usesHostPool: type === 'OLLAMA' ? true : f.usesHostPool && next.selfHostedByDefault,
        maxConcurrency: next.selfHostedByDefault ? '1' : f.maxConcurrency,
        name: f.name || next.label,
      };
    });
  };

  const headersRecord = useMemo(() => {
    const rec: Record<string, string> = {};
    for (const h of form.headers) if (h.key.trim()) rec[h.key.trim()] = h.value;
    return rec;
  }, [form.headers]);

  const chatModels = providerModels.filter((m) => m.capabilities.includes('chat'));

  const save = useMutation({
    mutationFn: async () => {
      setErrors({});
      const timeoutMs = Math.round(Number(form.timeoutSec) * 1000);
      const maxConcurrency = Number(form.maxConcurrency);
      if (!editing) {
        const parsed = createProviderBody.safeParse({
          scope: form.scope,
          name: form.name,
          type: form.type,
          baseUrl: form.baseUrl,
          apiKey: form.apiKey || undefined,
          isEnabled: form.isEnabled,
          isSelfHosted: preset.selfHostedConfigurable ? form.isSelfHosted : undefined,
          usesHostPool: form.isSelfHosted || preset.selfHostedByDefault ? form.usesHostPool : false,
          timeoutMs,
          maxConcurrency,
          headers: Object.keys(headersRecord).length ? headersRecord : undefined,
        });
        if (!parsed.success) {
          setErrors(issuesByPath(parsed.error));
          throw new Error('Check the highlighted fields');
        }
        if (preset.requiresApiKey && !form.apiKey) {
          setErrors({ apiKey: `${preset.label} requires an API key` });
          throw new Error('Check the highlighted fields');
        }
        return api.post<ProviderDto>('/v1/ai-providers', parsed.data);
      }
      const body: Record<string, unknown> = {
        name: form.name,
        baseUrl: form.baseUrl,
        isEnabled: form.isEnabled,
        usesHostPool: form.usesHostPool,
        timeoutMs,
        maxConcurrency,
        defaultModelId: form.defaultModelId === NONE ? null : form.defaultModelId,
        fallbackModelId: form.fallbackModelId === NONE ? null : form.fallbackModelId,
      };
      if (preset.selfHostedConfigurable) body.isSelfHosted = form.isSelfHosted;
      if (form.removeApiKey) body.apiKey = null;
      else if (form.apiKey) body.apiKey = form.apiKey;
      if (form.replaceHeaders) body.headers = headersRecord;
      const parsed = updateProviderBody.safeParse(body);
      if (!parsed.success) {
        setErrors(issuesByPath(parsed.error));
        throw new Error('Check the highlighted fields');
      }
      return api.patch<ProviderDto>(`/v1/ai-providers/${provider!.id}`, parsed.data);
    },
    onSuccess: (p) => {
      toast.success(editing ? `Saved ${p.name}` : `Added ${p.name}. Test the connection, then sync its models.`);
      void queryClient.invalidateQueries({ queryKey: qk.providers(org) });
      void queryClient.invalidateQueries({ queryKey: qk.models(org) });
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details && typeof err.details === 'object') {
        toast.error(err.message);
      } else {
        toast.error(errorMessage(err));
      }
    },
  });

  const selfHostedEffective = preset.selfHostedConfigurable ? form.isSelfHosted : preset.selfHostedByDefault;

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${provider.name}` : 'Add AI provider'}</DialogTitle>
          <DialogDescription>
            Credentials are encrypted at rest and never shown again after saving.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="p-type" label="Provider type">
              {(p) => (
                <Select value={form.type} onValueChange={(v) => onTypeChange(v as ProviderType)} disabled={editing}>
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROVIDER_TYPES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {PROVIDER_PRESETS[t].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <FormField id="p-name" label="Name" error={errors.name} required>
              {(p) => <Input {...p} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder={preset.label} />}
            </FormField>
          </div>

          {!editing && isSuperAdmin && (
            <FormField
              id="p-scope"
              label="Scope"
              hint={
                form.scope === 'PLATFORM'
                  ? 'Platform providers are available to every organization (subject to their external-provider policy).'
                  : 'Only this organization can use it.'
              }
            >
              {(p) => (
                <Select value={form.scope} onValueChange={(v) => set('scope', v as ProviderScope)}>
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ORGANIZATION">This organization</SelectItem>
                    <SelectItem value="PLATFORM">Platform (all organizations)</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </FormField>
          )}

          <FormField
            id="p-url"
            label="Base URL"
            error={errors.baseUrl}
            required
            hint={
              form.scope === 'ORGANIZATION'
                ? 'Organization providers must use a public HTTPS endpoint (private network addresses are blocked).'
                : undefined
            }
          >
            {(p) => (
              <Input {...p} value={form.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="https://…" inputMode="url" />
            )}
          </FormField>

          <FormField
            id="p-key"
            label={preset.requiresApiKey ? 'API key' : 'API key (optional)'}
            error={errors.apiKey}
            hint={
              editing && provider.hasApiKey
                ? `A key ending in ${provider.apiKeyHint ?? '••••'} is stored. Leave blank to keep it.`
                : 'Write-only: the key is encrypted and cannot be viewed later.'
            }
          >
            {(p) => (
              <Input
                {...p}
                type="password"
                autoComplete="off"
                value={form.apiKey}
                disabled={form.removeApiKey}
                onChange={(e) => set('apiKey', e.target.value)}
                placeholder={editing && provider.hasApiKey ? `••••${provider.apiKeyHint ?? ''}` : ''}
              />
            )}
          </FormField>
          {editing && provider.hasApiKey && (
            <label className="-mt-2 flex items-center gap-2 text-sm text-muted-foreground">
              <Checkbox checked={form.removeApiKey} onCheckedChange={(c) => set('removeApiKey', c === true)} />
              Remove the stored key
            </label>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="p-timeout" label="Timeout (seconds)" error={errors.timeoutMs}>
              {(p) => (
                <Input {...p} type="number" min={1} max={600} value={form.timeoutSec} onChange={(e) => set('timeoutSec', e.target.value)} />
              )}
            </FormField>
            <FormField
              id="p-conc"
              label="Max concurrency"
              error={errors.maxConcurrency}
              hint={form.usesHostPool ? 'Ignored while sharing the host pool.' : 'Simultaneous requests to this provider.'}
            >
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={64}
                  value={form.maxConcurrency}
                  onChange={(e) => set('maxConcurrency', e.target.value)}
                />
              )}
            </FormField>
          </div>

          <div className="grid gap-3 rounded-lg border p-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor="p-enabled">Enabled</Label>
                <p className="text-xs text-muted-foreground">Disabled providers receive no requests.</p>
              </div>
              <Switch id="p-enabled" checked={form.isEnabled} onCheckedChange={(c) => set('isEnabled', c)} />
            </div>
            {preset.selfHostedConfigurable && (
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Label htmlFor="p-self">Self-hosted</Label>
                  <p className="text-xs text-muted-foreground">
                    Mark only endpoints on infrastructure you control. External providers need the organization&apos;s
                    opt-in before any data is sent.
                  </p>
                </div>
                <Switch id="p-self" checked={form.isSelfHosted} onCheckedChange={(c) => set('isSelfHosted', c)} />
              </div>
            )}
            {selfHostedEffective && (
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Label htmlFor="p-pool">Share host CPU pool</Label>
                  <p className="text-xs text-muted-foreground">
                    Runs on this server&apos;s CPU: requests share the global inference slots and queue together.
                  </p>
                </div>
                <Switch id="p-pool" checked={form.usesHostPool} onCheckedChange={(c) => set('usesHostPool', c)} />
              </div>
            )}
          </div>

          {editing && chatModels.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="p-default" label="Default model">
                {(p) => (
                  <Select value={form.defaultModelId} onValueChange={(v) => set('defaultModelId', v)}>
                    <SelectTrigger id={p.id} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>None</SelectItem>
                      {chatModels.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.displayName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
              <FormField id="p-fallback" label="Fallback model" hint="Used when a model of this provider fails.">
                {(p) => (
                  <Select value={form.fallbackModelId} onValueChange={(v) => set('fallbackModelId', v)}>
                    <SelectTrigger id={p.id} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>None</SelectItem>
                      {chatModels.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.displayName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            </div>
          )}

          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label>Custom headers</Label>
              {editing && (
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox checked={form.replaceHeaders} onCheckedChange={(c) => set('replaceHeaders', c === true)} />
                  Replace stored headers
                </label>
              )}
            </div>
            {editing && !form.replaceHeaders ? (
              <p className="text-xs text-muted-foreground">
                Stored headers are encrypted and not displayed. Tick &quot;Replace stored headers&quot; to set new ones.
              </p>
            ) : (
              <>
                {form.headers.map((h, i) => (
                  <div key={i} className="flex gap-2">
                    <Input
                      value={h.key}
                      placeholder="Header-Name"
                      aria-label={`Header ${i + 1} name`}
                      onChange={(e) => set('headers', form.headers.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))}
                    />
                    <Input
                      value={h.value}
                      placeholder="value"
                      aria-label={`Header ${i + 1} value`}
                      onChange={(e) => set('headers', form.headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Remove header"
                      onClick={() => set('headers', form.headers.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                {errors.headers && <p className="text-xs text-destructive">{errors.headers}</p>}
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="w-fit"
                  disabled={form.headers.length >= 20}
                  onClick={() => set('headers', [...form.headers, { key: '', value: '' }])}
                >
                  <Plus /> Add header
                </Button>
              </>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              {editing ? 'Save changes' : 'Add provider'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
