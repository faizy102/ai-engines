'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ExternalLink, KeyRound, Loader2, SlidersHorizontal, Webhook } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  API_KEY_SCOPE_LABELS,
  FORMALITIES,
  updateTranslationSettingsBody,
  type EngineChoice,
  type Formality,
  type TranslationSettingsDto,
  type UpdateTranslationSettingsBody,
} from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@xy/ui/components/card';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Switch } from '@xy/ui/components/switch';
import { Textarea } from '@xy/ui/components/textarea';
import { CopyButton } from '@/components/common/copy-button';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { ErrorState, NoAccess } from '@/components/common/states';
import { EngineChoiceSelect } from '@/components/translation/engine-select';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { API_URL } from '@/lib/env';
import { useAiModels } from '@/lib/queries';
import { qk } from '@/lib/query-keys';
import { FORMALITY_LABELS } from '@/lib/translation';
import { useTranslationSettings } from '@/lib/translation-queries';

const NONE = '__none__';

interface FormState {
  defaultEngine: EngineChoice;
  defaultLlmModelId: string;
  formality: Formality;
  styleGuide: string;
  instructions: string;
  cacheEnabled: boolean;
  cacheTtlDays: string;
  jobRetentionDays: string;
  webhookUrl: string;
  secretMode: 'keep' | 'set' | 'clear';
  webhookSecret: string;
}

const fromSettings = (s: TranslationSettingsDto): FormState => ({
  defaultEngine: s.defaultEngine,
  defaultLlmModelId: s.defaultLlmModelId ?? NONE,
  formality: s.formality,
  styleGuide: s.styleGuide ?? '',
  instructions: s.instructions ?? '',
  cacheEnabled: s.cacheEnabled,
  cacheTtlDays: String(s.cacheTtlDays),
  jobRetentionDays: String(s.jobRetentionDays),
  webhookUrl: s.webhookUrl ?? '',
  secretMode: 'keep',
  webhookSecret: '',
});

function diff(s: TranslationSettingsDto, f: FormState): UpdateTranslationSettingsBody {
  const body: UpdateTranslationSettingsBody = {};
  const llm = f.defaultLlmModelId === NONE ? null : f.defaultLlmModelId;
  if (f.defaultEngine !== s.defaultEngine) body.defaultEngine = f.defaultEngine;
  if (llm !== s.defaultLlmModelId) body.defaultLlmModelId = llm;
  if (f.formality !== s.formality) body.formality = f.formality;
  if ((f.styleGuide.trim() || null) !== s.styleGuide) body.styleGuide = f.styleGuide.trim() || null;
  if ((f.instructions.trim() || null) !== s.instructions) body.instructions = f.instructions.trim() || null;
  if (f.cacheEnabled !== s.cacheEnabled) body.cacheEnabled = f.cacheEnabled;
  if (Number(f.cacheTtlDays) !== s.cacheTtlDays) body.cacheTtlDays = Number(f.cacheTtlDays);
  if (Number(f.jobRetentionDays) !== s.jobRetentionDays) body.jobRetentionDays = Number(f.jobRetentionDays);
  if ((f.webhookUrl.trim() || null) !== s.webhookUrl) body.webhookUrl = f.webhookUrl.trim() || null;
  if (f.secretMode === 'set') body.webhookSecret = f.webhookSecret;
  if (f.secretMode === 'clear') body.webhookSecret = null;
  return body;
}

