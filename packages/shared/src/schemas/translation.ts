import { z } from 'zod';
import {
  ENGINE_CHOICES,
  FORMALITIES,
  MT_MODEL_STATUSES,
  TEXT_FORMATS,
  TM_ORIGINS,
  TRANSLATION_ENGINE_TYPES,
  TRANSLATION_JOB_STATUSES,
  TRANSLATION_UNIT_STATUSES,
} from '../enums';
import { isoDateTime } from './common';

/**
 * XY Translate API.
 *
 * The integration endpoints (/v1/translate, /v1/ai/*, /v1/jobs, /v1/languages, /v1/detect) use
 * snake_case like the OpenAI-compatible API, because external systems (LingoFlow and others)
 * call them directly. Dashboard management endpoints (/v1/translation/*) use camelCase like the
 * rest of the dashboard API.
 */

export const MAX_SEGMENT_CHARS = 10_000;

export const languageCode = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .regex(/^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/, 'Expected a BCP-47 language code such as en, pt-BR or zh-Hant')
  .describe('BCP-47 language code (en, pt-BR, zh-Hant). Common aliases are normalized.');

export const sourceLanguage = z
  .union([languageCode, z.literal('auto')])
  .default('auto')
  .describe('Source language, or "auto" to detect it per segment');

export const segmentInput = z.object({
  id: z.string().min(1).max(200).describe('Your segment id; every result carries it back'),
  text: z.string().max(MAX_SEGMENT_CHARS),
});
export type SegmentInput = z.infer<typeof segmentInput>;

export const glossaryEntryInput = z.object({
  source: z.string().min(1).max(300),
  target: z.string().max(300).default(''),
  do_not_translate: z.boolean().default(false),
  case_sensitive: z.boolean().default(false),
  target_lang: languageCode
    .optional()
    .describe('Use the entry only for this target language (e.g. in a batch with several targets); entries for other targets are ignored'),
});
export type GlossaryEntryInput = z.infer<typeof glossaryEntryInput>;

export const protectionOptions = z
  .object({
    tags: z.boolean().default(true).describe('XML/HTML/XLIFF inline tags and entities'),
    placeholders: z.boolean().default(true).describe('Variables, ICU arguments, printf/format specifiers'),
    urls: z.boolean().default(true),
    emails: z.boolean().default(true),
    escapes: z.boolean().default(true).describe('Literal escape sequences such as \\n, \\t, \\u00e9'),
    numbers: z.boolean().default(false).describe('Keep numbers exactly as written'),
    terms: z.array(z.string().min(1).max(200)).max(200).default([]).describe('Literal strings never to translate'),
  })
  .default({ tags: true, placeholders: true, urls: true, emails: true, escapes: true, numbers: false, terms: [] });
export type ProtectionOptions = z.infer<typeof protectionOptions>;

const translateOptions = z
  .object({
    beam_size: z.number().int().min(1).max(8).optional(),
    alternatives: z.number().int().min(0).max(4).default(0),
    use_cache: z.boolean().default(true),
    save_to_tm: z.boolean().default(false),
  })
  .default({ alternatives: 0, use_cache: true, save_to_tm: false });

/** Fields shared by every translate-style request. */
const translationRequestBase = z.object({
  source_lang: sourceLanguage,
  model: z.string().min(1).max(200).optional().describe('MT model id or LLM alias; default: routing'),
  format: z.enum(TEXT_FORMATS).default('auto').describe('Which markup to protect; auto detects it'),
  glossary_id: z.uuid().optional(),
  glossary: z.array(glossaryEntryInput).max(1000).optional().describe('Inline glossary (merged with glossary_id)'),
  glossary_mode: z
    .enum(['enforce', 'check'])
    .default('enforce')
    .describe('enforce: MT keeps glossary targets via placeholders; check: QA only'),
  protect: protectionOptions,
  domain: z.string().max(100).optional(),
  formality: z.enum(FORMALITIES).optional(),
  options: translateOptions,
});

function exactlyOneOf<T extends { segments?: unknown; text?: unknown }>(v: T) {
  return (v.segments === undefined) !== (v.text === undefined);
}

