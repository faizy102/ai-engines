'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { createTmEntryBody, type TmEntryDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Textarea } from '@xy/ui/components/textarea';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { LanguageSelect, type LanguageOption } from './language-select';

/** Add a translation-memory entry, or edit the target text and domain of an existing one. */
export function TmEntryDialog({
  open,
  onOpenChange,
  entry,
  languages,
  defaults,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: TmEntryDto | null;
  languages: readonly LanguageOption[];
  defaults?: { sourceLang?: string; targetLang?: string };
}) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [sourceLang, setSourceLang] = useState('');
  const [targetLang, setTargetLang] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [targetText, setTargetText] = useState('');
  const [domain, setDomain] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setSourceLang(entry?.sourceLang ?? defaults?.sourceLang ?? '');
    setTargetLang(entry?.targetLang ?? defaults?.targetLang ?? '');
    setSourceText(entry?.sourceText ?? '');
    setTargetText(entry?.targetText ?? '');
    setDomain(entry?.domain ?? '');
    setErrors({});
  }, [open, entry, defaults?.sourceLang, defaults?.targetLang]);

  const save = useMutation({
    mutationFn: async () => {
      if (entry) {
        if (!targetText.trim()) {
          setErrors({ targetText: 'Enter the translation' });
          throw new Error('Check the highlighted fields');
        }
        return api.patch<TmEntryDto>(`/v1/translation/memory/${entry.id}`, { targetText, domain: domain.trim() || null });
      }
      const parsed = createTmEntryBody.safeParse({ sourceLang, targetLang, sourceText, targetText, domain: domain.trim() || null });
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[0] ?? 'form')] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      return api.post<TmEntryDto>('/v1/translation/memory', parsed.data);
    },
    onSuccess: () => {
      toast.success(entry ? 'Entry saved' : 'Entry added to translation memory');
      void queryClient.invalidateQueries({ queryKey: qk.translationMemory(org) });
      onOpenChange(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{entry ? 'Edit entry' : 'Add translation memory entry'}</DialogTitle>
          <DialogDescription>
            {entry
              ? `${entry.sourceLang} → ${entry.targetLang}. The source text identifies the entry and cannot be changed.`
              : 'An existing entry with the same source text and language pair is updated.'}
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
          {!entry && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="tm-source-lang" label="Source language" error={errors.sourceLang}>
                {(p) => <LanguageSelect {...p} className="w-full" value={sourceLang} onChange={setSourceLang} languages={languages} />}
              </FormField>
              <FormField id="tm-target-lang" label="Target language" error={errors.targetLang}>
                {(p) => <LanguageSelect {...p} className="w-full" value={targetLang} onChange={setTargetLang} languages={languages} />}
              </FormField>
            </div>
          )}
          <FormField id="tm-source" label="Source text" error={errors.sourceText}>
            {(p) => (
              <Textarea {...p} value={sourceText} onChange={(e) => setSourceText(e.target.value)} readOnly={!!entry} className="max-h-48 min-h-20" />
            )}
          </FormField>
          <FormField id="tm-target" label="Translation" error={errors.targetText}>
            {(p) => <Textarea {...p} value={targetText} onChange={(e) => setTargetText(e.target.value)} className="max-h-48 min-h-20" autoFocus={!!entry} />}
          </FormField>
          <FormField id="tm-domain" label="Domain" hint="Optional, e.g. legal or marketing." error={errors.domain}>
            {(p) => <Input {...p} value={domain} onChange={(e) => setDomain(e.target.value)} />}
          </FormField>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              {entry ? 'Save' : 'Add entry'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
