/**
 * Parsers for glossary and translation-memory imports: CSV (RFC 4180), TSV, JSON and TMX 1.4.
 * They never throw on bad rows: problems are collected so the caller can report them.
 */

export interface ParsedRow {
  source: string;
  target: string;
  sourceLang?: string;
  targetLang?: string;
  doNotTranslate?: boolean;
  caseSensitive?: boolean;
  notes?: string | null;
}

export interface ParseResult {
  rows: ParsedRow[];
  errors: string[];
}

/** RFC 4180: quoted fields, doubled quotes, newlines inside quotes. */
export function parseDelimited(content: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const text = content.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const truthy = (v: string | undefined) => !!v && ['1', 'true', 'yes', 'y', 'x'].includes(v.trim().toLowerCase());

const HEADER_ALIASES: Record<string, keyof ParsedRow> = {
  source: 'source',
  source_term: 'source',
  sourceterm: 'source',
  source_text: 'source',
  term: 'source',
  target: 'target',
  target_term: 'target',
  targetterm: 'target',
  target_text: 'target',
  translation: 'target',
  source_lang: 'sourceLang',
  sourcelang: 'sourceLang',
  target_lang: 'targetLang',
  targetlang: 'targetLang',
  do_not_translate: 'doNotTranslate',
  donottranslate: 'doNotTranslate',
  dnt: 'doNotTranslate',
  case_sensitive: 'caseSensitive',
  casesensitive: 'caseSensitive',
  notes: 'notes',
  note: 'notes',
  comment: 'notes',
};

/**
 * Tabular rows: a header row is recognized by known column names; without one the columns are
 * source, target, do_not_translate, case_sensitive, notes.
 */
export function rowsFromTable(table: string[][]): ParseResult {
  const errors: string[] = [];
  if (table.length === 0) return { rows: [], errors: ['The file has no rows'] };
  const header = table[0]!.map((h) => HEADER_ALIASES[h.trim().toLowerCase().replace(/[\s-]+/g, '_')]);
  const hasHeader = header.includes('source') && header.includes('target');
  const columns: Array<keyof ParsedRow | undefined> = hasHeader ? header : ['source', 'target', 'doNotTranslate', 'caseSensitive', 'notes'];
  const rows: ParsedRow[] = [];
  table.slice(hasHeader ? 1 : 0).forEach((cells, i) => {
    const line = i + (hasHeader ? 2 : 1);
    const get = (k: keyof ParsedRow) => {
      const idx = columns.indexOf(k);
      return idx >= 0 ? cells[idx] : undefined;
    };
    const source = get('source')?.trim() ?? '';
    const target = get('target')?.trim() ?? '';
    if (!source) {
      errors.push(`Row ${line}: empty source`);
      return;
    }
    rows.push({
      source,
      target,
      sourceLang: get('sourceLang')?.trim() || undefined,
      targetLang: get('targetLang')?.trim() || undefined,
      doNotTranslate: truthy(get('doNotTranslate')),
      caseSensitive: truthy(get('caseSensitive')),
      notes: get('notes')?.trim() || null,
    });
  });
  return { rows, errors };
}

export function parseJsonRows(content: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch (err) {
    return { rows: [], errors: [`Invalid JSON: ${(err as Error).message}`] };
  }
  const list = Array.isArray(data) ? data : Array.isArray((data as { entries?: unknown })?.entries) ? (data as { entries: unknown[] }).entries : Array.isArray((data as { terms?: unknown })?.terms) ? (data as { terms: unknown[] }).terms : null;
  if (!list) return { rows: [], errors: ['Expected an array of entries (or { "entries": [...] })'] };
  const rows: ParsedRow[] = [];
  const errors: string[] = [];
  list.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') {
      errors.push(`Entry ${i + 1}: not an object`);
      return;
    }
    const o = raw as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const k of keys) if (typeof o[k] === 'string') return (o[k] as string).trim();
      return undefined;
    };
    const source = pick('source', 'sourceTerm', 'source_term', 'sourceText', 'source_text', 'term');
    const target = pick('target', 'targetTerm', 'target_term', 'targetText', 'target_text', 'translation') ?? '';
    if (!source) {
      errors.push(`Entry ${i + 1}: missing source`);
      return;
    }
    const flag = (...keys: string[]) => keys.some((k) => o[k] === true || (typeof o[k] === 'string' && truthy(o[k] as string)));
    rows.push({
      source,
      target,
      sourceLang: pick('sourceLang', 'source_lang'),
      targetLang: pick('targetLang', 'target_lang'),
      doNotTranslate: flag('doNotTranslate', 'do_not_translate', 'dnt'),
      caseSensitive: flag('caseSensitive', 'case_sensitive'),
      notes: pick('notes', 'note', 'comment') ?? null,
    });
  });
  return { rows, errors };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? '';
  });
}

