'use client';
import { roleCan, type Permission } from '@xy/permissions';
import { useActiveMembership, useSession } from '@/lib/session-store';

export function useCan(permission: Permission): boolean {
  const membership = useActiveMembership();
  return roleCan(membership?.role, permission);
}

export function useIsSuperAdmin(): boolean {
  return useSession((s) => s.user?.platformRole === 'SUPER_ADMIN');
}

export function useOrgId(): string | null {
  return useSession((s) => s.activeOrganizationId);
}
