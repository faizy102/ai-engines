import { describe, expect, it } from 'vitest';
import type { JobUnitResult } from '@xy/shared';
import {
  canRetryJob,
  fileNameFromDisposition,
  importFormatFromFileName,
  jobResultsToCsv,
  nonEmptyLines,
  parseDelimited,
  parseSegmentsFile,
  sortIssues,
  splitSegments,
  toCsv,
} from './translation';

describe('splitSegments', () => {
  it('uses one segment per non-empty line with line-number ids', () => {
    expect(splitSegments('Hello\n\nWorld\r\n  \nBye', 'lines')).toEqual([
      { id: '1', text: 'Hello' },
      { id: '3', text: 'World' },
      { id: '5', text: 'Bye' },
    ]);
  });

  it('keeps a multi-line text as one segment', () => {
    expect(splitSegments('Line one\nLine two\n\n', 'single')).toEqual([{ id: '1', text: 'Line one\nLine two' }]);
  });

  it('returns nothing for blank input', () => {
    expect(splitSegments('  \n ', 'lines')).toEqual([]);
    expect(splitSegments('  \n ', 'single')).toEqual([]);
  });
});

describe('nonEmptyLines', () => {
  it('drops blank lines and trailing whitespace', () => {
    expect(nonEmptyLines('a  \n\n b\n')).toEqual(['a', ' b']);
  });
});

describe('parseDelimited / toCsv', () => {
  it('parses quoted fields with commas, quotes and newlines', () => {
    expect(parseDelimited('id,text\r\n1,"Hello, ""world"""\n2,"two\nlines"\n')).toEqual([
      ['id', 'text'],
      ['1', 'Hello, "world"'],
      ['2', 'two\nlines'],
    ]);
  });

  it('strips a byte-order mark and skips empty rows', () => {
    expect(parseDelimited('﻿a\tb\n\n\tx\n', '\t')).toEqual([
      ['a', 'b'],
      ['', 'x'],
    ]);
  });

  it('round-trips through toCsv', () => {
    const csv = toCsv(['a', 'b'], [['x,y', 'say "hi"'], [1, null]]);
    expect(csv).toBe('a,b\r\n"x,y","say ""hi"""\r\n1,\r\n');
    expect(parseDelimited(csv)).toEqual([
      ['a', 'b'],
      ['x,y', 'say "hi"'],
      ['1', ''],
    ]);
  });
});

describe('parseSegmentsFile', () => {
  it('reads .txt line by line', () => {
    expect(parseSegmentsFile('in.txt', 'One\n\nTwo')).toEqual({
      segments: [
        { id: '1', text: 'One' },
        { id: '3', text: 'Two' },
      ],
      errors: [],
    });
  });

  it('reads CSV with an id/text header', () => {
    const r = parseSegmentsFile('in.CSV', 'key,source\nbtn.ok,OK\nbtn.cancel,"Cancel, now"\n');
    expect(r.segments).toEqual([
      { id: 'btn.ok', text: 'OK' },
      { id: 'btn.cancel', text: 'Cancel, now' },
    ]);
  });

  it('reads headerless CSV as id,text and single columns as text', () => {
    expect(parseSegmentsFile('a.csv', 'a,Hello\nb,World').segments).toEqual([
      { id: 'a', text: 'Hello' },
      { id: 'b', text: 'World' },
    ]);
    expect(parseSegmentsFile('a.csv', 'Hello\nWorld').segments).toEqual([
      { id: '1', text: 'Hello' },
      { id: '2', text: 'World' },
    ]);
  });

  it('reports duplicate ids and keeps the first', () => {
    const r = parseSegmentsFile('a.csv', 'id,text\nx,1\nx,2\n');
    expect(r.segments).toEqual([{ id: 'x', text: '1' }]);
    expect(r.errors[0]).toMatch(/Duplicate segment id "x"/);
  });

  it('reads the JSON shapes', () => {
    expect(parseSegmentsFile('a.json', '["a","","b"]').segments).toEqual([
      { id: '1', text: 'a' },
      { id: '3', text: 'b' },
    ]);
    expect(parseSegmentsFile('a.json', '{"segments":[{"id":7,"text":"x"}]}').segments).toEqual([{ id: '7', text: 'x' }]);
    expect(parseSegmentsFile('a.json', '{"title":"Hi","body":"There"}').segments).toEqual([
      { id: 'title', text: 'Hi' },
      { id: 'body', text: 'There' },
    ]);
  });

  it('reports invalid JSON and unsupported items', () => {
    expect(parseSegmentsFile('a.json', '{oops').errors[0]).toMatch(/Invalid JSON/);
    const r = parseSegmentsFile('a.json', '[{"id":"a"}, 3]');
    expect(r.segments).toEqual([]);
    expect(r.errors).toHaveLength(2);
  });
});

