import type { ChatMessage, ResponseFormat } from '@xy/ai-core';
import type { Formality } from '@xy/shared';
import { z } from 'zod';
import { languageName } from './languages';
import type { GlossaryTermSpec } from './protect';

/**
 * Prompts for LLM translation tasks. Every task asks for JSON with segment ids, so results are
 * mapped back by id (never by position) and validated before use.
 */

export interface PromptStyle {
  domain?: string;
  formality?: Formality;
  styleGuide?: string | null;
  instructions?: string | null;
}

function lang(code: string): string {
  return `${languageName(code)} (${code})`;
}

function styleLines(style: PromptStyle, targetLang: string): string[] {
  const out: string[] = [];
  if (style.formality === 'formal') out.push(`Use a formal register in ${languageName(targetLang)} (formal forms of address).`);
  if (style.formality === 'informal') out.push(`Use an informal register in ${languageName(targetLang)} (informal forms of address).`);
  if (style.domain) out.push(`The text belongs to the ${style.domain} domain; use that domain's standard terminology.`);
  if (style.styleGuide?.trim()) out.push(`Style guide:\n${style.styleGuide.trim()}`);
  if (style.instructions?.trim()) out.push(`Additional instructions:\n${style.instructions.trim()}`);
  return out;
}

/** Only glossary terms that occur in the given texts (keeps prompts short). */
export function relevantTerms(glossary: readonly GlossaryTermSpec[], texts: readonly string[]): GlossaryTermSpec[] {
  const hay = texts.join('\n').toLowerCase();
  return glossary.filter((g) => hay.includes(g.source.toLowerCase())).slice(0, 80);
}

function glossaryLines(terms: readonly GlossaryTermSpec[]): string[] {
  if (terms.length === 0) return [];
  const use = terms.filter((t) => !t.doNotTranslate && t.target);
  const keep = terms.filter((t) => t.doNotTranslate);
  const out: string[] = [];
  if (use.length) out.push(`Terminology (mandatory, adapt only grammatical form where the language requires it):\n${use.map((t) => `- "${t.source}" → "${t.target}"`).join('\n')}`);
  if (keep.length) out.push(`Never translate these terms; keep them exactly as written: ${keep.map((t) => `"${t.source}"`).join(', ')}`);
  return out;
}

const PLACEHOLDER_RULE =
  'Placeholder tags such as <x1>, </x1> and <x2/> stand for formatting and code. Copy every one of them exactly once and unchanged into the translation, at the position that fits the translated sentence. Never translate, renumber, add or remove them, and keep each <xN>…</xN> pair around the words it marks.';

// ---------------------------------------------------------------- translate

export interface TranslatePromptSegment {
  id: string;
  text: string;
  previous?: string;
  next?: string;
}

export interface TmSuggestion {
  source: string;
  target: string;
  score: number;
}

export function translateMessages(input: {
  sourceLang: string;
  targetLang: string;
  segments: TranslatePromptSegment[];
  glossary: readonly GlossaryTermSpec[];
  style: PromptStyle;
  documentContext?: string;
  tm?: TmSuggestion[];
  alternatives: number;
  feedback?: string;
}): ChatMessage[] {
  const rules = [
    `You are a professional translator. Translate from ${lang(input.sourceLang)} into ${lang(input.targetLang)}.`,
    '',
    'Rules:',
    `1. Translate the meaning faithfully and naturally for a native ${languageName(input.targetLang)} reader. Do not add, omit or explain anything.`,
    `2. ${PLACEHOLDER_RULE}`,
    '3. Keep line breaks exactly as in the source text.',
    '4. "previous" and "next" are neighbouring segments, given only as context. Translate only each segment\'s "text".',
    `5. Answer with JSON only: {"translations":[{"id":"<segment id>","translation":"<translation>"${input.alternatives ? ',"alternatives":["…"]' : ''}}]}, with exactly one entry for every segment id.`,
  ];
  if (input.alternatives > 0) {
    rules.push(`6. In "alternatives", give ${input.alternatives} other correct translations of each segment that differ in wording. They follow the same placeholder rules.`);
  }
  const extra = [...glossaryLines(relevantTerms(input.glossary, input.segments.map((s) => s.text))), ...styleLines(input.style, input.targetLang)];
  const system = [...rules, ...(extra.length ? ['', ...extra] : [])].join('\n');

  const user: string[] = [];
  if (input.documentContext?.trim()) user.push(`Document context (for reference only):\n${input.documentContext.trim()}`, '');
  if (input.tm?.length) {
    user.push(
      'Translation memory: approved translations of similar sentences. Reuse their wording where it fits:',
      ...input.tm.map((m) => `- ${JSON.stringify(m.source)} → ${JSON.stringify(m.target)} (${Math.round(m.score * 100)}% match)`),
      '',
    );
  }
  user.push('Segments:', JSON.stringify(input.segments, null, 1));
  if (input.feedback) user.push('', input.feedback);
  return [
    { role: 'system', content: system },
    { role: 'user', content: user.join('\n') },
  ];
}

