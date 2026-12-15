/**
 * Language codes.
 *
 * Clients send BCP-47 codes in any common spelling (en_US, pt-br, iw, zh-TW, deu). We
 * canonicalize them with the platform's ICU data (Intl.getCanonicalLocales, which also maps
 * deprecated and three-letter codes: iw→he, deu→de, tl→fil) and then derive an ordered list of
 * *candidate* codes to match against what each engine supports.
 *
 * Engines report canonical codes: lowercase ISO 639-1 where one exists, else ISO 639-3, plus a
 * Titlecase script subtag only when needed to tell variants apart (zh = Simplified/default
 * Chinese, zh-Hant = Traditional).
 *
 * Matching rules:
 *  - A region can always be dropped (pt-BR → pt, en-GB → en).
 *  - A script can be dropped only when it is the language's default script (zh-Hans → zh), and
 *    for *source* languages (a model reads both scripts). A Traditional Chinese *target* never
 *    falls back to Simplified, and sr-Latn never falls back to Cyrillic sr.
 */

export class InvalidLanguageError extends Error {
  constructor(readonly code: string) {
    super(`"${code}" is not a valid language code`);
    this.name = 'InvalidLanguageError';
  }
}

export interface NormalizedLanguage {
  /** What the client sent. */
  input: string;
  /** Canonical BCP-47 form, e.g. "pt-BR", "zh-Hant-TW", "he". */
  code: string;
  /** Primary language subtag. */
  language: string;
  /** English display name. */
  name: string;
  /** Codes to try when this is the source language, most specific first. */
  sourceCandidates: string[];
  /** Codes to try when this is the target language, most specific first. */
  targetCandidates: string[];
}

/** Equivalent codes engines use for the same language. */
const ALIASES: Record<string, string[]> = {
  fil: ['tl'],
  tl: ['fil'],
  nb: ['no'],
  nn: ['no'],
  no: ['nb'],
  he: ['iw'],
  id: ['in'],
  yi: ['ji'],
  jv: ['jw'],
  nso: ['ns'],
  ms: ['zsm'],
  fa: ['pes'],
  sw: ['swh'],
  ar: ['arb'],
  et: ['ekk'],
  lv: ['lvs'],
  uz: ['uzn'],
  zh: ['cmn'],
};

const displayNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' });

export function languageName(code: string): string {
  try {
    const name = displayNames.of(code);
    return name && name !== code ? name : code;
  } catch {
    return code;
  }
}

function canonical(raw: string): string {
  const cleaned = raw.trim().replace(/_/g, '-');
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(cleaned)) throw new InvalidLanguageError(raw);
  try {
    const [c] = Intl.getCanonicalLocales(cleaned);
    if (!c || c === 'und') throw new InvalidLanguageError(raw);
    return c;
  } catch (err) {
    if (err instanceof InvalidLanguageError) throw err;
    throw new InvalidLanguageError(raw);
  }
}

function scriptOf(locale: Intl.Locale): string | undefined {
  return locale.script ?? locale.maximize().script;
}

function defaultScript(language: string): string | undefined {
  return new Intl.Locale(language).maximize().script;
}

function withAliases(codes: string[]): string[] {
  const out: string[] = [];
  for (const c of codes) {
    if (!out.includes(c)) out.push(c);
    for (const a of ALIASES[c] ?? []) if (!out.includes(a)) out.push(a);
  }
  return out;
}

export function normalizeLanguage(raw: string): NormalizedLanguage {
  const code = canonical(raw);
  const locale = new Intl.Locale(code);
  const language = locale.language;
  const script = scriptOf(locale);
  const def = defaultScript(language);
  const nonDefaultScript = script && def && script !== def ? script : null;

  const target = [code];
  if (nonDefaultScript) target.push(`${language}-${nonDefaultScript}`);
  else target.push(language);

  const source = [code];
  if (nonDefaultScript) source.push(`${language}-${nonDefaultScript}`);
  source.push(language);

  return {
    input: raw,
    code,
    language,
    name: languageName(nonDefaultScript ? `${language}-${nonDefaultScript}` : code),
    sourceCandidates: withAliases(source),
    targetCandidates: withAliases(target),
  };
}

