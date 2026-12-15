'use client';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, ClipboardCheck, Loader2, SpellCheck, Tags, WandSparkles, XCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  QA_CHECKS,
  type EngineDto,
  type GlossaryDto,
  type PostEditResponse,
  type ProofreadResponse,
  type QaCheck,
  type QaResponse,
  type TerminologyResponse,
} from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Switch } from '@xy/ui/components/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Textarea } from '@xy/ui/components/textarea';
import { CopyButton } from '@/components/common/copy-button';
import { EmptyState } from '@/components/common/states';
import { useCan } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatMs, formatNumber } from '@/lib/format';
import { nonEmptyLines, QA_CHECK_LABELS } from '@/lib/translation';
import { SegmentStatusBadge, SeverityBadge } from '../badges';
import { ROUTING } from '../engine-select';
import { IssueList, ValidationDetails } from '../validation';
import { LlmSelect, optionFields, OptionsFields, type PlaygroundOptions } from './shared';

export interface BilingualText {
  source: string;
  translation: string;
}

type Usage = { input_tokens: number; output_tokens: number; duration_ms: number };

function bilingualSegments(b: BilingualText) {
  const src = nonEmptyLines(b.source);
  const tgt = nonEmptyLines(b.translation);
  return {
    segments: src.map((s, i) => ({ id: String(i + 1), source: s, translation: tgt[i] ?? '' })),
    mismatch: src.length !== tgt.length ? { source: src.length, translation: tgt.length } : null,
  };
}

function UsageLine({ model, usage }: { model: string | null; usage: Usage }) {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 rounded-md border bg-muted/30 px-3 py-2 text-xs">
      {model && <span className="font-mono">{model}</span>}
      <span className="tabular-nums">{formatMs(usage.duration_ms)}</span>
      {(usage.input_tokens > 0 || usage.output_tokens > 0) && (
        <span className="text-muted-foreground tabular-nums">
          {formatNumber(usage.input_tokens)} in · {formatNumber(usage.output_tokens)} out tokens
        </span>
      )}
    </p>
  );
}

function BilingualInput({ value, onChange, idPrefix }: { value: BilingualText; onChange: (v: BilingualText) => void; idPrefix: string }) {
  const { segments, mismatch } = bilingualSegments(value);
  return (
    <div className="grid gap-2">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-src`}>Source</Label>
          <Textarea
            id={`${idPrefix}-src`}
            value={value.source}
            onChange={(e) => onChange({ ...value, source: e.target.value })}
            className="max-h-80 min-h-32"
            placeholder="One source segment per line"
            aria-describedby={`${idPrefix}-hint`}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-tgt`}>Translation</Label>
          <Textarea
            id={`${idPrefix}-tgt`}
            value={value.translation}
            onChange={(e) => onChange({ ...value, translation: e.target.value })}
            className="max-h-80 min-h-32"
            placeholder="The translation of each line, in the same order"
            aria-describedby={`${idPrefix}-hint`}
          />
        </div>
      </div>
      <p id={`${idPrefix}-hint`} className={mismatch ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {mismatch
          ? `Line counts differ: ${mismatch.source} source and ${mismatch.translation} translated lines. Lines are paired in order.`
          : `${segments.length} ${segments.length === 1 ? 'segment' : 'segments'}, paired line by line.`}
      </p>
    </div>
  );
}

/** Layout shared by the AI task tabs: input on the left, settings on the right, results below. */
function TaskLayout({ input, settings, action, error, results }: { input: ReactNode; settings: ReactNode; action: ReactNode; error: string | null; results: ReactNode }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="grid min-w-0 content-start gap-4">
        {input}
        <div className="flex flex-wrap items-center gap-2">{action}</div>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div aria-live="polite" className="grid gap-3">
          {results}
        </div>
      </div>
      <aside className="grid content-start gap-4 rounded-lg border bg-card p-4 shadow-xs">{settings}</aside>
    </div>
  );
}

function needLanguages(source: string, target: string): string | null {
  if (source === 'auto') return 'AI tasks need an explicit source language: choose one above instead of auto-detect.';
  if (!target) return 'Choose a target language.';
  return null;
}

interface TaskProps {
  source: string;
  target: string;
  bilingual: BilingualText;
  onBilingualChange: (v: BilingualText) => void;
  options: PlaygroundOptions;
  onOptionsChange: (o: PlaygroundOptions) => void;
  glossaries: GlossaryDto[];
  engines: EngineDto[];
}

