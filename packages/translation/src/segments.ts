import type { ValidationIssue, ValidationResult } from '@xy/shared';
import { encode, hasTranslatableText, plainText, protect, restore, splitLines, type ProtectConfig, type Protected, type RestoreResult } from './protect';

const segmenter = new Intl.Segmenter('und', { granularity: 'word' });

/** Unicode code points (what users and invoices mean by "characters"). */
export function countCharacters(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** Word count with ICU word segmentation (works for scripts without spaces, e.g. Chinese). */
export function countWords(text: string): number {
  let n = 0;
  for (const s of segmenter.segment(text)) if (s.isWordLike) n++;
  return n;
}

export interface PreparedLine {
  protected: Protected;
  /** Sentinel-encoded text sent to the engine, without leading/trailing whitespace. */
  input: string;
  lead: string;
  trail: string;
  translatable: boolean;
}

export interface PreparedSegment {
  id: string;
  text: string;
  lines: PreparedLine[];
  breaks: string[];
  spanCount: number;
  characters: number;
  words: number;
}

/**
 * Protects a segment. With `byLine` (MT engines) every line is protected and translated on its
 * own, which keeps line breaks exact; LLMs get the whole segment and line breaks are validated.
 */
export function prepareSegment(id: string, text: string, config: ProtectConfig, byLine: boolean): PreparedSegment {
  const { lines, breaks } = byLine ? splitLines(text) : { lines: [text], breaks: [] as string[] };
  const prepared = lines.map((line) => {
    const p = protect(line, config);
    const encoded = encode(p);
    const lead = /^\s*/.exec(encoded)![0];
    const trail = encoded.length > lead.length ? /\s*$/.exec(encoded)![0] : '';
    return {
      protected: p,
      input: encoded.slice(lead.length, encoded.length - trail.length),
      lead,
      trail,
      translatable: hasTranslatableText(p),
    };
  });
  return {
    id,
    text,
    lines: prepared,
    breaks,
    spanCount: prepared.reduce((n, l) => n + l.protected.spans.length, 0),
    characters: countCharacters(text),
    words: countWords(prepared.map((l) => plainText(l.protected)).join(' ')),
  };
}

/** A line with nothing to translate keeps its text, with glossary targets applied. */
export function passthroughLine(line: PreparedLine): string {
  return line.protected.tokens.map((t) => (t.type === 'text' ? t.text : (t.span.replacement ?? t.span.text))).join('');
}

export function finishLine(line: PreparedLine, output: string): RestoreResult {
  const r = restore(output.trim(), line.protected);
  return { ...r, text: line.lead + r.text + line.trail };
}

export function validationOf(
  segment: PreparedSegment,
  strategy: ValidationResult['strategy'],
  issues: ValidationIssue[],
): ValidationResult {
  return {
    valid: !issues.some((i) => i.severity === 'error'),
    strategy: segment.spanCount === 0 && strategy === 'placeholders' ? 'none' : strategy,
    protected_spans: segment.spanCount,
    issues,
  };
}