/** Like normalizeLanguage but returns null instead of throwing. */
export function tryNormalizeLanguage(raw: string | null | undefined): NormalizedLanguage | null {
  if (!raw) return null;
  try {
    return normalizeLanguage(raw);
  } catch {
    return null;
  }
}

/** First candidate the engine supports, or null. */
export function matchLanguage(candidates: readonly string[], supported: ReadonlySet<string>): string | null {
  for (const c of candidates) if (supported.has(c)) return c;
  return null;
}

/** Normalizes an engine-reported code list, dropping anything unparseable. */
export function canonicalList(codes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const c of codes) {
    try {
      out.add(canonical(c));
    } catch {
      /* skip */
    }
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// Default language lists
// ---------------------------------------------------------------------------

/**
 * Languages offered for LLM translation engines unless a super admin changes the platform list.
 * Deliberately conservative: languages that mainstream multilingual LLMs handle reasonably.
 * This is a configuration default, not a quality claim; evaluate each pair before relying on it.
 */
export const DEFAULT_LLM_LANGUAGES = [
  'af', 'am', 'ar', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'eu',
  'fa', 'fi', 'fil', 'fr', 'ga', 'gl', 'gu', 'ha', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'ig', 'is', 'it', 'ja',
  'jv', 'ka', 'kk', 'km', 'kn', 'ko', 'ky', 'lo', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'my', 'ne', 'nl',
  'no', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'si', 'sk', 'sl', 'so', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'tg',
  'th', 'tr', 'uk', 'ur', 'uz', 'vi', 'xh', 'yo', 'zh', 'zh-Hant', 'zu',
] as const;

/**
 * Base language codes listed for TranslateGemma on its Ollama model page (161 codes; Google
 * reports evaluation on 55 core languages). Locale variants are matched through the candidates.
 */
export const TRANSLATEGEMMA_LANGUAGES = [
  'aa', 'ab', 'af', 'ak', 'am', 'an', 'ar', 'as', 'az', 'ba', 'be', 'bg', 'bm', 'bn', 'bo', 'br', 'bs', 'ca',
  'ce', 'co', 'cs', 'cv', 'cy', 'da', 'de', 'dv', 'dz', 'ee', 'el', 'en', 'eo', 'es', 'et', 'eu', 'fa', 'ff',
  'fi', 'fil', 'fo', 'fr', 'fy', 'ga', 'gd', 'gl', 'gn', 'gu', 'gv', 'ha', 'he', 'hi', 'hr', 'ht', 'hu', 'hy',
  'ia', 'id', 'ie', 'ig', 'ii', 'ik', 'io', 'is', 'it', 'iu', 'ja', 'jv', 'ka', 'ki', 'kk', 'kl', 'km', 'kn',
  'ko', 'ks', 'ku', 'kw', 'ky', 'la', 'lb', 'lg', 'ln', 'lo', 'lt', 'lu', 'lv', 'mg', 'mi', 'mk', 'ml', 'mn',
  'mr', 'ms', 'mt', 'my', 'nb', 'nd', 'ne', 'nl', 'nn', 'no', 'nr', 'nv', 'ny', 'oc', 'om', 'or', 'os', 'pa',
  'pl', 'ps', 'pt', 'qu', 'rm', 'rn', 'ro', 'ru', 'rw', 'sa', 'sc', 'sd', 'se', 'sg', 'si', 'sk', 'sl', 'sn',
  'so', 'sq', 'sr', 'ss', 'st', 'su', 'sv', 'sw', 'ta', 'te', 'tg', 'th', 'ti', 'tk', 'tl', 'tn', 'to', 'tr',
  'ts', 'tt', 'ug', 'uk', 'ur', 'uz', 've', 'vi', 'vo', 'wa', 'wo', 'xh', 'yi', 'yo', 'za', 'zh', 'zh-Hant',
  'zu',
] as const;

/** Scripts written without spaces between words: glossary matching cannot use word boundaries. */
const NO_SPACE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;

export function usesWordSpaces(text: string): boolean {
  return !NO_SPACE_SCRIPT.test(text);
}
