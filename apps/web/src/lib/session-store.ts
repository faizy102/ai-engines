import { create } from 'zustand';
import type { MeResponse, MembershipDto, SessionResponse, UserDto } from '@xy/shared';

const ACTIVE_ORG_KEY = 'xy.activeOrganizationId';

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated';

interface SessionState {
  status: SessionStatus;
  /** Held in memory only, never persisted. */
  accessToken: string | null;
  accessTokenExpiresAt: string | null;
  user: UserDto | null;
  memberships: MembershipDto[];
  activeOrganizationId: string | null;
  setSession: (session: SessionResponse) => void;
  setMe: (me: MeResponse) => void;
  setActiveOrganization: (organizationId: string | null) => void;
  clear: () => void;
}

function readStoredOrg(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(ACTIVE_ORG_KEY);
  } catch {
    return null;
  }
}

function storeOrg(id: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (id) window.localStorage.setItem(ACTIVE_ORG_KEY, id);
    else window.localStorage.removeItem(ACTIVE_ORG_KEY);
  } catch {
    /* storage unavailable (private mode) */
  }
}

/** Keep the user's last org if they still belong to it; else the server's choice; else the first. */
export function pickActiveOrganization(
  memberships: MembershipDto[],
  current: string | null,
  serverChoice: string | null,
): string | null {
  const ids = new Set(memberships.map((m) => m.organizationId));
  if (current && ids.has(current)) return current;
  if (serverChoice && ids.has(serverChoice)) return serverChoice;
  return memberships[0]?.organizationId ?? null;
}

export const useSession = create<SessionState>()((set, get) => ({
  status: 'loading',
  accessToken: null,
  accessTokenExpiresAt: null,
  user: null,
  memberships: [],
  activeOrganizationId: null,
  setSession: (session) => {
    const active = pickActiveOrganization(
      session.memberships,
      get().activeOrganizationId ?? readStoredOrg(),
      session.activeOrganizationId,
    );
    storeOrg(active);
    set({
      status: 'authenticated',
      accessToken: session.accessToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      user: session.user,
      memberships: session.memberships,
      activeOrganizationId: active,
    });
  },
  setMe: (me) => {
    const active = pickActiveOrganization(me.memberships, get().activeOrganizationId, me.activeOrganizationId);
    storeOrg(active);
    set({ user: me.user, memberships: me.memberships, activeOrganizationId: active });
  },
  setActiveOrganization: (organizationId) => {
    storeOrg(organizationId);
    set({ activeOrganizationId: organizationId });
  },
  clear: () =>
    set({
      status: 'unauthenticated',
      accessToken: null,
      accessTokenExpiresAt: null,
      user: null,
      memberships: [],
      activeOrganizationId: get().activeOrganizationId,
    }),
}));

export function useActiveMembership(): MembershipDto | null {
  return useSession((s) => s.memberships.find((m) => m.organizationId === s.activeOrganizationId) ?? null);
}
