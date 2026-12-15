import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deliverJobWebhook, runTranslationJob, verifyWebhookSignature } from '@xy/translation';
import { createPlatformModel, createTestApp, register, startFakeOllama, type FakeOllama, type Session, type TestContext } from './harness';

/**
 * XY Translate end to end against a fake MT service (deterministic "translation": upper-case)
 * and the fake Ollama for LLM paths. Covers licensing gates, routing, tag protection, cache,
 * split fallback, batch jobs with retries, cancellation, signed callbacks, glossaries and QA.
 */

interface FakeMt {
  baseUrl: string;
  mode: 'upper' | 'drop-tags' | 'fail';
  translateCalls: Array<{ model: string; source_lang: string; target_lang: string; segments: string[] }>;
  close(): Promise<void>;
}

const MODELS = [
  {
    id: 'opus-mt-en-de',
    repo: 'Helsinki-NLP/opus-mt-en-de',
    revision: 'abc123',
    family: 'opus_mt',
    name: 'OPUS-MT en→de',
    license: 'cc-by-4.0',
    commercial_use: true,
    quantization: 'int8',
    languages: ['en', 'de'],
    pairs: [{ source: 'en', target: 'de' }],
    size_bytes: 80_000_000,
    installed_at: new Date().toISOString(),
    status: 'installed',
    progress: null,
    error: null,
    loaded: false,
    last_used_at: null,
  },
  {
    id: 'm2m100_418m',
    repo: 'facebook/m2m100_418M',
    revision: 'def456',
    family: 'm2m100',
    name: 'M2M100 418M',
    license: 'mit',
    commercial_use: true,
    quantization: 'int8',
    languages: ['en', 'de', 'fr', 'es'],
    pairs: null,
    size_bytes: 500_000_000,
    installed_at: new Date().toISOString(),
    status: 'installed',
    progress: null,
    error: null,
    loaded: false,
    last_used_at: null,
  },
];

async function startFakeMt(): Promise<FakeMt> {
  const state: FakeMt = { baseUrl: '', mode: 'upper', translateCalls: [], close: async () => undefined };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url === '/health') return send(200, { status: 'ok', version: 'fake' });
    if (req.url === '/v1/models') return send(200, { data: MODELS });
    if (req.url === '/v1/catalog') return send(200, { data: [] });
    if (req.url === '/v1/metrics') return send(200, { process: { cpu_percent: 1, rss_bytes: 1 }, counters: { requests: 1 } });
    if (req.url === '/v1/detect') {
      return send(200, { results: (body.texts as string[]).map((t) => ({ language: /^(der|die|das)\b/i.test(t) ? 'de' : 'en', confidence: 0.95 })) });
    }
    if (req.url === '/v1/translate') {
      state.translateCalls.push(body);
      if (state.mode === 'fail') return send(503, { error: { code: 'OVERLOADED', message: 'busy' } });
      const translations = (body.segments as string[]).map((s) => {
        let text = s.toUpperCase();
        if (state.mode === 'drop-tags') text = text.replace(/<\/?X\d+\/?>/g, '');
        // Stands in for an input over the service's token limit: the output is cut short.
        if (s.includes('ENDLESS')) return { text: text.slice(0, 10), alternatives: [], score: -0.1, truncated: true };
        return { text, alternatives: [], score: -0.1, truncated: false };
      });
      return send(200, { model: body.model, revision: null, family: 'x', translations, usage: { input_tokens: 10, output_tokens: 10 }, timings: { load_ms: 0, translate_ms: 5 } });
    }
    send(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise((r) => server.close(() => r()));
  return state;
}

let t: TestContext;
let mt: FakeMt;
let ollama: FakeOllama;
let admin: Session;
let llmAlias: string;

const post = (url: string, payload: unknown, headers = admin.headers) => t.app.inject({ method: 'POST', url, headers, payload: payload as object });
const get = (url: string, headers = admin.headers) => t.app.inject({ method: 'GET', url, headers });

