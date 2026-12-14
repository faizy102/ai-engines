'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Loader2, MessageSquare, MoreHorizontal, Pencil, Pin, PinOff, Plus, Search, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ConversationDto, UpdateConversationBody } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { Input } from '@xy/ui/components/input';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { cn } from '@xy/ui/lib/utils';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useDebouncedValue } from '@/hooks/use-debounce';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatRelative } from '@/lib/format';
import { useConversations } from '@/lib/queries';
import { qk } from '@/lib/query-keys';

function ConversationRow({
  conversation,
  active,
  onRename,
  onDelete,
  onUpdate,
  onNavigate,
}: {
  conversation: ConversationDto;
  active: boolean;
  onRename: () => void;
  onDelete: () => void;
  onUpdate: (body: UpdateConversationBody) => void;
  onNavigate?: () => void;
}) {
  return (
    <div
      className={cn(
        'group relative flex items-center rounded-md transition-colors duration-150',
        active ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'hover:bg-sidebar-accent/60',
      )}
    >
      <Link
        href={`/chat/${conversation.id}`}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        className="flex min-w-0 flex-1 flex-col px-2.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-md"
      >
        <span className="truncate text-sm">{conversation.title}</span>
        <span className="text-[11px] text-muted-foreground">{formatRelative(conversation.lastMessageAt)}</span>
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className="mr-1 opacity-100 data-[state=open]:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
            aria-label={`Actions for ${conversation.title}`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={onRename}>
            <Pencil /> Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onUpdate({ isPinned: !conversation.isPinned })}>
            {conversation.isPinned ? <PinOff /> : <Pin />} {conversation.isPinned ? 'Unpin' : 'Pin'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onUpdate({ archived: !conversation.archivedAt })}>
            {conversation.archivedAt ? <ArchiveRestore /> : <Archive />} {conversation.archivedAt ? 'Unarchive' : 'Archive'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function ConversationList({ activeId, onNavigate }: { activeId: string | null; onNavigate?: () => void }) {
  const org = useOrgId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState('');
  const search = useDebouncedValue(searchInput.trim(), 300);
  const [archived, setArchived] = useState(false);
  const list = useConversations({ search: search || undefined, archived });
  const [renaming, setRenaming] = useState<ConversationDto | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<ConversationDto | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.conversations(org) });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateConversationBody }) =>
      api.patch<ConversationDto>(`/v1/conversations/${id}`, body),
    onSuccess: (_c, { body }) => {
      void invalidate();
      if (body.archived !== undefined) toast.success(body.archived ? 'Conversation archived' : 'Conversation restored');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const remove = async (c: ConversationDto) => {
    try {
      await api.delete(`/v1/conversations/${c.id}`);
      queryClient.removeQueries({ queryKey: qk.conversation(org, c.id) });
      await invalidate();
      toast.success('Conversation deleted');
      if (c.id === activeId) router.push('/chat');
    } catch (err) {
      toast.error(errorMessage(err));
      throw err;
    }
  };

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const items = list.data?.pages.flatMap((p) => p.data) ?? [];
  const pinned = items.filter((c) => c.isPinned);
  const recent = items.filter((c) => !c.isPinned);

  const row = (c: ConversationDto) => (
    <ConversationRow
      key={c.id}
      conversation={c}
      active={c.id === activeId}
      onNavigate={onNavigate}
      onRename={() => {
        setRenaming(c);
        setRenameValue(c.title);
      }}
      onDelete={() => setDeleting(c)}
      onUpdate={(body) => update.mutate({ id: c.id, body })}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 p-2">
        <Button asChild className="w-full justify-start" variant="outline" size="sm">
          <Link href="/chat" onClick={onNavigate}>
            <Plus /> New chat
          </Link>
        </Button>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search conversations"
            className="h-8 pl-8 text-sm"
            aria-label="Search conversations"
          />
        </div>
        <Tabs value={archived ? 'archived' : 'active'} onValueChange={(v) => setArchived(v === 'archived')}>
          <TabsList className="h-8 w-full">
            <TabsTrigger value="active" className="text-xs">
              Chats
            </TabsTrigger>
            <TabsTrigger value="archived" className="text-xs">
              Archived
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {list.isPending ? (
          <div className="space-y-2 p-1">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : list.isError ? (
          <div className="p-3 text-center text-sm text-muted-foreground">
            {errorMessage(list.error)}
            <Button variant="link" size="sm" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-sm text-muted-foreground">
            <MessageSquare className="size-5" />
            {search ? 'No conversations match your search.' : archived ? 'No archived conversations.' : 'No conversations yet.'}
          </div>
        ) : (
          <div className="space-y-3">
            {pinned.length > 0 && (
              <div>
                <p className="px-2.5 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Pinned</p>
                <div className="space-y-0.5">{pinned.map(row)}</div>
              </div>
            )}
            {recent.length > 0 && (
              <div>
                {pinned.length > 0 && (
                  <p className="px-2.5 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Recent</p>
                )}
                <div className="space-y-0.5">{recent.map(row)}</div>
              </div>
            )}
            <div ref={sentinel} className="flex justify-center py-1">
              {isFetchingNextPage && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
            </div>
          </div>
        )}
      </div>

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const title = renameValue.trim();
              if (!renaming || !title) return;
              update.mutate({ id: renaming.id, body: { title } }, { onSuccess: () => setRenaming(null) });
            }}
          >
            <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} maxLength={200} autoFocus aria-label="Title" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!renameValue.trim() || update.isPending}>
                {update.isPending && <Loader2 className="animate-spin" />}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete conversation?"
        description={`"${deleting?.title ?? ''}" and all of its messages will be permanently deleted.`}
        confirmLabel="Delete"
        destructive
        onConfirm={() => (deleting ? remove(deleting) : undefined)}
      />
    </div>
  );
}