export const translateRequest = translationRequestBase
  .extend({
    target_lang: languageCode,
    segments: z.array(segmentInput).min(1).max(1000).optional(),
    text: z.string().max(MAX_SEGMENT_CHARS).optional().describe('Single text (id "0"); use segments for several'),
    engine: z.enum(ENGINE_CHOICES).default('mt'),
  })
  .refine(exactlyOneOf, { message: 'Send either "segments" or "text"' });
export type TranslateRequest = z.infer<typeof translateRequest>;

export const aiTranslateRequest = translationRequestBase
  .extend({
    target_lang: languageCode,
    segments: z.array(segmentInput).min(1).max(200).optional(),
    text: z.string().max(MAX_SEGMENT_CHARS).optional(),
    context: z.string().max(4000).optional().describe('Document-level context shown to the model'),
    use_neighbors: z.boolean().default(true).describe('Show previous and next segments as context'),
    style_guide: z.string().max(5000).optional(),
    instructions: z.string().max(2000).optional(),
    tm: z
      .object({
        enabled: z.boolean().default(true),
        min_score: z.number().min(0.5).max(1).default(0.75),
        max_matches: z.number().int().min(1).max(5).default(3),
      })
      .default({ enabled: true, min_score: 0.75, max_matches: 3 }),
  })
  .refine(exactlyOneOf, { message: 'Send either "segments" or "text"' });
export type AiTranslateRequest = z.infer<typeof aiTranslateRequest>;

export const VALIDATION_SEVERITIES = ['error', 'warning', 'info'] as const;
export const validationIssue = z.object({
  code: z.string(),
  severity: z.enum(VALIDATION_SEVERITIES),
  message: z.string(),
  span: z.string().optional(),
});
export type ValidationIssue = z.infer<typeof validationIssue>;

export const PROTECTION_STRATEGIES = ['none', 'placeholders', 'split', 'passthrough'] as const;
export const validationResult = z.object({
  valid: z.boolean(),
  strategy: z.enum(PROTECTION_STRATEGIES),
  protected_spans: z.number().int(),
  issues: z.array(validationIssue),
});
export type ValidationResult = z.infer<typeof validationResult>;

export const apiErrorShape = z.object({ code: z.string(), message: z.string() });

export const segmentResult = z.object({
  id: z.string(),
  status: z.enum(['ok', 'failed']),
  translation: z.string().nullable(),
  source_lang: z.string().nullable(),
  detected_source_lang: z.object({ code: z.string(), confidence: z.number() }).nullable(),
  target_lang: z.string(),
  engine: z.enum(['mt', 'llm']).nullable(),
  model: z.string().nullable(),
  model_version: z.string().nullable(),
  cached: z.boolean(),
  alternatives: z.array(z.string()),
  validation: validationResult,
  error: apiErrorShape.nullable(),
  characters: z.number().int(),
  words: z.number().int(),
});
export type SegmentResult = z.infer<typeof segmentResult>;

