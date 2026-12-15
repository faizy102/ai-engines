/**
 * Translation benchmark: measures engines end to end through the XY API (scheduler, tag
 * protection and validation included), so the numbers are what clients will see.
 *
 *   pnpm --filter @xy/api translate-benchmark --api-key xyai_sk_... --source en --target de \
 *     --engines mt:opus-mt-en-de,mt:m2m100_418m,llm:qwen3.5:4b --test-set flores-en-de.jsonl \
 *     --glossary terms.csv --mt-url http://localhost:8100
 *
 * Reports per engine: segments/s, words/min, characters/s, request latency (p50/p95), failed
 * segments, tag-preservation accuracy (segments with markup returned with intact markup),
 * terminology accuracy (glossary targets present), placeholder-fallback rate, corpus chrF when
 * references exist, and the MT service's CPU and memory while it ran. Writes:
 *   benchmark-results/translate-<ts>.json   summary
 *   benchmark-results/translate-<ts>-<engine>.comet.jsonl  {src, mt, ref} for COMET
 *     (python -m xy_translate.comet_score --input <file>, see services/translate/README.md)
 *   benchmark-results/translate-<ts>-human-eval.csv  blind side-by-side sheet for raters
 *   benchmark-results/translate-<ts>-human-eval-key.csv  which engine each letter was (keep it from raters)
 *
 * Automatic metrics are indicators, not quality claims: compare engines on your own content
 * with COMET and human evaluation before choosing one.
 *
 * Test set formats: JSONL lines {"id"?, "source", "reference"?} or TSV "source<TAB>reference".
 * Without --test-set a built-in set of UI strings with markup is used (no references).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { compareMarkup, corpusChrf, countCharacters, countWords, DEFAULT_PROTECTION, parseDelimited, protect, type ProtectConfig } from '@xy/translation';

const { values } = parseArgs({
  options: {
    'api-url': { type: 'string', default: process.env.XY_API_URL ?? 'http://localhost:4000' },
    'api-key': { type: 'string', default: process.env.XY_API_KEY },
    source: { type: 'string', default: 'en' },
    target: { type: 'string', default: 'de' },
    engines: { type: 'string', default: 'mt:' },
    'test-set': { type: 'string' },
    glossary: { type: 'string' },
    limit: { type: 'string', default: '200' },
    'batch-size': { type: 'string', default: '16' },
    concurrency: { type: 'string', default: '1' },
    'mt-url': { type: 'string', default: process.env.TRANSLATE_BASE_URL },
    'mt-token': { type: 'string', default: process.env.TRANSLATE_API_TOKEN },
    'no-cache': { type: 'boolean', default: true },
    out: { type: 'string', default: 'benchmark-results' },
  },
});

interface TestItem {
  id: string;
  source: string;
  reference: string | null;
}

interface EngineSpec {
  engine: 'mt' | 'llm' | 'auto';
  model: string | null;
  label: string;
}

const BUILT_IN = [
  'Click <b>Save</b> to keep your changes.',
  'Hello {name}, you have {count} new messages.',
  'Your order #%d has been shipped to %s.',
  'Read our <a href="https://example.com/terms">terms of service</a> before continuing.',
  'Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save the document.',
  '{count, plural, one {# file was deleted} other {# files were deleted}}',
  'Contact support@example.com if the problem persists.',
  'The invoice total is 1,250.00 EUR, due on 2026-03-31.',
  'Line one of the address\nLine two of the address',
  'Upload failed: the file is larger than <strong>25 MB</strong>.',
  'Use the <code>--force</code> flag to overwrite existing files.',
  'Welcome back! Your trial ends in {days} days.',
  'Select <i>Settings</i> &gt; <i>Privacy</i> to change who can see your profile.',
  'Password must contain at least 8 characters.',
  'Are you sure you want to delete <b>{project}</b>? This cannot be undone.',
  'Download the report as PDF or CSV.',
  'Two-factor authentication is now <em>enabled</em> for your account.',
  'Your session expired. Please sign in again.',
  'Shipping is free for orders over $50.',
  'Drag and drop files here, or <u>browse</u> to upload.',
].map((source, i) => ({ id: `b${i + 1}`, source, reference: null }));

const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!);
};
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

async function loadTestSet(file: string | undefined, limit: number): Promise<TestItem[]> {
  if (!file) return BUILT_IN.slice(0, limit);
  const text = await fs.readFile(file, 'utf8');
  const items: TestItem[] = [];
  if (file.endsWith('.jsonl') || file.endsWith('.json')) {
    text.split('\n').forEach((line, i) => {
      if (!line.trim()) return;
      const o = JSON.parse(line) as { id?: string; source?: string; src?: string; reference?: string; ref?: string };
      const source = o.source ?? o.src;
      if (source) items.push({ id: String(o.id ?? i + 1), source, reference: o.reference ?? o.ref ?? null });
    });
  } else {
    parseDelimited(text, '\t').forEach((row, i) => {
      if (row[0]?.trim()) items.push({ id: String(i + 1), source: row[0], reference: row[1] ?? null });
    });
  }
  return items.slice(0, limit);
}

async function loadGlossary(file: string | undefined): Promise<Array<{ source: string; target: string }>> {
  if (!file) return [];
  const rows = parseDelimited(await fs.readFile(file, 'utf8'), file.endsWith('.tsv') ? '\t' : ',');
  const first = rows[0]?.map((c) => c.trim().toLowerCase()) ?? [];
  const body = first.includes('source') ? rows.slice(1) : rows;
  return body.filter((r) => r[0]?.trim() && r[1]?.trim()).map((r) => ({ source: r[0]!.trim(), target: r[1]!.trim() }));
}

function parseEngines(spec: string): EngineSpec[] {
  return spec.split(',').map((raw) => {
    const [engine, ...rest] = raw.trim().split(':');
    if (engine !== 'mt' && engine !== 'llm' && engine !== 'auto') throw new Error(`Engine spec "${raw}": expected mt:<model>, llm:<alias> or auto:`);
    const model = rest.join(':') || null;
    return { engine, model, label: model ? `${engine}:${model}` : engine };
  });
}

interface MtSample {
  cpu: number | null;
  rss: number | null;
}

/** Polls the MT service's /v1/metrics while a run is in progress. */
function sampleMt(url: string | undefined, token: string | undefined) {
  const samples: MtSample[] = [];
  if (!url) return { samples, stop: () => undefined };
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const timer = setInterval(() => {
    fetch(`${url.replace(/\/$/, '')}/v1/metrics`, { headers, signal: AbortSignal.timeout(2000) })
      .then((r) => r.json() as Promise<{ process?: { cpu_percent?: number; rss_bytes?: number } }>)
      .then((m) => samples.push({ cpu: m.process?.cpu_percent ?? null, rss: m.process?.rss_bytes ?? null }))
      .catch(() => undefined);
  }, 1000);
  return { samples, stop: () => clearInterval(timer) };
}