describe('importFormatFromFileName', () => {
  it('maps extensions', () => {
    expect(importFormatFromFileName('memory.TMX')).toBe('tmx');
    expect(importFormatFromFileName('terms.tsv')).toBe('tsv');
    expect(importFormatFromFileName('notes.docx')).toBeNull();
  });
});

describe('fileNameFromDisposition', () => {
  it('reads plain and RFC 5987 file names', () => {
    expect(fileNameFromDisposition('attachment; filename="tm-en-de.tmx"', 'x')).toBe('tm-en-de.tmx');
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''Gloss%C3%A4r.csv", 'x')).toBe('Glossär.csv');
    expect(fileNameFromDisposition(null, 'fallback.csv')).toBe('fallback.csv');
  });
});

describe('sortIssues', () => {
  it('orders errors before warnings before infos', () => {
    const sorted = sortIssues([{ severity: 'info' }, { severity: 'error' }, { severity: 'warning' }]);
    expect(sorted.map((i) => i.severity)).toEqual(['error', 'warning', 'info']);
  });
});

describe('canRetryJob', () => {
  const base = { purged: false, progress: { failed_units: 0, pending_units: 0 } };
  it('allows retries of finished jobs with failed units', () => {
    expect(canRetryJob({ ...base, status: 'PARTIAL', progress: { failed_units: 2, pending_units: 0 } })).toBe(true);
    expect(canRetryJob({ ...base, status: 'CANCELLED' })).toBe(true);
  });
  it('refuses running, completed and purged jobs', () => {
    expect(canRetryJob({ ...base, status: 'RUNNING', progress: { failed_units: 2, pending_units: 0 } })).toBe(false);
    expect(canRetryJob({ ...base, status: 'COMPLETED' })).toBe(false);
    expect(canRetryJob({ ...base, status: 'FAILED', purged: true, progress: { failed_units: 2, pending_units: 0 } })).toBe(false);
  });
});

describe('jobResultsToCsv', () => {
  it('writes one row per unit with issues flattened', () => {
    const unit: JobUnitResult = {
      segment_id: 's1',
      position: 0,
      target_lang: 'de',
      status: 'DONE',
      translation: 'Hallo, Welt',
      source_text: 'Hello, world',
      detected_source_lang: null,
      engine: 'mt',
      model: 'opus-mt-en-de',
      model_version: '1',
      cached: false,
      attempts: 1,
      validation: {
        valid: false,
        strategy: 'placeholders',
        protected_spans: 1,
        issues: [{ code: 'TAG_MISSING', severity: 'error', message: 'Tag <b> missing' }],
      },
      error: null,
    };
    const rows = parseDelimited(jobResultsToCsv([unit]));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([
      's1',
      '0',
      'de',
      'DONE',
      'Hello, world',
      'Hallo, Welt',
      '',
      'mt',
      'opus-mt-en-de',
      '1',
      'false',
      '1',
      'false',
      'error: Tag <b> missing',
      '',
    ]);
  });
});
