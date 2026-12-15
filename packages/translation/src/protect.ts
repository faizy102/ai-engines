import type { ProtectionOptions, TextFormat, ValidationIssue } from '@xy/shared';
import { usesWordSpaces } from './languages';

/**
 * Segment and tag protection.
 *
 * Translation engines must never see, and so never damage, markup and code: inline XML/HTML
 * tags, XLIFF inline elements, ICU message structure, variables, format specifiers, URLs,
 * emails, escape sequences (and optionally numbers and glossary terms). The pipeline:
 *
 *  1. `protect()` finds protected spans and turns the text into a token list
 *     (text | span). Paired tags (and ICU plural/select cases) are paired by a stack.
 *  2. `encode()` writes the text with short numbered sentinels: <x1>…</x1> for a pair,
 *     <x2/> for a standalone span. Engines are told (LLMs) or trained (MT) to carry them.
 *  3. `restore()` parses the engine output, puts the original spans back and validates:
 *     every sentinel present exactly once, of the right type, properly nested, and no
 *     corrupted sentinel fragments. Any error means the output is rejected, never returned.
 *  4. `splitRuns()` is the always-valid fallback: translate only the text between spans,
 *     one run at a time, and reassemble around the untouched spans.
 *
 * Line breaks are handled one level up (`prepareSegment`): each line is protected and
 * translated on its own, so line structure is preserved exactly.
 */

export type SpanKind =
  | 'tag_open'
  | 'tag_close'
  | 'tag_self'
  | 'entity'
  | 'placeholder'
  | 'icu_open'
  | 'icu_close'
  | 'format'
  | 'url'
  | 'email'
  | 'escape'
  | 'number'
  | 'term'
  | 'glossary';

export interface Span {
  /** 1-based, in order of appearance. */
  id: number;
  /** Sentinel number. Both halves of a pair share it. */
  slot: number;
  kind: SpanKind;
  text: string;
  /** Text to restore in the translation (glossary target terms). Defaults to `text`. */
  replacement?: string;
  /** For paired spans: the partner span's id. */
  pair?: number;
  /** Lowercase tag name for tags, "icu" for ICU cases. */
  name?: string;
  /** Whitespace directly before/after the span in the source (used to tidy engine spacing). */
  wsBefore: boolean;
  wsAfter: boolean;
}

export type Token = { type: 'text'; text: string } | { type: 'span'; span: Span };

export interface Protected {
  source: string;
  tokens: Token[];
  spans: Span[];
}

export interface GlossaryTermSpec {
  source: string;
  target: string;
  doNotTranslate: boolean;
  caseSensitive: boolean;
}

export interface ProtectConfig {
  format: TextFormat;
  options: ProtectionOptions;
  /**
   * Terms replaced by spans. doNotTranslate terms restore as themselves; others restore as
   * their target term (glossary enforcement for MT engines).
   */
  glossary?: readonly GlossaryTermSpec[];
}

export const DEFAULT_PROTECTION: ProtectionOptions = {
  tags: true,
  placeholders: true,
  urls: true,
  emails: true,
  escapes: true,
  numbers: false,
  terms: [],
};

type Role = 'open' | 'close' | 'self';

interface Match {
  start: number;
  end: number;
  kind: SpanKind;
  priority: number;
  role?: Role;
  name?: string;
  replacement?: string;
  /** Pre-paired matches (ICU): a shared key. */
  pairKey?: string;
}

// ---------------------------------------------------------------- patterns

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
  // XLIFF standalone inline elements
  'x', 'bx', 'ex', 'sc', 'ec', 'ph',
]);

