'use client';
import { Building2, Menu, Search } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@xy/ui/components/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@xy/ui/components/sheet';
import { Skeleton } from '@xy/ui/components/skeleton';
import { setAuthFailureHandler } from '@/lib/api-client';
import { useSession } from '@/lib/session-store';
import { useUi } from '@/lib/ui-store';
import { CommandPalette } from './command-palette';
import { CreateOrganizationDialog, CreateOrganizationForm } from './create-org-dialog';
import { Logo, LogoMark } from './logo';
import { DesktopSidebar, SidebarContent } from './sidebar';

function ShellSkeleton() {
  return (
    <div className="flex h-dvh" aria-busy="true" aria-label="Loading workspace">
      <div className="hidden w-60 flex-col gap-3 border-r bg-sidebar p-3 md:flex">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-8 w-full" />
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-6 w-3/4" />
        ))}
      </div>
      <div className="flex-1 space-y-4 p-8">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-80" />
        <div className="grid gap-3 sm:grid-cols-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      </div>
    </div>
  );
}

function NoOrganization() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-muted/30 px-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 shadow-sm">
        <Building2 className="mb-3 size-5 text-muted-foreground" />
        <h1 className="text-lg font-semibold">You are not in any organization</h1>
        <p className="mt-1 mb-5 text-sm text-muted-foreground">
          Create one to get started, or ask an admin to send you an invitation link.
        </p>
        <CreateOrganizationForm />
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const status = useSession((s) => s.status);
  const membershipCount = useSession((s) => s.memberships.length);
  const router = useRouter();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const setCommandOpen = useUi((s) => s.setCommandOpen);

  useEffect(() => {
    setAuthFailureHandler(() => {
      const next = window.location.pathname + window.location.search;
      router.replace(`/login?next=${encodeURIComponent(next)}`);
    });
  }, [router]);

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [status, pathname, router]);

  useEffect(() => setMobileOpen(false), [pathname]);

  if (status !== 'authenticated') return <ShellSkeleton />;
  if (membershipCount === 0) return <NoOrganization />;

  return (
    <div className="flex h-dvh overflow-hidden">
      <DesktopSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2 md:hidden">
          <Button variant="ghost" size="icon-sm" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
            <Menu />
          </Button>
          <Logo className="flex-1" />
          <Button variant="ghost" size="icon-sm" onClick={() => setCommandOpen(true)} aria-label="Search">
            <Search />
          </Button>
        </header>
        <main id="main" className="min-h-0 flex-1 overflow-y-auto">
          {children}
        </main>
      </div>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-72 gap-0 bg-sidebar p-0" showCloseButton={false}>
          <SheetHeader className="flex-row items-center gap-2 border-b px-3 py-2.5">
            <LogoMark className="size-6" />
            <SheetTitle className="text-sm">XY AI</SheetTitle>
            <SheetDescription className="sr-only">Main navigation</SheetDescription>
          </SheetHeader>
          <SidebarContent onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>
      <CommandPalette />
      <CreateOrganizationDialog />
    </div>
  );
}
