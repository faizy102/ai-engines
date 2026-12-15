'use client';
import { FORMALITIES, TEXT_FORMATS, type EngineDto, type Formality, type GlossaryDto, type TextFormat } from '@xy/shared';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Switch } from '@xy/ui/components/switch';
import { Textarea } from '@xy/ui/components/textarea';
import { formatNumber } from '@/lib/format';
import { FORMALITY_LABELS, TEXT_FORMAT_LABELS, type SegmentMode } from '@/lib/translation';
import { ROUTING } from '../engine-select';

export const NONE = '__none__';

/** Options shared by every playground tab. */
export interface PlaygroundOptions {
  format: TextFormat;
  glossaryId: string;
  formality: string;
  domain: string;
}

export const DEFAULT_OPTIONS: PlaygroundOptions = { format: 'auto', glossaryId: NONE, formality: NONE, domain: '' };

/** Request fields for the shared options (snake_case, as the integration API expects). */
export function optionFields(o: PlaygroundOptions, include: { formality?: boolean; domain?: boolean } = { formality: true, domain: true }) {
  return {
    format: o.format,
    ...(o.glossaryId !== NONE ? { glossary_id: o.glossaryId } : {}),
    ...(include.formality !== false && o.formality !== NONE ? { formality: o.formality as Formality } : {}),
    ...(include.domain !== false && o.domain.trim() ? { domain: o.domain.trim() } : {}),
  };
}

export function OptionsFields({
  idPrefix,
  value,
  onChange,
  glossaries,
  show = { formality: true, domain: true },
}: {
  idPrefix: string;
  value: PlaygroundOptions;
  onChange: (o: PlaygroundOptions) => void;
  glossaries: GlossaryDto[];
  show?: { formality?: boolean; domain?: boolean };
}) {
  const set = <K extends keyof PlaygroundOptions>(k: K, v: PlaygroundOptions[K]) => onChange({ ...value, [k]: v });
  return (
    <>
      <FormField id={`${idPrefix}-format`} label="Format">
        {(p) => (
          <Select value={value.format} onValueChange={(v) => set('format', v as TextFormat)}>
            <SelectTrigger id={p.id} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TEXT_FORMATS.map((f) => (
                <SelectItem key={f} value={f}>
                  {TEXT_FORMAT_LABELS[f]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormField>
      <FormField id={`${idPrefix}-glossary`} label="Glossary">
        {(p) => (
          <Select value={value.glossaryId} onValueChange={(v) => set('glossaryId', v)}>
            <SelectTrigger id={p.id} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>None</SelectItem>
              {glossaries.map((g) => (
                <SelectItem key={g.id} value={g.id}>
                  {g.name}
                  <span className="text-xs text-muted-foreground">
                    {' '}
                    · {g.sourceLang} → {g.targetLang} · {formatNumber(g.termCount)} terms
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormField>
      {show.formality !== false && (
        <FormField id={`${idPrefix}-formality`} label="Formality">
          {(p) => (
            <Select value={value.formality} onValueChange={(v) => set('formality', v)}>
              <SelectTrigger id={p.id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Organization default</SelectItem>
                {FORMALITIES.map((f) => (
                  <SelectItem key={f} value={f}>
                    {FORMALITY_LABELS[f]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FormField>
      )}
      {show.domain !== false && (
        <FormField id={`${idPrefix}-domain`} label="Domain">
          {(p) => <Input {...p} value={value.domain} onChange={(e) => set('domain', e.target.value)} placeholder="e.g. legal, medical" />}
        </FormField>
      )}
    </>
  );
}

/** The shared source-text input: several segments (one per line) or one multi-line segment. */
export function SegmentInputArea({
  id,
  text,
  onTextChange,
  mode,
  onModeChange,
  segmentCount,
  onSubmit,
}: {
  id: string;
  text: string;
  onTextChange: (v: string) => void;
  mode: SegmentMode;
  onModeChange: (m: SegmentMode) => void;
  segmentCount: number;
  onSubmit?: () => void;
}) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>Source text</Label>
        <div className="flex items-center gap-2">
          <Label htmlFor={`${id}-mode`} className="text-xs font-normal text-muted-foreground">
            One segment per line
          </Label>
          <Switch id={`${id}-mode`} checked={mode === 'lines'} onCheckedChange={(c) => onModeChange(c ? 'lines' : 'single')} />
        </div>
      </div>
      <Textarea
        id={id}
        value={text}
        onChange={(e) => onTextChange(e.target.value)}
        onKeyDown={(e) => {
          if (onSubmit && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSubmit();
          }
        }}
        placeholder={mode === 'lines' ? 'Each line is translated as its own segment.\nPlaceholders like {name}, <b>tags</b> and URLs are protected.' : 'The whole text is translated as one segment.'}
        className="max-h-96 min-h-36"
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {segmentCount === 0 ? 'Nothing to translate yet.' : `${segmentCount} ${segmentCount === 1 ? 'segment' : 'segments'} · ${formatNumber(text.length)} characters`}
        {onSubmit && ' · ⌘/Ctrl + Enter to run'}
      </p>
    </div>
  );
}

/** LLM picker for AI tasks: the organization default or a specific available LLM. */
export function LlmSelect({ id, engines, value, onChange }: { id: string; engines: EngineDto[]; value: string; onChange: (v: string) => void }) {
  const llms = engines.filter((e) => e.type === 'LLM');
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ROUTING}>Default LLM</SelectItem>
        {llms.map((e) => (
          <SelectItem key={e.id} value={e.id} disabled={!e.available}>
            {e.name}
            {!e.available && <span className="text-xs text-muted-foreground"> · {e.unavailable_reason ?? 'unavailable'}</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
