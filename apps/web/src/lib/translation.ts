import type {
  EngineChoice,
  Formality,
  JobUnitResult,
  SegmentInput,
  TextFormat,
  TranslationJobStatus,
  TranslationUnitStatus,
  ValidationIssue,
} from '@xy/shared';

/** Labels and pure helpers for the XY Translate pages. No React, no DOM (except the download helpers). */

export const ENGINE_CHOICE_LABELS: Record<EngineChoice, string> = {
  auto: 'Auto (routing)',
  mt: 'Machine translation (MT)',
  llm: 'AI translation (LLM)',
};

export const TEXT_FORMAT_LABELS: Record<TextFormat, string> = {
  auto: 'Auto-detect markup',
  text: 'Plain text',
  html: 'HTML',
  xml: 'XML',
  xliff: 'XLIFF inline tags',
  icu: 'ICU MessageFormat',
};

export const FORMALITY_LABELS: Record<Formality, string> = {
  default: 'Default',
  formal: 'Formal',
  informal: 'Informal',
};

export const JOB_STATUS_LABELS: Record<TranslationJobStatus, string> = {
  QUEUED: 'Queued',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  PARTIAL: 'Partial',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export const UNIT_STATUS_LABELS: Record<TranslationUnitStatus, string> = {
  PENDING: 'Pending',
  DONE: 'Done',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export const QA_CHECK_LABELS: Record<string, string> = {
  tags: 'Tags & placeholders',
  numbers: 'Numbers',
  glossary: 'Glossary terms',
  length: 'Length',
  untranslated: 'Untranslated text',
  empty: 'Empty target',
  whitespace: 'Whitespace',
  punctuation: 'Punctuation',
};

export const ACTIVE_JOB_STATUSES: readonly TranslationJobStatus[] = ['QUEUED', 'RUNNING'];

export const isActiveJob = (status: TranslationJobStatus) => ACTIVE_JOB_STATUSES.includes(status);

/** A job can be retried when it finished with units that did not translate. */
export const canRetryJob = (job: { status: TranslationJobStatus; purged: boolean; progress: { failed_units: number; pending_units: number } }) =>
  !job.purged && !isActiveJob(job.status) && (job.progress.failed_units > 0 || job.progress.pending_units > 0 || job.status === 'CANCELLED');

const SEVERITY_RANK: Record<string, number> = { error: 0, critical: 0, warning: 1, major: 1, info: 2, minor: 2 };

export function sortIssues<T extends { severity: string }>(issues: readonly T[]): T[] {
  return [...issues].sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));
}

export function issueCounts(issues: readonly ValidationIssue[]): { errors: number; warnings: number; infos: number } {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const i of issues) {
    if (i.severity === 'error') errors++;
    else if (i.severity === 'warning') warnings++;
    else infos++;
  }
  return { errors, warnings, infos };
}

export function languageLabel(code: string | null | undefined, names?: ReadonlyMap<string, string>): string {
  if (!code) return '—';
  if (code === '*') return 'Any language';
  if (code === 'auto') return 'Auto-detect';
  const name = names?.get(code);
  return name ? `${name} (${code})` : code;
}

/** Same rule as the API: a BCP-47-ish code such as en, pt-BR or zh-Hant. */
export const LANGUAGE_CODE_RE = /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/;

// ---------------------------------------------------------------- segment input

export type SegmentMode = 'lines' | 'single';

/**
 * Turns playground input into segments. "lines": every non-empty line is a segment whose id is
 * its 1-based line number (so ids point back at the input); "single": the whole text is one
 * segment with id "1".
 */
export function splitSegments(text: string, mode: SegmentMode): SegmentInput[] {
  if (mode === 'single') return text.trim() ? [{ id: '1', text: text.replace(/\s+$/, '') }] : [];
  const out: SegmentInput[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim()) out.push({ id: String(i + 1), text: line });
  });
  return out;
}

/** Splits text into non-empty lines (bilingual AI-task inputs align by line). */
export function nonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '');
}

// ---------------------------------------------------------------- delimited text

