'use client';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowDown, PanelLeft, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConversationDetailDto, ConversationDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@xy/ui/components/sheet';
import { Skeleton } from '@xy/ui/components/skeleton';
import { NoAccess } from '@/components/common/states';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { useSession } from '@/lib/session-store';
import { useAiModels, useConversation, useOrganization } from '@/lib/queries';
import { qk } from '@/lib/query-keys';
import { errorMessage } from '@/lib/api-client';
import { Composer } from './composer';
import { ConversationList } from './conversation-list';
import { MessageItem } from './message-item';
import { ModelPicker } from './model-picker';
import { useChatController } from './use-chat-controller';

const SUGGESTED_PROMPTS = [
  { title: 'Summarize a document', prompt: 'Summarize the following text in five bullet points:\n\n' },
  { title: 'Draft a customer reply', prompt: 'Draft a polite, concise reply to a customer asking about a delayed order.' },
  { title: 'Explain a concept', prompt: 'Explain the difference between gross margin and net margin with a simple example.' },
  { title: 'Write a SQL query', prompt: 'Write a PostgreSQL query that returns the top 10 products by revenue in the last 30 days.' },
];

export function ChatWorkspace() {
  const params = useParams<{ id?: string }>();
  const conversationId = typeof params.id === 'string' ? params.id : null;
  const router = useRouter();
  const org = useOrgId();
  const queryClient = useQueryClient();
  const canChat = useCan('chat:use');
  const canManageModels = useCan('models:manage');
  const canManageProviders = useCan('providers:manage');
  const userName = useSession((s) => s.user?.name);

  const models = useAiModels({ capability: 'chat' }, canChat);
  const organization = useOrganization(canChat);
  const detail = useConversation(conversationId);

  const [modelId, setModelId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const streamEndedAt = useRef(0);
  const loadedFor = useRef<string | null>(null);

  const onConversationCreated = useCallback(
    (conversation: ConversationDto) => {
      loadedFor.current = conversation.id;
      // Seed the cache so the detail query does not fetch a half-written conversation mid-stream.
      queryClient.setQueryData<ConversationDetailDto>(qk.conversation(org, conversation.id), { conversation, messages: [] });
      router.replace(`/chat/${conversation.id}`);
      void queryClient.invalidateQueries({ queryKey: [...qk.conversations(org), 'list'] });
    },
    [org, queryClient, router],
  );

  const onSettled = useCallback(
    (id: string) => {
      streamEndedAt.current = Date.now();
      void queryClient.invalidateQueries({ queryKey: qk.conversation(org, id) });
      void queryClient.invalidateQueries({ queryKey: [...qk.conversations(org), 'list'] });
      void queryClient.invalidateQueries({ queryKey: ['org', org, 'usage'] });
    },
    [org, queryClient],
  );

  const chat = useChatController({ modelId, onConversationCreated, onSettled });
  const { busy, busyRef, conversationIdRef, setMessages, stop } = chat;

  // Leaving a conversation mid-stream stops its generation (the API persists the partial reply).
  useEffect(() => {
    if (busyRef.current && conversationIdRef.current && conversationId !== conversationIdRef.current) stop();
  }, [conversationId, busyRef, conversationIdRef, stop]);

  useEffect(() => {
    if (!busy) conversationIdRef.current = conversationId;
  }, [conversationId, busy, conversationIdRef]);

  // Load server messages when opening a conversation, and resync after each generation settles.
  useEffect(() => {
    if (busy) return;
    if (!conversationId) {
      if (loadedFor.current !== null) {
        setMessages([]);
        loadedFor.current = null;
      }
      return;
    }
    const data = detail.data;
    if (!data || data.conversation.id !== conversationId) {
      if (loadedFor.current !== conversationId) setMessages([]);
      return;
    }
    if (loadedFor.current === conversationId && detail.dataUpdatedAt <= streamEndedAt.current) return;
    const firstLoad = loadedFor.current !== conversationId;
    setMessages(data.messages);
    loadedFor.current = conversationId;
    if (firstLoad && data.conversation.modelId && models.data?.some((m) => m.id === data.conversation.modelId && m.usable)) {
      setModelId(data.conversation.modelId);
    }
  }, [busy, conversationId, detail.data, detail.dataUpdatedAt, setMessages, models.data]);

  // Default model: current choice if still usable → org default → first usable.
  useEffect(() => {
    const list = models.data;
    if (!list) return;
    const usable = (id: string | null | undefined) => !!id && list.some((m) => m.id === id && m.usable);
    if (usable(modelId)) return;
    const preferred = [detail.data?.conversation.modelId, organization.data?.settings.defaultModelId].find(usable);
    setModelId(preferred ?? list.find((m) => m.usable)?.id ?? null);
  }, [models.data, modelId, detail.data?.conversation.modelId, organization.data?.settings.defaultModelId]);

  // Auto-scroll while the user is at the bottom.
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = atBottom;
    setShowJump(!atBottom);
  };
  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  useLayoutEffect(() => {
    if (stick.current) scrollToBottom();
  }, [chat.messages]);
  useEffect(() => {
    stick.current = true;
    scrollToBottom();
  }, [conversationId]);

  const submit = async (text?: string) => {
    const content = (text ?? draft).trim();
    if (!content || busy) return;
    setDraft('');
    stick.current = true;
    const ok = await chat.send(content);
    if (!ok) setDraft(content);
  };

  const lastAssistantId = useMemo(() => {
    for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
      if (chat.messages[i]!.role === 'ASSISTANT') return chat.messages[i]!.id;
    }
    return null;
  }, [chat.messages]);

  if (!canChat) {
    return (
      <div className="p-6">
        <NoAccess what="AI Chat" />
      </div>
    );
  }

  const usableModels = models.data?.filter((m) => m.usable) ?? [];
  const noModels = models.isSuccess && usableModels.length === 0;
  const title = conversationId ? (detail.data?.conversation.title ?? (detail.isPending ? '' : 'Conversation')) : 'New chat';
  const loadingConversation = !!conversationId && detail.isPending && chat.messages.length === 0;
  const empty = !loadingConversation && chat.messages.length === 0 && !busy && !detail.isError;

  return (
    <div className="flex h-full min-h-0">
      <aside className="hidden w-64 shrink-0 border-r bg-sidebar/40 lg:block">
        <ConversationList activeId={conversationId} />
      </aside>

      <section className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={() => setListOpen(true)} aria-label="Show conversations">
            <PanelLeft />
          </Button>
          {title ? (
            <h1 className="truncate text-sm font-medium">{title}</h1>
          ) : (
            <Skeleton className="h-4 w-40" />
          )}
        </header>

        <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
            {detail.isError && conversationId ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-center text-sm">
                <p className="font-medium">This conversation could not be opened</p>
                <p className="mt-1 text-muted-foreground">{errorMessage(detail.error)}</p>
                <Button asChild variant="outline" size="sm" className="mt-4">
                  <Link href="/chat">Start a new chat</Link>
                </Button>
              </div>
            ) : loadingConversation ? (
              <div className="space-y-6">
                <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-5/6" />
                  <Skeleton className="h-4 w-3/5" />
                </div>
              </div>
            ) : empty ? (
              <div className="flex flex-col items-center pt-[8vh] text-center">
                <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-primary/12 text-primary">
                  <Sparkles className="size-5" />
                </div>
                <h2 className="text-lg font-semibold tracking-tight">
                  {userName ? `How can I help, ${userName.split(' ')[0]}?` : 'How can I help?'}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">Responses stream from the model you select below.</p>
                {noModels ? (
                  <div className="mt-6 flex max-w-md items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4 text-left text-sm">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                    <div>
                      <p className="font-medium">No chat model is available</p>
                      <p className="mt-1 text-muted-foreground">
                        {canManageProviders || canManageModels
                          ? 'Connect a provider and sync its models, or enable an installed model.'
                          : 'Ask an administrator to connect a provider or enable a model.'}
                      </p>
                      {(canManageProviders || canManageModels) && (
                        <div className="mt-3 flex gap-2">
                          {canManageProviders && (
                            <Button asChild size="xs" variant="outline">
                              <Link href="/providers">AI Providers</Link>
                            </Button>
                          )}
                          <Button asChild size="xs" variant="outline">
                            <Link href="/models">AI Models</Link>
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-8 grid w-full max-w-xl gap-2 sm:grid-cols-2">
                    {SUGGESTED_PROMPTS.map((p) => (
                      <button
                        key={p.title}
                        type="button"
                        disabled={!modelId}
                        onClick={() => {
                          if (p.prompt.endsWith('\n\n')) setDraft(p.prompt);
                          else void submit(p.prompt);
                        }}
                        className="rounded-lg border bg-card px-3 py-2.5 text-left text-sm shadow-xs transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50"
                      >
                        <span className="font-medium">{p.title}</span>
                        <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">{p.prompt.trim()}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              chat.messages.map((m) => (
                <MessageItem
                  key={m.id}
                  message={m}
                  isLastAssistant={m.id === lastAssistantId}
                  disabled={busy}
                  onRegenerate={() => void chat.regenerate()}
                  onEdit={chat.edit}
                  onFeedback={(id, rating) => void chat.setFeedback(id, rating)}
                />
              ))
            )}
          </div>
        </div>

        {showJump && chat.messages.length > 0 && (
          <Button
            variant="outline"
            size="icon-sm"
            className="absolute bottom-36 left-1/2 -translate-x-1/2 rounded-full shadow-md"
            onClick={() => {
              stick.current = true;
              scrollToBottom(true);
            }}
            aria-label="Scroll to latest message"
          >
            <ArrowDown />
          </Button>
        )}

        <div className="mx-auto w-full max-w-3xl px-4 pb-4">
          <Composer
            value={draft}
            onChange={setDraft}
            onSubmit={() => void submit()}
            onStop={chat.stop}
            busy={busy}
            disabled={!modelId || detail.isError}
            disabledReason={noModels ? 'No chat model is available' : undefined}
            modelSlot={
              <ModelPicker
                models={models.data ?? []}
                value={modelId}
                onChange={setModelId}
                disabled={busy || models.isPending}
              />
            }
          />
          <p className="mt-2 text-center text-[11px] text-muted-foreground">
            AI responses can be inaccurate. Verify important information.
          </p>
        </div>
      </section>

      <Sheet open={listOpen} onOpenChange={setListOpen}>
        <SheetContent side="left" className="w-80 gap-0 p-0">
          <SheetHeader className="border-b px-3 py-2.5">
            <SheetTitle className="text-sm">Conversations</SheetTitle>
            <SheetDescription className="sr-only">Your conversations</SheetDescription>
          </SheetHeader>
          <ConversationList activeId={conversationId} onNavigate={() => setListOpen(false)} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
