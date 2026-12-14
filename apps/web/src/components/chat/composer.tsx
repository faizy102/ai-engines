'use client';
import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent } from 'react';
import { MAX_MESSAGE_CHARS } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { SimpleTooltip } from '@xy/ui/components/tooltip';
import { cn } from '@xy/ui/lib/utils';

export function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  busy,
  disabled,
  disabledReason,
  modelSlot,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  busy: boolean;
  disabled?: boolean;
  disabledReason?: string;
  modelSlot?: React.ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!busy) ref.current?.focus();
  }, [busy]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!busy && !disabled && value.trim()) onSubmit();
    }
  };

  const tooLong = value.length > MAX_MESSAGE_CHARS;

  return (
    <div className="rounded-xl border bg-card shadow-sm transition-colors focus-within:border-ring/60 focus-within:ring-[3px] focus-within:ring-ring/20">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        placeholder={disabled ? (disabledReason ?? 'Chat is unavailable') : 'Message XY AI…'}
        disabled={disabled}
        aria-label="Message"
        className="field-sizing-content block max-h-60 min-h-12 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
      />
      <div className="flex items-center gap-1 px-2 pb-2">
        <SimpleTooltip label="File attachments arrive with knowledge bases in Phase 2">
          <span>
            <Button variant="ghost" size="icon-sm" disabled aria-label="Attach file (coming in Phase 2)">
              <Paperclip />
            </Button>
          </span>
        </SimpleTooltip>
        <div className="min-w-0 flex-1">{modelSlot}</div>
        {tooLong && <span className="text-xs text-destructive">{value.length.toLocaleString()} / {MAX_MESSAGE_CHARS.toLocaleString()}</span>}
        {busy ? (
          <Button size="icon-sm" variant="secondary" onClick={onStop} aria-label="Stop generating">
            <Square className="fill-current" />
          </Button>
        ) : (
          <Button
            size="icon-sm"
            onClick={onSubmit}
            disabled={disabled || !value.trim() || tooLong}
            aria-label="Send message"
            className={cn('rounded-lg')}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
    </div>
  );
}