export function translateFormat(alternatives: number): ResponseFormat {
  const item: Record<string, unknown> = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      translation: { type: 'string' },
      ...(alternatives ? { alternatives: { type: 'array', items: { type: 'string' } } } : {}),
    },
    required: ['id', 'translation'],
  };
  return {
    name: 'translations',
    schema: { type: 'object', properties: { translations: { type: 'array', items: item } }, required: ['translations'] },
  };
}

export const translateOutput = z.object({
  translations: z.array(
    z.object({
      id: z.coerce.string(),
      translation: z.string(),
      alternatives: z.array(z.string()).optional(),
    }),
  ),
});

// ---------------------------------------------------------------- post-edit

export interface BilingualPromptSegment {
  id: string;
  source: string;
  translation: string;
}

const MARKUP_RULE =
  'Keep all markup exactly as in the source: XML/HTML tags with their attributes, placeholders and variables such as {name} or %s, URLs, e-mail addresses and line breaks. Never translate, add or drop any of them.';

export function postEditMessages(input: {
  sourceLang: string;
  targetLang: string;
  segments: BilingualPromptSegment[];
  glossary: readonly GlossaryTermSpec[];
  style: PromptStyle;
}): ChatMessage[] {
  const system = [
    `You are a professional post-editor of machine translation from ${lang(input.sourceLang)} into ${lang(input.targetLang)}.`,
    'For each segment you receive the source and a machine translation. Fix mistranslations, omissions, additions, grammar, terminology and fluency with the smallest edits that make the translation correct and natural. Keep parts that are already correct unchanged.',
    MARKUP_RULE,
    'Answer with JSON only: {"results":[{"id":"…","translation":"<post-edited translation>","changed":true|false,"edits":[{"original":"…","revised":"…","reason":"…"}]}]}, one entry per segment id. "edits" lists each change briefly; it is empty when nothing changed.',
    ...glossaryLines(relevantTerms(input.glossary, input.segments.map((s) => s.source))),
    ...styleLines(input.style, input.targetLang),
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `Segments:\n${JSON.stringify(input.segments, null, 1)}` },
  ];
}

export const POST_EDIT_FORMAT: ResponseFormat = {
  name: 'post_edit',
  schema: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            translation: { type: 'string' },
            changed: { type: 'boolean' },
            edits: {
              type: 'array',
              items: {
                type: 'object',
                properties: { original: { type: 'string' }, revised: { type: 'string' }, reason: { type: 'string' } },
                required: ['original', 'revised', 'reason'],
              },
            },
          },
          required: ['id', 'translation', 'changed', 'edits'],
        },
      },
    },
    required: ['results'],
  },
};

export const postEditOutput = z.object({
  results: z.array(
    z.object({
      id: z.coerce.string(),
      translation: z.string(),
      changed: z.boolean().optional(),
      edits: z
        .array(z.object({ original: z.string().default(''), revised: z.string().default(''), reason: z.string().default('') }))
        .default([]),
    }),
  ),
});

// ---------------------------------------------------------------- proofread

export function proofreadMessages(input: {
  sourceLang: string;
  targetLang: string;
  segments: BilingualPromptSegment[];
  glossary: readonly GlossaryTermSpec[];
  style: PromptStyle;
}): ChatMessage[] {
  const system = [
    `You are a professional proofreader of translations from ${lang(input.sourceLang)} into ${lang(input.targetLang)}.`,
    'Review each translation against its source. Report every problem with a type (accuracy, fluency, grammar, spelling, punctuation, terminology, style, locale or other), a severity (minor, major or critical), a short description and a suggested fix. Then give the fully corrected translation, identical to the input when nothing needs to change. Do not report preferences as errors.',
    MARKUP_RULE,
    'Answer with JSON only: {"results":[{"id":"…","corrected":"…","issues":[{"type":"…","severity":"…","description":"…","suggestion":"…"}]}]}, one entry per segment id.',
    ...glossaryLines(relevantTerms(input.glossary, input.segments.map((s) => s.source))),
    ...styleLines(input.style, input.targetLang),
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `Segments:\n${JSON.stringify(input.segments, null, 1)}` },
  ];
}

const ISSUE_TYPES = ['accuracy', 'fluency', 'grammar', 'spelling', 'punctuation', 'terminology', 'style', 'locale', 'other'] as const;
const SEVERITIES = ['minor', 'major', 'critical'] as const;

export const PROOFREAD_FORMAT: ResponseFormat = {
  name: 'proofread',
  schema: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            corrected: { type: 'string' },
            issues: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: [...ISSUE_TYPES] },
                  severity: { type: 'string', enum: [...SEVERITIES] },
                  description: { type: 'string' },
                  suggestion: { type: 'string' },
                },
                required: ['type', 'severity', 'description'],
              },
            },
          },
          required: ['id', 'corrected', 'issues'],
        },
      },
    },
    required: ['results'],
  },
};

