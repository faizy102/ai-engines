'use client';
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  TERMINAL_GENERATION_STATUSES,
  type ChatStreamModelRef,
  type ConversationDto,
  type GenerationStatus,
  type MessageDto,
} from '@xy/shared';
import { api, errorMessage } from '@/lib/api-client';
import { streamChat } from '@/lib/sse';

export interface UiMessage extends MessageDto {
  /** True while tokens are still arriving for this message. */
  streaming?: boolean;
  queuePosition?: number | null;
  /** Shown when a fallback model took over. */
  notice?: string | null;
  /** Optimistic user message not yet confirmed by the server. */
  pending?: boolean;
}

let tempCounter = 0;
const tempId = () => `temp-${Date.now()}-${++tempCounter}`;

function blankMessage(partial: Partial<UiMessage> & Pick<UiMessage, 'id' | 'role' | 'conversationId'>): UiMessage {
  return {
    content: '',
    reasoning: null,
    status: null,
    errorCode: null,
    errorMessage: null,
    modelId: null,
    modelName: null,
    inputTokens: null,
    outputTokens: null,
    ttftMs: null,
    durationMs: null,
    tokensPerSecond: null,
    feedback: null,
    createdAt: new Date().toISOString(),
    ...partial,
  };
}

const isTerminal = (s: GenerationStatus | null) => s !== null && TERMINAL_GENERATION_STATUSES.includes(s);

export interface ChatControllerOptions {
  modelId: string | null;
  /** Called after a conversation is created by the first message. */
  onConversationCreated: (conversation: ConversationDto) => void;
  /** Called whenever a generation ends, successfully or not. */
  onSettled: (conversationId: string) => void;
}

/**
 * Owns the visible message list and the streaming lifecycle. Text arrives through real SSE
 * deltas from the API; nothing here simulates typing.
 */
