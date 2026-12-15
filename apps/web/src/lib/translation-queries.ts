'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  EngineChoice,
  GlossaryDto,
  GlossaryTermDto,
  JobResultsResponse,
  LanguagesResponse,
  MtCatalogEntryDto,
  MtModelDto,
  Paginated,
  TmEntryDto,
  TranslationJobDto,
  TranslationJobStatus,
  TranslationRouteDto,
  TranslationServiceStatusDto,
  TranslationSettingsDto,
  TranslationStatsDto,
  TranslationUnitStatus,
} from '@xy/shared';
import { useOrgId } from '@/hooks/use-permission';
import { api, authorizedFetch, toApiError, type RequestOptions } from './api-client';
import { qk } from './query-keys';
import { downloadBlob, fileNameFromDisposition, isActiveJob } from './translation';

type List<T> = { data: T[] };

/** Languages, engines and (with source + target) the routing candidates for that pair. */
export function useTranslationLanguages(params: { source?: string; target?: string; engine?: EngineChoice } = {}, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.translationLanguages(org, params),
    queryFn: () => api.get<LanguagesResponse>('/v1/languages', { query: params }),
    enabled: enabled && !!org,
    staleTime: 30_000,
  });
}

export function useTranslationStats(params: { from: string; to: string; interval: 'hour' | 'day' }, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.translationStats(org, params),
    queryFn: () => api.get<TranslationStatsDto>('/v1/translation/stats', { query: params }),
    enabled: enabled && !!org,
    staleTime: 30_000,
  });
}

export function useTranslationJobs(params: { status?: TranslationJobStatus; limit?: number } = {}, enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.translationJobList(org, { status: params.status }),
    queryFn: ({ pageParam }) =>
      api.get<{ data: TranslationJobDto[]; next_cursor: string | null }>('/v1/jobs', {
        query: { status: params.status, limit: params.limit ?? 20, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled: enabled && !!org,
    refetchInterval: (q) => (q.state.data?.pages.some((p) => p.data.some((j) => isActiveJob(j.status))) ? 5_000 : false),
  });
}

export function useTranslationJob(id: string, options: { enabled?: boolean; poll?: boolean } = {}) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.translationJob(org, id),
    queryFn: () => api.get<TranslationJobDto>(`/v1/jobs/${id}`),
    enabled: (options.enabled ?? true) && !!org && !!id,
    refetchInterval: (q) => (options.poll && q.state.data && isActiveJob(q.state.data.status) ? 3_000 : false),
  });
}

export function useJobResults(id: string, params: { targetLang?: string; status?: TranslationUnitStatus }, enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.translationJobResults(org, id, params),
    queryFn: ({ pageParam }) =>
      api.get<JobResultsResponse>(`/v1/jobs/${id}/results`, {
        query: { target_lang: params.targetLang, status: params.status, include_source: 'true', limit: 50, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled: enabled && !!org && !!id,
  });
}

export function useMtModels(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.mtModels(org),
    queryFn: () => api.get<List<MtModelDto>>('/v1/translation/models'),
    enabled: enabled && !!org,
    select: (r) => r.data,
    refetchInterval: (q) => (q.state.data?.data.some((m) => m.status === 'INSTALLING') ? 3_000 : false),
  });
}

export function useMtCatalog(enabled = true) {
  return useQuery({
    queryKey: qk.mtCatalog(),
    queryFn: () => api.get<List<MtCatalogEntryDto>>('/v1/translation/catalog', { org: false }),
    enabled,
    select: (r) => r.data,
    staleTime: 60_000,
  });
}

const ACTIVE_INSTALL_STATES = new Set(['active', 'waiting', 'delayed']);

export function useTranslationService(enabled = true) {
  return useQuery({
    queryKey: qk.translationService(),
    queryFn: () => api.get<TranslationServiceStatusDto>('/v1/translation/service', { org: false }),
    enabled,
    refetchInterval: (q) => (q.state.data?.installs.some((i) => ACTIVE_INSTALL_STATES.has(i.state)) ? 2_000 : 15_000),
  });
}

export const isActiveInstall = (state: string) => ACTIVE_INSTALL_STATES.has(state);

export function useLlmLanguages(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.llmLanguages(org),
    queryFn: () => api.get<{ languages: Array<{ code: string; name: string }> }>('/v1/translation/llm-languages'),
    enabled: enabled && !!org,
    select: (r) => r.languages,
  });
}

export function useTranslationRoutes(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.translationRoutes(org),
    queryFn: () => api.get<List<TranslationRouteDto>>('/v1/translation/routes'),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useTranslationSettings(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.translationSettings(org),
    queryFn: () => api.get<TranslationSettingsDto>('/v1/translation/settings'),
    enabled: enabled && !!org,
  });
}

export function useGlossaries(enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.glossaries(org),
    queryFn: () => api.get<List<GlossaryDto>>('/v1/translation/glossaries'),
    enabled: enabled && !!org,
    select: (r) => r.data,
  });
}

export function useGlossary(id: string, enabled = true) {
  const org = useOrgId();
  return useQuery({
    queryKey: qk.glossary(org, id),
    queryFn: () => api.get<GlossaryDto>(`/v1/translation/glossaries/${id}`),
    enabled: enabled && !!org && !!id,
  });
}

export function useGlossaryTerms(id: string, params: { q?: string }, enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.glossaryTerms(org, id, params),
    queryFn: ({ pageParam }) =>
      api.get<Paginated<GlossaryTermDto>>(`/v1/translation/glossaries/${id}/terms`, {
        query: { q: params.q, limit: 50, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && !!org && !!id,
  });
}

export function useTranslationMemory(params: { sourceLang?: string; targetLang?: string; q?: string }, enabled = true) {
  const org = useOrgId();
  return useInfiniteQuery({
    queryKey: qk.translationMemoryList(org, params),
    queryFn: ({ pageParam }) =>
      api.get<Paginated<TmEntryDto>>('/v1/translation/memory', {
        query: { ...params, limit: 25, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && !!org,
  });
}

/** Downloads a file endpoint with the auth headers (a plain link could not send them). */
export async function downloadFromApi(path: string, fallbackName: string, query?: RequestOptions['query']) {
  const res = await authorizedFetch(path, { query, headers: { Accept: '*/*' } });
  if (!res.ok) throw await toApiError(res);
  const blob = await res.blob();
  downloadBlob(blob, fileNameFromDisposition(res.headers.get('content-disposition'), fallbackName));
}

export function exportGlossary(g: { id: string; name: string }) {
  return downloadFromApi(`/v1/translation/glossaries/${g.id}/export`, `${g.name.replace(/[^\w.-]+/g, '_') || 'glossary'}.csv`);
}
