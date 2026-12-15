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

const sentenceSegmenters = new Map<string, Intl.Segmenter>();

function sentenceSegmenter(locale: string): Intl.Segmenter {
  let s = sentenceSegmenters.get(locale);
  if (!s) {
    try {
      s = new Intl.Segmenter(locale, { granularity: 'sentence' });
    } catch {
      s = new Intl.Segmenter('und', { granularity: 'sentence' });
    }
    sentenceSegmenters.set(locale, s);
  }
  return s;
}

/** A sentence with fewer words is kept with the next one ("Dr.", "No. 5", "Hi."). */
const MIN_SENTENCE_WORDS = 3;

const wordsIn = (raw: string) => countWords(raw.replace(/<[^>]*>/g, ' '));

/**
 * Splits one line into sentences. MT models are trained on single sentences: given several,
 * they tend to drop some, and the translation service cuts inputs at its token limit. Cuts are
 * only made inside plain text and never inside an ICU message; a tag pair that spans a cut
 * becomes two standalone spans. Returns the sentences and the whitespace between them.
 */
export function splitSentences(line: string, config: ProtectConfig, locale: string): { pieces: string[]; seps: string[] } {
  const p = protect(line, config);
  // Segment the whole line with every span masked by letters of the same length, so boundaries
  // next to tags are found too; then keep only cuts outside spans and outside ICU messages.
  let masked = '';
  const blocked: Array<[number, number]> = [];
  let icuStart = -1;
  let icuDepth = 0;
  for (const t of p.tokens) {
    if (t.type === 'text') {
      masked += t.text;
      continue;
    }
    const start = masked.length;
    masked += 'X'.repeat(t.span.text.length);
    const icu = t.span.kind === 'icu_open' || t.span.kind === 'icu_close';
    // ICU spans block their edges too: between "}" and " other {" the depth is briefly 0.
    blocked.push(icu ? [start - 1, masked.length + 1] : [start, masked.length]);
    if (t.span.kind === 'icu_open' && icuDepth++ === 0) icuStart = start;
    else if (t.span.kind === 'icu_close' && icuDepth > 0 && --icuDepth === 0) blocked.push([icuStart, masked.length]);
  }
  if (masked.length !== line.length) return { pieces: [line], seps: [] };
  if (icuDepth > 0) blocked.push([icuStart, masked.length]);
  const cuts: number[] = [];
  for (const s of sentenceSegmenter(locale).segment(masked)) {
    if (s.index > 0 && !blocked.some(([a, b]) => s.index > a && s.index < b)) cuts.push(s.index);
  }
  if (cuts.length === 0) return { pieces: [line], seps: [] };

  const raw: string[] = [];
  let start = 0;
  for (const c of cuts) {
    raw.push(line.slice(start, c));
    start = c;
  }
  raw.push(line.slice(start));

  const merged: string[] = [];
  let carry = '';
  raw.forEach((r, i) => {
    const text = carry + r;
    if (i < raw.length - 1 && wordsIn(text) < MIN_SENTENCE_WORDS) carry = text;
    else {
      merged.push(text);
      carry = '';
    }
  });
  if (merged.length > 1 && wordsIn(merged[merged.length - 1]!) < MIN_SENTENCE_WORDS) {
    const last = merged.pop()!;
    merged[merged.length - 1] += last;
  }

  const pieces: string[] = [];
  const seps: string[] = [];
  merged.forEach((m, i) => {
    if (i === merged.length - 1) {
      pieces.push(m);
      return;
    }
    const ws = /\s*$/.exec(m)![0];
    pieces.push(m.slice(0, m.length - ws.length));
    seps.push(ws);
  });
  return { pieces, seps };
}

/**
 * Protects a segment. With `byLine` (MT engines) every line is protected and translated on its
 * own, which keeps line breaks exact; LLMs get the whole segment and line breaks are validated.
 * With `sentenceLocale` as well, lines are further split into sentences (see `splitSentences`);
 * the whitespace between sentences is kept in `breaks` like a line break.
 */
export function prepareSegment(id: string, text: string, config: ProtectConfig, byLine: boolean, sentenceLocale?: string): PreparedSegment {
  let { lines, breaks } = byLine ? splitLines(text) : { lines: [text], breaks: [] as string[] };
  if (byLine && sentenceLocale) {
    const pieces: string[] = [];
    const seps: string[] = [];
    lines.forEach((line, i) => {
      const split = splitSentences(line, config, sentenceLocale);
      split.pieces.forEach((piece, k) => {
        if (pieces.length > 0) seps.push(k === 0 ? breaks[i - 1]! : split.seps[k - 1]!);
        pieces.push(piece);
      });
    });
    lines = pieces;
    breaks = seps;
  }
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
