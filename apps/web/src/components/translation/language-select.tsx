'use client';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@xy/ui/components/command';
import { Popover, PopoverContent, PopoverTrigger } from '@xy/ui/components/popover';
import { cn } from '@xy/ui/lib/utils';
import { LANGUAGE_CODE_RE, languageLabel } from '@/lib/translation';

export interface LanguageOption {
  code: string;
  name: string;
}

export function useLanguageNames(languages: readonly LanguageOption[] | undefined): ReadonlyMap<string, string> {
  return useMemo(() => new Map((languages ?? []).map((l) => [l.code, l.name])), [languages]);
}

/**
 * Searchable language picker (combobox). Lists the languages the API reports and, with
 * `allowCustom`, accepts any valid BCP-47 code typed into the search box.
 */
export function LanguageSelect({
  id,
  value,
  onChange,
  languages,
  allowAuto = false,
  allowAny = false,
  allowCustom = true,
  emptyLabel,
  placeholder = 'Choose a language',
  disabled,
  size = 'default',
  className,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: {
  id?: string;
  value: string;
  onChange: (code: string) => void;
  languages: readonly LanguageOption[];
  /** Offer "Auto-detect" (value "auto"). */
  allowAuto?: boolean;
  /** Offer "Any language" (value "*") for routes. */
  allowAny?: boolean;
  allowCustom?: boolean;
  /** Offer a "none" choice (value "") with this label, e.g. "All languages" for filters. */
  emptyLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  size?: 'sm' | 'default';
  className?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const names = useLanguageNames(languages);
  const custom = search.trim();
  const showCustom = allowCustom && LANGUAGE_CODE_RE.test(custom) && !names.has(custom) && custom !== value;

  const pick = (code: string) => {
    onChange(code);
    setOpen(false);
    setSearch('');
  };

  const label = value === '' ? (emptyLabel ?? null) : languageLabel(value, names);

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          disabled={disabled}
          className={cn('justify-between font-normal', size === 'sm' ? 'h-8 px-2.5' : 'h-9 px-3', className)}
        >
          <span className={cn('truncate', !label && 'text-muted-foreground')}>{label ?? placeholder}</span>
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search languages or type a code…" value={search} onValueChange={setSearch} />
          <CommandList>
            <CommandEmpty>{allowCustom ? 'No match. Type a code such as pt-BR.' : 'No language found.'}</CommandEmpty>
            {(allowAuto || allowAny || emptyLabel !== undefined || showCustom) && (
              <>
                <CommandGroup>
                  {emptyLabel !== undefined && (
                    <CommandItem value="__empty__" keywords={[emptyLabel]} onSelect={() => pick('')}>
                      <Check className={cn(value === '' ? 'opacity-100' : 'opacity-0')} />
                      {emptyLabel}
                    </CommandItem>
                  )}
                  {allowAuto && (
                    <CommandItem value="__auto__" keywords={['auto', 'detect', 'Auto-detect']} onSelect={() => pick('auto')}>
                      <Check className={cn(value === 'auto' ? 'opacity-100' : 'opacity-0')} />
                      Auto-detect
                    </CommandItem>
                  )}
                  {allowAny && (
                    <CommandItem value="__any__" keywords={['any', '*', 'Any language', 'wildcard']} onSelect={() => pick('*')}>
                      <Check className={cn(value === '*' ? 'opacity-100' : 'opacity-0')} />
                      Any language <span className="ml-auto font-mono text-xs text-muted-foreground">*</span>
                    </CommandItem>
                  )}
                  {showCustom && (
                    <CommandItem value={`__custom__${custom}`} keywords={[custom]} onSelect={() => pick(custom)}>
                      <Check className="opacity-0" />
                      Use code <span className="font-mono">{custom}</span>
                    </CommandItem>
                  )}
                </CommandGroup>
                <CommandSeparator />
              </>
            )}
            <CommandGroup heading={languages.length ? `${languages.length} languages` : undefined}>
              {languages.map((l) => (
                <CommandItem key={l.code} value={l.code} keywords={[l.name]} onSelect={() => pick(l.code)}>
                  <Check className={cn(value === l.code ? 'opacity-100' : 'opacity-0')} />
                  <span className="truncate">{l.name}</span>
                  <span className="ml-auto font-mono text-xs text-muted-foreground">{l.code}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Multi-language picker for batch-job targets. */
export function LanguageMultiSelect({
  id,
  value,
  onChange,
  languages,
  max = 20,
  exclude,
  allowCustom = true,
  disabled,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: {
  id?: string;
  value: string[];
  onChange: (codes: string[]) => void;
  languages: readonly LanguageOption[];
  max?: number;
  /** A code that cannot be picked (the source language). */
  exclude?: string;
  allowCustom?: boolean;
  disabled?: boolean;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const names = useLanguageNames(languages);
  const custom = search.trim();
  const showCustom = allowCustom && LANGUAGE_CODE_RE.test(custom) && !names.has(custom) && !value.includes(custom);
  const full = value.length >= max;

  const toggle = (code: string) => {
    if (value.includes(code)) onChange(value.filter((c) => c !== code));
    else if (!full) onChange([...value, code]);
  };

  return (
    <div className="grid gap-2">
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setSearch('');
        }}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={ariaInvalid}
            aria-describedby={ariaDescribedBy}
            disabled={disabled}
            className="h-9 w-full justify-between px-3 font-normal"
          >
            <span className={cn('truncate', value.length === 0 && 'text-muted-foreground')}>
              {value.length === 0 ? 'Choose target languages' : `${value.length} selected${full ? ` (max ${max})` : ''}`}
            </span>
            <ChevronsUpDown className="size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search languages or type a code…" value={search} onValueChange={setSearch} />
            <CommandList>
              <CommandEmpty>No language found.</CommandEmpty>
              {showCustom && (
                <CommandGroup>
                  <CommandItem value={`__custom__${custom}`} keywords={[custom]} disabled={full} onSelect={() => toggle(custom)}>
                    <Check className="opacity-0" />
                    Add code <span className="font-mono">{custom}</span>
                  </CommandItem>
                </CommandGroup>
              )}
              <CommandGroup>
                {languages
                  .filter((l) => l.code !== exclude)
                  .map((l) => {
                    const selected = value.includes(l.code);
                    return (
                      <CommandItem
                        key={l.code}
                        value={l.code}
                        keywords={[l.name]}
                        disabled={!selected && full}
                        onSelect={() => toggle(l.code)}
                      >
                        <Check className={cn(selected ? 'opacity-100' : 'opacity-0')} />
                        <span className="truncate">{l.name}</span>
                        <span className="ml-auto font-mono text-xs text-muted-foreground">{l.code}</span>
                      </CommandItem>
                    );
                  })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((code) => (
            <Badge key={code} variant="secondary" className="gap-0.5 pr-0.5 font-normal">
              {languageLabel(code, names)}
              <button
                type="button"
                className="rounded-sm p-0.5 hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                onClick={() => onChange(value.filter((c) => c !== code))}
                aria-label={`Remove ${languageLabel(code, names)}`}
                disabled={disabled}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