const looseEnum = <T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) =>
  z
    .string()
    .transform((v) => v.toLowerCase().trim())
    .transform((v) => ((values as readonly string[]).includes(v) ? (v as T[number]) : fallback));

export const proofreadOutput = z.object({
  results: z.array(
    z.object({
      id: z.coerce.string(),
      corrected: z.string(),
      issues: z
        .array(
          z.object({
            type: looseEnum(ISSUE_TYPES, 'other'),
            severity: looseEnum(SEVERITIES, 'minor'),
            description: z.string().default(''),
            suggestion: z.string().nullable().optional(),
          }),
        )
        .default([]),
    }),
  ),
});

// ---------------------------------------------------------------- QA review (MQM-style)

export function reviewMessages(input: { sourceLang: string; targetLang: string; segments: BilingualPromptSegment[] }): ChatMessage[] {
  const system = [
    `You evaluate the quality of translations from ${lang(input.sourceLang)} into ${lang(input.targetLang)} with MQM error categories: accuracy (mistranslation, omission, addition, untranslated text), fluency (grammar, spelling, punctuation), terminology, style, locale conventions, other.`,
    'For each error give its category, severity (minor, major or critical), the exact problematic span from the translation and a short comment. Score each segment from 0 (unusable) to 100 (no errors). Report only real errors.',
    'Answer with JSON only: {"results":[{"id":"…","score":0-100,"errors":[{"category":"…","severity":"…","span":"…","comment":"…"}]}]}, one entry per segment id.',
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `Segments:\n${JSON.stringify(input.segments, null, 1)}` },
  ];
}

const MQM = ['accuracy', 'fluency', 'terminology', 'style', 'locale', 'other'] as const;

export const REVIEW_FORMAT: ResponseFormat = {
  name: 'quality_review',
  schema: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            score: { type: 'number' },
            errors: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  category: { type: 'string', enum: [...MQM] },
                  severity: { type: 'string', enum: [...SEVERITIES] },
                  span: { type: 'string' },
                  comment: { type: 'string' },
                },
                required: ['category', 'severity', 'span', 'comment'],
              },
            },
          },
          required: ['id', 'score', 'errors'],
        },
      },
    },
    required: ['results'],
  },
};

export const reviewOutput = z.object({
  results: z.array(
    z.object({
      id: z.coerce.string(),
      score: z.coerce.number().transform((n) => Math.max(0, Math.min(100, n))),
      errors: z
        .array(
          z.object({
            category: looseEnum(MQM, 'other'),
            severity: looseEnum(SEVERITIES, 'minor'),
            span: z.string().default(''),
            comment: z.string().default(''),
          }),
        )
        .default([]),
    }),
  ),
});

// ---------------------------------------------------------------- terminology extraction

export function terminologyMessages(input: {
  sourceLang: string;
  targetLang?: string;
  texts: string[];
  maxTerms: number;
  domain?: string;
}): ChatMessage[] {
  const system = [
    `You are a terminologist. From the ${lang(input.sourceLang)} texts, extract the key terms a translator needs in a glossary: technical terms, product and feature names, and recurring multi-word expressions${input.domain ? ` of the ${input.domain} domain` : ''}. Skip common words. Give at most ${input.maxTerms} terms, most important first, each exactly as it appears in the text.`,
    input.targetLang
      ? `For each term give its standard ${lang(input.targetLang)} translation and a one-sentence definition.`
      : 'For each term give a one-sentence definition; use null for "translation".',
    'Answer with JSON only: {"terms":[{"term":"…","translation":"…"|null,"definition":"…"|null}]}.',
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `Texts:\n${JSON.stringify(input.texts, null, 1)}` },
  ];
}

export const TERMINOLOGY_FORMAT: ResponseFormat = {
  name: 'terminology',
  schema: {
    type: 'object',
    properties: {
      terms: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            term: { type: 'string' },
            translation: { type: ['string', 'null'] },
            definition: { type: ['string', 'null'] },
          },
          required: ['term'],
        },
      },
    },
    required: ['terms'],
  },
};

export const terminologyOutput = z.object({
  terms: z.array(
    z.object({
      term: z.string().min(1),
      translation: z.string().nullable().optional(),
      definition: z.string().nullable().optional(),
    }),
  ),
});

// ---------------------------------------------------------------- TranslateGemma

/** The prompt format published for TranslateGemma (two blank lines before the text). */
export function translateGemmaPrompt(sourceLang: string, targetLang: string, text: string): string {
  const s = languageName(sourceLang);
  const t = languageName(targetLang);
  return (
    `You are a professional ${s} (${sourceLang}) to ${t} (${targetLang}) translator. Your goal is to accurately convey the meaning and nuances of the original ${s} text while adhering to ${t} grammar, vocabulary, and cultural sensitivities.\n` +
    `Produce only the ${t} translation, without any additional explanations or commentary. Please translate the following ${s} text into ${t}:\n\n\n` +
    text
  );
}