beforeAll(async () => {
  mt = await startFakeMt();
  ollama = await startFakeOllama();
  process.env.TRANSLATE_BASE_URL = mt.baseUrl;
  process.env.ALLOW_PRIVATE_WEBHOOK_URLS = 'true';
  t = await createTestApp();
  admin = await register(t.app, 'translate');
  await t.deps.db.user.update({ where: { id: admin.userId }, data: { platformRole: 'SUPER_ADMIN' } });
  const { model } = await createPlatformModel(t.deps, ollama.baseUrl);
  llmAlias = model.alias;
});

afterAll(async () => {
  await t?.close();
  await mt?.close();
  await ollama?.close();
  delete process.env.TRANSLATE_BASE_URL;
  delete process.env.ALLOW_PRIVATE_WEBHOOK_URLS;
});

describe('MT models and licensing', () => {
  it('syncs installed models disabled, and refuses to translate with them', async () => {
    const sync = await post('/v1/translation/models/sync', {});
    expect(sync.statusCode).toBe(200);
    expect(sync.json().added.sort()).toEqual(['m2m100_418m', 'opus-mt-en-de']);
    const res = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', text: 'Hello' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('UNSUPPORTED_LANGUAGE_PAIR');
  });

  it('requires a license acknowledgement before enabling', async () => {
    const denied = await t.app.inject({ method: 'PATCH', url: '/v1/translation/models/opus-mt-en-de', headers: admin.headers, payload: { isEnabled: true } });
    expect(denied.statusCode).toBe(409);
    expect(denied.json().error.code).toBe('LICENSE_REVIEW_REQUIRED');
    for (const id of ['opus-mt-en-de', 'm2m100_418m']) {
      const ok = await t.app.inject({ method: 'PATCH', url: `/v1/translation/models/${id}`, headers: admin.headers, payload: { isEnabled: true, acknowledgeLicense: true } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ isEnabled: true, licenseAcknowledged: true });
    }
  });

  it('lists languages and the engines for a pair (bilingual model first)', async () => {
    const res = await get('/v1/languages?source=en&target=de');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.languages.map((l: { code: string }) => l.code)).toEqual(expect.arrayContaining(['en', 'de', 'fr']));
    expect(body.pair.candidates.map((c: { model: string }) => c.model).slice(0, 2)).toEqual(['opus-mt-en-de', 'm2m100_418m']);
    expect(body.pair.candidates.at(-1).engine).toBe('llm');
  });
});