export const translationUsage = z.object({
  segments: z.number().int(),
  characters: z.number().int(),
  words: z.number().int(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  cached_segments: z.number().int(),
});
export type TranslationUsage = z.infer<typeof translationUsage>;

export const translateResponse = z.object({
  object: z.literal('translation'),
  source_lang: z.string().nullable(),
  target_lang: z.string(),
  engine: z.enum(['mt', 'llm']).nullable(),
  model: z.string().nullable(),
  model_version: z.string().nullable(),
  results: z.array(segmentResult),
  usage: translationUsage,
  timings: z.object({ total_ms: z.number().int(), queue_ms: z.number().int() }),
});
export type TranslateResponse = z.infer<typeof translateResponse>;

// ---------------------------------------------------------------- batch jobs

export const batchTranslateRequest = translationRequestBase
  .extend({
    target_langs: z.array(languageCode).min(1).max(20).optional(),
    target_lang: languageCode.optional(),
    segments: z.array(segmentInput).min(1).max(50_000),
    engine: z.enum(ENGINE_CHOICES).default('mt'),
    context: z.string().max(4000).optional(),
    style_guide: z.string().max(5000).optional(),
    instructions: z.string().max(2000).optional(),
    external_id: z.string().max(200).optional().describe('Your reference, echoed in results and callbacks'),
    callback_url: z.url().max(500).optional().describe('HTTPS URL called when the job finishes'),
    callback_secret: z
      .string()
      .min(16)
      .max(200)
      .optional()
      .describe('HMAC-SHA256 signing secret for this callback (defaults to the organization secret)'),
  })
  .refine((v) => !!v.target_langs?.length !== !!v.target_lang, { message: 'Send either "target_langs" or "target_lang"' });
export type BatchTranslateRequest = z.infer<typeof batchTranslateRequest>;

export const jobProgress = z.object({
  total_units: z.number().int(),
  done_units: z.number().int(),
  failed_units: z.number().int(),
  cached_units: z.number().int(),
  pending_units: z.number().int(),
  percent: z.number(),
});

export const translationJobDto = z.object({
  id: z.uuid(),
  object: z.literal('translation.job'),
  status: z.enum(TRANSLATION_JOB_STATUSES),
  engine: z.enum(ENGINE_CHOICES),
  model: z.string().nullable(),
  source_lang: z.string().nullable(),
  target_langs: z.array(z.string()),
  external_id: z.string().nullable(),
  source: z.enum(['DASHBOARD', 'API']),
  segment_count: z.number().int(),
  source_characters: z.number().int(),
  source_words: z.number().int(),
  progress: jobProgress,
  callback: z
    .object({ url: z.string(), status: z.string().nullable(), attempts: z.number().int(), last_error: z.string().nullable() })
    .nullable(),
  error: apiErrorShape.nullable(),
  purged: z.boolean(),
  created_at: isoDateTime,
  started_at: isoDateTime.nullable(),
  finished_at: isoDateTime.nullable(),
  results_url: z.string(),
});
export type TranslationJobDto = z.infer<typeof translationJobDto>;

export const jobListQuery = z.object({
  status: z.enum(TRANSLATION_JOB_STATUSES).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const jobResultsQuery = z.object({
  target_lang: z.string().max(35).optional(),
  status: z.enum(TRANSLATION_UNIT_STATUSES).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  include_source: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

export const jobUnitResult = z.object({
  segment_id: z.string(),
  position: z.number().int(),
  target_lang: z.string(),
  status: z.enum(TRANSLATION_UNIT_STATUSES),
  translation: z.string().nullable(),
  source_text: z.string().optional(),
  detected_source_lang: z.string().nullable(),
  engine: z.enum(['mt', 'llm']).nullable(),
  model: z.string().nullable(),
  model_version: z.string().nullable(),
  cached: z.boolean(),
  attempts: z.number().int(),
  validation: validationResult.nullable(),
  error: apiErrorShape.nullable(),
});
export type JobUnitResult = z.infer<typeof jobUnitResult>;

export const jobResultsResponse = z.object({
  job_id: z.uuid(),
  external_id: z.string().nullable(),
  status: z.enum(TRANSLATION_JOB_STATUSES),
  data: z.array(jobUnitResult),
  next_cursor: z.string().nullable(),
});
export type JobResultsResponse = z.infer<typeof jobResultsResponse>;

// ---------------------------------------------------------------- AI tasks

const bilingualSegment = z.object({
  id: z.string().min(1).max(200),
  source: z.string().max(MAX_SEGMENT_CHARS),
  translation: z.string().max(MAX_SEGMENT_CHARS),
});

const aiTaskBase = z.object({
  source_lang: languageCode,
  target_lang: languageCode,
  segments: z.array(bilingualSegment).min(1).max(100),
  model: z.string().min(1).max(200).optional(),
  glossary_id: z.uuid().optional(),
  glossary: z.array(glossaryEntryInput).max(1000).optional(),
  format: z.enum(TEXT_FORMATS).default('auto'),
  protect: protectionOptions,
  domain: z.string().max(100).optional(),
  formality: z.enum(FORMALITIES).optional(),
  style_guide: z.string().max(5000).optional(),
  instructions: z.string().max(2000).optional(),
});

export const postEditRequest = aiTaskBase;
export type PostEditRequest = z.infer<typeof postEditRequest>;

export const postEditResult = z.object({
  id: z.string(),
  status: z.enum(['ok', 'failed']),
  translation: z.string().nullable(),
  changed: z.boolean(),
  edits: z.array(z.object({ original: z.string(), revised: z.string(), reason: z.string() })),
  validation: validationResult,
  error: apiErrorShape.nullable(),
});

export const aiTaskUsage = z.object({ input_tokens: z.number().int(), output_tokens: z.number().int(), duration_ms: z.number().int() });

export const postEditResponse = z.object({
  object: z.literal('post_edit'),
  model: z.string(),
  results: z.array(postEditResult),
  usage: aiTaskUsage,
});
export type PostEditResponse = z.infer<typeof postEditResponse>;

export const proofreadRequest = aiTaskBase;
export type ProofreadRequest = z.infer<typeof proofreadRequest>;

export const PROOFREAD_ISSUE_TYPES = ['accuracy', 'fluency', 'grammar', 'spelling', 'punctuation', 'terminology', 'style', 'locale', 'other'] as const;
export const proofreadIssue = z.object({
  type: z.enum(PROOFREAD_ISSUE_TYPES),
  severity: z.enum(['minor', 'major', 'critical']),
  description: z.string(),
  suggestion: z.string().nullable(),
});

export const proofreadResult = z.object({
  id: z.string(),
  status: z.enum(['ok', 'failed']),
  corrected: z.string().nullable(),
  issues: z.array(proofreadIssue),
  validation: validationResult,
  error: apiErrorShape.nullable(),
});

export const proofreadResponse = z.object({
  object: z.literal('proofread'),
  model: z.string(),
  results: z.array(proofreadResult),
  usage: aiTaskUsage,
});
export type ProofreadResponse = z.infer<typeof proofreadResponse>;

export const QA_CHECKS = ['tags', 'numbers', 'glossary', 'length', 'untranslated', 'empty', 'whitespace', 'punctuation'] as const;
export type QaCheck = (typeof QA_CHECKS)[number];

export const qaRequest = aiTaskBase
  .omit({ style_guide: true, instructions: true, domain: true, formality: true })
  .extend({
    checks: z.array(z.enum(QA_CHECKS)).min(1).optional().describe('Default: all checks'),
    max_length_ratio: z.number().min(1).max(10).default(3),
    max_length: z.number().int().min(1).max(MAX_SEGMENT_CHARS).optional().describe('Hard limit on target length (characters)'),
    llm_review: z.boolean().default(false).describe('Also ask an LLM for an MQM-style quality assessment'),
  });
export type QaRequest = z.infer<typeof qaRequest>;

export const qaIssue = z.object({
  check: z.string(),
  code: z.string(),
  severity: z.enum(VALIDATION_SEVERITIES),
  message: z.string(),
});
export type QaIssue = z.infer<typeof qaIssue>;

export const MQM_CATEGORIES = ['accuracy', 'fluency', 'terminology', 'style', 'locale', 'other'] as const;
export const llmReview = z.object({
  score: z.number().min(0).max(100),
  errors: z.array(
    z.object({
      category: z.enum(MQM_CATEGORIES),
      severity: z.enum(['minor', 'major', 'critical']),
      span: z.string(),
      comment: z.string(),
    }),
  ),
});
export type LlmReview = z.infer<typeof llmReview>;

export const qaResult = z.object({
  id: z.string(),
  passed: z.boolean(),
  issues: z.array(qaIssue),
  llm_review: llmReview.nullable(),
  llm_error: apiErrorShape.nullable(),
});

export const qaResponse = z.object({
  object: z.literal('qa'),
  model: z.string().nullable(),
  results: z.array(qaResult),
  summary: z.object({ segments: z.number().int(), passed: z.number().int(), errors: z.number().int(), warnings: z.number().int() }),
  usage: aiTaskUsage,
});
export type QaResponse = z.infer<typeof qaResponse>;

export const terminologyRequest = z.object({
  source_lang: languageCode,
  target_lang: languageCode.optional(),
  texts: z.array(z.string().max(MAX_SEGMENT_CHARS)).min(1).max(100),
  max_terms: z.number().int().min(1).max(200).default(50),
  domain: z.string().max(100).optional(),
  model: z.string().min(1).max(200).optional(),
});
export type TerminologyRequest = z.infer<typeof terminologyRequest>;

export const terminologyResponse = z.object({
  object: z.literal('terminology'),
  model: z.string(),
  terms: z.array(
    z.object({
      term: z.string(),
      translation: z.string().nullable(),
      definition: z.string().nullable(),
      frequency: z.number().int(),
    }),
  ),
  usage: aiTaskUsage,
});
export type TerminologyResponse = z.infer<typeof terminologyResponse>;

export const detectRequest = z.object({ texts: z.array(z.string().max(MAX_SEGMENT_CHARS)).min(1).max(100) });
export const detectResponse = z.object({
  results: z.array(z.object({ language: z.string().nullable(), name: z.string().nullable(), confidence: z.number() })),
});
export type DetectResponse = z.infer<typeof detectResponse>;

// ---------------------------------------------------------------- languages & engines

export const languagesQuery = z.object({
  source: z.string().max(35).optional(),
  target: z.string().max(35).optional(),
  engine: z.enum(ENGINE_CHOICES).optional(),
});

export const languageDto = z.object({ code: z.string(), name: z.string() });

export const enginePair = z.object({ source: z.string(), target: z.string() });

export const engineDto = z.object({
  id: z.string().describe('MT model id or LLM alias; pass as "model"'),
  type: z.enum(TRANSLATION_ENGINE_TYPES),
  family: z.string(),
  name: z.string(),
  version: z.string().nullable(),
  license: z.string().nullable(),
  commercial_use: z.boolean().nullable(),
  self_hosted: z.boolean(),
  languages: z.array(z.string()),
  pairs: z.array(enginePair).nullable().describe('Bilingual models list their pairs; null = any listed language to any other'),
  available: z.boolean(),
  unavailable_reason: z.string().nullable(),
});
export type EngineDto = z.infer<typeof engineDto>;

export const pairCandidate = z.object({
  engine: z.enum(['mt', 'llm']),
  model: z.string(),
  family: z.string(),
  via: z.enum(['route', 'auto']),
  route_id: z.string().nullable(),
  source_code: z.string().describe('The engine language code used for the source'),
  target_code: z.string(),
});
export type PairCandidate = z.infer<typeof pairCandidate>;

export const languagesResponse = z.object({
  languages: z.array(languageDto),
  engines: z.array(engineDto),
  pair: z
    .object({
      source: z.string(),
      target: z.string(),
      available: z.boolean(),
      candidates: z.array(pairCandidate),
    })
    .nullable(),
});
export type LanguagesResponse = z.infer<typeof languagesResponse>;

// ---------------------------------------------------------------- dashboard management (camelCase)

export const mtModelDto = z.object({
  id: z.string(),
  family: z.string(),
  displayName: z.string(),
  repo: z.string(),
  revision: z.string().nullable(),
  version: z.number().int(),
  license: z.string().nullable(),
  commercialUse: z.boolean().nullable(),
  licenseAcknowledged: z.boolean(),
  languages: z.array(z.string()),
  pairs: z.array(enginePair).nullable(),
  sizeBytes: z.number().nullable(),
  status: z.enum(MT_MODEL_STATUSES),
  isEnabled: z.boolean(),
  error: z.string().nullable(),
  installedAt: isoDateTime.nullable(),
  loaded: z.boolean().nullable(),
  installProgress: z.object({ phase: z.string(), completed: z.number().nullable(), total: z.number().nullable() }).nullable(),
});
export type MtModelDto = z.infer<typeof mtModelDto>;

export const mtCatalogEntryDto = z.object({
  repo: z.string(),
  family: z.string(),
  name: z.string(),
  description: z.string(),
  license: z.string().nullable(),
  commercialUse: z.boolean().nullable(),
  approxDownloadMb: z.number().nullable(),
  languages: z.number().int().nullable(),
  installed: z.boolean(),
  allowed: z.boolean(),
  blockedReason: z.string().nullable(),
});
export type MtCatalogEntryDto = z.infer<typeof mtCatalogEntryDto>;

export const installMtModelBody = z.object({
  repo: z.string().min(3).max(200).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, 'Expected a Hugging Face repository id (owner/name)'),
  revision: z.string().max(80).optional(),
  force: z.boolean().default(false),
});

export const updateMtModelBody = z.object({
  isEnabled: z.boolean().optional(),
  acknowledgeLicense: z.literal(true).optional().describe('Confirms the license terms were reviewed for this use'),
});

export const translationServiceStatusDto = z.object({
  configured: z.boolean(),
  reachable: z.boolean(),
  version: z.string().nullable(),
  error: z.string().nullable(),
  metrics: z
    .object({
      cpuPercent: z.number().nullable(),
      rssBytes: z.number().nullable(),
      memoryLimitBytes: z.number().nullable(),
      loadedModels: z.array(z.string()),
      requests: z.number().int(),
      segments: z.number().int(),
      characters: z.number().int(),
      errors: z.number().int(),
    })
    .nullable(),
  installs: z.array(
    z.object({
      jobId: z.string(),
      repo: z.string(),
      state: z.string(),
      phase: z.string().nullable(),
      completed: z.number().nullable(),
      total: z.number().nullable(),
      error: z.string().nullable(),
      createdAt: isoDateTime,
    }),
  ),
});
export type TranslationServiceStatusDto = z.infer<typeof translationServiceStatusDto>;

export const translationSettingsDto = z.object({
  defaultEngine: z.enum(ENGINE_CHOICES),
  defaultLlmModelId: z.uuid().nullable(),
  formality: z.enum(FORMALITIES),
  styleGuide: z.string().nullable(),
  instructions: z.string().nullable(),
  cacheEnabled: z.boolean(),
  cacheTtlDays: z.number().int(),
  jobRetentionDays: z.number().int(),
  webhookUrl: z.string().nullable(),
  hasWebhookSecret: z.boolean(),
  webhookSecretHint: z.string().nullable(),
});
export type TranslationSettingsDto = z.infer<typeof translationSettingsDto>;

export const updateTranslationSettingsBody = z.object({
  defaultEngine: z.enum(ENGINE_CHOICES).optional(),
  defaultLlmModelId: z.uuid().nullable().optional(),
  formality: z.enum(FORMALITIES).optional(),
  styleGuide: z.string().max(5000).nullable().optional(),
  instructions: z.string().max(2000).nullable().optional(),
  cacheEnabled: z.boolean().optional(),
  cacheTtlDays: z.number().int().min(1).max(365).optional(),
  jobRetentionDays: z.number().int().min(1).max(3650).optional(),
  webhookUrl: z.url().max(500).nullable().optional(),
  /** null clears the secret; a string sets it. */
  webhookSecret: z.string().min(16).max(200).nullable().optional(),
});
export type UpdateTranslationSettingsBody = z.infer<typeof updateTranslationSettingsBody>;

const routeLang = z
  .string()
  .trim()
  .max(35)
  .refine((v) => v === '*' || /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/.test(v), 'Expected a language code or *');

export const translationRouteDto = z.object({
  id: z.uuid(),
  scope: z.enum(['PLATFORM', 'ORGANIZATION']),
  sourceLang: z.string(),
  targetLang: z.string(),
  engine: z.enum(TRANSLATION_ENGINE_TYPES),
  model: z.string().nullable(),
  priority: z.number().int(),
  isEnabled: z.boolean(),
  canManage: z.boolean(),
  /** Whether the referenced engine can currently serve the route. */
  available: z.boolean(),
  unavailableReason: z.string().nullable(),
  createdAt: isoDateTime,
});
export type TranslationRouteDto = z.infer<typeof translationRouteDto>;

export const createTranslationRouteBody = z.object({
  scope: z.enum(['PLATFORM', 'ORGANIZATION']).default('ORGANIZATION'),
  sourceLang: routeLang,
  targetLang: routeLang,
  engine: z.enum(TRANSLATION_ENGINE_TYPES),
  model: z.string().min(1).max(200).nullable().default(null),
  priority: z.number().int().min(0).max(10_000).default(100),
  isEnabled: z.boolean().default(true),
});
export type CreateTranslationRouteBody = z.infer<typeof createTranslationRouteBody>;

export const updateTranslationRouteBody = createTranslationRouteBody.omit({ scope: true }).partial();

export const glossaryDto = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  sourceLang: z.string(),
  targetLang: z.string(),
  termCount: z.number().int(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type GlossaryDto = z.infer<typeof glossaryDto>;

export const createGlossaryBody = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  sourceLang: languageCode,
  targetLang: languageCode,
});
export const updateGlossaryBody = createGlossaryBody.partial();

export const glossaryTermDto = z.object({
  id: z.uuid(),
  sourceTerm: z.string(),
  targetTerm: z.string(),
  caseSensitive: z.boolean(),
  doNotTranslate: z.boolean(),
  notes: z.string().nullable(),
  updatedAt: isoDateTime,
});
export type GlossaryTermDto = z.infer<typeof glossaryTermDto>;

export const glossaryTermBody = z.object({
  sourceTerm: z.string().trim().min(1).max(300),
  targetTerm: z.string().trim().max(300).default(''),
  caseSensitive: z.boolean().default(false),
  doNotTranslate: z.boolean().default(false),
  notes: z.string().max(500).nullable().optional(),
});
export const updateGlossaryTermBody = glossaryTermBody.partial();

export const importBody = z.object({
  format: z.enum(['csv', 'tsv', 'json', 'tmx']),
  content: z.string().min(1).max(10 * 1024 * 1024),
  /** Replace existing entries instead of merging (glossaries only). */
  replace: z.boolean().default(false),
});
export type ImportBody = z.infer<typeof importBody>;

export const importResult = z.object({
  imported: z.number().int(),
  updated: z.number().int(),
  skipped: z.number().int(),
  errors: z.array(z.string()),
});
export type ImportResult = z.infer<typeof importResult>;

export const tmEntryDto = z.object({
  id: z.uuid(),
  sourceLang: z.string(),
  targetLang: z.string(),
  sourceText: z.string(),
  targetText: z.string(),
  domain: z.string().nullable(),
  origin: z.enum(TM_ORIGINS),
  usageCount: z.number().int(),
  score: z.number().nullable().describe('Fuzzy match score 0–1 (search results only)'),
  updatedAt: isoDateTime,
});
export type TmEntryDto = z.infer<typeof tmEntryDto>;

export const tmListQuery = z.object({
  sourceLang: z.string().max(35).optional(),
  targetLang: z.string().max(35).optional(),
  q: z.string().max(500).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const tmSearchBody = z.object({
  sourceLang: languageCode,
  targetLang: languageCode,
  text: z.string().min(1).max(MAX_SEGMENT_CHARS),
  minScore: z.number().min(0.3).max(1).default(0.6),
  limit: z.number().int().min(1).max(20).default(5),
});

export const createTmEntryBody = z.object({
  sourceLang: languageCode,
  targetLang: languageCode,
  sourceText: z.string().min(1).max(MAX_SEGMENT_CHARS),
  targetText: z.string().min(1).max(MAX_SEGMENT_CHARS),
  domain: z.string().max(100).nullable().optional(),
});

export const tmImportBody = importBody.omit({ replace: true }).extend({
  sourceLang: languageCode.optional().describe('Required for csv/tsv/json without language columns'),
  targetLang: languageCode.optional(),
  domain: z.string().max(100).optional(),
});

export const translationStatsQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  interval: z.enum(['hour', 'day']).default('day'),
});

export const translationStatsDto = z.object({
  from: isoDateTime,
  to: isoDateTime,
  interval: z.enum(['hour', 'day']),
  summary: z.object({
    requests: z.number().int(),
    segments: z.number().int(),
    characters: z.number().int(),
    words: z.number().int(),
    failedSegments: z.number().int(),
    cachedSegments: z.number().int(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    avgDurationMs: z.number().nullable(),
    avgMsPerSegment: z.number().nullable(),
    charactersPerSecond: z.number().nullable(),
    wordsPerMinute: z.number().nullable(),
  }),
  series: z.array(
    z.object({
      bucket: isoDateTime,
      segments: z.number().int(),
      characters: z.number().int(),
      words: z.number().int(),
      failedSegments: z.number().int(),
    }),
  ),
  byModel: z.array(
    z.object({
      kind: z.enum(['TRANSLATION', 'AI_TRANSLATION']),
      model: z.string(),
      requests: z.number().int(),
      segments: z.number().int(),
      characters: z.number().int(),
      words: z.number().int(),
      failedSegments: z.number().int(),
      avgMsPerSegment: z.number().nullable(),
      charactersPerSecond: z.number().nullable(),
    }),
  ),
  jobs: z.object({
    total: z.number().int(),
    queued: z.number().int(),
    running: z.number().int(),
    completed: z.number().int(),
    partial: z.number().int(),
    failed: z.number().int(),
    cancelled: z.number().int(),
  }),
});
export type TranslationStatsDto = z.infer<typeof translationStatsDto>;
