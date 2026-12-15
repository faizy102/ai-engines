/**
 * Row → DTO mappers. Every API response goes through one of these, so secret columns
 * (password hashes, encrypted credentials, token hashes) can never leak by accident:
 * a field must be copied here explicitly to reach a client.
 */
import type {
  AiModel,
  AiProvider,
  ApiKey,
  AuditLog,
  Conversation,
  Invitation,
  Message,
  Organization,
  OrganizationMember,
  UsageRecord,
  User,
} from '@xy/database';
import { parseModelSettings, type Usability } from '@xy/platform';
import type {
  AiModelDto,
  ApiKeyDto,
  ApiKeyScope,
  AuditLogDto,
  ConversationDto,
  InvitationDto,
  MemberDto,
  MessageDto,
  ModelCapability,
  OrganizationDto,
  OrgRole,
  ProviderDto,
  UsageRecordDto,
  UserDto,
} from '@xy/shared';

const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function toUserDto(u: User): UserDto {
  return { id: u.id, email: u.email, name: u.name, platformRole: u.platformRole, createdAt: iso(u.createdAt) };
}

export function toOrganizationDto(o: Organization, role: OrgRole, memberCount: number): OrganizationDto {
  return {
    id: o.id,
    name: o.name,
    slug: o.slug,
    createdAt: iso(o.createdAt),
    role,
    memberCount,
    settings: {
      allowExternalProviders: o.allowExternalProviders,
      defaultModelId: o.defaultModelId,
      conversationRetentionDays: o.conversationRetentionDays,
    },
  };
}

export function toMemberDto(m: OrganizationMember & { user: User }, currentUserId: string | null): MemberDto {
  return {
    id: m.id,
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    role: m.role,
    createdAt: iso(m.createdAt),
    isCurrentUser: m.userId === currentUserId,
  };
}

export function toInvitationDto(i: Invitation & { invitedBy: User | null }): InvitationDto {
  return {
    id: i.id,
    email: i.email,
    role: i.role,
    createdAt: iso(i.createdAt),
    expiresAt: iso(i.expiresAt),
    invitedBy: i.invitedBy ? { id: i.invitedBy.id, name: i.invitedBy.name } : null,
  };
}

export function toProviderDto(p: AiProvider & { _count: { models: number } }, canManage: boolean): ProviderDto {
  return {
    id: p.id,
    scope: p.organizationId ? 'ORGANIZATION' : 'PLATFORM',
    name: p.name,
    type: p.type,
    baseUrl: p.baseUrl,
    hasApiKey: !!p.encryptedApiKey,
    apiKeyHint: p.encryptedApiKey ? (p.apiKeyHint ?? null) : null,
    isEnabled: p.isEnabled,
    isSelfHosted: p.isSelfHosted,
    timeoutMs: p.timeoutMs,
    maxConcurrency: p.maxConcurrency,
    usesHostPool: p.usesHostPool,
    defaultModelId: p.defaultModelId,
    fallbackModelId: p.fallbackModelId,
    healthStatus: p.healthStatus,
    lastHealthCheckAt: isoOrNull(p.lastHealthCheckAt),
    lastHealthError: p.lastHealthError,
    modelCount: p._count.models,
    canManage,
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

export function toAiModelDto(m: AiModel & { provider: AiProvider }, usability: Usability, canManage: boolean): AiModelDto {
  return {
    id: m.id,
    providerId: m.providerId,
    providerName: m.provider.name,
    providerType: m.provider.type,
    providerScope: m.provider.organizationId ? 'ORGANIZATION' : 'PLATFORM',
    providerHealth: m.provider.healthStatus,
    isSelfHosted: m.provider.isSelfHosted,
    name: m.name,
    alias: m.alias,
    displayName: m.displayName,
    capabilities: m.capabilities as ModelCapability[],
    contextWindow: m.contextWindow,
    maxOutputTokens: m.maxOutputTokens,
    isEnabled: m.isEnabled,
    status: m.status,
    sizeBytes: m.sizeBytes !== null ? Number(m.sizeBytes) : null,
    inputCostPer1M: m.inputCostPer1M !== null ? Number(m.inputCostPer1M) : null,
    outputCostPer1M: m.outputCostPer1M !== null ? Number(m.outputCostPer1M) : null,
    fallbackModelId: m.fallbackModelId,
    settings: parseModelSettings(m.settings),
    usable: usability.usable,
    unusableReason: usability.reason,
    canManage,
    createdAt: iso(m.createdAt),
    updatedAt: iso(m.updatedAt),
  };
}

export function toConversationDto(c: Conversation): ConversationDto {
  return {
    id: c.id,
    title: c.title,
    isPinned: c.isPinned,
    archivedAt: isoOrNull(c.archivedAt),
    modelId: c.modelId,
    lastMessageAt: iso(c.lastMessageAt),
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
}

export function toMessageDto(m: Message): MessageDto {
  return {
    id: m.id,
    conversationId: m.conversationId,
    role: m.role,
    content: m.content,
    reasoning: m.reasoning,
    status: m.status,
    errorCode: m.errorCode,
    errorMessage: m.errorMessage,
    modelId: m.modelId,
    modelName: m.modelName,
    inputTokens: m.inputTokens,
    outputTokens: m.outputTokens,
    ttftMs: m.ttftMs,
    durationMs: m.durationMs,
    tokensPerSecond: m.tokensPerSecond,
    feedback: m.feedback,
    createdAt: iso(m.createdAt),
  };
}

export function toApiKeyDto(k: ApiKey & { createdBy: User | null }): ApiKeyDto {
  return {
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes as ApiKeyScope[],
    createdAt: iso(k.createdAt),
    lastUsedAt: isoOrNull(k.lastUsedAt),
    expiresAt: isoOrNull(k.expiresAt),
    revokedAt: isoOrNull(k.revokedAt),
    createdBy: k.createdBy ? { id: k.createdBy.id, name: k.createdBy.name } : null,
  };
}

export function toAuditLogDto(a: AuditLog & { actorUser: User | null; actorApiKey: ApiKey | null }): AuditLogDto {
  return {
    id: a.id,
    action: a.action,
    actorType: a.actorType,
    actorId: a.actorUserId ?? a.actorApiKeyId,
    actorName: a.actorUser?.name ?? a.actorApiKey?.name ?? (a.actorType === 'SYSTEM' ? 'System' : null),
    targetType: a.targetType,
    targetId: a.targetId,
    metadata: (a.metadata && typeof a.metadata === 'object' && !Array.isArray(a.metadata) ? a.metadata : {}) as Record<
      string,
      unknown
    >,
    ipAddress: a.ipAddress,
    createdAt: iso(a.createdAt),
  };
}

export function toUsageRecordDto(r: UsageRecord & { user: User | null; apiKey: ApiKey | null }): UsageRecordDto {
  return {
    id: r.id,
    kind: r.kind,
    source: r.source,
    status: r.status,
    modelName: r.modelName,
    providerName: r.providerName,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    segments: r.segments,
    characters: r.characters,
    words: r.words,
    durationMs: r.durationMs,
    ttftMs: r.ttftMs,
    queueWaitMs: r.queueWaitMs,
    tokensPerSecond: r.tokensPerSecond,
    estimatedCostUsd: Number(r.estimatedCostUsd),
    errorCode: r.errorCode,
    errorMessage: r.errorMessage,
    actorName: r.user?.name ?? (r.apiKey ? `API key: ${r.apiKey.name}` : null),
    createdAt: iso(r.createdAt),
  };
}
