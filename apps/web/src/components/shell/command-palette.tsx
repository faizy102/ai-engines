'use client';
import { useQuery } from '@tanstack/react-query';
import { Building2, MessageSquare, Monitor, Moon, Plus, Sun } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useEffect, useMemo, useState } from 'react';
import type { ConversationDto, Paginated } from '@xy/shared';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@xy/ui/components/command';
import { useDebouncedValue } from '@/hooks/use-debounce';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { useSwitchOrganization } from '@/hooks/use-session-actions';
import { api } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { useSession } from '@/lib/session-store';
import { useUi } from '@/lib/ui-store';
import { useVisibleNav } from './sidebar';

const matches = (q: string, ...fields: string[]) => {
  const needle = q.trim().toLowerCase();
  return !needle || fields.some((f) => f.toLowerCase().includes(needle));
};

export function CommandPalette() {
  const open = useUi((s) => s.commandOpen);
  const setOpen = useUi((s) => s.setCommandOpen);
  const router = useRouter();
  const { setTheme } = useTheme();
  const sections = useVisibleNav();
  const memberships = useSession((s) => s.memberships);
  const activeOrg = useOrgId();
  const switchOrg = useSwitchOrganization();
  const canChat = useCan('chat:use');
  const [query, setQuery] = useState('');
  const search = useDebouncedValue(query, 250);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(!useUi.getState().commandOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const conversations = useQuery({
    queryKey: [...qk.conversations(activeOrg), 'palette', search],
    queryFn: () =>
      api.get<Paginated<ConversationDto>>('/v1/conversations', { query: { search, limit: 6 } }),
    enabled: open && canChat && search.trim().length >= 2,
    staleTime: 10_000,
  });

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const navItems = useMemo(
    () => sections.flatMap((s) => s.items.map((i) => ({ ...i, section: s.title }))).filter((i) => matches(query, i.label, i.section)),
    [sections, query],
  );

  const actions = [
    canChat && { id: 'new-chat', label: 'New chat', icon: Plus, run: () => router.push('/chat') },
    { id: 'theme-light', label: 'Theme: Light', icon: Sun, run: () => setTheme('light') },
    { id: 'theme-dark', label: 'Theme: Dark', icon: Moon, run: () => setTheme('dark') },
    { id: 'theme-system', label: 'Theme: System', icon: Monitor, run: () => setTheme('system') },
  ].filter((a): a is { id: string; label: string; icon: typeof Plus; run: () => void } => !!a && matches(query, a.label));

  const orgs = memberships.filter((m) => m.organizationId !== activeOrg && matches(query, m.organizationName));
  const convs = conversations.data?.data ?? [];

  return (
    <CommandDialog open={open} onOpenChange={setOpen} shouldFilter={false}>
      <CommandInput placeholder="Search pages, conversations, actions…" value={query} onValueChange={setQuery} />
      <CommandList>
        <CommandEmpty>{conversations.isFetching ? 'Searching…' : 'No results.'}</CommandEmpty>
        {actions.length > 0 && (
          <CommandGroup heading="Actions">
            {actions.map((a) => (
              <CommandItem key={a.id} value={a.id} onSelect={() => run(a.run)}>
                <a.icon /> {a.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {convs.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Conversations">
              {convs.map((c) => (
                <CommandItem key={c.id} value={`conv-${c.id}`} onSelect={() => run(() => router.push(`/chat/${c.id}`))}>
                  <MessageSquare /> <span className="truncate">{c.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {navItems.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Go to">
              {navItems.map((i) => (
                <CommandItem key={i.href} value={`nav-${i.href}`} onSelect={() => run(() => router.push(i.href))}>
                  <i.icon /> {i.label}
                  <span className="ml-auto text-xs text-muted-foreground">{i.soon ? 'Soon' : i.section}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {orgs.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Switch organization">
              {orgs.map((m) => (
                <CommandItem key={m.organizationId} value={`org-${m.organizationId}`} onSelect={() => run(() => switchOrg(m.organizationId))}>
                  <Building2 /> {m.organizationName}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