function SettingsForm({ settings, canManage }: { settings: TranslationSettingsDto; canManage: boolean }) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const models = useAiModels({ capability: 'chat' });
  const [form, setForm] = useState<FormState>(() => fromSettings(settings));
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setForm(fromSettings(settings));
    setErrors({});
  }, [settings]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const body = diff(settings, form);
  const dirty = Object.keys(body).length > 0;

  const save = useMutation({
    mutationFn: async () => {
      setErrors({});
      const parsed = updateTranslationSettingsBody.safeParse(body);
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[0] ?? 'form')] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      return api.put<TranslationSettingsDto>('/v1/translation/settings', parsed.data);
    },
    onSuccess: (s) => {
      queryClient.setQueryData(qk.translationSettings(org), s);
      void queryClient.invalidateQueries({ queryKey: qk.translation(org) });
      toast.success('Translation settings saved');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const chatModels = models.data ?? [];
  const ro = !canManage;
  const missingDefault = !!settings.defaultLlmModelId && !models.isPending && !chatModels.some((m) => m.id === settings.defaultLlmModelId);

  return (
    <Card>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) save.mutate();
        }}
      >
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden /> Defaults
          </CardTitle>
          <CardDescription>Applied to every translation request of this organization unless the request overrides them.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 sm:grid-cols-2">
          <FormField id="ts-engine" label="Default engine" hint="Used when a request does not name an engine. Auto: routes, then MT, then the LLM.">
            {(p) => <EngineChoiceSelect id={p.id} value={form.defaultEngine} onChange={(v) => set('defaultEngine', v)} canUseLlm disabled={ro} />}
          </FormField>
          <FormField
            id="ts-llm"
            label="Default LLM"
            error={errors.defaultLlmModelId}
            hint={missingDefault ? 'The current default model is no longer available.' : 'For AI translation and AI tasks that do not name a model.'}
          >
            {(p) => (
              <Select value={form.defaultLlmModelId} onValueChange={(v) => set('defaultLlmModelId', v)} disabled={ro || models.isPending}>
                <SelectTrigger id={p.id} className="w-full">
                  <SelectValue placeholder={models.isPending ? 'Loading models…' : 'Choose a model'} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Organization default chat model</SelectItem>
                  {missingDefault && (
                    <SelectItem value={settings.defaultLlmModelId!} disabled>
                      Unavailable model
                    </SelectItem>
                  )}
                  {chatModels.map((m) => (
                    <SelectItem key={m.id} value={m.id} disabled={!m.usable && m.id !== form.defaultLlmModelId}>
                      <span className="truncate">{m.displayName}</span>
                      <span className="ml-1 text-xs text-muted-foreground">
                        {m.isSelfHosted ? 'self-hosted' : m.providerName}
                        {!m.usable && ` · ${m.unusableReason ?? 'unavailable'}`}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>
          <FormField id="ts-formality" label="Formality">
            {(p) => (
              <Select value={form.formality} onValueChange={(v) => set('formality', v as Formality)} disabled={ro}>
                <SelectTrigger id={p.id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FORMALITIES.map((f) => (
                    <SelectItem key={f} value={f}>
                      {FORMALITY_LABELS[f]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>
          <div className="hidden sm:block" />
          <FormField id="ts-style" label="Style guide" error={errors.styleGuide} hint="Shown to LLMs for AI translation, post-editing and proofreading. Up to 5,000 characters." className="sm:col-span-2">
            {(p) => <Textarea {...p} value={form.styleGuide} onChange={(e) => set('styleGuide', e.target.value)} disabled={ro} className="max-h-64 min-h-24" />}
          </FormField>
          <FormField id="ts-instructions" label="Additional instructions" error={errors.instructions} hint="Up to 2,000 characters." className="sm:col-span-2">
            {(p) => <Textarea {...p} value={form.instructions} onChange={(e) => set('instructions', e.target.value)} disabled={ro} className="max-h-48 min-h-16" />}
          </FormField>

          <div className="flex items-start justify-between gap-4 rounded-md border p-3 sm:col-span-2">
            <div>
              <Label htmlFor="ts-cache">Translation cache</Label>
              <p className="text-xs text-muted-foreground">Identical requests reuse earlier MT results instead of translating again.</p>
            </div>
            <Switch id="ts-cache" checked={form.cacheEnabled} onCheckedChange={(c) => set('cacheEnabled', c)} disabled={ro} />
          </div>
          <FormField id="ts-ttl" label="Cache lifetime (days)" error={errors.cacheTtlDays} hint="1–365.">
            {(p) => (
              <Input {...p} type="number" min={1} max={365} value={form.cacheTtlDays} onChange={(e) => set('cacheTtlDays', e.target.value)} disabled={ro || !form.cacheEnabled} />
            )}
          </FormField>
          <FormField id="ts-retention" label="Job retention (days)" error={errors.jobRetentionDays} hint="Job results are deleted after this many days. 1–3650.">
            {(p) => <Input {...p} type="number" min={1} max={3650} value={form.jobRetentionDays} onChange={(e) => set('jobRetentionDays', e.target.value)} disabled={ro} />}
          </FormField>

          <div className="grid gap-4 rounded-md border p-3 sm:col-span-2">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Webhook className="size-4 text-muted-foreground" aria-hidden /> Job webhook
            </p>
            <FormField id="ts-webhook" label="Default callback URL" error={errors.webhookUrl} hint="HTTPS URL notified when a job finishes, unless the job sets its own callback_url.">
              {(p) => (
                <Input {...p} type="url" value={form.webhookUrl} onChange={(e) => set('webhookUrl', e.target.value)} disabled={ro} placeholder="https://example.com/hooks/xy-translate" />
              )}
            </FormField>
            <div className="grid gap-1.5">
              <Label htmlFor="ts-secret">Signing secret</Label>
              {form.secretMode === 'set' ? (
                <div className="flex gap-2">
                  <Input
                    id="ts-secret"
                    type="password"
                    autoComplete="new-password"
                    value={form.webhookSecret}
                    onChange={(e) => set('webhookSecret', e.target.value)}
                    aria-invalid={!!errors.webhookSecret}
                    aria-describedby="ts-secret-hint"
                    autoFocus
                  />
                  <Button type="button" variant="ghost" onClick={() => setForm((f) => ({ ...f, secretMode: 'keep', webhookSecret: '' }))}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {form.secretMode === 'clear' ? (
                    <Badge variant="warning">Will be removed</Badge>
                  ) : settings.hasWebhookSecret ? (
                    <Badge variant="secondary" className="font-mono">
                      ••••{settings.webhookSecretHint ?? ''}
                    </Badge>
                  ) : (
                    <Badge variant="muted">Not set</Badge>
                  )}
                  {canManage && (
                    <>
                      <Button type="button" size="xs" variant="outline" onClick={() => set('secretMode', 'set')}>
                        {settings.hasWebhookSecret ? 'Replace' : 'Set secret'}
                      </Button>
                      {settings.hasWebhookSecret && form.secretMode !== 'clear' && (
                        <Button type="button" size="xs" variant="ghost" onClick={() => set('secretMode', 'clear')}>
                          Remove
                        </Button>
                      )}
                      {form.secretMode === 'clear' && (
                        <Button type="button" size="xs" variant="ghost" onClick={() => set('secretMode', 'keep')}>
                          Undo
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
              <p id="ts-secret-hint" className={errors.webhookSecret ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                {errors.webhookSecret ?? 'Write-only, 16–200 characters. Deliveries are signed with HMAC-SHA256 (see below).'}
              </p>
            </div>
          </div>
        </CardContent>
        {canManage ? (
          <CardFooter className="mt-4 justify-end gap-2 border-t pt-4">
            <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => setForm(fromSettings(settings))}>
              Discard
            </Button>
            <Button type="submit" disabled={!dirty || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              Save changes
            </Button>
          </CardFooter>
        ) : (
          <CardFooter className="mt-4 border-t pt-4 text-xs text-muted-foreground">
            Read-only. Changing translation settings needs the translation management permission.
          </CardFooter>
        )}
      </form>
    </Card>
  );
}

function CodeBlock({ title, code }: { title: string; code: string }) {
  return (
    <div>
      <SectionTitle actions={<CopyButton value={code} label={`Copy ${title}`} />}>{title}</SectionTitle>
      <pre className="overflow-x-auto rounded-lg border bg-code p-4 font-mono text-xs leading-relaxed">{code}</pre>
    </div>
  );
}

function ApiCard() {
  const base = API_URL || (typeof window !== 'undefined' ? window.location.origin : '');
  const translate = `curl ${base}/v1/translate \\
  -H "Authorization: Bearer $XYAI_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "source_lang": "en",
    "target_lang": "de",
    "engine": "mt",
    "segments": [
      { "id": "title", "text": "Welcome to <b>XY</b>, {name}!" },
      { "id": "cta", "text": "Start your free trial" }
    ]
  }'`;
  const batch = `curl ${base}/v1/translate/batch \\
  -H "Authorization: Bearer $XYAI_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1234-v1" \\
  -d '{
    "source_lang": "en",
    "target_langs": ["de", "fr", "es"],
    "segments": [{ "id": "title", "text": "Welcome" }],
    "external_id": "order-1234",
    "callback_url": "https://example.com/hooks/xy-translate",
    "callback_secret": "<16-200 character secret>"
  }'

# Poll the job, or wait for the callback, then page through the results:
curl "${base}/v1/jobs/<job id>/results?include_source=true&limit=1000" \\
  -H "Authorization: Bearer $XYAI_API_KEY"`;
  const verify = `// Webhook receiver (Node.js): verify before trusting the payload.
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyXySignature(rawBody, header, secret, toleranceSec = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=')));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BookOpen className="size-4 text-muted-foreground" aria-hidden /> API
        </CardTitle>
        <CardDescription>
          Integrate translation into your applications. Authenticate with an API key that has the{' '}
          <code className="rounded bg-muted px-1 text-xs">translate</code> scope ({API_KEY_SCOPE_LABELS.translate.toLowerCase()}) and, for LLM features, the{' '}
          <code className="rounded bg-muted px-1 text-xs">ai_translate</code> scope.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm" variant="outline">
            <a href={`${API_URL}/docs`} target="_blank" rel="noreferrer">
              <ExternalLink /> API reference
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/api-keys">
              <KeyRound /> API keys
            </Link>
          </Button>
        </div>
        <CodeBlock title="Translate segments (synchronous)" code={translate} />
        <CodeBlock title="Batch job with callback" code={batch} />
        <div className="grid gap-3">
          <SectionTitle>Webhook signature</SectionTitle>
          <p className="text-sm text-muted-foreground">
            When a job finishes, XY AI sends <code className="rounded bg-muted px-1 text-xs">POST &lt;callback_url&gt;</code> with the job as JSON (
            <code className="rounded bg-muted px-1 text-xs">{'{ "id", "type": "translation.job.finished", "created_at", "data": { …job } }'}</code>) and these
            headers:
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-md border p-3 text-sm">
            <dt className="font-mono text-xs">XY-Signature</dt>
            <dd className="text-muted-foreground">
              <code className="text-xs text-foreground">t=&lt;unix seconds&gt;,v1=&lt;hex HMAC-SHA256(secret, &quot;&lt;t&gt;.&lt;raw body&gt;&quot;)&gt;</code>
            </dd>
            <dt className="font-mono text-xs">XY-Event</dt>
            <dd className="text-muted-foreground">
              <code className="text-xs text-foreground">translation.job.finished</code>
            </dd>
            <dt className="font-mono text-xs">XY-Delivery</dt>
            <dd className="text-muted-foreground">Delivery ID, stable across retries: use it to ignore duplicates.</dd>
          </dl>
          <p className="text-sm text-muted-foreground">
            Compute the HMAC over the raw request body (before JSON parsing), reject timestamps older than a few minutes, and answer with any 2xx status.
            Deliveries are retried until a 2xx arrives.
          </p>
          <CodeBlock title="Verify a delivery" code={verify} />
        </div>
      </CardContent>
    </Card>
  );
}

export default function TranslationSettingsPage() {
  const canUse = useCan('translation:use');
  const canManage = useCan('translation:manage');
  const settings = useTranslationSettings(canUse);

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Translation settings" />
        <NoAccess what="translation settings" />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title="Translation settings" description="Organization defaults for engines, style, caching, retention and job webhooks." />
      <div className="grid gap-6">
        {settings.isPending ? (
          <Skeleton className="h-[32rem]" />
        ) : settings.isError ? (
          <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
        ) : (
          <SettingsForm settings={settings.data} canManage={canManage} />
        )}
        <ApiCard />
      </div>
    </Page>
  );
}