/** Elements whose whole content is native code, not translatable text (XLIFF 1.2, scripts). */
const NATIVE_ELEMENT_RE = /<(ph|bpt|ept|it|sub|script|style)\b[^<>]*>[\s\S]*?<\/\1\s*>/gi;
const COMMENT_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g;
const OPEN_TAG_RE =
  /<([A-Za-z_][\w:.-]*)((?:\s+[^\s=/>"'<]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const CLOSE_TAG_RE = /<\/([A-Za-z_][\w:.-]*)\s*>/g;
const ENTITY_RE = /&(?:[A-Za-z][A-Za-z0-9]{1,31}|#\d{1,7}|#[xX][0-9A-Fa-f]{1,6});/g;
const MARKUP_HINT_RE = /<\/?[A-Za-z_][\w:.-]*(\s[^<>]*)?\/?>|&(?:[A-Za-z]{2,31}|#\d{1,7}|#[xX][0-9A-Fa-f]{1,6});/;

const ICU_COMPLEX_HINT_RE = /\{\s*[A-Za-z0-9_.]+\s*,\s*(?:plural|select|selectordinal)\s*,/;
const ICU_HEAD_RE = /\{\s*([A-Za-z0-9_.]+)\s*,\s*(plural|selectordinal|select)\s*,\s*(?:offset\s*:\s*\d+\s*)?/y;
const ICU_SELECTOR_RE = /\s*(=\d+|[A-Za-z0-9_-]+)\s*\{/y;

const PLACEHOLDER_RES: Array<[RegExp, SpanKind, number]> = [
  [/\{\{\{?[^{}\n]{1,200}?\}\}\}?/g, 'placeholder', 75],
  [/\$\{[^{}\n]{1,100}\}/g, 'placeholder', 75],
  // ICU simple arguments, Python/.NET format fields: {name} {0} {} {count, number} {0:N2}
  [/\{[A-Za-z0-9_.$-]{0,60}(?:\s*,\s*[A-Za-z]+(?:\s*,\s*[^{}\n]{0,100})?)?(?::[^{}\n]{1,30})?\}/g, 'placeholder', 70],
  [/%\([A-Za-z0-9_]{1,60}\)[-#0+]*\d*(?:\.\d+)?[diouxXeEfFgGcrsa]/g, 'placeholder', 70],
  [/%\{[A-Za-z0-9_]{1,60}\}/g, 'placeholder', 70],
  // printf / Objective-C / Java: %s %d %1$s %.2f %-5d %@ %% (not "50% off")
  [/%(?:\d+\$)?[-#0+']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|L|q|j|z|t)?[diouxXeEfFgGaAcspn@](?![A-Za-z])|%%/g, 'format', 65],
  // Qt / Windows: %1 .. %99
  [/(?<![\d%])%\d{1,2}(?![\d$])/g, 'format', 64],
];

const URL_RE = /\b(?:(?:https?|ftp):\/\/|www\.)[^\s<>"'`{}|\\^]+/gi;
const EMAIL_RE = /(?:mailto:)?\b[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}\b/g;
const ESCAPE_RE = /\\(?:u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|x[0-9A-Fa-f]{2}|[nrtbfv0'"\\/])/g;
const NUMBER_RE = /(?<![\p{L}\p{N}_])[-+]?\d+(?:[.,\u00a0\u202f]\d+)*(?![\p{L}\p{N}_])/gu;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collect(re: RegExp, text: string, offset: number, build: (m: RegExpExecArray) => Omit<Match, 'start' | 'end'> | null): Match[] {
  const out: Match[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const b = build(m);
    if (b) out.push({ ...b, start: offset + m.index, end: offset + m.index + m[0].length });
  }
  return out;
}

/** Trailing punctuation is not part of a URL ("see https://x.y/z." → "https://x.y/z"). */
function trimUrl(url: string): string {
  let u = url.replace(/[.,;:!?'"]+$/, '');
  while (u.endsWith(')') && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
  return u;
}

// ---------------------------------------------------------------- ICU

let icuSeq = 0;

/** Finds the index of the "}" closing the "{" at `open` (ICU quoting is not handled). */
function matchingBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * ICU plural/select/selectordinal arguments. The argument head plus the first case opener
 * and each later case opener become icu_open spans; each case's "}" (the last one together
 * with the argument's own "}") an icu_close span. Case contents stay translatable; "#" in
 * plural cases is a placeholder. Nested arguments are handled recursively.
 */
function collectIcu(s: string, base: number, depth = 0): Match[] {
  if (depth > 5) return [];
  const out: Match[] = [];
  for (let i = s.indexOf('{'); i !== -1 && i < s.length; i = s.indexOf('{', i + 1)) {
    ICU_HEAD_RE.lastIndex = i;
    const head = ICU_HEAD_RE.exec(s);
    if (!head) continue;
    const argEnd = matchingBrace(s, i);
    if (argEnd === -1) continue;
    const isPlural = head[2] !== 'select';
    const cases: Array<{ openStart: number; openEnd: number; close: number }> = [];
    let pos = ICU_HEAD_RE.lastIndex;
    let ok = true;
    while (pos < argEnd) {
      if (/^\s*$/.test(s.slice(pos, argEnd))) break;
      ICU_SELECTOR_RE.lastIndex = pos;
      const sel = ICU_SELECTOR_RE.exec(s);
      if (!sel) {
        ok = false;
        break;
      }
      const braceAt = ICU_SELECTOR_RE.lastIndex - 1;
      const close = matchingBrace(s, braceAt);
      if (close === -1 || close > argEnd) {
        ok = false;
        break;
      }
      cases.push({ openStart: cases.length === 0 ? i : pos, openEnd: braceAt + 1, close });
      pos = close + 1;
    }
    if (!ok || cases.length === 0) continue;

    cases.forEach((c, idx) => {
      const key = `icu${++icuSeq}`;
      const last = idx === cases.length - 1;
      out.push({ start: base + c.openStart, end: base + c.openEnd, kind: 'icu_open', priority: 80, role: 'open', name: 'icu', pairKey: key });
      out.push({ start: base + c.close, end: base + (last ? argEnd + 1 : c.close + 1), kind: 'icu_close', priority: 80, role: 'close', name: 'icu', pairKey: key });
      const inner = s.slice(c.openEnd, c.close);
      out.push(...collectIcu(inner, base + c.openEnd, depth + 1));
      if (isPlural) {
        // "#" at depth 0 of the case content.
        let d = 0;
        for (let k = 0; k < inner.length; k++) {
          const ch = inner[k];
          if (ch === '{') d++;
          else if (ch === '}') d--;
          else if (ch === '#' && d === 0) {
            const at = base + c.openEnd + k;
            out.push({ start: at, end: at + 1, kind: 'placeholder', priority: 79 });
          }
        }
      }
    });
    i = argEnd;
  }
  return out;
}

// ---------------------------------------------------------------- protect

function wantsTags(format: TextFormat, text: string): boolean {
  if (format === 'text') return false;
  if (format === 'auto') return MARKUP_HINT_RE.test(text);
  return true;
}

function wantsIcu(format: TextFormat, text: string): boolean {
  if (format === 'icu') return true;
  if (format === 'auto') return ICU_COMPLEX_HINT_RE.test(text);
  return false;
}

function glossaryMatches(text: string, glossary: readonly GlossaryTermSpec[], dntTerms: readonly string[]): Match[] {
  const out: Match[] = [];
  const specs: GlossaryTermSpec[] = [
    ...glossary,
    ...dntTerms.map((t) => ({ source: t, target: t, doNotTranslate: true, caseSensitive: true })),
  ].filter((g) => g.source.trim().length > 0);
  // Longest first, so "Pro Plan" wins over "Pro".
  specs.sort((a, b) => b.source.length - a.source.length);
  for (const g of specs) {
    const body = escapeRegExp(g.source.trim());
    const pattern = usesWordSpaces(g.source) ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
    const re = new RegExp(pattern, g.caseSensitive ? 'gu' : 'giu');
    out.push(
      ...collect(re, text, 0, () => ({
        kind: g.doNotTranslate ? 'term' : 'glossary',
        priority: g.doNotTranslate ? 50 : 45,
        replacement: g.doNotTranslate ? undefined : g.target,
      })),
    );
  }
  return out;
}

function findMatches(text: string, config: ProtectConfig): Match[] {
  const o = config.options;
  const all: Match[] = [];

  if (o.tags && wantsTags(config.format, text)) {
    all.push(...collect(NATIVE_ELEMENT_RE, text, 0, () => ({ kind: 'tag_self', priority: 100, role: 'self' })));
    all.push(...collect(COMMENT_RE, text, 0, () => ({ kind: 'tag_self', priority: 100, role: 'self' })));
    all.push(
      ...collect(OPEN_TAG_RE, text, 0, (m) => {
        const name = m[1]!.toLowerCase();
        const self = m[3] === '/' || VOID_ELEMENTS.has(name);
        return { kind: self ? 'tag_self' : 'tag_open', priority: 90, role: self ? 'self' : 'open', name };
      }),
    );
    all.push(...collect(CLOSE_TAG_RE, text, 0, (m) => ({ kind: 'tag_close', priority: 90, role: 'close', name: m[1]!.toLowerCase() })));
    all.push(...collect(ENTITY_RE, text, 0, () => ({ kind: 'entity', priority: 85 })));
  }
  if (o.placeholders) {
    if (wantsIcu(config.format, text)) all.push(...collectIcu(text, 0));
    for (const [re, kind, priority] of PLACEHOLDER_RES) all.push(...collect(re, text, 0, () => ({ kind, priority })));
  }
  if (o.urls) {
    URL_RE.lastIndex = 0;
    for (let m = URL_RE.exec(text); m; m = URL_RE.exec(text)) {
      const url = trimUrl(m[0]);
      if (url.length > 4) all.push({ start: m.index, end: m.index + url.length, kind: 'url', priority: 60 });
    }
  }
  if (o.emails) all.push(...collect(EMAIL_RE, text, 0, () => ({ kind: 'email', priority: 61 })));
  if (o.escapes) all.push(...collect(ESCAPE_RE, text, 0, () => ({ kind: 'escape', priority: 55 })));
  all.push(...glossaryMatches(text, config.glossary ?? [], o.terms ?? []));
  if (o.numbers) all.push(...collect(NUMBER_RE, text, 0, () => ({ kind: 'number', priority: 40 })));
  return all;
}

/** Highest priority first, then longest; a match is kept only if it overlaps nothing kept. */
function selectMatches(all: Match[]): Match[] {
  const sorted = [...all].sort((a, b) => b.priority - a.priority || b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: Match[] = [];
  for (const m of sorted) {
    if (kept.some((k) => m.start < k.end && k.start < m.end)) continue;
    kept.push(m);
  }
  // ICU pairs must survive together.
  const keys = new Map<string, number>();
  for (const k of kept) if (k.pairKey) keys.set(k.pairKey, (keys.get(k.pairKey) ?? 0) + 1);
  return kept
    .filter((k) => !k.pairKey || keys.get(k.pairKey) === 2)
    .sort((a, b) => a.start - b.start);
}

const isWs = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

export function protect(text: string, config: ProtectConfig): Protected {
  const matches = selectMatches(findMatches(text, config));

  // Pair tags with a stack; anything unpaired becomes standalone.
  const pairOf = new Map<number, number>();
  const stack: number[] = [];
  matches.forEach((m, idx) => {
    if (m.pairKey) return;
    if (m.role === 'open') stack.push(idx);
    else if (m.role === 'close') {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (matches[stack[s]!]!.name === m.name) {
          const openIdx = stack[s]!;
          stack.length = s;
          pairOf.set(openIdx, idx);
          pairOf.set(idx, openIdx);
          break;
        }
      }
    }
  });
  const icuPartner = new Map<string, number[]>();
  matches.forEach((m, idx) => {
    if (m.pairKey) icuPartner.set(m.pairKey, [...(icuPartner.get(m.pairKey) ?? []), idx]);
  });
  for (const [a, b] of icuPartner.values()) {
    if (a !== undefined && b !== undefined) {
      pairOf.set(a, b);
      pairOf.set(b, a);
    }
  }

  const spans: Span[] = [];
  const tokens: Token[] = [];
  const spanAt = new Map<number, Span>();
  let slot = 0;
  let pos = 0;
  matches.forEach((m, idx) => {
    if (m.start > pos) tokens.push({ type: 'text', text: text.slice(pos, m.start) });
    const partner = pairOf.get(idx);
    let kind = m.kind;
    if ((kind === 'tag_open' || kind === 'tag_close') && partner === undefined) kind = 'tag_self';
    const isSecondHalf = partner !== undefined && partner < idx;
    const span: Span = {
      id: spans.length + 1,
      slot: isSecondHalf ? spanAt.get(partner)!.slot : ++slot,
      kind,
      text: text.slice(m.start, m.end),
      replacement: m.replacement,
      name: m.name,
      wsBefore: m.start > 0 && isWs(text[m.start - 1]),
      wsAfter: m.end < text.length && isWs(text[m.end]),
    };
    if (isSecondHalf) {
      const first = spanAt.get(partner)!;
      span.pair = first.id;
      first.pair = span.id;
    }
    spanAt.set(idx, span);
    spans.push(span);
    tokens.push({ type: 'span', span });
    pos = m.end;
  });
  if (pos < text.length) tokens.push({ type: 'text', text: text.slice(pos) });
  return { source: text, tokens, spans };
}

// ---------------------------------------------------------------- sentinels

function roleOf(span: Span): Role {
  if (span.pair === undefined) return 'self';
  return span.kind === 'tag_close' || span.kind === 'icu_close' ? 'close' : 'open';
}

function sentinel(span: Span): string {
  const role = roleOf(span);
  if (role === 'self') return `<x${span.slot}/>`;
  return role === 'open' ? `<x${span.slot}>` : `</x${span.slot}>`;
}

/** The text an engine sees: spans replaced by <xN>, </xN> and <xN/> sentinels. */
export function encode(p: Protected): string {
  return p.tokens.map((t) => (t.type === 'text' ? t.text : sentinel(t.span))).join('');
}

const SENTINEL_RE = /<\s*(\/?)\s*[xX]\s*(\d{1,4})\s*(\/?)\s*>/g;
const SENTINEL_FRAGMENT_RE = /<\s*\/?\s*[xX]\s*\d|[xX]\d{1,4}\s*\/?\s*>|<\s*\/?\s*[xX]\s*>/;

export interface RestoreResult {
  text: string;
  issues: ValidationIssue[];
  valid: boolean;
}

const err = (code: string, message: string, span?: string): ValidationIssue => ({ code, severity: 'error', message, span });

/**
 * Puts the protected spans back into an engine's output and validates the sentinels.
 * `valid` is false when any sentinel is missing, duplicated, unknown, of the wrong type,
 * wrongly nested, or corrupted; callers must not return such output.
 */
export function restore(output: string, p: Protected): RestoreResult {
  const bySlotRole = new Map<string, Span>();
  for (const s of p.spans) bySlotRole.set(`${s.slot}:${roleOf(s)}`, s);
  const issues: ValidationIssue[] = [];
  const seen = new Map<string, number>();
  const stack: number[] = [];
  const pieces: Array<string | Span> = [];
  let pos = 0;

  SENTINEL_RE.lastIndex = 0;
  for (let m = SENTINEL_RE.exec(output); m; m = SENTINEL_RE.exec(output)) {
    const role: Role = m[1] ? 'close' : m[3] ? 'self' : 'open';
    const slotNo = Number(m[2]);
    const key = `${slotNo}:${role}`;
    pieces.push(output.slice(pos, m.index));
    pos = m.index + m[0].length;
    const span = bySlotRole.get(key);
    if (!span) {
      const exists = p.spans.some((s) => s.slot === slotNo);
      issues.push(
        exists
          ? err('TAG_TYPE_MISMATCH', `Placeholder ${slotNo} came back as a different kind of tag`, m[0])
          : err('TAG_UNKNOWN', `The translation contains a placeholder that is not in the source (${m[0]})`, m[0]),
      );
      continue;
    }
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > 1) {
      issues.push(err('TAG_DUPLICATED', `"${span.text}" appears more than once in the translation`, span.text));
      continue;
    }
    if (role === 'open') stack.push(slotNo);
    else if (role === 'close') {
      if (stack.at(-1) === slotNo) stack.pop();
      else issues.push(err('TAG_NESTING', `"${span.text}" is closed in the wrong place (tags are not properly nested)`, span.text));
    }
    pieces.push(span);
  }
  pieces.push(output.slice(pos));

  for (const s of p.spans) {
    if (!seen.has(`${s.slot}:${roleOf(s)}`)) issues.push(err('TAG_MISSING', `"${s.text}" is missing from the translation`, s.text));
  }
  if (stack.length > 0 && !issues.some((i) => i.code === 'TAG_MISSING' || i.code === 'TAG_NESTING')) {
    issues.push(err('TAG_NESTING', 'Tags are not properly nested in the translation'));
  }
  const leftovers = pieces.filter((x): x is string => typeof x === 'string').join(' ');
  if (SENTINEL_FRAGMENT_RE.test(leftovers)) issues.push(err('TAG_CORRUPTED', 'The translation contains a damaged placeholder'));

  // A pair that wrapped words in the source must not come back empty ("<b></b>"): the engine
  // moved the formatted words out of it, and the formatting would land on nothing.
  for (const open of p.spans) {
    if (open.pair === undefined || roleOf(open) !== 'open') continue;
    const close = p.spans.find((s) => s.id === open.pair);
    if (!close) continue;
    const ti = p.tokens.findIndex((t) => t.type === 'span' && t.span.id === open.id);
    const tj = p.tokens.findIndex((t) => t.type === 'span' && t.span.id === close.id);
    if (!hasContent(p.tokens.slice(ti + 1, tj).map((t) => (t.type === 'text' ? t.text : t.span)))) continue;
    const oi = pieces.indexOf(open);
    const oj = pieces.indexOf(close);
    if (oi < 0 || oj < oi) continue; // already reported as missing or badly nested
    if (!hasContent(pieces.slice(oi + 1, oj))) issues.push(err('TAG_EMPTIED', `The words inside "${open.text}" were moved out of it`, open.text));
  }

  // Tidy spacing engines add inside tags: "<b> Welt </b>" → "<b>Welt</b>" when the source had none.
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (piece === undefined || typeof piece === 'string') continue;
    const role = roleOf(piece);
    if (role === 'open' && !piece.wsAfter && typeof pieces[i + 1] === 'string') pieces[i + 1] = (pieces[i + 1] as string).replace(/^[ \t]+/, '');
    if (role === 'close' && !piece.wsBefore && typeof pieces[i - 1] === 'string') pieces[i - 1] = (pieces[i - 1] as string).replace(/[ \t]+$/, '');
  }
  const text = pieces.map((x) => (typeof x === 'string' ? x : (x.replacement ?? x.text))).join('');
  return { text, issues, valid: issues.length === 0 };
}

// ---------------------------------------------------------------- split fallback

const HAS_LETTER = /\p{L}/u;

/** Letters, or a span that carries content (anything but a bare tag). */
function hasContent(items: ReadonlyArray<string | Span>): boolean {
  return items.some((x) => (typeof x === 'string' ? HAS_LETTER.test(x) : x.kind !== 'tag_open' && x.kind !== 'tag_close'));
}

/**
 * Fragments come back shaped like sentences ("Hello" → "Guten Tag."): drop a full stop the
 * source run did not have, and keep a capital the source run started with ("Open the" →
 * "Ouvrir le", not "ouvrir le"). A capital is never removed (German nouns).
 */
function fitRun(source: string, translated: string): string {
  let out = /[.\u3002!?\uff01\uff1f:;,]$/.test(source) ? translated : translated.replace(/(?<!\.)[.\u3002]$/, '');
  const first = /^\p{L}/u.exec(source)?.[0];
  if (first && first !== first.toLowerCase() && /^\p{Ll}/u.test(out)) out = out[0]!.toUpperCase() + out.slice(1);
  return out;
}

export interface SplitPlan {
  /** Text runs to translate (trimmed). */
  runs: string[];
  assemble(translated: readonly string[]): string;
}

/**
 * The always-valid fallback: only the text between spans is translated, run by run, and the
 * spans are put back exactly where they were. Word order across tags is lost, so this is used
 * only when the sentinel strategy fails validation.
 */
export function splitRuns(p: Protected): SplitPlan {
  const runs: string[] = [];
  const parts: Array<{ lead: string; trail: string; run: number } | string> = [];
  for (const t of p.tokens) {
    if (t.type === 'span') {
      parts.push(t.span.replacement ?? t.span.text);
      continue;
    }
    if (!HAS_LETTER.test(t.text)) {
      parts.push(t.text);
      continue;
    }
    const lead = /^\s*/.exec(t.text)![0];
    const trail = /\s*$/.exec(t.text)![0];
    runs.push(t.text.slice(lead.length, t.text.length - trail.length));
    parts.push({ lead, trail, run: runs.length - 1 });
  }
  return {
    runs,
    assemble: (translated) =>
      parts.map((x) => (typeof x === 'string' ? x : `${x.lead}${fitRun(runs[x.run]!, translated[x.run] ?? '')}${x.trail}`)).join(''),
  };
}

/** True when there is translatable text outside the spans. */
export function hasTranslatableText(p: Protected): boolean {
  return p.tokens.some((t) => t.type === 'text' && HAS_LETTER.test(t.text));
}

/** The source as plain text without markup (for word counts and LLM context). */
export function plainText(p: Protected): string {
  return p.tokens
    .map((t) => {
      if (t.type === 'text') return t.text;
      const k = t.span.kind;
      return k === 'term' || k === 'glossary' || k === 'number' ? t.span.text : ' ';
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------- lines

const LINE_BREAK_RE = /\r\n|[\n\r\u2028\u2029]/g;

export function splitLines(text: string): { lines: string[]; breaks: string[] } {
  const lines: string[] = [];
  const breaks: string[] = [];
  let pos = 0;
  LINE_BREAK_RE.lastIndex = 0;
  for (let m = LINE_BREAK_RE.exec(text); m; m = LINE_BREAK_RE.exec(text)) {
    lines.push(text.slice(pos, m.index));
    breaks.push(m[0]);
    pos = m.index + m[0].length;
  }
  lines.push(text.slice(pos));
  return { lines, breaks };
}

export function joinLines(lines: readonly string[], breaks: readonly string[]): string {
  let out = lines[0] ?? '';
  for (let i = 1; i < lines.length; i++) out += (breaks[i - 1] ?? '\n') + lines[i];
  return out;
}

// ---------------------------------------------------------------- markup comparison (QA)

function normalizeSpanText(s: Span): string {
  return s.text.replace(/\s+/g, ' ').replace(/\s*\/>$/, '/>').trim();
}

const STRUCTURAL: ReadonlySet<SpanKind> = new Set([
  'tag_open', 'tag_close', 'tag_self', 'entity', 'placeholder', 'icu_open', 'icu_close', 'format', 'url', 'email', 'escape', 'number', 'term',
]);

/**
 * Compares the markup of a source and a finished translation (no sentinels involved): used by
 * QA, post-editing and proofreading, where the text carries real tags. Reports missing,
 * extra/duplicated, changed and wrongly nested protected elements, and line-break changes.
 */
export function compareMarkup(source: string, target: string, config: ProtectConfig): ValidationIssue[] {
  const cfg: ProtectConfig = { ...config, glossary: (config.glossary ?? []).filter((g) => g.doNotTranslate) };
  const src = protect(source, cfg);
  const tgt = protect(target, { ...cfg, format: config.format === 'auto' && src.spans.some((s) => s.kind.startsWith('tag')) ? 'xml' : config.format });
  const issues: ValidationIssue[] = [];
  const count = (spans: Span[]) => {
    const m = new Map<string, number>();
    for (const s of spans) if (STRUCTURAL.has(s.kind)) m.set(normalizeSpanText(s), (m.get(normalizeSpanText(s)) ?? 0) + 1);
    return m;
  };
  const a = count(src.spans);
  const b = count(tgt.spans);
  for (const [text, n] of a) {
    const got = b.get(text) ?? 0;
    if (got < n) issues.push(err('TAG_MISSING', `"${text}" is missing from the translation`, text));
    else if (got > n) issues.push(err('TAG_DUPLICATED', `"${text}" appears more often in the translation than in the source`, text));
  }
  for (const [text] of b) {
    if (!a.has(text)) issues.push(err('TAG_UNKNOWN', `The translation contains "${text}", which is not in the source`, text));
  }
  // Paired in the source but not in the translation → broken nesting.
  const pairedNames = (p: Protected) =>
    p.spans.filter((s) => s.kind === 'tag_open' || s.kind === 'icu_open').map((s) => `${s.name}`).sort().join(',');
  if (!issues.some((i) => i.code === 'TAG_MISSING') && pairedNames(src) !== pairedNames(tgt)) {
    issues.push(err('TAG_NESTING', 'Tags that are paired in the source are not properly paired in the translation'));
  }
  const srcBreaks = splitLines(source).breaks.length;
  const tgtBreaks = splitLines(target).breaks.length;
  if (srcBreaks !== tgtBreaks) {
    issues.push(err('LINE_BREAKS_MISMATCH', `The source has ${srcBreaks} line break(s), the translation ${tgtBreaks}`));
  }
  return issues;
}
