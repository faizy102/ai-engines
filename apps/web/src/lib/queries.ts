'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  AiModelDto,
  ApiKeyDto,
  AuditLogDto,
  ConversationDetailDto,
  ConversationDto,
  InvitationDto,
  MemberDto,
  ModelCapability,
  MonitoringOverviewDto,
  OllamaPullJobDto,
  OllamaStatusDto,
  OrganizationDto,
  Paginated,
  ProviderDto,
  SystemStatusDto,
  UsageRecordDto,
  UsageResponse,
  UsageStatus,
} from '@xy/shared';
import { useOrgId } from '@/hooks/use-permission';
import { api } from './api-client';
import { qk } from './query-keys';

type List<T> = { data: T[] };

export function useOrganization(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.organization(org),
    queryFn: () => api.get<OrganizationDto>('/v1/organizations/current'),
    enabled: enabled && !!org,
  });
}

export function useAiModels(params: { capability?: ModelCapability; all?: boolean } = {}, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.modelList(org, params),
    queryFn: () =>
      api.get<List<AiModelDto>>('/v1/ai-models', {
        query: { capability: params.capability, all: params.all ? 'true' : undefined },
      }),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useProviders(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.providers(org),
    queryFn: () => api.get<List<ProviderDto>>('/v1/ai-providers'),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useOllamaStatus(providerId: string, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.ollama(org, providerId),
    queryFn: () => api.get<OllamaStatusDto>(`/v1/ai-providers/${providerId}/ollama`),
    enabled: enabled && !!org,
    refetchInterval: 15_000,
  });
}

export function useOllamaPulls(providerId: string, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.ollamaPulls(org, providerId),
    queryFn: () => api.get<List<OllamaPullJobDto>>(`/v1/ai-providers/${providerId}/ollama/pulls`),
    enabled: enabled && !!org,
    select: (r) => r.data,
    refetchInterval: (q) =>
      q.state.data?.data.some((j) => j.state === 'active' || j.state === 'waiting') ? 2_000 : false,
  });
}

export function useMembers(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.members(org),
    queryFn: () => api.get<List<MemberDto>>('/v1/members'),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useInvitations(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.invitations(org),
    queryFn: () => api.get<List<InvitationDto>>('/v1/invitations'),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useApiKeys(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.apiKeys(org),
    queryFn: () => api.get<List<ApiKeyDto>>('/v1/api-keys'),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useUsage(params: { from: string; to: string; interval: 'hour' | 'day' }, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.usage(org, params),
    queryFn: () => api.get<UsageResponse>('/v1/usage', { query: params }),
    enabled: enabled && !!org,
    staleTime: 30_000,
  });
}

export function useUsageRecords(params: { status?: UsageStatus; limit?: number } = {}, enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.usageRecords(org, params),
    queryFn: ({ pageParam }) =>
      api.get<Paginated<UsageRecordDto>>('/v1/usage/records', {
        query: { status: params.status, limit: params.limit ?? 25, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && !!org,
  });
}

export function useAuditLogs(enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.auditLogs(org),
    queryFn: ({ pageParam }) =>
      api.get<Paginated<AuditLogDto>>('/v1/audit-logs', { query: { limit: 25, cursor: pageParam ?? undefined } }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && !!org,
  });
}

export function useConversations(params: { search?: string; archived?: boolean }, enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.conversationList(org, params),
    queryFn: ({ pageParam }) =>
      api.get<Paginated<ConversationDto>>('/v1/conversations', {
        query: {
          search: params.search,
          archived: params.archived === undefined ? undefined : String(params.archived),
          limit: 30,
          cursor: pageParam ?? undefined,
        },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && !!org,
  });
}

export function useConversation(id: string | null) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.conversation(org, id ?? 'none'),
    queryFn: () => api.get<ConversationDetailDto>(`/v1/conversations/${id}`),
    enabled: !!org && !!id,
    staleTime: Infinity,
  });
}

export function useSystemStatus(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.systemStatus(org),
    queryFn: () => api.get<SystemStatusDto>('/v1/system/status'),
    enabled: enabled && !!org,
    refetchInterval: 15_000,
  });
}

export function useMonitoring(enabled = true) {
  return useQuery({
    queryKey: qk.monitoring(),
    queryFn: () => api.get<MonitoringOverviewDto>('/v1/admin/monitoring', { org: false }),
    enabled,
    refetchInterval: 10_000,
  });
}