/** RFC 4180-style parser: quoted fields, doubled quotes, CRLF/LF line ends. */
export function parseDelimited(content: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const text = content.replace(/^﻿/, '');
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = '';
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch;
    i++;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

function csvField(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>): string {
  return [header, ...rows].map((r) => r.map((v) => csvField(v === null || v === undefined ? '' : String(v))).join(',')).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- batch-job files

export interface ParsedSegments {
  segments: SegmentInput[];
  errors: string[];
}

const ID_COLUMNS = ['id', 'segment_id', 'segmentid', 'key'];
const TEXT_COLUMNS = ['text', 'source', 'source_text', 'sourcetext', 'segment', 'content', 'value'];

function finalize(segments: SegmentInput[], errors: string[]): ParsedSegments {
  const seen = new Set<string>();
  const out: SegmentInput[] = [];
  for (const s of segments) {
    if (seen.has(s.id)) {
      if (errors.length < 50) errors.push(`Duplicate segment id "${s.id}" (kept the first)`);
      continue;
    }
    if (s.id.length > 200) {
      if (errors.length < 50) errors.push(`Segment id "${s.id.slice(0, 40)}…" is longer than 200 characters`);
      continue;
    }
    if (s.text.length > 10_000) {
      if (errors.length < 50) errors.push(`Segment "${s.id}" is longer than 10,000 characters`);
      continue;
    }
    seen.add(s.id);
    out.push(s);
  }
  return { segments: out, errors };
}

function fromTable(table: string[][]): ParsedSegments {
  const errors: string[] = [];
  if (table.length === 0) return { segments: [], errors: ['The file has no rows'] };
  const head = table[0]!.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const idCol = head.findIndex((h) => ID_COLUMNS.includes(h));
  const textCol = head.findIndex((h) => TEXT_COLUMNS.includes(h));
  const segments: SegmentInput[] = [];
  if (textCol !== -1) {
    table.slice(1).forEach((r, i) => {
      const text = r[textCol] ?? '';
      if (!text.trim()) return;
      const id = idCol !== -1 ? (r[idCol] ?? '').trim() : '';
      segments.push({ id: id || String(i + 1), text });
    });
    return finalize(segments, errors);
  }
  // No header: two or more columns = id, text; one column = text.
  table.forEach((r, i) => {
    if (r.length >= 2) {
      const id = (r[0] ?? '').trim();
      const text = r[1] ?? '';
      if (!text.trim()) return;
      segments.push({ id: id || String(i + 1), text });
    } else {
      const text = r[0] ?? '';
      if (text.trim()) segments.push({ id: String(i + 1), text });
    }
  });
  return finalize(segments, errors);
}

function fromJson(content: string): ParsedSegments {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (err) {
    return { segments: [], errors: [`Invalid JSON: ${(err as Error).message}`] };
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && Array.isArray((data as { segments?: unknown }).segments)) {
    data = (data as { segments: unknown[] }).segments;
  }
  const errors: string[] = [];
  const segments: SegmentInput[] = [];
  if (Array.isArray(data)) {
    data.forEach((item, i) => {
      if (typeof item === 'string') {
        if (item.trim()) segments.push({ id: String(i + 1), text: item });
        return;
      }
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        const text = TEXT_COLUMNS.map((k) => o[k]).find((v): v is string => typeof v === 'string');
        const rawId = ID_COLUMNS.map((k) => o[k]).find((v) => typeof v === 'string' || typeof v === 'number');
        if (text === undefined) {
          if (errors.length < 50) errors.push(`Item ${i + 1}: missing "text"`);
          return;
        }
        if (!text.trim()) return;
        segments.push({ id: rawId !== undefined ? String(rawId) : String(i + 1), text });
        return;
      }
      if (errors.length < 50) errors.push(`Item ${i + 1}: expected a string or an object with "id" and "text"`);
    });
    return finalize(segments, errors);
  }
  if (data && typeof data === 'object') {
    // A flat { id: text } map, as used by many i18n resource files.
    for (const [id, text] of Object.entries(data as Record<string, unknown>)) {
      if (typeof text === 'string') {
        if (text.trim()) segments.push({ id, text });
      } else if (errors.length < 50) errors.push(`"${id}": nested values are not supported; flatten the file first`);
    }
    return finalize(segments, errors);
  }
  return { segments: [], errors: ['Expected a JSON array of strings or {"id","text"} objects, or an {"id": "text"} map'] };
}

/**
 * Parses an uploaded batch file client-side. Supported:
 * - .txt: one segment per non-empty line (id = line number)
 * - .csv / .tsv: header with "id" and "text" (or "source") columns; without a header, two columns
 *   are id,text and one column is text
 * - .json: array of strings, array of {id, text}, {segments: [...]}, or a flat {id: text} map
 */
export function parseSegmentsFile(fileName: string, content: string): ParsedSegments {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (ext === 'json') return fromJson(content);
  if (ext === 'csv') return fromTable(parseDelimited(content, ','));
  if (ext === 'tsv') return fromTable(parseDelimited(content, '\t'));
  return finalize(splitSegments(content, 'lines'), []);
}

export type ImportFormat = 'csv' | 'tsv' | 'json' | 'tmx';

export function importFormatFromFileName(name: string): ImportFormat | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'csv' || ext === 'tsv' || ext === 'json' || ext === 'tmx') return ext;
  if (ext === 'tab') return 'tsv';
  return null;
}

// ---------------------------------------------------------------- job results export

export const JOB_RESULT_CSV_HEADER = [
  'segment_id',
  'position',
  'target_lang',
  'status',
  'source_text',
  'translation',
  'detected_source_lang',
  'engine',
  'model',
  'model_version',
  'cached',
  'attempts',
  'valid',
  'issues',
  'error',
] as const;

export function jobResultsToCsv(units: readonly JobUnitResult[]): string {
  return toCsv(
    JOB_RESULT_CSV_HEADER,
    units.map((u) => [
      u.segment_id,
      u.position,
      u.target_lang,
      u.status,
      u.source_text ?? '',
      u.translation ?? '',
      u.detected_source_lang ?? '',
      u.engine ?? '',
      u.model ?? '',
      u.model_version ?? '',
      u.cached ? 'true' : 'false',
      u.attempts,
      u.validation ? (u.validation.valid ? 'true' : 'false') : '',
      (u.validation?.issues ?? []).map((i) => `${i.severity}: ${i.message}`).join(' | '),
      u.error ? `${u.error.code}: ${u.error.message}` : '',
    ]),
  );
}

// ---------------------------------------------------------------- browser downloads

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(content: string, fileName: string, type: string) {
  downloadBlob(new Blob([content], { type }), fileName);
}

/** Reads `filename="…"` from a Content-Disposition header. */
export function fileNameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* fall through */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1]?.trim() || fallback;
}

export const shortId = (id: string) => id.slice(0, 8);