/** Segment text from a TMX <seg>: inline codes (<bpt>, <ph>, …) keep their native content. */
function segText(inner: string): string {
  const withoutCdata = inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  const native = withoutCdata.replace(/<(bpt|ept|ph|it|ut)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, c: string) => decodeXml(c).replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  return decodeXml(native.replace(/<\/?(hi|sub)\b[^>]*>/gi, ''));
}

const baseLang = (c: string) => c.toLowerCase().split(/[-_]/)[0]!;

/**
 * TMX 1.4 translation units. With languages given, the matching variants are used (exact code
 * first, then same base language); otherwise the header srclang and the first other language.
 */
export function parseTmx(content: string, sourceLang?: string, targetLang?: string): ParseResult {
  const errors: string[] = [];
  const rows: ParsedRow[] = [];
  const srcHeader = /<header\b[^>]*\bsrclang\s*=\s*"([^"]+)"/i.exec(content)?.[1];
  const tuRe = /<tu\b[^>]*>([\s\S]*?)<\/tu>/gi;
  let n = 0;
  for (let m = tuRe.exec(content); m; m = tuRe.exec(content)) {
    n++;
    const tuvs: Array<{ lang: string; text: string }> = [];
    const tuvRe = /<tuv\b([^>]*)>([\s\S]*?)<\/tuv>/gi;
    for (let v = tuvRe.exec(m[1]!); v; v = tuvRe.exec(m[1]!)) {
      const lang = /(?:xml:)?lang\s*=\s*"([^"]+)"/i.exec(v[1]!)?.[1];
      const seg = /<seg\b[^>]*>([\s\S]*?)<\/seg>/i.exec(v[2]!)?.[1];
      if (lang && seg !== undefined) tuvs.push({ lang, text: segText(seg).trim() });
    }
    const find = (code: string | undefined, exclude?: string) => {
      if (!code || code === '*all*') return tuvs.find((t) => t.lang !== exclude);
      return tuvs.find((t) => t.lang.toLowerCase() === code.toLowerCase()) ?? tuvs.find((t) => baseLang(t.lang) === baseLang(code) && t.lang !== exclude);
    };
    const src = find(sourceLang ?? srcHeader);
    const tgt = targetLang ? find(targetLang, src?.lang) : tuvs.find((t) => t !== src && baseLang(t.lang) !== baseLang(src?.lang ?? ''));
    if (!src || !tgt || !src.text || !tgt.text) {
      if (errors.length < 50) errors.push(`Translation unit ${n}: no ${!src ? 'source' : 'target'} variant`);
      continue;
    }
    rows.push({ source: src.text, target: tgt.text, sourceLang: src.lang, targetLang: tgt.lang });
  }
  if (n === 0) errors.push('No <tu> elements found');
  return { rows, errors };
}

export function parseImport(format: 'csv' | 'tsv' | 'json' | 'tmx', content: string, langs: { sourceLang?: string; targetLang?: string } = {}): ParseResult {
  if (format === 'json') return parseJsonRows(content);
  if (format === 'tmx') return parseTmx(content, langs.sourceLang, langs.targetLang);
  return rowsFromTable(parseDelimited(content, format === 'csv' ? ',' : '\t'));
}

function csvField(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function toTmx(entries: ReadonlyArray<{ sourceLang: string; targetLang: string; source: string; target: string }>, srcLang: string): string {
  const tus = entries
    .map(
      (e) =>
        `  <tu>\n    <tuv xml:lang="${escapeXml(e.sourceLang)}"><seg>${escapeXml(e.source)}</seg></tuv>\n    <tuv xml:lang="${escapeXml(e.targetLang)}"><seg>${escapeXml(e.target)}</seg></tuv>\n  </tu>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<tmx version="1.4">\n <header creationtool="XY Translate" creationtoolversion="1" segtype="sentence" o-tmf="xy" adminlang="en" srclang="${escapeXml(srcLang)}" datatype="plaintext"/>\n <body>\n${tus}\n </body>\n</tmx>\n`;
}
