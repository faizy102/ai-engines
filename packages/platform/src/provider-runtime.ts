import type { PoolSpec, ProviderAdapter, ProviderConfig } from '@xy/ai-core';
import { createProviderAdapter } from '@xy/ai-providers';
import { decryptSecret, type Keyring } from '@xy/authentication';
import type { AiProvider } from '@xy/database';

export interface ProviderRuntimeOptions {
  keyring: Keyring;
  allowPrivateProviderUrls: boolean;
  hostConcurrency: number;
}

/** Decrypts stored credentials and builds the adapter configuration for one provider row. */
export function providerConfigFromRecord(provider: AiProvider, options: ProviderRuntimeOptions): ProviderConfig {
  let headers: Record<string, string> | undefined;
  if (provider.encryptedHeaders) {
    headers = JSON.parse(decryptSecret(provider.encryptedHeaders, options.keyring)) as Record<string, string>;
  }
  return {
    type: provider.type,
    baseUrl: provider.baseUrl,
    apiKey: provider.encryptedApiKey ? decryptSecret(provider.encryptedApiKey, options.keyring) : null,
    headers,
    timeoutMs: provider.timeoutMs,
    // Platform providers are configured by super admins and may live on the internal network.
    allowPrivateNetwork: provider.organizationId === null || options.allowPrivateProviderUrls,
  };
}

export function adapterForProvider(provider: AiProvider, options: ProviderRuntimeOptions): ProviderAdapter {
  return createProviderAdapter(providerConfigFromRecord(provider, options));
}

/**
 * Self-hosted CPU providers share one global host pool so the chat model, embeddings and (later)
 * MT jobs never oversubscribe the CPU together. Remote providers get their own pool.
 */
export function poolForProvider(provider: AiProvider, hostConcurrency: number): PoolSpec {
  if (provider.usesHostPool) return { key: 'host', limit: hostConcurrency };
  return { key: `provider:${provider.id}`, limit: provider.maxConcurrency };
}