interface SegmentOut {
  id: string;
  status: 'ok' | 'failed';
  translation: string | null;
  validation: { strategy: string; issues: Array<{ code: string; severity: string }> };
  error: { code: string; message: string } | null;
}

async function runEngine(spec: EngineSpec, items: TestItem[], glossary: Array<{ source: string; target: string }>) {
  const apiUrl = values['api-url']!.replace(/\/$/, '');
  const batchSize = Math.max(1, Number(values['batch-size']));
  const concurrency = Math.max(1, Number(values.concurrency));
  const batches: TestItem[][] = [];
  for (let i = 0; i < items.length; i += batchSize) batches.push(items.slice(i, i + batchSize));
  const outputs = new Map<string, SegmentOut>();
  const latencies: number[] = [];
  const errors: string[] = [];
  const mt = sampleMt(spec.engine === 'llm' ? undefined : values['mt-url'], values['mt-token']);

  const started = Date.now();
  let next = 0;
  const workerLoop = async () => {
    while (next < batches.length) {
      const batch = batches[next++]!;
      const t0 = Date.now();
      try {
        const res = await fetch(`${apiUrl}/v1/translate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${values['api-key']}` },
          body: JSON.stringify({
            source_lang: values.source,
            target_lang: values.target,
            engine: spec.engine,
            ...(spec.model ? { model: spec.model } : {}),
            segments: batch.map((b) => ({ id: b.id, text: b.source })),
            ...(glossary.length ? { glossary: glossary.map((g) => ({ source: g.source, target: g.target })) } : {}),
            options: { use_cache: !values['no-cache'] },
          }),
          signal: AbortSignal.timeout(30 * 60_000),
        });
        const body = (await res.json()) as { results?: SegmentOut[]; error?: { code: string; message: string } };
        latencies.push(Date.now() - t0);
        if (!res.ok || !body.results) {
          errors.push(`${res.status} ${body.error?.code ?? ''} ${body.error?.message ?? ''}`.trim());
          continue;
        }
        for (const r of body.results) outputs.set(r.id, r);
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, workerLoop));
  const wallMs = Date.now() - started;
  mt.stop();

  // Metrics over the whole test set.
  const config: ProtectConfig = { format: 'auto', options: DEFAULT_PROTECTION };
  const ok = items.filter((i) => outputs.get(i.id)?.status === 'ok');
  const chars = items.reduce((n, i) => n + countCharacters(i.source), 0);
  const words = items.reduce((n, i) => n + countWords(i.source), 0);

  const withMarkup = items.filter((i) => protect(i.source, config).spans.some((s) => s.kind !== 'number'));
  const markupIntact = withMarkup.filter((i) => {
    const o = outputs.get(i.id);
    return o?.status === 'ok' && o.translation !== null && !compareMarkup(i.source, o.translation, config).some((x) => x.severity === 'error');
  });
  const tagFailures = items.filter((i) => outputs.get(i.id)?.error?.code === 'TAG_VALIDATION_FAILED').length;
  const fallbacks = items.filter((i) => outputs.get(i.id)?.validation.issues.some((x) => x.code === 'PLACEHOLDER_FALLBACK')).length;

  let termTotal = 0;
  let termHit = 0;
  for (const i of items) {
    const o = outputs.get(i.id);
    for (const g of glossary) {
      if (!i.source.toLowerCase().includes(g.source.toLowerCase())) continue;
      termTotal++;
      if (o?.translation?.toLowerCase().includes(g.target.toLowerCase())) termHit++;
    }
  }

  const refs = items.filter((i) => i.reference !== null);
  const chrf = refs.length ? round(corpusChrf(refs.map((i) => outputs.get(i.id)?.translation ?? ''), refs.map((i) => i.reference!)), 2) : null;

  const cpu = mt.samples.map((s) => s.cpu).filter((x): x is number => x !== null);
  const rss = mt.samples.map((s) => s.rss).filter((x): x is number => x !== null);
  return {
    engine: spec.label,
    segments: items.length,
    ok: ok.length,
    failed: items.length - ok.length,
    requestErrors: errors.slice(0, 10),
    wallMs,
    segmentsPerSecond: round(items.length / (wallMs / 1000), 2),
    wordsPerMinute: round(words / (wallMs / 60_000)),
    charactersPerSecond: round(chars / (wallMs / 1000)),
    latencyMs: { p50: pct(latencies, 50), p95: pct(latencies, 95), batchSize },
    tagPreservation: withMarkup.length ? { segments: withMarkup.length, intact: markupIntact.length, accuracy: round((markupIntact.length / withMarkup.length) * 100) } : null,
    tagValidationFailures: tagFailures,
    placeholderFallbacks: fallbacks,
    terminology: termTotal ? { occurrences: termTotal, correct: termHit, accuracy: round((termHit / termTotal) * 100) } : null,
    chrF: chrf,
    mtService: cpu.length || rss.length ? { avgCpuPercent: cpu.length ? round(cpu.reduce((a, b) => a + b, 0) / cpu.length) : null, maxRssMb: rss.length ? round(Math.max(...rss) / 1024 ** 2) : null } : null,
    outputs,
  };
}

