'use client';
import { useMutation } from '@tanstack/react-query';
import { ClipboardCheck, Languages, Loader2, Route } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  aiTranslateRequest,
  translateRequest,
  type EngineChoice,
  type GlossaryDto,
  type LanguagesResponse,
  type SegmentInput,
  type TranslateResponse,
} from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { FormField } from '@xy/ui/components/form-field';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Switch } from '@xy/ui/components/switch';
import { Textarea } from '@xy/ui/components/textarea';
import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/states';
import { useCan } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import type { SegmentMode } from '@/lib/translation';
import { useTranslationLanguages } from '@/lib/translation-queries';
import { EngineTypeBadge } from '../badges';
import { EngineChoiceSelect, engineTypeOf, familyLabel, ModelSelect, ROUTING } from '../engine-select';
import { RunSummary, SegmentResults, type TranslateRun } from './segment-results';
import { NONE, optionFields, OptionsFields, SegmentInputArea, type PlaygroundOptions } from './shared';

export function TranslatePanel({
  source,
  target,
  text,
  onTextChange,
  mode,
  onModeChange,
  segments,
  options,
  onOptionsChange,
  glossaries,
  all,
  onReview,
}: {
  source: string;
  target: string;
  text: string;
  onTextChange: (v: string) => void;
  mode: SegmentMode;
  onModeChange: (m: SegmentMode) => void;
  segments: SegmentInput[];
  options: PlaygroundOptions;
  onOptionsChange: (o: PlaygroundOptions) => void;
  glossaries: GlossaryDto[];
  all: LanguagesResponse | undefined;
  /** Hands source + translations to the bilingual AI tasks. */
  onReview: (source: string, translation: string) => void;
}) {
  const canUseLlm = useCan('ai_translation:use');
  const [engine, setEngine] = useState<EngineChoice>(canUseLlm ? 'auto' : 'mt');
  const [model, setModel] = useState(ROUTING);
  const [alternatives, setAlternatives] = useState('0');
  const [useCache, setUseCache] = useState(true);
  const [saveToTm, setSaveToTm] = useState(false);
  const [glossaryMode, setGlossaryMode] = useState<'enforce' | 'check'>('enforce');
  const [context, setContext] = useState('');
  const [styleGuide, setStyleGuide] = useState('');
  const [instructions, setInstructions] = useState('');
  const [useTm, setUseTm] = useState(true);
  const [useNeighbors, setUseNeighbors] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const pairReady = source !== 'auto' && !!target && source !== target;
  const pair = useTranslationLanguages({ source, target, engine }, pairReady);
  const candidates = pairReady ? (pair.data?.pair?.candidates ?? null) : null;

  // A pinned model that the new pair or engine cannot use falls back to routing.
  useEffect(() => {
    setModel(ROUTING);
  }, [source, target, engine]);

  const engines = all?.engines ?? [];
  const type = engineTypeOf(engine);
  const unavailable = engines.filter((e) => !e.available && (!type || e.type === type));
  const isLlm = engine === 'llm';

  const run = useMutation({
    mutationFn: async (): Promise<TranslateRun> => {
      setError(null);
      const common = {
        source_lang: source,
        target_lang: target,
        segments,
        ...(model !== ROUTING ? { model } : {}),
        ...optionFields(options),
        glossary_mode: glossaryMode,
      };
      const endpoint = isLlm ? '/v1/ai/translate' : '/v1/translate';
      const parsed = isLlm
        ? aiTranslateRequest.safeParse({
            ...common,
            ...(context.trim() ? { context: context.trim() } : {}),
            ...(styleGuide.trim() ? { style_guide: styleGuide.trim() } : {}),
            ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
            use_neighbors: useNeighbors,
            tm: { enabled: useTm, min_score: 0.75, max_matches: 3 },
            options: { alternatives: Number(alternatives), use_cache: false, save_to_tm: saveToTm },
          })
        : translateRequest.safeParse({
            ...common,
            engine,
            options: { alternatives: Number(alternatives), use_cache: useCache, save_to_tm: saveToTm },
          });
      if (!parsed.success) {
        const i = parsed.error.issues[0];
        throw new Error(`${i?.path.join('.') || 'request'}: ${i?.message ?? 'invalid'}`);
      }
      const started = performance.now();
      const response = await api.post<TranslateResponse>(endpoint, parsed.data);
      return { response, endpoint, clientMs: performance.now() - started, segments };
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = () => {
    if (!target) return setError('Choose a target language');
    if (segments.length === 0) return setError('Enter some text to translate');
    run.mutate();
  };

  const result = run.data;
  const reviewable =
    !!result &&
    source !== 'auto' &&
    result.response.results.every((r) => r.translation !== null && !r.translation.includes('\n')) &&
    result.segments.every((s) => !s.text.includes('\n'));

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="grid min-w-0 content-start gap-4">
        <SegmentInputArea
          id="pg-text"
          text={text}
          onTextChange={onTextChange}
          mode={mode}
          onModeChange={onModeChange}
          segmentCount={segments.length}
          onSubmit={submit}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={submit} disabled={run.isPending || segments.length === 0 || !target}>
            {run.isPending ? <Loader2 className="animate-spin" /> : <Languages />}
            Translate
          </Button>
          {run.isPending && <span className="text-xs text-muted-foreground">Translating {segments.length} segments…</span>}
        </div>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <div aria-live="polite" className="grid gap-3">
          {result ? (
            <>
              <RunSummary run={result} />
              <div className="flex flex-wrap gap-2">
                <CopyButton
                  value={result.response.results.map((r) => r.translation ?? '').join(mode === 'lines' ? '\n' : '\n\n')}
                  label="Copy all translations"
                  showLabel
                  variant="outline"
                />
                {reviewable && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      onReview(
                        result.segments.map((s) => s.text).join('\n'),
                        result.response.results.map((r) => r.translation ?? '').join('\n'),
                      )
                    }
                  >
                    <ClipboardCheck /> Review with AI tasks
                  </Button>
                )}
              </div>
              <SegmentResults run={result} />
            </>
          ) : (
            !run.isPending && (
              <EmptyState icon={Languages} title="Translations appear here" description="With every segment's status, validation issues, engine and timing." />
            )
          )}
        </div>
      </div>

      <aside className="grid content-start gap-4">
        <div className="grid gap-4 rounded-lg border bg-card p-4 shadow-xs">
          <FormField id="pg-engine" label="Engine">
            {(p) => <EngineChoiceSelect id={p.id} value={engine} onChange={setEngine} canUseLlm={canUseLlm} />}
          </FormField>
          <FormField
            id="pg-model"
            label="Model"
            hint={source === 'auto' ? 'With auto-detect, routing is resolved per segment after detection.' : undefined}
          >
            {(p) => (
              <ModelSelect
                id={p.id}
                engines={engines}
                engine={engine}
                value={model}
                onChange={setModel}
                candidates={candidates}
                source={source}
                target={target}
              />
            )}
          </FormField>
          <FormField id="pg-alt" label="Alternatives">
            {(p) => (
              <Select value={alternatives} onValueChange={setAlternatives}>
                <SelectTrigger id={p.id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {['0', '1', '2', '3', '4'].map((n) => (
                    <SelectItem key={n} value={n}>
                      {n === '0' ? 'None' : `${n} alternative${n === '1' ? '' : 's'}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </FormField>
          <OptionsFields idPrefix="pg" value={options} onChange={onOptionsChange} glossaries={glossaries} />
          {options.glossaryId !== NONE && (
            <FormField id="pg-gmode" label="Glossary mode" hint="Enforce keeps glossary targets in MT output; check only reports them in validation.">
              {(p) => (
                <Select value={glossaryMode} onValueChange={(v) => setGlossaryMode(v as 'enforce' | 'check')}>
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="enforce">Enforce</SelectItem>
                    <SelectItem value="check">Check only</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </FormField>
          )}
          {!isLlm && (
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="pg-cache" className="font-normal">
                Use translation cache
              </Label>
              <Switch id="pg-cache" checked={useCache} onCheckedChange={setUseCache} />
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="pg-tm" className="font-normal">
              Save to translation memory
            </Label>
            <Switch id="pg-tm" checked={saveToTm} onCheckedChange={setSaveToTm} />
          </div>
        </div>

        {isLlm && (
          <div className="grid gap-4 rounded-lg border bg-card p-4 shadow-xs">
            <p className="text-sm font-medium">AI translation</p>
            <FormField id="pg-context" label="Document context" hint="What the text is about, who reads it.">
              {(p) => <Textarea {...p} value={context} onChange={(e) => setContext(e.target.value)} className="max-h-40 min-h-16 text-xs" />}
            </FormField>
            <FormField id="pg-style" label="Style guide" hint="Added to the organization style guide.">
              {(p) => <Textarea {...p} value={styleGuide} onChange={(e) => setStyleGuide(e.target.value)} className="max-h-40 min-h-16 text-xs" />}
            </FormField>
            <FormField id="pg-instr" label="Instructions">
              {(p) => <Textarea {...p} value={instructions} onChange={(e) => setInstructions(e.target.value)} className="max-h-40 min-h-12 text-xs" />}
            </FormField>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="pg-usetm" className="font-normal">
                Use translation memory matches
              </Label>
              <Switch id="pg-usetm" checked={useTm} onCheckedChange={setUseTm} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="pg-neighbors" className="font-normal">
                Show neighbouring segments
              </Label>
              <Switch id="pg-neighbors" checked={useNeighbors} onCheckedChange={setUseNeighbors} />
            </div>
          </div>
        )}

        <div className="rounded-lg border bg-card p-4 shadow-xs">
          <p className="mb-2 flex items-center gap-2 text-sm font-medium">
            <Route className="size-4 text-muted-foreground" aria-hidden /> Routing
          </p>
          {!pairReady ? (
            <p className="text-xs text-muted-foreground">
              {source === 'auto' ? 'Choose a source language to see which engines serve the pair.' : 'Choose two different languages.'}
            </p>
          ) : pair.isPending ? (
            <Skeleton className="h-16" />
          ) : pair.isError ? (
            <p className="text-xs text-destructive">{errorMessage(pair.error)}</p>
          ) : !candidates || candidates.length === 0 ? (
            <p className="text-xs text-destructive">No available engine translates this pair{type ? ' with this engine type' : ''}.</p>
          ) : (
            <ol className="grid gap-1.5 text-xs">
              {candidates.map((c, i) => {
                const e = engines.find((x) => x.id === c.model && x.type.toLowerCase() === c.engine);
                return (
                  <li key={`${c.engine}:${c.model}`} className="flex items-center gap-1.5">
                    <span className="w-4 text-right text-muted-foreground tabular-nums">{i + 1}.</span>
                    <EngineTypeBadge engine={c.engine} />
                    <span className="min-w-0 flex-1 truncate" title={c.model}>
                      {e?.name ?? c.model}
                    </span>
                    <Badge variant={c.via === 'route' ? 'secondary' : 'muted'} title={`${familyLabel(c.family)} · ${c.source_code} → ${c.target_code}`}>
                      {c.via === 'route' ? 'route' : 'auto'}
                    </Badge>
                  </li>
                );
              })}
            </ol>
          )}
          {unavailable.length > 0 && (
            <details className="mt-3 text-xs">
              <summary className="cursor-pointer text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50">
                {unavailable.length} unavailable {unavailable.length === 1 ? 'engine' : 'engines'}
              </summary>
              <ul className="mt-1.5 grid gap-1">
                {unavailable.map((e) => (
                  <li key={`${e.type}:${e.id}`}>
                    <span className="font-medium">{e.name}</span>
                    <span className="text-muted-foreground"> · {e.unavailable_reason ?? 'unavailable'}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </aside>
    </div>
  );
}
