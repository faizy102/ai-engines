import type { ProviderAdapter, ProviderConfig } from '@xy/ai-core';
import { AnthropicAdapter } from './anthropic';
import { GeminiAdapter } from './gemini';
import { OllamaAdapter } from './ollama';
import { OpenAiCompatibleAdapter } from './openai-compatible';

export { AnthropicAdapter, toAnthropicMessages } from './anthropic';
export { GeminiAdapter } from './gemini';
export { OllamaAdapter, mapOllamaCapabilities, nativeContextLength, type OllamaShowResponse } from './ollama';
export { OllamaAdmin, matchesAllowlist, type OllamaPullProgress, type OllamaRunningModel } from './ollama-admin';
export { OpenAiCompatibleAdapter } from './openai-compatible';

/** The single place that maps a provider type to its adapter implementation. */
export function createProviderAdapter(config: ProviderConfig): ProviderAdapter {
  switch (config.type) {
    case 'OLLAMA':
      return new OllamaAdapter(config);
    case 'ANTHROPIC':
      return new AnthropicAdapter(config);
    case 'GEMINI':
      return new GeminiAdapter(config);
    case 'OPENAI':
    case 'DEEPSEEK':
    case 'OPENROUTER':
    case 'VLLM':
    case 'OPENAI_COMPATIBLE':
      return new OpenAiCompatibleAdapter(config);
  }
}