// ---------------------------------------------------------------- post-edit / proofread

function useBilingualTask<T>(kind: 'post-edit' | 'proofread', p: TaskProps, extra: () => Record<string, unknown>) {
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      setError(null);
      const langError = needLanguages(p.source, p.target);
      if (langError) throw new Error(langError);
      const { segments, mismatch } = bilingualSegments(p.bilingual);
      if (segments.length === 0) throw new Error('Enter at least one source line and its translation');
      if (mismatch) throw new Error('Every source line needs exactly one translated line');
      const response = await api.post<T>(`/v1/ai/${kind}`, {
        source_lang: p.source,
        target_lang: p.target,
        segments,
        ...optionFields(p.options),
        ...extra(),
      });
      return { response, segments };
    },
    onError: (err) => setError(errorMessage(err)),
  });
  return { run, error };
}

function StyleFields({
  idPrefix,
  model,
  onModel,
  styleGuide,
  onStyleGuide,
  p,
}: {
  idPrefix: string;
  model: string;
  onModel: (v: string) => void;
  styleGuide: string;
  onStyleGuide: (v: string) => void;
  p: TaskProps;
}) {
  return (
    <>
      <FormField id={`${idPrefix}-model`} label="Model">
        {(f) => <LlmSelect id={f.id} engines={p.engines} value={model} onChange={onModel} />}
      </FormField>
      <OptionsFields idPrefix={idPrefix} value={p.options} onChange={p.onOptionsChange} glossaries={p.glossaries} />
      <FormField id={`${idPrefix}-style`} label="Style guide" hint="Added to the organization style guide.">
        {(f) => <Textarea {...f} value={styleGuide} onChange={(e) => onStyleGuide(e.target.value)} className="max-h-40 min-h-16 text-xs" />}
      </FormField>
    </>
  );
}

