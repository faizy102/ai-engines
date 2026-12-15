'use client';
import { ENGINE_CHOICES, MT_FAMILY_LABELS, type EngineChoice, type EngineDto, type PairCandidate } from '@xy/shared';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { ENGINE_CHOICE_LABELS } from '@/lib/translation';

export const ROUTING = '__routing__';

const base = (code: string) => code.toLowerCase().split(/[-_]/)[0] ?? code;

/** Loose client-side check (base languages) of whether an engine can serve a pair. */
export function engineSupports(e: EngineDto, source: string | null, target: string | null): boolean {
  if (!target) return true;
  const t = base(target);
  const s = source && source !== 'auto' ? base(source) : null;
  if (e.pairs) return e.pairs.some((p) => base(p.target) === t && (!s || base(p.source) === s));
  const langs = new Set(e.languages.map(base));
  return langs.has(t) && (!s || langs.has(s));
}

export const engineTypeOf = (choice: EngineChoice) => (choice === 'mt' ? 'MT' : choice === 'llm' ? 'LLM' : null);

export function familyLabel(family: string) {
  return family === 'LLM' ? 'LLM' : (MT_FAMILY_LABELS[family] ?? family);
}

export function EngineChoiceSelect({
  id,
  value,
  onChange,
  canUseLlm,
  disabled,
  size = 'default',
  className = 'w-full',
}: {
  id?: string;
  value: EngineChoice;
  onChange: (v: EngineChoice) => void;
  canUseLlm: boolean;
  disabled?: boolean;
  size?: 'sm' | 'default';
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as EngineChoice)} disabled={disabled}>
      <SelectTrigger id={id} size={size} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ENGINE_CHOICES.map((c) => (
          <SelectItem key={c} value={c} disabled={c === 'llm' && !canUseLlm}>
            {ENGINE_CHOICE_LABELS[c]}
            {c === 'llm' && !canUseLlm && <span className="text-xs text-muted-foreground"> · needs AI translation access</span>}
            {c === 'auto' && !canUseLlm && <span className="text-xs text-muted-foreground"> · MT only</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Engine/model picker. With `candidates` (a resolved pair) it lists them in routing order; other
 * engines are shown disabled with the reason they cannot serve the request.
 */
export function ModelSelect({
  id,
  engines,
  engine,
  value,
  onChange,
  candidates,
  source,
  target,
  disabled,
  routingLabel = 'Routing default',
  className = 'w-full',
}: {
  id?: string;
  engines: EngineDto[];
  engine: EngineChoice;
  value: string;
  onChange: (v: string) => void;
  candidates?: PairCandidate[] | null;
  source?: string | null;
  target?: string | null;
  disabled?: boolean;
  routingLabel?: string;
  className?: string;
}) {
  const type = engineTypeOf(engine);
  const typed = engines.filter((e) => !type || e.type === type);
  const candidateIds = new Set((candidates ?? []).map((c) => `${c.engine}:${c.model}`));
  const keyOf = (e: EngineDto) => `${e.type.toLowerCase()}:${e.id}`;
  const byKey = new Map(typed.map((e) => [keyOf(e), e]));
  const others = typed.filter((e) => !candidateIds.has(keyOf(e)));
  const usable = others.filter((e) => e.available && (candidates ? false : engineSupports(e, source ?? null, target ?? null)));
  const blocked = others.filter((e) => !usable.includes(e));

  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ROUTING}>{routingLabel}</SelectItem>
        {candidates && candidates.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>For this pair, in routing order</SelectLabel>
              {candidates
                .filter((c) => !type || c.engine === type.toLowerCase())
                .map((c, i) => {
                  const e = byKey.get(`${c.engine}:${c.model}`);
                  return (
                    <SelectItem key={`${c.engine}:${c.model}`} value={c.model}>
                      {i + 1}. {e?.name ?? c.model}
                      <span className="text-xs text-muted-foreground">
                        {' '}
                        · {familyLabel(c.family)} · {c.via === 'route' ? 'route' : 'automatic'}
                      </span>
                    </SelectItem>
                  );
                })}
            </SelectGroup>
          </>
        )}
        {usable.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Available engines</SelectLabel>
              {usable.map((e) => (
                <SelectItem key={keyOf(e)} value={e.id}>
                  {e.name}
                  <span className="text-xs text-muted-foreground"> · {familyLabel(e.family)}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          </>
        )}
        {blocked.length > 0 && (
          <>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Unavailable</SelectLabel>
              {blocked.map((e) => (
                <SelectItem key={keyOf(e)} value={`__blocked__${keyOf(e)}`} disabled>
                  {e.name}
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    · {e.available ? 'does not support this language pair' : (e.unavailable_reason ?? 'unavailable')}
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </>
        )}
      </SelectContent>
    </Select>
  );
}
