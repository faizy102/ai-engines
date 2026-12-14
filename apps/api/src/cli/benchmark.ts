/**
 * Inference benchmark: measures what this host can actually do instead of assuming it.
 *
 *   pnpm benchmark --model qwen3.5:4b --concurrency 1,2 --requests 4 --max-tokens 128
 *
 * For each concurrency level it fires `requests` chat completions directly at Ollama (bypassing
 * the platform scheduler on purpose, to measure raw capacity) and reports time to first token,
 * end-to-end latency (p50/p95), generation tokens/s, aggregate throughput, the model's resident
 * memory (from /api/ps) and host memory. Results are printed and saved as JSON in
 * benchmark-results/.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { OllamaAdapter, OllamaAdmin } from '@xy/ai-providers';
import type { ProviderConfig } from '@xy/ai-core';

const { values } = parseArgs({
  options: {
    'base-url': { type: 'string' },
    model: { type: 'string', default: process.env.DEFAULT_CHAT_MODEL ?? 'qwen3.5:4b' },
    concurrency: { type: 'string', default: '1,2' },
    requests: { type: 'string', default: '4' },
    'max-tokens': { type: 'string', default: '128' },
    'num-ctx': { type: 'string', default: process.env.DEFAULT_CONTEXT_WINDOW ?? '8192' },
    prompt: { type: 'string', default: 'short' },
    think: { type: 'boolean', default: false },
    out: { type: 'string', default: 'benchmark-results' },
  },
});

const PROMPTS: Record<string, string> = {
  short: 'Explain in three sentences what an ERP system does for a manufacturing company.',
  long:
    'You are reviewing the following business process description. ' +
    'Summarize the key risks and propose three improvements.\n\n' +
    'Our warehouse receives goods from twelve suppliers. Each delivery is checked against a purchase order, '.repeat(40),
};

interface Sample {
  ok: boolean;
  ttftMs: number | null;
  latencyMs: number;
  outputTokens: number;
  inputTokens: number;
  genTokensPerSec: number | null;
  error?: string;
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!);
};
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(2)} GB`;

async function main() {
  try {
    process.loadEnvFile(path.resolve(process.cwd(), '../../.env'));
  } catch {
    /* optional */
  }
  const baseUrl = values['base-url'] ?? process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
  const config: ProviderConfig = { type: 'OLLAMA', baseUrl, timeoutMs: 600_000, allowPrivateNetwork: true };
  const adapter = new OllamaAdapter(config);
  const admin = new OllamaAdmin(config);
  const model = values.model!;
  const levels = values.concurrency!.split(',').map((n) => Math.max(1, Number(n)));
  const perLevel = Math.max(1, Number(values.requests));
  const maxTokens = Number(values['max-tokens']);
  const numCtx = Number(values['num-ctx']);
  const prompt = PROMPTS[values.prompt!] ?? values.prompt!;

  console.log(`Ollama ${await admin.version()} at ${baseUrl}`);
  console.log(`Model ${model} | num_ctx ${numCtx} | max_tokens ${maxTokens} | ${os.cpus().length} CPUs | ${gb(os.totalmem())} RAM\n`);

  const run = async (): Promise<Sample> => {
    const start = Date.now();
    let ttft: number | null = null;
    let usage = { inputTokens: 0, outputTokens: 0, generationMs: 0 };
    try {
      for await (const chunk of adapter.chatStream({
        model,
        messages: [{ role: 'user', content: prompt }],
        params: { maxOutputTokens: maxTokens, contextWindow: numCtx, temperature: 0.2, reasoning: values.think ? true : undefined, keepAlive: '10m' },
      })) {
        if ((chunk.type === 'delta' || chunk.type === 'reasoning') && ttft === null) ttft = Date.now() - start;
        if (chunk.type === 'usage') usage = { ...chunk, generationMs: chunk.generationMs ?? 0 };
      }
      return {
        ok: true,
        ttftMs: ttft,
        latencyMs: Date.now() - start,
        outputTokens: usage.outputTokens,
        inputTokens: usage.inputTokens,
        genTokensPerSec: usage.generationMs > 0 ? Math.round((usage.outputTokens / (usage.generationMs / 1000)) * 10) / 10 : null,
      };
    } catch (err) {
      return { ok: false, ttftMs: ttft, latencyMs: Date.now() - start, outputTokens: 0, inputTokens: 0, genTokensPerSec: null, error: (err as Error).message };
    }
  };

  console.log('Warm-up (loads the model; load time excluded from results)...');
  const warm = await run();
  if (!warm.ok) throw new Error(`Warm-up failed: ${warm.error}`);

  const results = [];
  for (const level of levels) {
    const samples: Sample[] = [];
    const wallStart = Date.now();
    let next = 0;
    await Promise.all(
      Array.from({ length: level }, async () => {
        while (next < perLevel) {
          next++;
          samples.push(await run());
        }
      }),
    );
    const wallSec = (Date.now() - wallStart) / 1000;
    const ok = samples.filter((s) => s.ok);
    const running = await admin.running().catch(() => []);
    const resident = running.find((r) => r.name === model || r.name.startsWith(model));
    const row = {
      concurrency: level,
      requests: samples.length,
      failed: samples.length - ok.length,
      ttftP50Ms: pct(ok.map((s) => s.ttftMs ?? 0), 50),
      ttftP95Ms: pct(ok.map((s) => s.ttftMs ?? 0), 95),
      latencyP50Ms: pct(ok.map((s) => s.latencyMs), 50),
      latencyP95Ms: pct(ok.map((s) => s.latencyMs), 95),
      avgGenTokensPerSec: avg(ok.map((s) => s.genTokensPerSec ?? 0).filter(Boolean)),
      aggregateTokensPerSec: Math.round((ok.reduce((n, s) => n + s.outputTokens, 0) / wallSec) * 10) / 10,
      avgInputTokens: avg(ok.map((s) => s.inputTokens)),
      avgOutputTokens: avg(ok.map((s) => s.outputTokens)),
      modelResidentBytes: resident?.size ?? null,
      hostMemoryUsedBytes: os.totalmem() - os.freemem(),
      errors: [...new Set(samples.filter((s) => !s.ok).map((s) => s.error))],
    };
    results.push(row);
    console.log(
      `c=${level}: ${row.requests} req, ${row.failed} failed | TTFT p50 ${row.ttftP50Ms}ms p95 ${row.ttftP95Ms}ms | ` +
        `latency p50 ${row.latencyP50Ms}ms p95 ${row.latencyP95Ms}ms | gen ${row.avgGenTokensPerSec} tok/s | ` +
        `aggregate ${row.aggregateTokensPerSec} tok/s | model RAM ${row.modelResidentBytes ? gb(row.modelResidentBytes) : 'n/a'}`,
    );
  }

  const report = {
    timestamp: new Date().toISOString(),
    host: { cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, totalMemoryBytes: os.totalmem(), platform: `${os.type()} ${os.release()}` },
    ollama: { baseUrl, version: await admin.version() },
    settings: { model, numCtx, maxTokens, prompt: values.prompt, think: values.think, requestsPerLevel: perLevel },
    results,
    note:
      'Ollama serialises requests beyond OLLAMA_NUM_PARALLEL, so higher concurrency mostly raises latency. ' +
      'Use these numbers to set HOST_INFERENCE_CONCURRENCY and INFERENCE_QUEUE_MAX_SIZE.',
  };
  await fs.mkdir(values.out!, { recursive: true });
  const file = path.join(values.out!, `benchmark-${model.replace(/[^A-Za-z0-9.-]/g, '_')}-${Date.now()}.json`);
  await fs.writeFile(file, JSON.stringify(report, null, 2));
  console.log(`\nSaved ${file}`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