export function PostEditPanel(p: TaskProps) {
  const [model, setModel] = useState(ROUTING);
  const [styleGuide, setStyleGuide] = useState('');
  const { run, error } = useBilingualTask<PostEditResponse>('post-edit', p, () => ({
    ...(model !== ROUTING ? { model } : {}),
    ...(styleGuide.trim() ? { style_guide: styleGuide.trim() } : {}),
  }));
  const data = run.data?.response;
  const sources = run.data?.segments ?? [];

  return (
    <TaskLayout
      input={<BilingualInput idPrefix="pe" value={p.bilingual} onChange={p.onBilingualChange} />}
      settings={<StyleFields idPrefix="pe" model={model} onModel={setModel} styleGuide={styleGuide} onStyleGuide={setStyleGuide} p={p} />}
      action={
        <Button onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? <Loader2 className="animate-spin" /> : <WandSparkles />} Post-edit
        </Button>
      }
      error={error}
      results={
        data ? (
          <>
            <UsageLine model={data.model} usage={data.usage} />
            <ul className="grid gap-3">
              {data.results.map((r) => {
                const before = sources.find((s) => s.id === r.id);
                return (
                  <li key={r.id} className="grid gap-2 rounded-lg border bg-card p-3 shadow-xs">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-muted-foreground">#{r.id}</span>
                      <SegmentStatusBadge status={r.status} />
                      {r.status === 'ok' && <Badge variant={r.changed ? 'accent' : 'muted'}>{r.changed ? 'Changed' : 'Unchanged'}</Badge>}
                    </div>
                    {before && <p className="text-sm text-muted-foreground">{before.source}</p>}
                    {r.changed && before && <p className="text-sm text-muted-foreground line-through decoration-destructive/60">{before.translation}</p>}
                    {r.translation !== null && (
                      <div className="flex items-start gap-2">
                        <p className="min-w-0 flex-1 text-base whitespace-pre-wrap break-words" lang={p.target}>
                          {r.translation}
                        </p>
                        <CopyButton value={r.translation} label="Copy revised translation" />
                      </div>
                    )}
                    {r.edits.length > 0 && (
                      <ul className="grid gap-1 rounded-md bg-muted/40 p-2 text-xs">
                        {r.edits.map((e, i) => (
                          <li key={i}>
                            <span className="text-destructive line-through">{e.original}</span> → <span className="font-medium">{e.revised}</span>
                            <span className="text-muted-foreground"> · {e.reason}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {r.error && <p className="text-sm text-destructive">{r.error.message}</p>}
                    <ValidationDetails validation={r.validation} />
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          !run.isPending && <EmptyState icon={WandSparkles} title="Post-edit machine translations" description="An LLM improves fluency and accuracy while markup and placeholders stay validated." />
        )
      }
    />
  );
}

export function ProofreadPanel(p: TaskProps) {
  const [model, setModel] = useState(ROUTING);
  const [styleGuide, setStyleGuide] = useState('');
  const { run, error } = useBilingualTask<ProofreadResponse>('proofread', p, () => ({
    ...(model !== ROUTING ? { model } : {}),
    ...(styleGuide.trim() ? { style_guide: styleGuide.trim() } : {}),
  }));
  const data = run.data?.response;
  const reviewed = new Map((run.data?.segments ?? []).map((s) => [s.id, s]));

  return (
    <TaskLayout
      input={<BilingualInput idPrefix="pr" value={p.bilingual} onChange={p.onBilingualChange} />}
      settings={<StyleFields idPrefix="pr" model={model} onModel={setModel} styleGuide={styleGuide} onStyleGuide={setStyleGuide} p={p} />}
      action={
        <Button onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? <Loader2 className="animate-spin" /> : <SpellCheck />} Proofread
        </Button>
      }
      error={error}
      results={
        data ? (
          <>
            <UsageLine model={data.model} usage={data.usage} />
            <ul className="grid gap-3">
              {data.results.map((r) => (
                <li key={r.id} className="grid gap-2 rounded-lg border bg-card p-3 shadow-xs">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-muted-foreground">#{r.id}</span>
                    <SegmentStatusBadge status={r.status} />
                    {r.status === 'ok' && (
                      <Badge variant={r.issues.length ? 'warning' : 'success'}>
                        {r.issues.length ? `${r.issues.length} ${r.issues.length === 1 ? 'issue' : 'issues'}` : 'No issues'}
                      </Badge>
                    )}
                  </div>
                  {reviewed.has(r.id) && <p className="text-sm text-muted-foreground">{reviewed.get(r.id)?.source}</p>}
                  {r.corrected !== null && r.corrected !== reviewed.get(r.id)?.translation && (
                    <p className="text-sm text-muted-foreground line-through decoration-destructive/60">{reviewed.get(r.id)?.translation}</p>
                  )}
                  {r.corrected !== null && (
                    <div className="flex items-start gap-2">
                      <p className="min-w-0 flex-1 text-base whitespace-pre-wrap break-words" lang={p.target}>
                        {r.corrected}
                      </p>
                      <CopyButton value={r.corrected} label="Copy corrected translation" />
                    </div>
                  )}
                  {r.issues.length > 0 && (
                    <ul className="grid gap-1.5">
                      {r.issues.map((i, idx) => (
                        <li key={idx} className="flex flex-wrap items-start gap-2 text-xs">
                          <SeverityBadge severity={i.severity} />
                          <Badge variant="outline" className="capitalize">
                            {i.type}
                          </Badge>
                          <span className="min-w-0 flex-1 pt-0.5">
                            {i.description}
                            {i.suggestion && (
                              <>
                                {' '}
                                <span className="text-muted-foreground">Suggestion:</span> <span className="font-medium">{i.suggestion}</span>
                              </>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {r.error && <p className="text-sm text-destructive">{r.error.message}</p>}
                  <ValidationDetails validation={r.validation} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          !run.isPending && <EmptyState icon={SpellCheck} title="Proofread translations" description="Categorized issues (accuracy, grammar, terminology, style…) and a corrected version." />
        )
      }
    />
  );
}

// ---------------------------------------------------------------- QA

export function QaPanel(p: TaskProps) {
  const canUseLlm = useCan('ai_translation:use');
  const [checks, setChecks] = useState<QaCheck[]>([...QA_CHECKS]);
  const [maxRatio, setMaxRatio] = useState('3');
  const [maxLength, setMaxLength] = useState('');
  const [llmReview, setLlmReview] = useState(false);
  const [model, setModel] = useState(ROUTING);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: async () => {
      setError(null);
      const langError = needLanguages(p.source, p.target);
      if (langError) throw new Error(langError);
      const { segments, mismatch } = bilingualSegments(p.bilingual);
      if (segments.length === 0) throw new Error('Enter at least one source line and its translation');
      if (mismatch) throw new Error('Every source line needs exactly one translated line');
      if (checks.length === 0) throw new Error('Select at least one check');
      const response = await api.post<QaResponse>('/v1/ai/qa', {
        source_lang: p.source,
        target_lang: p.target,
        segments,
        ...optionFields(p.options, { formality: false, domain: false }),
        checks,
        max_length_ratio: Number(maxRatio) || 3,
        ...(maxLength.trim() ? { max_length: Number(maxLength) } : {}),
        llm_review: llmReview && canUseLlm,
        ...(llmReview && model !== ROUTING ? { model } : {}),
      });
      return { response, segments };
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const data = run.data?.response;
  const reviewed = new Map((run.data?.segments ?? []).map((s) => [s.id, s]));

  return (
    <TaskLayout
      input={<BilingualInput idPrefix="qa" value={p.bilingual} onChange={p.onBilingualChange} />}
      settings={
        <>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Checks</legend>
            {QA_CHECKS.map((c) => (
              <label key={c} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={checks.includes(c)}
                  onCheckedChange={(on) => setChecks((s) => (on === true ? [...s, c] : s.filter((x) => x !== c)))}
                />
                {QA_CHECK_LABELS[c] ?? c}
              </label>
            ))}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="qa-ratio" label="Max length ratio" hint="Target ÷ source, 1–10.">
              {(f) => <Input {...f} type="number" min={1} max={10} step={0.5} value={maxRatio} onChange={(e) => setMaxRatio(e.target.value)} />}
            </FormField>
            <FormField id="qa-max" label="Max length" hint="Characters.">
              {(f) => <Input {...f} type="number" min={1} value={maxLength} onChange={(e) => setMaxLength(e.target.value)} placeholder="None" />}
            </FormField>
          </div>
          <OptionsFields idPrefix="qa" value={p.options} onChange={p.onOptionsChange} glossaries={p.glossaries} show={{ formality: false, domain: false }} />
          <div className="flex items-start justify-between gap-3 rounded-md border p-3">
            <div>
              <Label htmlFor="qa-llm">LLM quality review</Label>
              <p className="text-xs text-muted-foreground">
                {canUseLlm ? 'Adds an MQM-style score and error list from an LLM.' : 'Needs AI translation access.'}
              </p>
            </div>
            <Switch id="qa-llm" checked={llmReview && canUseLlm} onCheckedChange={setLlmReview} disabled={!canUseLlm} />
          </div>
          {llmReview && canUseLlm && (
            <FormField id="qa-model" label="Review model">
              {(f) => <LlmSelect id={f.id} engines={p.engines} value={model} onChange={setModel} />}
            </FormField>
          )}
        </>
      }
      action={
        <Button onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? <Loader2 className="animate-spin" /> : <ClipboardCheck />} Run QA
        </Button>
      }
      error={error}
      results={
        data ? (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border bg-muted/30 px-3 py-2 text-xs">
              <span className="tabular-nums">
                <span className="font-semibold">{data.summary.passed}</span> of {data.summary.segments} passed
              </span>
              <span className={data.summary.errors ? 'text-destructive tabular-nums' : 'tabular-nums'}>{data.summary.errors} errors</span>
              <span className={data.summary.warnings ? 'text-warning tabular-nums' : 'tabular-nums'}>{data.summary.warnings} warnings</span>
              {data.model && <span className="font-mono">{data.model}</span>}
              <span className="tabular-nums text-muted-foreground">{formatMs(data.usage.duration_ms)}</span>
            </div>
            <ul className="grid gap-3">
              {data.results.map((r) => (
                <li key={r.id} className="grid gap-2 rounded-lg border bg-card p-3 shadow-xs">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-muted-foreground">#{r.id}</span>
                    {r.passed ? (
                      <Badge variant="success">
                        <CheckCircle2 /> Passed
                      </Badge>
                    ) : (
                      <Badge variant="destructive">
                        <XCircle /> Issues found
                      </Badge>
                    )}
                    {r.llm_review && (
                      <Badge variant={r.llm_review.score >= 90 ? 'success' : r.llm_review.score >= 70 ? 'warning' : 'destructive'} title="LLM quality score (0–100)">
                        Score {Math.round(r.llm_review.score)}
                      </Badge>
                    )}
                  </div>
                  {reviewed.has(r.id) && (
                    <div className="grid gap-0.5 text-sm">
                      <p className="text-muted-foreground">{reviewed.get(r.id)?.source}</p>
                      <p lang={p.target}>{reviewed.get(r.id)?.translation}</p>
                    </div>
                  )}
                  <IssueList issues={r.issues} />
                  {r.llm_review && r.llm_review.errors.length > 0 && (
                    <div>
                      <p className="mb-1 text-xs font-medium text-muted-foreground">LLM review</p>
                      <ul className="grid gap-1.5">
                        {r.llm_review.errors.map((e, i) => (
                          <li key={i} className="flex flex-wrap items-start gap-2 text-xs">
                            <SeverityBadge severity={e.severity} />
                            <Badge variant="outline" className="capitalize">
                              {e.category}
                            </Badge>
                            <span className="min-w-0 flex-1 pt-0.5">
                              {e.span && <code className="mr-1 rounded bg-muted px-1">{e.span}</code>}
                              {e.comment}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {r.llm_error && <p className="text-xs text-destructive">LLM review failed: {r.llm_error.message}</p>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          !run.isPending && (
            <EmptyState icon={ClipboardCheck} title="Check translation quality" description="Deterministic checks for tags, numbers, glossary terms and length, with an optional LLM review." />
          )
        )
      }
    />
  );
}

// ---------------------------------------------------------------- terminology

export function TerminologyPanel({
  source,
  target,
  text,
  onTextChange,
  options,
  engines,
}: {
  source: string;
  target: string;
  text: string;
  onTextChange: (v: string) => void;
  options: PlaygroundOptions;
  engines: EngineDto[];
}) {
  const [maxTerms, setMaxTerms] = useState('30');
  const [withTranslations, setWithTranslations] = useState(true);
  const [model, setModel] = useState(ROUTING);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: async () => {
      setError(null);
      if (source === 'auto') throw new Error('Terminology extraction needs an explicit source language: choose one above.');
      const texts = nonEmptyLines(text);
      if (texts.length === 0) throw new Error('Enter some text');
      if (texts.length > 100) throw new Error('At most 100 lines per request');
      return api.post<TerminologyResponse>('/v1/ai/terminology', {
        source_lang: source,
        ...(withTranslations && target ? { target_lang: target } : {}),
        texts,
        max_terms: Math.min(200, Math.max(1, Number(maxTerms) || 30)),
        ...(options.domain.trim() ? { domain: options.domain.trim() } : {}),
        ...(model !== ROUTING ? { model } : {}),
      });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const data = run.data;

  return (
    <TaskLayout
      input={
        <div className="grid gap-1.5">
          <Label htmlFor="term-text">Texts</Label>
          <Textarea
            id="term-text"
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            className="max-h-96 min-h-36"
            placeholder="Paste source content, one paragraph or segment per line"
            aria-describedby="term-hint"
          />
          <p id="term-hint" className="text-xs text-muted-foreground">
            Shares the source text of the Translate tab. Up to 100 lines.
          </p>
        </div>
      }
      settings={
        <>
          <FormField id="term-model" label="Model">
            {(f) => <LlmSelect id={f.id} engines={engines} value={model} onChange={setModel} />}
          </FormField>
          <FormField id="term-max" label="Max terms" hint="1–200.">
            {(f) => <Input {...f} type="number" min={1} max={200} value={maxTerms} onChange={(e) => setMaxTerms(e.target.value)} />}
          </FormField>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="term-tr" className="font-normal">
              Suggest translations{target ? ` (${target})` : ''}
            </Label>
            <Switch id="term-tr" checked={withTranslations} onCheckedChange={setWithTranslations} disabled={!target} />
          </div>
          <p className="text-xs text-muted-foreground">The domain from the other tabs is passed along when set.</p>
        </>
      }
      action={
        <Button onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? <Loader2 className="animate-spin" /> : <Tags />} Extract terms
        </Button>
      }
      error={error}
      results={
        data ? (
          <>
            <UsageLine model={data.model} usage={data.usage} />
            {data.terms.length === 0 ? (
              <p className="text-sm text-muted-foreground">No key terms found.</p>
            ) : (
              <div className="rounded-lg border bg-card shadow-xs">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Term</TableHead>
                      <TableHead>Translation</TableHead>
                      <TableHead>Definition</TableHead>
                      <TableHead className="text-right">Frequency</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.terms.map((t) => (
                      <TableRow key={t.term} className="align-top">
                        <TableCell className="font-medium">{t.term}</TableCell>
                        <TableCell lang={target || undefined}>{t.translation ?? <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="max-w-96 text-sm whitespace-normal text-muted-foreground">{t.definition ?? '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">{t.frequency}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        ) : (
          !run.isPending && <EmptyState icon={Tags} title="Extract key terminology" description="Find the terms that matter, with suggested translations, as a starting point for a glossary." />
        )
      }
    />
  );
}
