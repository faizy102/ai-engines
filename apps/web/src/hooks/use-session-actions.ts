'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback } from 'react';
import { toast } from 'sonner';
import { api, apiRequest, CSRF_HEADER } from '@/lib/api-client';
import { useSession } from '@/lib/session-store';

export function useSwitchOrganization() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useCallback(
    (organizationId: string) => {
      const state = useSession.getState();
      if (state.activeOrganizationId === organizationId) return;
      state.setActiveOrganization(organizationId);
      queryClient.clear();
      router.push('/');
      // Persist as the server-side default for the next login; the header is what scopes requests.
      api.post('/v1/organizations/switch', { organizationId }, { org: false }).catch(() => {
        /* non-critical */
      });
      const name = state.memberships.find((m) => m.organizationId === organizationId)?.organizationName;
      if (name) toast.success(`Switched to ${name}`);
    },
    [queryClient, router],
  );
}

export function useSignOut() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useCallback(async () => {
    try {
      await apiRequest('/v1/auth/logout', { method: 'POST', headers: { ...CSRF_HEADER }, org: false });
    } catch {
      /* the refresh cookie is cleared server-side when possible; always clear locally */
    }
    useSession.getState().clear();
    queryClient.clear();
    router.replace('/login');
  }, [queryClient, router]);
}
