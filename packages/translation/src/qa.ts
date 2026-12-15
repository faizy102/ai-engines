import type { QaCheck, QaIssue } from '@xy/shared';
import { usesWordSpaces } from './languages';
import { compareMarkup, type GlossaryTermSpec, type ProtectConfig } from './protect';

/**
 * Deterministic translation QA. These checks run on every MT/LLM result (as warnings) and on
 * client-supplied translations through POST /v1/ai/qa. They flag likely problems; only tag,
 * empty and hard-length violations are errors.
 */

export interface QaInput {
  source: string;
  target: string;
  sourceLang: string;
  targetLang: string;
  glossary: readonly GlossaryTermSpec[];
  protect: ProtectConfig;
  checks?: readonly QaCheck[];
  maxLengthRatio?: number;
  maxLength?: number;
}

const issue = (check: QaCheck, code: string, severity: QaIssue['severity'], message: string): QaIssue => ({ check, code, severity, message });

const NUM_RE = /\d+(?:[.,\u00a0\u202f ]\d+)*/g;

/** Digits only, so 1,234.5 / 1.234,5 / 1 234,5 compare equal. */
function numbers(text: string): string[] {
  return [...text.matchAll(NUM_RE)].map((m) => m[0].replace(/\D/g, '')).filter(Boolean);
}

function termPresent(text: string, term: string, caseSensitive: boolean): boolean {
  const body = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!body) return true;
  const pattern = usesWordSpaces(term) ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  return new RegExp(pattern, caseSensitive ? 'u' : 'iu').test(text);
}

const END_PUNCT: Record<string, string> = {
  '.': '.', '。': '.', '．': '.', '।': '.', '۔': '.',
  '!': '!', '！': '!', '¡': '!',
  '?': '?', '？': '?', '؟': '?', '¿': '?',
  ':': ':', '：': ':',
  '…': '…',
};

function endPunct(text: string): string | null {
  const t = text.trimEnd().replace(/["'”’»)\]]+$/, '');
  const last = [...t].at(-1);
  return last ? (END_PUNCT[last] ?? null) : null;
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export function runQaChecks(input: QaInput): QaIssue[] {
  const checks = new Set<QaCheck>(input.checks ?? ['tags', 'numbers', 'glossary', 'length', 'untranslated', 'empty', 'whitespace', 'punctuation']);
  const { source, target } = input;
  const out: QaIssue[] = [];
  const sourceHasText = /\p{L}/u.test(source);

  if (checks.has('empty') && source.trim() && !target.trim()) {
    out.push(issue('empty', 'EMPTY_TRANSLATION', 'error', 'The translation is empty'));
    return out;
  }

  if (checks.has('tags')) {
    for (const i of compareMarkup(source, target, input.protect)) out.push({ check: 'tags', code: i.code, severity: i.severity, message: i.message });
  }

  if (checks.has('numbers')) {
    const a = numbers(source);
    const b = numbers(target);
    const remaining = [...b];
    const missing: string[] = [];
    for (const n of a) {
      const idx = remaining.indexOf(n);
      if (idx === -1) missing.push(n);
      else remaining.splice(idx, 1);
    }
    if (missing.length) out.push(issue('numbers', 'NUMBER_MISSING', 'warning', `Number(s) not found in the translation: ${missing.join(', ')}`));
    if (remaining.length) out.push(issue('numbers', 'NUMBER_ADDED', 'warning', `Number(s) not in the source: ${remaining.join(', ')}`));
  }

  if (checks.has('glossary')) {
    for (const g of input.glossary) {
      if (!termPresent(source, g.source, g.caseSensitive)) continue;
      if (g.doNotTranslate) {
        if (!termPresent(target, g.source, true)) {
          out.push(issue('glossary', 'GLOSSARY_DNT_VIOLATED', 'error', `"${g.source}" must stay untranslated`));
        }
      } else if (g.target && !termPresent(target, g.target, g.caseSensitive)) {
        out.push(issue('glossary', 'GLOSSARY_TERM_MISSING', 'warning', `Expected the glossary term "${g.target}" for "${g.source}"`));
      }
    }
  }

  if (checks.has('length')) {
    const sl = [...source].length;
    const tl = [...target].length;
    if (input.maxLength && tl > input.maxLength) {
      out.push(issue('length', 'LENGTH_EXCEEDED', 'error', `The translation has ${tl} characters (limit ${input.maxLength})`));
    }
    const ratio = input.maxLengthRatio ?? 3;
    if (sl >= 10 && tl > 0 && (tl / sl > ratio || sl / tl > ratio)) {
      out.push(issue('length', 'LENGTH_RATIO', 'warning', `Unusual length: ${tl} characters for a ${sl}-character source`));
    }
  }

  if (checks.has('untranslated') && sourceHasText && input.sourceLang.split('-')[0] !== input.targetLang.split('-')[0]) {
    if (normalize(source) === normalize(target) && /\p{L}{3,}/u.test(source)) {
      out.push(issue('untranslated', 'UNTRANSLATED', 'warning', 'The translation is identical to the source'));
    }
  }

  if (checks.has('whitespace')) {
    const lead = (s: string) => /^\s*/.exec(s)![0];
    const trail = (s: string) => /\s*$/.exec(s)![0];
    if (lead(source) !== lead(target) || trail(source) !== trail(target)) {
      out.push(issue('whitespace', 'WHITESPACE_MISMATCH', 'info', 'Leading or trailing whitespace differs from the source'));
    }
    if (/\S {2,}\S/.test(target) && !/\S {2,}\S/.test(source)) {
      out.push(issue('whitespace', 'DOUBLE_SPACE', 'info', 'The translation contains double spaces'));
    }
  }

  if (checks.has('punctuation') && sourceHasText) {
    const a = endPunct(source);
    const b = endPunct(target);
    if (a !== b && !(a === null && b === '.')) {
      out.push(issue('punctuation', 'PUNCTUATION_MISMATCH', 'info', `Ending punctuation differs (${a ?? 'none'} vs ${b ?? 'none'})`));
    }
  }

  return out;
}

/** Checks run automatically on engine output (tags are validated separately, by sentinels). */
export const AUTO_CHECKS: readonly QaCheck[] = ['numbers', 'glossary', 'untranslated', 'empty', 'length'];
