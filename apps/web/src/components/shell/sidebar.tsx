'use client';
import { PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { roleCan } from '@xy/permissions';
import { Button } from '@xy/ui/components/button';
import { ScrollArea } from '@xy/ui/components/scroll-area';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { cn } from '@xy/ui/lib/utils';
import { NAV, type NavItem } from '@/lib/nav';
import { useActiveMembership, useSession } from '@/lib/session-store';
import { useUi } from '@/lib/ui-store';
import { LogoMark } from './logo';
import { OrgSwitcher } from './org-switcher';
import { UserMenu } from './user-menu';

export function isActivePath(pathname: string, href: string, exact = false): boolean {
  if (href === '/' || exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function useVisibleNav() {
  const membership = useActiveMembership();
  const isSuperAdmin = useSession((s) => s.user?.platformRole === 'SUPER_ADMIN');
  const visible = (item: NavItem) => {
    if (item.superAdminOnly) return isSuperAdmin;
    if (item.permission) return roleCan(membership?.role, item.permission);
    return true;
  };
  return NAV.map((section) => ({ ...section, items: section.items.filter(visible) })).filter((s) => s.items.length > 0);
}

function NavLink({ item, collapsed, onNavigate }: { item: NavItem; collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const active = isActivePath(pathname, item.href, item.exact);
  const Icon = item.icon;
  const link = (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group flex h-8 items-center gap-2.5 rounded-md px-2 text-sm transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        active
          ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
          : 'text-sidebar-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground',
        collapsed && 'justify-center px-0',
        item.soon && !active && 'text-muted-foreground',
      )}
    >
      <Icon className={cn('size-4 shrink-0', active ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground')} />
      {!collapsed && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
      {!collapsed && item.soon && (
        <span className="rounded border px-1 text-[10px] leading-4 font-medium text-muted-foreground">Soon</span>
      )}
    </Link>
  );
  return collapsed ? (
    <SimpleTooltip label={item.soon ? `${item.label} (soon)` : item.label} side="right">
      {link}
    </SimpleTooltip>
  ) : (
    link
  );
}

export function SidebarContent({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const sections = useVisibleNav();
  const setCommandOpen = useUi((s) => s.setCommandOpen);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 p-2">
        <OrgSwitcher collapsed={collapsed} />
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className={cn(
            'flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm text-muted-foreground shadow-xs transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
            collapsed && 'justify-center px-0',
          )}
          aria-label="Open command palette"
        >
          <Search className="size-4" />
          {!collapsed && (
            <>
              <span className="flex-1 text-left">Search…</span>
              <kbd className="rounded border bg-muted px-1 font-mono text-[10px]">⌘K</kbd>
            </>
          )}
        </button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <nav className="flex flex-col gap-4 px-2 pb-4" aria-label="Main">
          {sections.map((section) => (
            <div key={section.title}>
              {!collapsed ? (
                <p className="px-2 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                  {section.title}
                </p>
              ) : (
                <div className="mx-2 mb-1 h-px bg-sidebar-border" />
              )}
              <div className="flex flex-col gap-0.5">
                {section.items.map((item) => (
                  <NavLink key={item.href} item={item} collapsed={collapsed} onNavigate={onNavigate} />
                ))}
              </div>
            </div>
          ))}
        </nav>
      </ScrollArea>
      <div className="border-t border-sidebar-border p-2">
        <UserMenu collapsed={collapsed} />
      </div>
    </div>
  );
}

export function DesktopSidebar() {
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const toggle = useUi((s) => s.toggleSidebar);
  return (
    <aside
      className={cn(
        'relative hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-150 md:flex',
        collapsed ? 'w-14' : 'w-60',
      )}
    >
      <div className={cn('flex h-12 items-center gap-2 px-3', collapsed && 'justify-center px-0')}>
        {!collapsed && (
          <Link href="/" className="flex items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <LogoMark className="size-6" />
            <span className="text-sm font-semibold tracking-tight">XY AI</span>
          </Link>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn(!collapsed && 'ml-auto')}
          onClick={toggle}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </Button>
      </div>
      <SidebarContent collapsed={collapsed} />
    </aside>
  );
}