const csvField = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

async function main() {
  try {
    process.loadEnvFile(path.resolve(process.cwd(), '../../.env'));
  } catch {
    /* optional */
  }
  if (!values['api-key']) throw new Error('--api-key (or XY_API_KEY) is required: create an API key with the "translate" (and "ai_translate" for LLMs) scope');
  const items = await loadTestSet(values['test-set'], Math.max(1, Number(values.limit)));
  const glossary = await loadGlossary(values.glossary);
  const engines = parseEngines(values.engines!);
  console.log(`XY Translate benchmark: ${items.length} segments ${values.source}→${values.target}, ${engines.length} engine(s), ${os.cpus().length} CPUs, ${round(os.totalmem() / 1024 ** 3, 1)} GB RAM`);
  console.log(`API ${values['api-url']}${values['mt-url'] ? ` | MT metrics ${values['mt-url']}` : ''}\n`);

  const results: Array<Awaited<ReturnType<typeof runEngine>>> = [];
  for (const spec of engines) {
    process.stdout.write(`${spec.label} … `);
    const r = await runEngine(spec, items, glossary);
    results.push(r);
    console.log(
      `${r.ok}/${r.segments} ok | ${r.segmentsPerSecond} seg/s | ${r.wordsPerMinute} words/min | ${r.charactersPerSecond} chars/s | p50 ${r.latencyMs.p50} ms p95 ${r.latencyMs.p95} ms` +
        (r.tagPreservation ? ` | tags ${r.tagPreservation.accuracy}%` : '') +
        (r.terminology ? ` | terms ${r.terminology.accuracy}%` : '') +
        (r.chrF !== null ? ` | chrF ${r.chrF}` : '') +
        (r.mtService ? ` | MT cpu ${r.mtService.avgCpuPercent}% rss ${r.mtService.maxRssMb} MB` : ''),
    );
    if (r.requestErrors.length) console.log(`  request errors: ${r.requestErrors.join(' | ')}`);
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(values.out!);
  await fs.mkdir(outDir, { recursive: true });
  const summary = {
    createdAt: new Date().toISOString(),
    host: { cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model ?? null, totalMemGb: round(os.totalmem() / 1024 ** 3, 1) },
    pair: `${values.source}-${values.target}`,
    testSet: values['test-set'] ?? 'built-in UI strings (no references)',
    segments: items.length,
    glossaryTerms: glossary.length,
    note: 'Automatic metrics only. Confirm quality with COMET (see the .comet.jsonl files) and human evaluation before drawing conclusions.',
    results: results.map(({ outputs: _o, ...r }) => r),
  };
  const summaryFile = path.join(outDir, `translate-${ts}.json`);
  await fs.writeFile(summaryFile, JSON.stringify(summary, null, 2));

  for (const r of results) {
    const lines = items.map((i) => JSON.stringify({ src: i.source, mt: r.outputs.get(i.id)?.translation ?? '', ...(i.reference ? { ref: i.reference } : {}) }));
    await fs.writeFile(path.join(outDir, `translate-${ts}-${r.engine.replace(/[^\w.-]+/g, '_')}.comet.jsonl`), lines.join('\n') + '\n');
  }

  // Blind sheet: engine order is shuffled per row (Fisher-Yates). The key that maps letters back
  // to engines goes to a separate file, so the sheet can be handed to raters as is.
  const letters = results.map((_, k) => String.fromCharCode(65 + k));
  const header = ['id', 'source', 'reference', ...letters.flatMap((l) => [`output_${l}`, `adequacy_${l} (1-5)`, `fluency_${l} (1-5)`])];
  const rows: string[][] = [];
  const keyRows: string[][] = [['id', ...letters]];
  for (const i of items) {
    const order = results.map((_, k) => k);
    for (let k = order.length - 1; k > 0; k--) {
      const j = Math.floor(Math.random() * (k + 1));
      [order[k], order[j]] = [order[j]!, order[k]!];
    }
    rows.push([i.id, i.source, i.reference ?? '', ...order.flatMap((k) => [results[k]!.outputs.get(i.id)?.translation ?? '[failed]', '', ''])]);
    keyRows.push([i.id, ...order.map((k) => results[k]!.engine)]);
  }
  const toCsvText = (table: string[][]) => table.map((r) => r.map((v) => csvField(String(v))).join(',')).join('\r\n') + '\r\n';
  await fs.writeFile(path.join(outDir, `translate-${ts}-human-eval.csv`), toCsvText([header, ...rows]));
  await fs.writeFile(path.join(outDir, `translate-${ts}-human-eval-key.csv`), toCsvText(keyRows));
  console.log(`\nSaved ${summaryFile} (+ COMET inputs and a human-evaluation sheet).`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
