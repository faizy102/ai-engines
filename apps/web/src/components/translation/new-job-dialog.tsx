'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  batchTranslateRequest,
  FORMALITIES,
  TEXT_FORMATS,
  type EngineChoice,
  type Formality,
  type SegmentInput,
  type TextFormat,
  type TranslationJobDto,
} from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Switch } from '@xy/ui/components/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { Textarea } from '@xy/ui/components/textarea';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatNumber } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { FORMALITY_LABELS, parseSegmentsFile, splitSegments, TEXT_FORMAT_LABELS, type ParsedSegments } from '@/lib/translation';
import { useGlossaries, useTranslationLanguages } from '@/lib/translation-queries';
import { EngineChoiceSelect, ModelSelect, ROUTING } from './engine-select';
import { LanguageMultiSelect, LanguageSelect } from './language-select';

const NONE = '__none__';
const MAX_FILE_BYTES = 30 * 1024 * 1024;

function newKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `job-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function NewJobDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const org = useOrgId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const canUseLlm = useCan('ai_translation:use');
  const languages = useTranslationLanguages({}, open);
  const glossaries = useGlossaries(open);

  const [source, setSource] = useState('auto');
  const [targets, setTargets] = useState<string[]>([]);
  const [engine, setEngine] = useState<EngineChoice>(canUseLlm ? 'auto' : 'mt');
  const [model, setModel] = useState(ROUTING);
  const [inputTab, setInputTab] = useState<'paste' | 'file'>('paste');
  const [text, setText] = useState('');
  const [file, setFile] = useState<(ParsedSegments & { name: string; size: number }) | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [externalId, setExternalId] = useState('');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [callbackSecret, setCallbackSecret] = useState('');
  const [format, setFormat] = useState<TextFormat>('auto');
  const [glossaryId, setGlossaryId] = useState(NONE);
  const [formality, setFormality] = useState<string>(NONE);
  const [domain, setDomain] = useState('');
  const [useCache, setUseCache] = useState(true);
  const [saveToTm, setSaveToTm] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // One key per dialog session: a double submit or a network retry never creates two jobs.
  const [idempotencyKey, setIdempotencyKey] = useState(newKey);

  useEffect(() => {
    if (open) setIdempotencyKey(newKey());
  }, [open]);

  const reset = () => {
    setSource('auto');
    setTargets([]);
    setEngine(canUseLlm ? 'auto' : 'mt');
    setModel(ROUTING);
    setInputTab('paste');
    setText('');
    setFile(null);
    setExternalId('');
    setCallbackUrl('');
    setCallbackSecret('');
    setFormat('auto');
    setGlossaryId(NONE);
    setFormality(NONE);
    setDomain('');
    setUseCache(true);
    setSaveToTm(false);
    setErrors({});
  };

  const segments: SegmentInput[] = useMemo(
    () => (inputTab === 'paste' ? splitSegments(text, 'lines') : (file?.segments ?? [])),
    [inputTab, text, file],
  );
  const characters = useMemo(() => segments.reduce((n, s) => n + s.text.length, 0), [segments]);

  const create = useMutation({
    mutationFn: async () => {
      setErrors({});
      const body = {
        source_lang: source,
        target_langs: targets,
        segments,
        engine,
        ...(model !== ROUTING ? { model } : {}),
        format,
        ...(glossaryId !== NONE ? { glossary_id: glossaryId } : {}),
        ...(formality !== NONE ? { formality: formality as Formality } : {}),
        ...(domain.trim() ? { domain: domain.trim() } : {}),
        ...(externalId.trim() ? { external_id: externalId.trim() } : {}),
        ...(callbackUrl.trim() ? { callback_url: callbackUrl.trim() } : {}),
        ...(callbackSecret ? { callback_secret: callbackSecret } : {}),
        options: { alternatives: 0, use_cache: useCache, save_to_tm: saveToTm },
      };
      const parsed = batchTranslateRequest.safeParse(body);
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) {
          const key = String(i.path[0] ?? 'form');
          out[key === 'target_lang' ? 'target_langs' : key] ??= i.message;
        }
        if (segments.length === 0) out.segments = 'Add at least one segment';
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      return api.post<TranslationJobDto>('/v1/translate/batch', parsed.data, { headers: { 'Idempotency-Key': idempotencyKey } });
    },
    onSuccess: (job) => {
      toast.success('Batch job created', { description: `${formatNumber(job.segment_count)} segments × ${job.target_langs.length} languages` });
      void queryClient.invalidateQueries({ queryKey: qk.translationJobs(org) });
      queryClient.setQueryData(qk.translationJob(org, job.id), job);
      onOpenChange(false);
      reset();
      router.push(`/translation/jobs/${job.id}`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE_BYTES) {
      setFile({ name: f.name, size: f.size, segments: [], errors: ['The file is larger than 30 MB. Split it into several jobs.'] });
      return;
    }
    setFileBusy(true);
    try {
      const content = await f.text();
      setFile({ name: f.name, size: f.size, ...parseSegmentsFile(f.name, content) });
    } catch (err) {
      setFile({ name: f.name, size: f.size, segments: [], errors: [errorMessage(err)] });
    } finally {
      setFileBusy(false);
    }
  };

  const langs = languages.data?.languages ?? [];
  const engines = languages.data?.engines ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (create.isPending) return;
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New batch job</DialogTitle>
          <DialogDescription>
            Translates up to 50,000 segments into up to 20 languages in the background. Results stay available for the organization&apos;s retention period.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="job-source" label="Source language" error={errors.source_lang}>
              {(p) => <LanguageSelect {...p} className="w-full" value={source} onChange={setSource} languages={langs} allowAuto />}
            </FormField>
            <FormField id="job-targets" label="Target languages" error={errors.target_langs} hint="Up to 20.">
              {(p) => (
                <LanguageMultiSelect {...p} value={targets} onChange={setTargets} languages={langs} exclude={source} />
              )}
            </FormField>
            <FormField id="job-engine" label="Engine">
              {(p) => (
                <EngineChoiceSelect
                  id={p.id}
                  value={engine}
                  onChange={(v) => {
                    setEngine(v);
                    setModel(ROUTING);
                  }}
                  canUseLlm={canUseLlm}
                />
              )}
            </FormField>
            <FormField id="job-model" label="Model" hint="Routing picks the best engine per target language." error={errors.model}>
              {(p) => (
                <ModelSelect
                  id={p.id}
                  engines={engines}
                  engine={engine}
                  value={model}
                  onChange={setModel}
                  source={source}
                  target={targets.length === 1 ? targets[0] : null}
                />
              )}
            </FormField>
          </div>

          <div className="grid gap-2">
            <Label id="job-segments-label">Segments</Label>
            <Tabs value={inputTab} onValueChange={(v) => setInputTab(v as 'paste' | 'file')}>
              <TabsList>
                <TabsTrigger value="paste">Paste text</TabsTrigger>
                <TabsTrigger value="file">Upload file</TabsTrigger>
              </TabsList>
              <TabsContent value="paste" className="mt-2">
                <Textarea
                  aria-labelledby="job-segments-label"
                  aria-describedby="job-segments-hint"
                  aria-invalid={!!errors.segments}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={'One segment per line\nSecond segment'}
                  className="max-h-64 min-h-28 font-mono text-xs"
                />
              </TabsContent>
              <TabsContent value="file" className="mt-2 grid gap-2">
                <label
                  htmlFor="job-file"
                  className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground transition-colors hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring/50"
                >
                  {fileBusy ? <Loader2 className="size-5 animate-spin" /> : <FileUp className="size-5" aria-hidden />}
                  <span className="font-medium text-foreground">{file ? file.name : 'Choose a .txt, .csv, .tsv or .json file'}</span>
                  <span className="text-xs">
                    .txt: one segment per line · .csv/.tsv: columns <code>id</code>, <code>text</code> · .json: array of strings or {'{id, text}'}
                  </span>
                  <input
                    id="job-file"
                    type="file"
                    accept=".txt,.csv,.tsv,.json,text/plain,text/csv,application/json"
                    className="sr-only"
                    onChange={(e) => void onFile(e.target.files?.[0])}
                  />
                </label>
                {file && file.errors.length > 0 && (
                  <ul className="max-h-28 overflow-y-auto rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
                    {file.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                )}
              </TabsContent>
            </Tabs>
            <p id="job-segments-hint" className={errors.segments ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              {errors.segments ??
                (segments.length > 0
                  ? `${formatNumber(segments.length)} segments · ${formatNumber(characters)} characters${targets.length > 1 ? ` · ${formatNumber(segments.length * targets.length)} translation units` : ''}`
                  : 'No segments yet.')}
            </p>
            {segments.length > 0 && inputTab === 'file' && (
              <ul className="divide-y rounded-md border text-xs">
                {segments.slice(0, 3).map((s) => (
                  <li key={s.id} className="flex gap-2 px-2 py-1">
                    <code className="w-20 shrink-0 truncate text-muted-foreground">{s.id}</code>
                    <span className="truncate">{s.text}</span>
                  </li>
                ))}
                {segments.length > 3 && <li className="px-2 py-1 text-muted-foreground">… and {formatNumber(segments.length - 3)} more</li>}
              </ul>
            )}
          </div>

          <details className="group rounded-md border p-3">
            <summary className="cursor-pointer text-sm font-medium outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50">
              Options and callback
            </summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <FormField id="job-format" label="Format">
                {(p) => (
                  <Select value={format} onValueChange={(v) => setFormat(v as TextFormat)}>
                    <SelectTrigger id={p.id} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TEXT_FORMATS.map((f) => (
                        <SelectItem key={f} value={f}>
                          {TEXT_FORMAT_LABELS[f]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
              <FormField id="job-glossary" label="Glossary" hint="Applies to the targets that match its language pair." error={errors.glossary_id}>
                {(p) => (
                  <Select value={glossaryId} onValueChange={setGlossaryId}>
                    <SelectTrigger id={p.id} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>None</SelectItem>
                      {(glossaries.data ?? []).map((g) => (
                        <SelectItem key={g.id} value={g.id}>
                          {g.name} <span className="text-xs text-muted-foreground">· {g.sourceLang} → {g.targetLang}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
              <FormField id="job-formality" label="Formality">
                {(p) => (
                  <Select value={formality} onValueChange={setFormality}>
                    <SelectTrigger id={p.id} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Organization default</SelectItem>
                      {FORMALITIES.map((f) => (
                        <SelectItem key={f} value={f}>
                          {FORMALITY_LABELS[f]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </FormField>
              <FormField id="job-domain" label="Domain" hint="e.g. legal, medical, e-commerce" error={errors.domain}>
                {(p) => <Input {...p} value={domain} onChange={(e) => setDomain(e.target.value)} />}
              </FormField>
              <FormField id="job-external" label="External ID" hint="Your reference, echoed in results and callbacks." error={errors.external_id}>
                {(p) => <Input {...p} value={externalId} onChange={(e) => setExternalId(e.target.value)} placeholder="order-1234" />}
              </FormField>
              <div className="grid content-start gap-3 pt-1">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="job-cache">Use translation cache</Label>
                  <Switch id="job-cache" checked={useCache} onCheckedChange={setUseCache} />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="job-tm">Save results to translation memory</Label>
                  <Switch id="job-tm" checked={saveToTm} onCheckedChange={setSaveToTm} />
                </div>
              </div>
              <FormField
                id="job-callback"
                label="Callback URL"
                hint="HTTPS URL called once when the job finishes."
                error={errors.callback_url}
                className="sm:col-span-2"
              >
                {(p) => (
                  <Input {...p} type="url" value={callbackUrl} onChange={(e) => setCallbackUrl(e.target.value)} placeholder="https://example.com/hooks/xy-translate" />
                )}
              </FormField>
              <FormField
                id="job-secret"
                label="Callback signing secret"
                hint="Optional, at least 16 characters. Defaults to the organization webhook secret."
                error={errors.callback_secret}
                className="sm:col-span-2"
              >
                {(p) => (
                  <Input
                    {...p}
                    type="password"
                    autoComplete="new-password"
                    value={callbackSecret}
                    onChange={(e) => setCallbackSecret(e.target.value)}
                    disabled={!callbackUrl.trim()}
                  />
                )}
              </FormField>
            </div>
          </details>

          {errors.form && <p className="text-xs text-destructive">{errors.form}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={create.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || segments.length === 0 || targets.length === 0}>
              {create.isPending && <Loader2 className="animate-spin" />}
              Create job
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
