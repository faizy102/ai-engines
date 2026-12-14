import { describe, expect, it } from 'vitest';
import { modelUsability, parseModelSettings, type ModelWithProvider } from './model-catalog';

function model(overrides: { model?: Partial<ModelWithProvider>; provider?: Partial<ModelWithProvider['provider']> } = {}): ModelWithProvider {
  const now = new Date();
  return {
    id: 'm1',
    providerId: 'p1',
    organizationId: null,
    name: 'qwen3.5:4b',
    alias: 'qwen3.5:4b',
    displayName: 'Qwen3.5 4B',
    capabilities: ['chat', 'streaming'],
    contextWindow: 8192,
    maxOutputTokens: 2048,
    isEnabled: true,
    status: 'AVAILABLE',
    sizeBytes: null,
    inputCostPer1M: null,
    outputCostPer1M: null,
    fallbackModelId: null,
    settings: {},
    details: {},
    createdAt: now,
    updatedAt: now,
    ...overrides.model,
    provider: {
      id: 'p1',
      organizationId: null,
      name: 'Local Ollama',
      type: 'OLLAMA',
      baseUrl: 'http://ollama:11434',
      encryptedApiKey: null,
      apiKeyHint: null,
      encryptedHeaders: null,
      isEnabled: true,
      isSelfHosted: true,
      usesHostPool: true,
      timeoutMs: 120_000,
      maxConcurrency: 1,
      defaultModelId: null,
      fallbackModelId: null,
      healthStatus: 'HEALTHY',
      lastHealthCheckAt: null,
      lastHealthError: null,
      createdAt: now,
      updatedAt: now,
      ...overrides.provider,
    },
  } as ModelWithProvider;
}

const strict = { allowExternalProviders: false };

describe('modelUsability', () => {
  it('accepts an enabled, available, self-hosted model', () => {
    expect(modelUsability(model(), strict)).toEqual({ usable: true, reason: null });
  });

  it('rejects disabled providers and models, and models that are not installed or unavailable', () => {
    expect(modelUsability(model({ provider: { isEnabled: false } }), strict).usable).toBe(false);
    expect(modelUsability(model({ model: { isEnabled: false } }), strict).usable).toBe(false);
    expect(modelUsability(model({ model: { status: 'NOT_INSTALLED' } }), strict).reason).toMatch(/not installed/);
    expect(modelUsability(model({ model: { status: 'UNAVAILABLE' } }), strict).usable).toBe(false);
  });

  it('checks the requested capability', () => {
    expect(modelUsability(model(), strict, 'embeddings').usable).toBe(false);
    expect(modelUsability(model({ model: { capabilities: ['embeddings'] } }), strict, 'embeddings').usable).toBe(true);
  });

  it('blocks external providers unless the organization opted in', () => {
    const external = model({ provider: { type: 'OPENAI', isSelfHosted: false } });
    const blocked = modelUsability(external, strict);
    expect(blocked.usable).toBe(false);
    expect(blocked.reason).toMatch(/External providers are disabled/);
    expect(modelUsability(external, { allowExternalProviders: true }).usable).toBe(true);
  });
});

describe('parseModelSettings', () => {
  it('falls back to safe defaults for missing or malformed settings', () => {
    const defaults = { reasoning: false, keepAlive: null, temperature: null };
    expect(parseModelSettings(null)).toEqual(defaults);
    expect(parseModelSettings([] as never)).toEqual(defaults);
    expect(parseModelSettings({ reasoning: 'yes', keepAlive: 5, temperature: '0.2' })).toEqual(defaults);
    expect(parseModelSettings({ reasoning: true, keepAlive: '30m', temperature: 0.2 })).toEqual({ reasoning: true, keepAlive: '30m', temperature: 0.2 });
  });
});