describe('synchronous MT translation', () => {
  it('protects tags, reports validation and usage', async () => {
    const res = await post('/v1/translate', {
      source_lang: 'en',
      target_lang: 'de',
      segments: [
        { id: 'a', text: 'Click <b>Save</b> now, {name}!' },
        { id: 'b', text: 'Line one\nline two' },
        { id: 'c', text: '<br/>' },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.model).toBe('opus-mt-en-de');
    const [a, b, c] = body.results;
    expect(a).toMatchObject({ id: 'a', status: 'ok', translation: 'CLICK <b>SAVE</b> NOW, {name}!', engine: 'mt', model: 'opus-mt-en-de', cached: false });
    expect(a.validation).toMatchObject({ valid: true, strategy: 'placeholders', protected_spans: 3 });
    expect(b.translation).toBe('LINE ONE\nLINE TWO');
    expect(c).toMatchObject({ status: 'ok', translation: '<br/>' });
    expect(body.usage.segments).toBe(3);
    // The engine never saw the real markup.
    expect(mt.translateCalls.at(-1)!.segments.join(' ')).not.toMatch(/<b>|\{name\}/);
  });

  it('serves repeated segments from the cache', async () => {
    const res = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', text: 'Click <b>Save</b> now, {name}!' });
    expect(res.json().results[0]).toMatchObject({ cached: true, translation: 'CLICK <b>SAVE</b> NOW, {name}!' });
    expect(res.json().usage.cached_segments).toBe(1);
  });

  it('falls back to translating text runs when the engine drops placeholders', async () => {
    mt.mode = 'drop-tags';
    try {
      const res = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', text: 'Open <i>the</i> door', options: { use_cache: false } });
      const r = res.json().results[0];
      expect(r).toMatchObject({ status: 'ok', translation: 'OPEN <i>THE</i> DOOR' });
      expect(r.validation.strategy).toBe('split');
      expect(r.validation.issues.map((i: { code: string }) => i.code)).toContain('PLACEHOLDER_FALLBACK');
    } finally {
      mt.mode = 'upper';
    }
  });

  it('sends one sentence per input, and fails a segment the engine cut short', async () => {
    const res = await post('/v1/translate', {
      source_lang: 'en',
      target_lang: 'de',
      segments: [
        { id: 'p', text: 'The first sentence is here. The second one follows. <b>The third ends it.</b>' },
        { id: 'long', text: 'A short opening sentence. Then an ENDLESS sentence that never stops' },
      ],
      options: { use_cache: false },
    });
    const [p, long] = res.json().results;
    expect(p).toMatchObject({ status: 'ok', translation: 'THE FIRST SENTENCE IS HERE. THE SECOND ONE FOLLOWS. <b>THE THIRD ENDS IT.</b>' });
    expect(mt.translateCalls.at(-1)!.segments).toContain('The second one follows.');
    expect(long).toMatchObject({ status: 'failed', translation: null, error: { code: 'SEGMENT_TOO_LONG' } });
  });

  it('routes other pairs to the many-to-many model and detects the source', async () => {
    const res = await post('/v1/translate', { target_lang: 'fr', segments: [{ id: '1', text: 'Good morning everyone' }] });
    expect(res.statusCode).toBe(200);
    expect(res.json().results[0]).toMatchObject({ model: 'm2m100_418m', source_lang: 'en', detected_source_lang: { code: 'en' } });
  });

  it('enforces glossary terms through placeholders', async () => {
    const g = await post('/v1/translation/glossaries', { name: 'UI', sourceLang: 'en', targetLang: 'de' });
    expect(g.statusCode).toBe(201);
    const imp = await post(`/v1/translation/glossaries/${g.json().id}/import`, { format: 'csv', content: 'source,target,dnt\nSave,Speichern,\nXY Cloud,,yes\n' });
    expect(imp.json()).toMatchObject({ imported: 2, updated: 0 });
    const res = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', text: 'Save it in XY Cloud', glossary_id: g.json().id, options: { use_cache: false } });
    expect(res.json().results[0].translation).toBe('Speichern IT IN XY Cloud');
    // Inline entries for another target language are ignored.
    const inline = await post('/v1/translate', {
      source_lang: 'en',
      target_lang: 'de',
      text: 'Save the meeting notes',
      glossary: [
        { source: 'meeting', target: 'Besprechung', target_lang: 'de' },
        { source: 'notes', target: 'notas', target_lang: 'es' },
      ],
      options: { use_cache: false },
    });
    expect(inline.json().results[0].translation).toBe('SAVE THE Besprechung NOTES');
  });

  it('rejects duplicate ids and oversize synchronous requests', async () => {
    const dup = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', segments: [{ id: 'x', text: 'a' }, { id: 'x', text: 'b' }] });
    expect(dup.statusCode).toBe(400);
    const big = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', segments: Array.from({ length: 101 }, (_, i) => ({ id: String(i), text: 'x' })) });
    expect(big.statusCode).toBe(413);
  });
});

describe('API keys', () => {
  it('limits a translate-only key to MT', async () => {
    const key = await post('/v1/api-keys', { name: 'mt only', scopes: ['translate'] });
    expect(key.statusCode).toBe(200);
    const headers = { authorization: `Bearer ${key.json().secret}` };
    const ok = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', text: 'Hi' }, headers);
    expect(ok.statusCode).toBe(200);
    const llm = await post('/v1/translate', { source_lang: 'en', target_lang: 'de', text: 'Hi', engine: 'llm' }, headers);
    expect(llm.statusCode).toBe(403);
    const ai = await post('/v1/ai/translate', { source_lang: 'en', target_lang: 'de', text: 'Hi' }, headers);
    expect(ai.statusCode).toBe(403);
  });
});

describe('batch jobs', () => {
  it('runs a multi-target job and delivers a signed callback', async () => {
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
    const receiver = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(204).end();
    });
    await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
    try {
      const create = await t.app.inject({
        method: 'POST',
        url: '/v1/translate/batch',
        headers: { ...admin.headers, 'idempotency-key': 'batch-test-0001' },
        payload: {
          source_lang: 'en',
          target_langs: ['de', 'fr'],
          segments: [
            { id: 's1', text: 'Hello <b>world</b>' },
            { id: 's2', text: 'Second segment' },
            { id: 's3', text: 'Third' },
          ],
          external_id: 'doc-42',
          callback_url: url,
          callback_secret: 'a-very-secret-signing-key',
        },
      });
      expect(create.statusCode).toBe(202);
      const job = create.json();
      expect(job).toMatchObject({ status: 'QUEUED', segment_count: 3, progress: { total_units: 6 }, external_id: 'doc-42' });

      const again = await t.app.inject({ method: 'POST', url: '/v1/translate/batch', headers: { ...admin.headers, 'idempotency-key': 'batch-test-0001' }, payload: { source_lang: 'en', target_lang: 'de', segments: [{ id: 'z', text: 'z' }] } });
      expect(again.statusCode).toBe(200);
      expect(again.json().id).toBe(job.id);

      const run = await runTranslationJob(t.deps.translation, job.id, { defaultChatAlias: llmAlias, finalAttempt: false });
      expect(run).toEqual({ status: 'COMPLETED', notify: true });

      const done = (await get(`/v1/jobs/${job.id}`)).json();
      expect(done.progress).toMatchObject({ done_units: 6, failed_units: 0, percent: 100 });
      const results = (await get(`/v1/jobs/${job.id}/results?target_lang=de&include_source=true`)).json();
      expect(results.data.map((u: { segment_id: string; translation: string }) => [u.segment_id, u.translation])).toEqual([
        ['s1', 'HELLO <b>WORLD</b>'],
        ['s2', 'SECOND SEGMENT'],
        ['s3', 'THIRD'],
      ]);
      expect(results.data[0]).toMatchObject({ model: 'opus-mt-en-de', source_text: 'Hello <b>world</b>' });

      const delivery = await deliverJobWebhook(t.deps.translation, job.id, 'delivery-1', false);
      expect(delivery.delivered).toBe(true);
      expect(received).toHaveLength(1);
      const hook = received[0]!;
      expect(hook.headers['xy-event']).toBe('translation.job.finished');
      expect(verifyWebhookSignature('a-very-secret-signing-key', hook.body, String(hook.headers['xy-signature']))).toBe(true);
      expect(JSON.parse(hook.body).data).toMatchObject({ id: job.id, status: 'COMPLETED', external_id: 'doc-42' });
    } finally {
      await new Promise((r) => receiver.close(r));
    }
  });

  it('keeps units pending while the engine is down, then resumes', async () => {
    const create = await post('/v1/translate/batch', { source_lang: 'en', target_lang: 'de', segments: [{ id: '1', text: 'Retry me please' }], options: { use_cache: false } });
    const id = create.json().id;
    mt.mode = 'fail';
    try {
      const first = await runTranslationJob(t.deps.translation, id, { defaultChatAlias: llmAlias, finalAttempt: false });
      expect(first.status).toBe('RETRY');
    } finally {
      mt.mode = 'upper';
    }
    const unit = await t.deps.db.translationUnit.findFirstOrThrow({ where: { jobId: id } });
    expect(unit).toMatchObject({ status: 'PENDING', attempts: 1 });
    const second = await runTranslationJob(t.deps.translation, id, { defaultChatAlias: llmAlias, finalAttempt: false });
    expect(second.status).toBe('COMPLETED');
  });

  it('cancels a queued job and refuses unsupported pairs up front', async () => {
    const create = await post('/v1/translate/batch', { source_lang: 'en', target_lang: 'de', segments: [{ id: '1', text: 'x' }] });
    const cancel = await post(`/v1/jobs/${create.json().id}/cancel`, {});
    expect(cancel.json()).toMatchObject({ status: 'CANCELLED' });
    const run = await runTranslationJob(t.deps.translation, create.json().id, { defaultChatAlias: llmAlias, finalAttempt: false });
    expect(run.status).toBe('SKIPPED');
    const bad = await post('/v1/translate/batch', { source_lang: 'en', target_lang: 'ja', engine: 'mt', segments: [{ id: '1', text: 'x' }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('UNSUPPORTED_LANGUAGE_PAIR');
  });
});

describe('LLM translation', () => {
  it('translates with an LLM, mapping JSON results back by id and restoring tags', async () => {
    ollama.tokens = [JSON.stringify({ translations: [{ id: 's1', translation: 'Hallo <x1>Welt</x1>' }, { id: 's2', translation: 'Tschüss' }] })];
    const res = await post('/v1/ai/translate', {
      source_lang: 'en',
      target_lang: 'de',
      model: llmAlias,
      segments: [
        { id: 'one', text: 'Hello <b>world</b>' },
        { id: 'two', text: 'Bye' },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().results.map((r: { id: string; translation: string; engine: string }) => [r.id, r.translation, r.engine])).toEqual([
      ['one', 'Hallo <b>Welt</b>', 'llm'],
      ['two', 'Tschüss', 'llm'],
    ]);
    const prompt = JSON.stringify(ollama.chatRequests.at(-1));
    expect(prompt).toContain('<x1>world</x1>');
    expect(prompt).not.toContain('<b>');
  });

  it('never returns a segment whose tags the model broke', async () => {
    ollama.tokens = [JSON.stringify({ translations: [{ id: 's1', translation: 'Hallo Welt' }] })];
    const before = ollama.chatRequests.length;
    const res = await post('/v1/ai/translate', { source_lang: 'en', target_lang: 'de', model: llmAlias, text: 'Hello <b>world</b>' });
    const r = res.json().results[0];
    expect(r).toMatchObject({ status: 'failed', translation: null });
    expect(r.error.code).toBe('TAG_VALIDATION_FAILED');
    expect(ollama.chatRequests.length - before).toBe(2); // first attempt + one retry with feedback
  });
});

describe('QA and routes', () => {
  it('runs deterministic QA checks', async () => {
    const res = await post('/v1/ai/qa', {
      source_lang: 'en',
      target_lang: 'de',
      segments: [
        { id: '1', source: 'Pay <b>25</b> EUR', translation: 'Zahlen Sie 52 EUR' },
        { id: '2', source: 'Fine', translation: 'Gut' },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.summary).toMatchObject({ segments: 2, passed: 1 });
    expect(body.results[0].issues.map((i: { code: string }) => i.code)).toEqual(expect.arrayContaining(['TAG_MISSING', 'NUMBER_MISSING']));
  });

  it('lets an organization route a pair to an LLM', async () => {
    const route = await post('/v1/translation/routes', { sourceLang: 'en', targetLang: 'de', engine: 'LLM', model: llmAlias });
    expect(route.statusCode).toBe(201);
    const langs = (await get('/v1/languages?source=en&target=de')).json();
    expect(langs.pair.candidates[0]).toMatchObject({ engine: 'llm', model: llmAlias, via: 'route' });
    await t.app.inject({ method: 'DELETE', url: `/v1/translation/routes/${route.json().id}`, headers: admin.headers });
  });

  it('reports translation statistics', async () => {
    const res = await get('/v1/translation/stats');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.summary.segments).toBeGreaterThan(5);
    expect(body.byModel.map((m: { model: string }) => m.model)).toContain('opus-mt-en-de');
    expect(body.jobs.completed).toBeGreaterThanOrEqual(2);
  });
});
