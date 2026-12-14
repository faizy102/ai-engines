'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { MODEL_CAPABILITIES, updateAiModelBody, type AiModelDto, type ModelCapability } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Switch } from '@xy/ui/components/switch';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';

const NONE = '__none__';

const CAPABILITY_LABELS: Record<ModelCapability, string> = {
  chat: 'Chat',
  streaming: 'Streaming',
  embeddings: 'Embeddings',
  tools: 'Tool calling',
  structured_output: 'Structured output',
  vision: 'Vision',
  reasoning: 'Reasoning',
};
export { CAPABILITY_LABELS };

interface FormState {
  displayName: string;
  alias: string;
  capabilities: ModelCapability[];
  contextWindow: string;
  maxOutputTokens: string;
  isEnabled: boolean;
  inputCost: string;
  outputCost: string;
  fallbackModelId: string;
  reasoning: boolean;
  keepAlive: string;
  temperature: string;
}

const fromModel = (m: AiModelDto): FormState => ({
  displayName: m.displayName,
  alias: m.alias,
  capabilities: m.capabilities,
  contextWindow: String(m.contextWindow),
  maxOutputTokens: String(m.maxOutputTokens),
  isEnabled: m.isEnabled,
  inputCost: m.inputCostPer1M == null ? '' : String(m.inputCostPer1M),
  outputCost: m.outputCostPer1M == null ? '' : String(m.outputCostPer1M),
  fallbackModelId: m.fallbackModelId ?? NONE,
  reasoning: m.settings.reasoning,
  keepAlive: m.settings.keepAlive ?? '',
  temperature: m.settings.temperature == null ? '' : String(m.settings.temperature),
});

const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));

export function ModelDialog({
  model,
  candidates,
  onOpenChange,
}: {
  model: AiModelDto | null;
  candidates: AiModelDto[];
  onOpenChange: (open: boolean) => void;
}) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState | null>(model ? fromModel(model) : null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setForm(model ? fromModel(model) : null);
    setErrors({});
  }, [model]);

  const save = useMutation({
    mutationFn: async () => {
      if (!model || !form) return null;
      const body = {
        displayName: form.displayName,
        alias: form.alias,
        capabilities: form.capabilities,
        contextWindow: Number(form.contextWindow),
        maxOutputTokens: Number(form.maxOutputTokens),
        isEnabled: form.isEnabled,
        inputCostPer1M: numOrNull(form.inputCost),
        outputCostPer1M: numOrNull(form.outputCost),
        fallbackModelId: form.fallbackModelId === NONE ? null : form.fallbackModelId,
        settings: {
          reasoning: form.reasoning,
          keepAlive: form.keepAlive.trim() || null,
          temperature: numOrNull(form.temperature),
        },
      };
      const parsed = updateAiModelBody.safeParse(body);
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[i.path.length - 1] ?? 'form')] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      return api.patch<AiModelDto>(`/v1/ai-models/${model.id}`, parsed.data);
    },
    onSuccess: (m) => {
      if (m) toast.success(`Saved ${m.displayName}`);
      void queryClient.invalidateQueries({ queryKey: qk.models(org) });
      onOpenChange(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <Dialog open={!!model} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit model</DialogTitle>
          <DialogDescription className="font-mono text-xs">
            {model?.providerName} · {model?.name}
          </DialogDescription>
        </DialogHeader>
        {form && model && (
          <form
            className="grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="m-name" label="Display name" error={errors.displayName}>
                {(p) => <Input {...p} value={form.displayName} onChange={(e) => set('displayName', e.target.value)} />}
              </FormField>
              <FormField id="m-alias" label="API alias" hint="The `model` value API clients send." error={errors.alias}>
                {(p) => <Input {...p} className="font-mono text-sm" value={form.alias} onChange={(e) => set('alias', e.target.value)} />}
              </FormField>
            </div>

            <div className="grid gap-2">
              <Label>Capabilities</Label>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {MODEL_CAPABILITIES.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.capabilities.includes(c)}
                      onCheckedChange={(checked) =>
                        set('capabilities', checked === true ? [...form.capabilities, c] : form.capabilities.filter((x) => x !== c))
                      }
                    />
                    {CAPABILITY_LABELS[c]}
                  </label>
                ))}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                id="m-ctx"
                label="Context window (tokens)"
                hint="Keep fixed per model: changing it forces Ollama to reload."
                error={errors.contextWindow}
              >
                {(p) => <Input {...p} type="number" value={form.contextWindow} onChange={(e) => set('contextWindow', e.target.value)} />}
              </FormField>
              <FormField id="m-max" label="Max output tokens" error={errors.maxOutputTokens}>
                {(p) => <Input {...p} type="number" value={form.maxOutputTokens} onChange={(e) => set('maxOutputTokens', e.target.value)} />}
              </FormField>
              <FormField id="m-in" label="Input cost (USD / 1M tokens)" hint="Leave empty for self-hosted." error={errors.inputCostPer1M}>
                {(p) => <Input {...p} type="number" step="0.0001" value={form.inputCost} onChange={(e) => set('inputCost', e.target.value)} />}
              </FormField>
              <FormField id="m-out" label="Output cost (USD / 1M tokens)" error={errors.outputCostPer1M}>
                {(p) => <Input {...p} type="number" step="0.0001" value={form.outputCost} onChange={(e) => set('outputCost', e.target.value)} />}
              </FormField>
            </div>

            <FormField id="m-fallback" label="Fallback model" hint="Takes over if this model fails before producing output.">
              {(p) => (
                <Select value={form.fallbackModelId} onValueChange={(v) => set('fallbackModelId', v)}>
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>None</SelectItem>
                    {candidates
                      .filter((c) => c.id !== model.id && c.capabilities.includes('chat'))
                      .map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.displayName} · {c.providerName}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>

            <div className="grid gap-3 rounded-lg border p-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Label htmlFor="m-enabled">Enabled</Label>
                  <p className="text-xs text-muted-foreground">Disabled models are hidden from chat and the API.</p>
                </div>
                <Switch id="m-enabled" checked={form.isEnabled} onCheckedChange={(c) => set('isEnabled', c)} />
              </div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <Label htmlFor="m-reasoning">Reasoning mode</Label>
                  <p className="text-xs text-muted-foreground">
                    Lets thinking models reason before answering. Much slower on CPU-only servers.
                  </p>
                </div>
                <Switch id="m-reasoning" checked={form.reasoning} onCheckedChange={(c) => set('reasoning', c)} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="m-keep" label="Keep alive" hint='Ollama only, e.g. "10m". Empty = platform default.' error={errors.keepAlive}>
                  {(p) => <Input {...p} value={form.keepAlive} onChange={(e) => set('keepAlive', e.target.value)} placeholder="10m" />}
                </FormField>
                <FormField id="m-temp" label="Default temperature" hint="0–2. Empty = provider default." error={errors.temperature}>
                  {(p) => (
                    <Input {...p} type="number" step="0.1" min={0} max={2} value={form.temperature} onChange={(e) => set('temperature', e.target.value)} />
                  )}
                </FormField>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="animate-spin" />}
                Save changes
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