export function useChatController({ modelId, onConversationCreated, onSettled }: ChatControllerOptions) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  /** True from the moment a send starts (including conversation creation) until the stream settles. */
  const [busy, setBusy] = useState(false);
  const conversationIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const assistantIdRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const update = useCallback((id: string, fn: (m: UiMessage) => UiMessage) => {
    setMessages((ms) => ms.map((m) => (m.id === id ? fn(m) : m)));
  }, []);

  const consume = useCallback(
    async (conversationId: string, path: string, body: unknown, optimisticUserId?: string) => {
      const controller = new AbortController();
      abortRef.current = controller;
      let assistantId: string | null = null;
      let opened = false;
      let finished = false;
      try {
        for await (const evt of streamChat(path, body, { signal: controller.signal })) {
          switch (evt.event) {
            case 'meta': {
              opened = true;
              const meta = evt.data;
              const aid = meta.assistantMessageId;
              assistantId = aid;
              assistantIdRef.current = aid;
              setMessages((ms) => {
                const removed = new Set(meta.removedMessageIds);
                const next = ms.filter((m) => !removed.has(m.id) && m.id !== aid);
                if (meta.userMessage) {
                  const um = meta.userMessage;
                  const idx = next.findIndex((m) => m.id === um.id || m.id === optimisticUserId);
                  if (idx >= 0) next[idx] = um;
                  else next.push(um);
                }
                next.push(
                  blankMessage({
                    id: aid,
                    role: 'ASSISTANT',
                    conversationId: meta.conversationId,
                    status: 'QUEUED',
                    modelId: meta.model.id,
                    modelName: meta.model.displayName,
                    streaming: true,
                  }),
                );
                return next;
              });
              break;
            }
            case 'status':
              if (assistantId) {
                const { status, queuePosition } = evt.data;
                update(assistantId, (m) => ({ ...m, status, queuePosition: queuePosition ?? null }));
              }
              break;
            case 'delta':
              if (assistantId) {
                const chunk = evt.data.content;
                update(assistantId, (m) => ({ ...m, content: m.content + chunk, status: 'GENERATING', queuePosition: null }));
              }
              break;
            case 'reasoning':
              if (assistantId) {
                const chunk = evt.data.content;
                update(assistantId, (m) => ({ ...m, reasoning: (m.reasoning ?? '') + chunk }));
              }
              break;
            case 'model':
              if (assistantId) {
                const ref: ChatStreamModelRef = evt.data.model;
                const reason = evt.data.reason;
                update(assistantId, (m) => ({
                  ...m,
                  modelId: ref.id,
                  modelName: ref.displayName,
                  notice: `Answered by fallback model ${ref.displayName} (${reason})`,
                }));
              }
              break;
            case 'done': {
              finished = true;
              const final = evt.data.message;
              const aid = assistantId ?? final.id;
              update(aid, (m) => ({ ...final, notice: m.notice ?? null, streaming: false }));
              break;
            }
            case 'error': {
              finished = true;
              const { code, message } = evt.data;
              if (assistantId) {
                update(assistantId, (m) => ({ ...m, streaming: false, status: 'FAILED', errorCode: code, errorMessage: message }));
              } else {
                toast.error(message);
              }
              break;
            }
          }
        }
      } catch (err) {
        if (!opened && !controller.signal.aborted) throw err;
        if (!controller.signal.aborted && assistantId) {
          const msg = errorMessage(err);
          update(assistantId, (m) => ({ ...m, streaming: false, status: 'FAILED', errorMessage: msg }));
        }
      } finally {
        const aborted = controller.signal.aborted;
        if (assistantId && !finished) {
          update(assistantId, (m) =>
            isTerminal(m.status)
              ? { ...m, streaming: false }
              : {
                  ...m,
                  streaming: false,
                  status: aborted ? 'CANCELLED' : 'FAILED',
                  errorMessage: aborted ? null : (m.errorMessage ?? 'The response stream ended unexpectedly.'),
                },
          );
        }
        abortRef.current = null;
        assistantIdRef.current = null;
        onSettled(conversationId);
      }
    },
    [onSettled, update],
  );

  const run = useCallback(
    async (fn: () => Promise<void>): Promise<boolean> => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      try {
        await fn();
        return true;
      } catch (err) {
        toast.error(errorMessage(err));
        return false;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  /** Sends a user message, creating the conversation first when needed. Resolves false on failure. */
  const send = useCallback(
    (content: string) => {
      const optimisticId = tempId();
      return run(async () => {
        setMessages((ms) => [
          ...ms,
          blankMessage({ id: optimisticId, role: 'USER', conversationId: conversationIdRef.current ?? '', content, pending: true }),
        ]);
        try {
          let conversationId = conversationIdRef.current;
          if (!conversationId) {
            const conversation = await api.post<ConversationDto>('/v1/conversations', modelId ? { modelId } : {});
            conversationId = conversation.id;
            conversationIdRef.current = conversation.id;
            onConversationCreated(conversation);
          }
          await consume(
            conversationId,
            `/v1/conversations/${conversationId}/messages`,
            { content, ...(modelId ? { modelId } : {}) },
            optimisticId,
          );
        } catch (err) {
          setMessages((ms) => ms.filter((m) => m.id !== optimisticId));
          throw err;
        }
      });
    },
    [consume, modelId, onConversationCreated, run],
  );

  const regenerate = useCallback(() => {
    const conversationId = conversationIdRef.current;
    if (!conversationId) return Promise.resolve(false);
    return run(() =>
      consume(conversationId, `/v1/conversations/${conversationId}/regenerate`, modelId ? { modelId } : {}),
    );
  }, [consume, modelId, run]);

  const edit = useCallback(
    (messageId: string, content: string) => {
      const conversationId = conversationIdRef.current;
      if (!conversationId) return Promise.resolve(false);
      return run(async () => {
        const snapshot = messagesRef.current;
        setMessages((ms) => {
          const idx = ms.findIndex((m) => m.id === messageId);
          if (idx < 0) return ms;
          return [...ms.slice(0, idx), { ...ms[idx]!, content, pending: true }];
        });
        try {
          await consume(
            conversationId,
            `/v1/conversations/${conversationId}/messages/${messageId}/edit`,
            { content, ...(modelId ? { modelId } : {}) },
            messageId,
          );
        } catch (err) {
          setMessages(snapshot);
          throw err;
        }
      });
    },
    [consume, modelId, run],
  );

  /** Stops generation: aborts the stream (the API cancels upstream on disconnect) and calls cancel explicitly. */
  const stop = useCallback(() => {
    const conversationId = conversationIdRef.current;
    const assistantId = assistantIdRef.current;
    if (conversationId && assistantId) {
      api.post(`/v1/conversations/${conversationId}/messages/${assistantId}/cancel`).catch(() => {
        /* the disconnect already cancels; this is the cross-instance backup */
      });
    }
    abortRef.current?.abort();
  }, []);

  const setFeedback = useCallback(
    async (messageId: string, rating: -1 | 0 | 1) => {
      const conversationId = conversationIdRef.current;
      if (!conversationId) return;
      const previous = messagesRef.current.find((m) => m.id === messageId)?.feedback ?? null;
      update(messageId, (m) => ({ ...m, feedback: rating }));
      try {
        const saved = await api.post<MessageDto>(`/v1/conversations/${conversationId}/messages/${messageId}/feedback`, { rating });
        update(messageId, (m) => ({ ...m, feedback: saved.feedback }));
      } catch (err) {
        update(messageId, (m) => ({ ...m, feedback: previous }));
        toast.error(errorMessage(err));
      }
    },
    [update],
  );

  return {
    messages,
    setMessages,
    busy,
    busyRef,
    conversationIdRef,
    send,
    regenerate,
    edit,
    stop,
    setFeedback,
  };
}
