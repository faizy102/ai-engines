'use client';
import {
  AlertTriangle,
  Brain,
  ChevronRight,
  Info,
  Loader2,
  Pencil,
  RefreshCw,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { memo, useState } from 'react';
import { GENERATION_STATUS_LABELS } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Textarea } from '@xy/ui/components/textarea';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { cn } from '@xy/ui/lib/utils';
import { CopyButton } from '@/components/common/copy-button';
import { formatMs, formatNumber, formatTps } from '@/lib/format';
import { Markdown } from './markdown';
import type { UiMessage } from './use-chat-controller';

function StatusLine({ message }: { message: UiMessage }) {
  if (!message.streaming || !message.status) return null;
  const label =
    message.status === 'QUEUED' && message.queuePosition
      ? `Queued (position ${message.queuePosition})`
      : GENERATION_STATUS_LABELS[message.status];
  if (message.status === 'GENERATING' && message.content) return null;
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite">
      <Loader2 className="size-3.5 animate-spin" />
      {label}
    </div>
  );
}

function Stats({ message }: { message: UiMessage }) {
  const parts: string[] = [];
  if (message.modelName) parts.push(message.modelName);
  if (message.outputTokens != null) parts.push(`${formatNumber(message.inputTokens)} in · ${formatNumber(message.outputTokens)} out`);
  if (message.ttftMs != null) parts.push(`TTFT ${formatMs(message.ttftMs)}`);
  if (message.tokensPerSecond != null) parts.push(formatTps(message.tokensPerSecond));
  if (message.durationMs != null) parts.push(formatMs(message.durationMs));
  if (parts.length === 0) return null;
  return <span className="truncate text-xs text-muted-foreground tabular-nums">{parts.join(' · ')}</span>;
}

function Reasoning({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-2 rounded-md border bg-muted/30 text-sm">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
        aria-expanded={open}
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-150', open && 'rotate-90')} />
        <Brain className="size-3.5" /> {streaming ? 'Thinking…' : 'Reasoning'}
      </button>
      {open && <div className="border-t px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground">{text}</div>}
    </div>
  );
}

export const MessageItem = memo(function MessageItem({
  message,
  isLastAssistant,
  disabled,
  onRegenerate,
  onEdit,
  onFeedback,
}: {
  message: UiMessage;
  isLastAssistant: boolean;
  disabled: boolean;
  onRegenerate: () => void;
  onEdit: (id: string, content: string) => Promise<boolean>;
  onFeedback: (id: string, rating: -1 | 0 | 1) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);

  if (message.role === 'USER') {
    if (editing) {
      return (
        <div className="ml-auto w-full max-w-[85%] space-y-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="max-h-72 min-h-20"
            autoFocus
            aria-label="Edit message"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false);
            }}
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!draft.trim() || disabled}
              onClick={async () => {
                setEditing(false);
                await onEdit(message.id, draft.trim());
              }}
            >
              Save & regenerate
            </Button>
          </div>
          <p className="text-right text-xs text-muted-foreground">Messages after this one will be replaced.</p>
        </div>
      );
    }
    return (
      <div className="group flex flex-col items-end gap-1">
        <div
          className={cn(
            'max-w-[85%] rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 text-sm whitespace-pre-wrap break-words',
            message.pending && 'opacity-70',
          )}
        >
          {message.content}
        </div>
        <div className="flex gap-0.5 opacity-100 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
          <CopyButton value={message.content} label="Copy message" />
          {!message.pending && !message.id.startsWith('temp-') && (
            <SimpleTooltip label="Edit">
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                onClick={() => {
                  setDraft(message.content);
                  setEditing(true);
                }}
                aria-label="Edit message"
              >
                <Pencil />
              </Button>
            </SimpleTooltip>
          )}
        </div>
      </div>
    );
  }

  const failed = message.status === 'FAILED';
  const cancelled = message.status === 'CANCELLED';
  const done = !message.streaming;

  return (
    <div className="group flex gap-3">
      <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary">
        <Sparkles className="size-3.5" />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {message.notice && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Info className="size-3.5" /> {message.notice}
          </p>
        )}
        {message.reasoning && <Reasoning text={message.reasoning} streaming={!!message.streaming && !message.content} />}
        <StatusLine message={message} />
        {message.content && (
          <div className="relative">
            <Markdown content={message.content} />
            {message.streaming && (
              <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-primary/70 align-middle" aria-hidden />
            )}
          </div>
        )}
        {failed && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
            <AlertTriangle className="size-4 text-destructive" />
            <span className="min-w-0 flex-1">{message.errorMessage ?? 'The response could not be generated.'}</span>
            {isLastAssistant && (
              <Button variant="outline" size="xs" onClick={onRegenerate} disabled={disabled}>
                <RefreshCw /> Retry
              </Button>
            )}
          </div>
        )}
        {cancelled && <p className="text-xs text-muted-foreground">Generation stopped.</p>}
        {done && (
          <div className="flex min-h-7 flex-wrap items-center gap-1">
            {message.content && <CopyButton value={message.content} label="Copy response" />}
            {!failed && (
              <>
                <SimpleTooltip label="Good response">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-pressed={message.feedback === 1}
                    onClick={() => onFeedback(message.id, message.feedback === 1 ? 0 : 1)}
                    aria-label="Good response"
                  >
                    <ThumbsUp className={cn(message.feedback === 1 && 'fill-current text-primary')} />
                  </Button>
                </SimpleTooltip>
                <SimpleTooltip label="Bad response">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-pressed={message.feedback === -1}
                    onClick={() => onFeedback(message.id, message.feedback === -1 ? 0 : -1)}
                    aria-label="Bad response"
                  >
                    <ThumbsDown className={cn(message.feedback === -1 && 'fill-current text-destructive')} />
                  </Button>
                </SimpleTooltip>
              </>
            )}
            {isLastAssistant && !failed && (
              <SimpleTooltip label="Regenerate">
                <Button variant="ghost" size="icon-xs" onClick={onRegenerate} disabled={disabled} aria-label="Regenerate response">
                  <RefreshCw />
                </Button>
              </SimpleTooltip>
            )}
            <span className="ml-1 min-w-0 flex-1">
              <Stats message={message} />
            </span>
          </div>
        )}
      </div>
    </div>
  );
});
