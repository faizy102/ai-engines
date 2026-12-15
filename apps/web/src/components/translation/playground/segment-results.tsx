'use client';
import { Database } from 'lucide-react';
import type { SegmentInput, SegmentResult, TranslateResponse } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { CopyButton } from '@/components/common/copy-button';
import { formatMs, formatNumber } from '@/lib/format';
import { EngineTypeBadge, SegmentStatusBadge } from '../badges';
import { ValidationDetails } from '../validation';

export interface TranslateRun {
  response: TranslateResponse;
  endpoint: string;
  clientMs: number;
  segments: SegmentInput[];
}

/** Request-level facts: engine, model, timings and usage. */
export function RunSummary({ run }: { run: TranslateRun }) {
  const r = run.response;
  const u = r.usage;
  const cps = r.timings.total_ms > 0 ? (u.characters / r.timings.total_ms) * 1000 : null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border bg-muted/30 px-3 py-2 text-xs">
      <span className="flex items-center gap-1.5">
        <EngineTypeBadge engine={r.engine} />
        <span className="font-mono">{r.model ?? '—'}</span>
        {r.model_version && <span className="text-muted-foreground">v{r.model_version}</span>}
      </span>
      <span>
        <span className="text-muted-foreground">Server</span> <span className="tabular-nums">{formatMs(r.timings.total_ms)}</span>
        {r.timings.queue_ms > 0 && <span className="text-muted-foreground"> (queue {formatMs(r.timings.queue_ms)})</span>}
      </span>
      <span>
        <span className="text-muted-foreground">Round trip</span> <span className="tabular-nums">{formatMs(run.clientMs)}</span>
      </span>
      <span className="tabular-nums">
        {formatNumber(u.segments)} seg · {formatNumber(u.characters)} chars · {formatNumber(u.words)} words
        {cps != null && ` · ${formatNumber(Math.round(cps))} chars/s`}
      </span>
      {u.cached_segments > 0 && <span className="tabular-nums">{formatNumber(u.cached_segments)} cached</span>}
      {(u.input_tokens > 0 || u.output_tokens > 0) && (
        <span className="tabular-nums text-muted-foreground">
          {formatNumber(u.input_tokens)} in · {formatNumber(u.output_tokens)} out tokens
        </span>
      )}
      <code className="ml-auto text-muted-foreground">POST {run.endpoint}</code>
    </div>
  );
}

export function SegmentResultCard({
  result,
  source,
  primary,
}: {
  result: SegmentResult;
  source: string | undefined;
  primary: { engine: string | null; model: string | null };
}) {
  const differs = result.model && (result.model !== primary.model || result.engine !== primary.engine);
  return (
    <li className="grid gap-2 rounded-lg border bg-card p-3 shadow-xs">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono text-muted-foreground">#{result.id}</span>
        <SegmentStatusBadge status={result.status} />
        {result.cached && (
          <Badge variant="muted">
            <Database /> Cached
          </Badge>
        )}
        {result.detected_source_lang && (
          <Badge variant="outline" title="Detected source language">
            {result.detected_source_lang.code} · {(result.detected_source_lang.confidence * 100).toFixed(0)}%
          </Badge>
        )}
        {differs && (
          <span className="flex items-center gap-1 text-muted-foreground" title="Served by a different engine than the first segment (fallback or per-language routing)">
            <EngineTypeBadge engine={result.engine} /> <span className="font-mono">{result.model}</span>
            {result.model_version && <span>v{result.model_version}</span>}
          </span>
        )}
        <span className="ml-auto text-muted-foreground tabular-nums">
          {formatNumber(result.characters)} chars · {formatNumber(result.words)} words
        </span>
      </div>
      {source !== undefined && <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">{source}</p>}
      {result.translation !== null ? (
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-base whitespace-pre-wrap break-words" lang={result.target_lang}>
            {result.translation}
          </p>
          <CopyButton value={result.translation} label="Copy translation" />
        </div>
      ) : null}
      {result.error && (
        <p role="alert" className="text-sm text-destructive">
          <span className="font-mono text-xs">{result.error.code}</span>: {result.error.message}
        </p>
      )}
      {result.alternatives.length > 0 && (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Alternatives</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm">
            {result.alternatives.map((a, i) => (
              <li key={i} className="whitespace-pre-wrap break-words" lang={result.target_lang}>
                {a}
              </li>
            ))}
          </ol>
        </div>
      )}
      <ValidationDetails validation={result.validation} />
    </li>
  );
}

export function SegmentResults({ run }: { run: TranslateRun }) {
  const sources = new Map(run.segments.map((s) => [s.id, s.text]));
  const primary = { engine: run.response.engine, model: run.response.model };
  return (
    <ul className="grid gap-3">
      {run.response.results.map((r) => (
        <SegmentResultCard key={r.id} result={r} source={sources.get(r.id)} primary={primary} />
      ))}
    </ul>
  );
}
