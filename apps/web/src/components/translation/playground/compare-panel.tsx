'use client';
import { Columns3, Loader2, Trophy, XCircle } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { translateRequest, type EngineDto, type GlossaryDto, type LanguagesResponse, type SegmentInput, type TranslateResponse } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { EmptyState } from '@/components/common/states';
import { useCan } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatMs, formatNumber } from '@/lib/format';
import type { SegmentMode } from '@/lib/translation';
import { useTranslationLanguages } from '@/lib/translation-queries';
import { EngineTypeBadge } from '../badges';
import { engineSupports, familyLabel } from '../engine-select';
import { ValidationSummary } from '../validation';
import { optionFields, OptionsFields, SegmentInputArea, type PlaygroundOptions } from './shared';

const MAX_ENGINES = 3;

type RunState =
  | { status: 'running' }
  | { status: 'done'; response: TranslateResponse; clientMs: number }
  | { status: 'error'; error: string; clientMs: number };

const keyOf = (e: EngineDto) => `${e.type}:${e.id}`;

export function ComparePanel({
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
}) {
  const canUseLlm = useCan('ai_translation:use');
  const pairReady = source !== 'auto' && !!target && source !== target;
  const pair = useTranslationLanguages({ source, target, engine: canUseLlm ? 'auto' : 'mt' }, pairReady);
  const [selected, setSelected] = useState<string[]>([]);
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  const [runSegments, setRunSegments] = useState<SegmentInput[]>([]);
  const [runKeys, setRunKeys] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const runId = useRef(0);

  const engines = all?.engines ?? [];
  const byKey = useMemo(() => new Map(engines.map((e) => [keyOf(e), e])), [engines]);

  const { options: choices, blocked } = useMemo(() => {
    const rank = new Map((pair.data?.pair?.candidates ?? []).map((c, i) => [`${c.engine.toUpperCase()}:${c.model}`, i]));
    const usable = engines.filter((e) => e.available && engineSupports(e, source, target || null));
    usable.sort((a, b) => (rank.get(keyOf(a)) ?? 99) - (rank.get(keyOf(b)) ?? 99) || a.name.localeCompare(b.name));
    return {
      options: usable.map((e) => ({ engine: e, rank: rank.get(keyOf(e)) ?? null })),
      blocked: engines.filter((e) => !e.available),
    };
  }, [engines, pair.data, source, target]);

  const toggle = (key: string, on: boolean) =>
    setSelected((s) => (on ? (s.length >= MAX_ENGINES || s.includes(key) ? s : [...s, key]) : s.filter((k) => k !== key)));

  const running = Object.values(runs).some((r) => r.status === 'running');

  const compare = () => {
    setError(null);
    if (!target) return setError('Choose a target language');
    if (segments.length === 0) return setError('Enter some text to translate');
    if (selected.length < 1) return setError('Pick up to three engines to compare');
    const id = ++runId.current;
    const keys = selected.filter((k) => byKey.has(k));
    setRunSegments(segments);
    setRunKeys(keys);
    setRuns(Object.fromEntries(keys.map((k) => [k, { status: 'running' } as RunState])));
    for (const key of keys) {
      const e = byKey.get(key)!;
      const parsed = translateRequest.safeParse({
        source_lang: source,
        target_lang: target,
        segments,
        engine: e.type === 'MT' ? 'mt' : 'llm',
        model: e.id,
        ...optionFields(options),
        // Bypass the cache so the timings compare the engines, not cache hits.
        options: { alternatives: 0, use_cache: false, save_to_tm: false },
      });
      const started = performance.now();
      const settle = (state: RunState) => {
        if (runId.current === id) setRuns((r) => ({ ...r, [key]: state }));
      };
      if (!parsed.success) {
        settle({ status: 'error', error: parsed.error.issues[0]?.message ?? 'Invalid request', clientMs: 0 });
        continue;
      }
      api
        .post<TranslateResponse>('/v1/translate', parsed.data)
        .then((response) => settle({ status: 'done', response, clientMs: performance.now() - started }))
        .catch((err: unknown) => settle({ status: 'error', error: errorMessage(err), clientMs: performance.now() - started }));
    }
  };

  const fastest = useMemo(() => {
    let best: string | null = null;
    let bestMs = Infinity;
    for (const k of runKeys) {
      const r = runs[k];
      if (r?.status === 'done' && r.response.results.every((x) => x.status === 'ok') && r.response.timings.total_ms < bestMs) {
        bestMs = r.response.timings.total_ms;
        best = k;
      }
    }
    return runKeys.length > 1 ? best : null;
  }, [runs, runKeys]);

  return (
    <div className="grid gap-6">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-4">
          <SegmentInputArea id="cmp-text" text={text} onTextChange={onTextChange} mode={mode} onModeChange={onModeChange} segmentCount={segments.length} onSubmit={compare} />
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={compare} disabled={running || segments.length === 0 || selected.length === 0 || !target}>
              {running ? <Loader2 className="animate-spin" /> : <Columns3 />}
              Compare {selected.length > 0 ? `${selected.length} ${selected.length === 1 ? 'engine' : 'engines'}` : ''}
            </Button>
            <span className="text-xs text-muted-foreground">Engines run in parallel with the cache bypassed.</span>
          </div>
          {error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <aside className="grid content-start gap-4">
          <fieldset className="grid gap-2 rounded-lg border bg-card p-4 shadow-xs">
            <legend className="sr-only">Engines to compare</legend>
            <p className="text-sm font-medium">
              Engines <span className="font-normal text-muted-foreground">({selected.length}/{MAX_ENGINES})</span>
            </p>
            {choices.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {target ? 'No available engine supports this language pair.' : 'Choose a target language first.'}
              </p>
            ) : (
              <ul className="grid gap-1.5">
                {choices.map(({ engine: e, rank }) => {
                  const k = keyOf(e);
                  const checked = selected.includes(k);
                  return (
                    <li key={k}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={checked} disabled={!checked && selected.length >= MAX_ENGINES} onCheckedChange={(c) => toggle(k, c === true)} />
                        <EngineTypeBadge engine={e.type} />
                        <span className="min-w-0 flex-1 truncate" title={e.id}>
                          {e.name}
                        </span>
                        {rank !== null && (
                          <Badge variant="secondary" title="Position in the routing order for this pair">
                            #{rank + 1}
                          </Badge>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {blocked.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50">
                  {blocked.length} unavailable
                </summary>
                <ul className="mt-1.5 grid gap-1">
                  {blocked.map((e) => (
                    <li key={keyOf(e)}>
                      <span className="font-medium">{e.name}</span>
                      <span className="text-muted-foreground"> · {e.unavailable_reason ?? 'unavailable'}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </fieldset>
          <div className="grid gap-4 rounded-lg border bg-card p-4 shadow-xs">
            <OptionsFields idPrefix="cmp" value={options} onChange={onOptionsChange} glossaries={glossaries} />
          </div>
        </aside>
      </div>

      {runKeys.length === 0 ? (
        <EmptyState icon={Columns3} title="Compare engines side by side" description="Pick up to three engines; each translates the same input in parallel." />
      ) : (
        <section aria-live="polite" className="grid gap-3">
          <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${runKeys.length}, minmax(0, 1fr))` }}>
            {runKeys.map((k) => {
              const e = byKey.get(k);
              const r = runs[k];
              const res = r?.status === 'done' ? r.response : null;
              const failed = res ? res.results.filter((x) => x.status === 'failed').length : 0;
              const cps = res && res.timings.total_ms > 0 ? (res.usage.characters / res.timings.total_ms) * 1000 : null;
              return (
                <div key={k} className="rounded-lg border bg-card p-3 shadow-xs">
                  <div className="flex items-center gap-1.5">
                    <EngineTypeBadge engine={e?.type ?? null} />
                    <span className="truncate text-sm font-medium">{e?.name ?? k}</span>
                    {fastest === k && (
                      <Badge variant="success" className="ml-auto">
                        <Trophy /> Fastest
                      </Badge>
                    )}
                  </div>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {e ? familyLabel(e.family) : ''} · {res?.model_version ? `v${res.model_version}` : (e?.version ?? '')}
                  </p>
                  {!r || r.status === 'running' ? (
                    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" /> Translating…
                    </p>
                  ) : r.status === 'error' ? (
                    <p className="mt-2 flex items-start gap-1.5 text-xs text-destructive">
                      <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {r.error}
                    </p>
                  ) : (
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                      <dt className="text-muted-foreground">Server</dt>
                      <dd className="text-right tabular-nums">{formatMs(r.response.timings.total_ms)}</dd>
                      <dt className="text-muted-foreground">Round trip</dt>
                      <dd className="text-right tabular-nums">{formatMs(r.clientMs)}</dd>
                      <dt className="text-muted-foreground">Chars / s</dt>
                      <dd className="text-right tabular-nums">{cps == null ? '—' : formatNumber(Math.round(cps))}</dd>
                      <dt className="text-muted-foreground">Failed</dt>
                      <dd className={failed ? 'text-right text-destructive tabular-nums' : 'text-right tabular-nums'}>
                        {failed} / {r.response.results.length}
                      </dd>
                    </dl>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rounded-lg border bg-card shadow-xs">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead>Source</TableHead>
                  {runKeys.map((k) => (
                    <TableHead key={k}>{byKey.get(k)?.name ?? k}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {runSegments.map((s) => (
                  <TableRow key={s.id} className="align-top">
                    <TableCell className="text-sm whitespace-pre-wrap break-words text-muted-foreground">{s.text}</TableCell>
                    {runKeys.map((k) => {
                      const r = runs[k];
                      const seg = r?.status === 'done' ? r.response.results.find((x) => x.id === s.id) : undefined;
                      return (
                        <TableCell key={k} className="text-sm whitespace-pre-wrap break-words">
                          {!r || r.status === 'running' ? (
                            <span className="text-muted-foreground">…</span>
                          ) : r.status === 'error' ? (
                            <span className="text-xs text-destructive">—</span>
                          ) : seg ? (
                            <div className="grid gap-1">
                              <span lang={target}>{seg.translation ?? ''}</span>
                              {seg.error && <span className="text-xs text-destructive">{seg.error.message}</span>}
                              {seg.validation.issues.length > 0 && <ValidationSummary validation={seg.validation} />}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}
