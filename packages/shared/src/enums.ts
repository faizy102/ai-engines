/**
 * Enumerations shared by the API, worker and web app.
 * Values must stay in sync with the Prisma enums in packages/database/prisma/schema.prisma.
 */

export const ORG_ROLES = ['OWNER', 'ADMIN', 'DEVELOPER', 'AGENT_MANAGER', 'MEMBER', 'VIEWER'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  OWNER: 'Owner',
  ADMIN: 'Admin',
  DEVELOPER: 'Developer',
  AGENT_MANAGER: 'Agent Manager',
  MEMBER: 'Member',
  VIEWER: 'Viewer',
};

export const PLATFORM_ROLES = ['USER', 'SUPER_ADMIN'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PROVIDER_TYPES = [
  'OLLAMA',
  'OPENAI',
  'ANTHROPIC',
  'GEMINI',
  'DEEPSEEK',
  'OPENROUTER',
  'VLLM',
  'OPENAI_COMPATIBLE',
] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const PROVIDER_SCOPES = ['PLATFORM', 'ORGANIZATION'] as const;
export type ProviderScope = (typeof PROVIDER_SCOPES)[number];

export const PROVIDER_HEALTH = ['UNKNOWN', 'HEALTHY', 'DEGRADED', 'DOWN'] as const;
export type ProviderHealth = (typeof PROVIDER_HEALTH)[number];

export const MODEL_CAPABILITIES = [
  'chat',
  'streaming',
  'embeddings',
  'tools',
  'structured_output',
  'vision',
  'reasoning',
] as const;
export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

export const MODEL_STATUSES = ['AVAILABLE', 'NOT_INSTALLED', 'UNAVAILABLE'] as const;
export type ModelStatus = (typeof MODEL_STATUSES)[number];

export const MESSAGE_ROLES = ['SYSTEM', 'USER', 'ASSISTANT', 'TOOL'] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

/** Lifecycle of one assistant generation. Later phases emit the knowledge/tool statuses. */
export const GENERATION_STATUSES = [
  'QUEUED',
  'PREPARING_CONTEXT',
  'SEARCHING_KNOWLEDGE',
  'PROCESSING',
  'EXECUTING_TOOL',
  'GENERATING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];

export const GENERATION_STATUS_LABELS: Record<GenerationStatus, string> = {
  QUEUED: 'Queued',
  PREPARING_CONTEXT: 'Preparing context',
  SEARCHING_KNOWLEDGE: 'Searching knowledge base',
  PROCESSING: 'Processing request',
  EXECUTING_TOOL: 'Executing tool',
  GENERATING: 'Generating response',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export const TERMINAL_GENERATION_STATUSES: readonly GenerationStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

export const USAGE_KINDS = ['CHAT', 'EMBEDDING'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export const USAGE_STATUSES = ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];

export const REQUEST_SOURCES = ['DASHBOARD', 'API'] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];

export const API_KEY_SCOPES = ['chat', 'embeddings', 'models:read'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
  chat: 'Chat completions',
  embeddings: 'Embeddings',
  'models:read': 'List models',
};

export interface ProviderPreset {
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  /** Whether data stays on infrastructure the operator controls. */
  selfHostedByDefault: boolean;
  /** Whether the operator may flip the self-hosted flag (custom endpoints only). */
  selfHostedConfigurable: boolean;
  supportsModelDiscovery: boolean;
}

export const PROVIDER_PRESETS: Record<ProviderType, ProviderPreset> = {
  OLLAMA: {
    label: 'Ollama',
    defaultBaseUrl: 'http://ollama:11434',
    requiresApiKey: false,
    selfHostedByDefault: true,
    selfHostedConfigurable: false,
    supportsModelDiscovery: true,
  },
  OPENAI: {
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    selfHostedByDefault: false,
    selfHostedConfigurable: false,
    supportsModelDiscovery: true,
  },
  ANTHROPIC: {
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com',
    requiresApiKey: true,
    selfHostedByDefault: false,
    selfHostedConfigurable: false,
    supportsModelDiscovery: true,
  },
  GEMINI: {
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresApiKey: true,
    selfHostedByDefault: false,
    selfHostedConfigurable: false,
    supportsModelDiscovery: true,
  },
  DEEPSEEK: {
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    requiresApiKey: true,
    selfHostedByDefault: false,
    selfHostedConfigurable: false,
    supportsModelDiscovery: true,
  },
  OPENROUTER: {
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    selfHostedByDefault: false,
    selfHostedConfigurable: false,
    supportsModelDiscovery: true,
  },
  VLLM: {
    label: 'vLLM',
    defaultBaseUrl: 'http://vllm:8000/v1',
    requiresApiKey: false,
    selfHostedByDefault: true,
    selfHostedConfigurable: true,
    supportsModelDiscovery: true,
  },
  OPENAI_COMPATIBLE: {
    label: 'Custom OpenAI-compatible',
    defaultBaseUrl: '',
    requiresApiKey: false,
    selfHostedByDefault: false,
    selfHostedConfigurable: true,
    supportsModelDiscovery: true,
  },
};
