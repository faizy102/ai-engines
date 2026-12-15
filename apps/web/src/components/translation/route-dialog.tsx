'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { createTranslationRouteBody, type EngineDto, type TranslationRouteDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Switch } from '@xy/ui/components/switch';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { familyLabel } from './engine-select';
import { LanguageSelect, type LanguageOption } from './language-select';

const DEFAULT_MODEL = '__default__';

interface FormState {
  scope: 'ORGANIZATION' | 'PLATFORM';
  sourceLang: string;
  targetLang: string;
  engine: 'MT' | 'LLM';
  model: string;
  priority: string;
  isEnabled: boolean;
}

const blank: FormState = { scope: 'ORGANIZATION', sourceLang: '*', targetLang: '', engine: 'MT', model: DEFAULT_MODEL, priority: '100', isEnabled: true };

const fromRoute = (r: TranslationRouteDto): FormState => ({
  scope: r.scope,
  sourceLang: r.sourceLang,
  targetLang: r.targetLang,
  engine: r.engine,
  model: r.model ?? DEFAULT_MODEL,
  priority: String(r.priority),
  isEnabled: r.isEnabled,
});

/** Create or edit a language-pair route. Platform routes are for super admins only. */
export function RouteDialog({
  open,
  onOpenChange,
  route,
  languages,
  engines,
  canManageOrg,
  isSuperAdmin,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  route: TranslationRouteDto | null;
  languages: readonly LanguageOption[];
  engines: EngineDto[];
  canManageOrg: boolean;
  isSuperAdmin: boolean;
}) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setForm(route ? fromRoute(route) : { ...blank, scope: canManageOrg ? 'ORGANIZATION' : 'PLATFORM' });
    setErrors({});
  }, [open, route, canManageOrg]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        scope: form.scope,
        sourceLang: form.sourceLang,
        targetLang: form.targetLang,
        engine: form.engine,
        model: form.model === DEFAULT_MODEL ? null : form.model,
        priority: form.priority.trim() === '' ? 100 : Number(form.priority),
        isEnabled: form.isEnabled,
      };
      const parsed = createTranslationRouteBody.safeParse(body);
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[0] ?? 'form')] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      if (route) {
        const { scope: _scope, ...patch } = parsed.data;
        return api.patch<TranslationRouteDto>(`/v1/translation/routes/${route.id}`, patch);
      }
      return api.post<TranslationRouteDto>('/v1/translation/routes', parsed.data);
    },
    onSuccess: () => {
      toast.success(route ? 'Route updated' : 'Route created');
      void queryClient.invalidateQueries({ queryKey: qk.translationRoutes(org) });
      void queryClient.invalidateQueries({ queryKey: qk.translation(org) });
      onOpenChange(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const typed = engines.filter((e) => e.type === form.engine);

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{route ? 'Edit route' : 'New route'}</DialogTitle>
          <DialogDescription>
            Routes decide which engine translates a language pair. Organization routes win over platform routes; within a scope, exact languages win over
            &quot;any&quot;, then the lowest priority number.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <FormField id="route-scope" label="Scope">
            {(p) => (
              <Select value={form.scope} onValueChange={(v) => set('scope', v as FormState['scope'])} disabled={!!route}>
                <SelectTrigger id={p.id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ORGANIZATION" disabled={!canManageOrg}>
                    This organization
                  </SelectItem>
                  <SelectItem value="PLATFORM" disabled={!isSuperAdmin}>
                    Platform (all organizations){!isSuperAdmin && ' · platform administrators only'}
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="route-source" label="Source language" error={errors.sourceLang}>
              {(p) => <LanguageSelect {...p} className="w-full" value={form.sourceLang} onChange={(v) => set('sourceLang', v)} languages={languages} allowAny />}
            </FormField>
            <FormField id="route-target" label="Target language" error={errors.targetLang}>
              {(p) => <LanguageSelect {...p} className="w-full" value={form.targetLang} onChange={(v) => set('targetLang', v)} languages={languages} allowAny />}
            </FormField>
            <FormField id="route-engine" label="Engine">
              {(p) => (
                <Select
                  value={form.engine}
                  onValueChange={(v) => {
                    set('engine', v as FormState['engine']);
                    set('model', DEFAULT_MODEL);
                  }}
                >
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="MT">Machine translation (MT)</SelectItem>
                    <SelectItem value="LLM">AI translation (LLM)</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <FormField id="route-model" label="Model" error={errors.model} hint={form.engine === 'MT' ? 'Default: the best MT model for the pair.' : 'Default: the organization default LLM.'}>
              {(p) => (
                <Select value={form.model} onValueChange={(v) => set('model', v)}>
                  <SelectTrigger id={p.id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_MODEL}>Default</SelectItem>
                    {form.model !== DEFAULT_MODEL && !typed.some((e) => e.id === form.model) && (
                      <SelectItem value={form.model}>{form.model} (not found)</SelectItem>
                    )}
                    {typed.length > 0 && (
                      <SelectGroup>
                        <SelectLabel>{form.engine === 'MT' ? 'MT models' : 'LLMs'}</SelectLabel>
                        {typed.map((e) => (
                          <SelectItem key={e.id} value={e.id}>
                            {e.name}
                            <span className="text-xs text-muted-foreground">
                              {' '}
                              · {familyLabel(e.family)}
                              {!e.available && ` · ${e.unavailable_reason ?? 'unavailable'}`}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    )}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <FormField id="route-priority" label="Priority" hint="0–10000, lower runs first." error={errors.priority}>
              {(p) => <Input {...p} type="number" min={0} max={10_000} value={form.priority} onChange={(e) => set('priority', e.target.value)} />}
            </FormField>
            <div className="flex items-center justify-between gap-3 rounded-md border px-3 sm:mt-6">
              <Label htmlFor="route-enabled">Enabled</Label>
              <Switch id="route-enabled" checked={form.isEnabled} onCheckedChange={(c) => set('isEnabled', c)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              {route ? 'Save route' : 'Create route'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
