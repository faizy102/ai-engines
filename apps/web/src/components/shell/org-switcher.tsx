'use client';
import { Building2, Check, ChevronsUpDown, Plus } from 'lucide-react';
import { ORG_ROLE_LABELS } from '@xy/shared';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { cn } from '@xy/ui/lib/utils';
import { useSwitchOrganization } from '@/hooks/use-session-actions';
import { initials } from '@/lib/format';
import { useActiveMembership, useSession } from '@/lib/session-store';
import { useUi } from '@/lib/ui-store';

export function OrgSwitcher({ collapsed }: { collapsed?: boolean }) {
  const memberships = useSession((s) => s.memberships);
  const active = useActiveMembership();
  const switchOrg = useSwitchOrganization();
  const openCreate = useUi((s) => s.setCreateOrgOpen);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          'flex w-full items-center gap-2 rounded-md p-1.5 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring/50',
          collapsed && 'justify-center',
        )}
        aria-label="Switch organization"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/12 text-xs font-semibold text-primary">
          {initials(active?.organizationName)}
        </span>
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{active?.organizationName ?? 'No organization'}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {active ? ORG_ROLE_LABELS[active.role] : '—'}
              </span>
            </span>
            <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
        {memberships.map((m) => (
          <DropdownMenuItem key={m.organizationId} onSelect={() => switchOrg(m.organizationId)}>
            <Building2 />
            <span className="min-w-0 flex-1 truncate">{m.organizationName}</span>
            {m.organizationId === active?.organizationId && <Check className="size-4" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openCreate(true)}>
          <Plus /> Create organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
