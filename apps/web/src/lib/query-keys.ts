/**
 * Query keys. Everything org-scoped starts with ['org', orgId] so switching organizations
 * never shows another tenant's cached data, and invalidation by prefix is easy.
 */
type Org = string | null;

export const qk = {
  org: (org: Org) => ['org', org] as const,
  organization: (org: Org) => ['org', org, 'current'] as const,
  members: (org: Org) => ['org', org, 'members'] as const,
  invitations: (org: Org) => ['org', org, 'invitations'] as const,
  providers: (org: Org) => ['org', org, 'providers'] as const,
  ollama: (org: Org, providerId: string) => ['org', org, 'ollama', providerId] as const,
  ollamaPulls: (org: Org, providerId: string) => ['org', org, 'ollama', providerId, 'pulls'] as const,
  models: (org: Org) => ['org', org, 'models'] as const,
  modelList: (org: Org, params: { capability?: string; all?: boolean }) => ['org', org, 'models', params] as const,
  conversations: (org: Org) => ['org', org, 'conversations'] as const,
  conversationList: (org: Org, params: { search?: string; archived?: boolean }) =>
    ['org', org, 'conversations', 'list', params] as const,
  conversation: (org: Org, id: string) => ['org', org, 'conversations', 'detail', id] as const,
  apiKeys: (org: Org) => ['org', org, 'api-keys'] as const,
  usage: (org: Org, params: { from: string; to: string; interval: string }) => ['org', org, 'usage', params] as const,
  usageRecords: (org: Org, params: { status?: string; limit?: number }) => ['org', org, 'usage-records', params] as const,
  auditLogs: (org: Org) => ['org', org, 'audit-logs'] as const,
  systemStatus: (org: Org) => ['org', org, 'system-status'] as const,
  monitoring: () => ['admin', 'monitoring'] as const,
  invitationLookup: (token: string) => ['invitation-lookup', token] as const,
};
