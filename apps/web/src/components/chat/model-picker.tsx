'use client';
import { AlertTriangle, Boxes } from 'lucide-react';
import type { AiModelDto } from '@xy/shared';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { cn } from '@xy/ui/lib/utils';

export function ModelPicker({
  models,
  value,
  onChange,
  disabled,
  className,
}: {
  models: AiModelDto[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const selfHosted = models.filter((m) => m.isSelfHosted);
  const external = models.filter((m) => !m.isSelfHosted);
  const selected = models.find((m) => m.id === value);

  const item = (m: AiModelDto) => (
    <SelectItem key={m.id} value={m.id} disabled={!m.usable}>
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{m.displayName}</span>
        <span className="truncate text-xs text-muted-foreground">
          {m.providerName}
          {!m.usable && m.unusableReason ? ` · ${m.unusableReason}` : ''}
        </span>
      </span>
    </SelectItem>
  );

  return (
    <Select value={value ?? undefined} onValueChange={onChange} disabled={disabled || models.length === 0}>
      <SelectTrigger size="sm" className={cn('max-w-[15rem] min-w-0 border-transparent shadow-none hover:bg-accent', className)} aria-label="Model">
        <Boxes className="size-4" />
        <SelectValue placeholder={models.length === 0 ? 'No models available' : 'Select a model'}>
          {selected ? (
            <span className="flex items-center gap-1.5 truncate">
              {selected.displayName}
              {!selected.isSelfHosted && <span className="text-xs text-muted-foreground">(external)</span>}
              {!selected.usable && <AlertTriangle className="size-3.5 text-warning" />}
            </span>
          ) : undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="max-w-[22rem]">
        {selfHosted.length > 0 && (
          <SelectGroup>
            <SelectLabel>Self-hosted</SelectLabel>
            {selfHosted.map(item)}
          </SelectGroup>
        )}
        {external.length > 0 && (
          <SelectGroup>
            <SelectLabel>External providers</SelectLabel>
            {external.map(item)}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}
