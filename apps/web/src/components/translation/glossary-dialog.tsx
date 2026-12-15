'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { createGlossaryBody, type GlossaryDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Textarea } from '@xy/ui/components/textarea';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { LanguageSelect, type LanguageOption } from './language-select';

export function GlossaryDialog({
  open,
  onOpenChange,
  glossary,
  languages,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  glossary: GlossaryDto | null;
  languages: readonly LanguageOption[];
  onSaved?: (g: GlossaryDto, created: boolean) => void;
}) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [sourceLang, setSourceLang] = useState('');
  const [targetLang, setTargetLang] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setName(glossary?.name ?? '');
    setDescription(glossary?.description ?? '');
    setSourceLang(glossary?.sourceLang ?? '');
    setTargetLang(glossary?.targetLang ?? '');
    setErrors({});
  }, [open, glossary]);

  const save = useMutation({
    mutationFn: async () => {
      const parsed = createGlossaryBody.safeParse({ name, description: description.trim() || null, sourceLang, targetLang });
      if (!parsed.success) {
        const out: Record<string, string> = {};
        for (const i of parsed.error.issues) out[String(i.path[0] ?? 'form')] ??= i.message;
        setErrors(out);
        throw new Error('Check the highlighted fields');
      }
      if (parsed.data.sourceLang === parsed.data.targetLang) {
        setErrors({ targetLang: 'Choose a different target language' });
        throw new Error('Check the highlighted fields');
      }
      return glossary
        ? api.patch<GlossaryDto>(`/v1/translation/glossaries/${glossary.id}`, parsed.data)
        : api.post<GlossaryDto>('/v1/translation/glossaries', parsed.data);
    },
    onSuccess: (g) => {
      toast.success(glossary ? 'Glossary saved' : `Created ${g.name}`);
      void queryClient.invalidateQueries({ queryKey: qk.glossaries(org) });
      onOpenChange(false);
      onSaved?.(g, !glossary);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !save.isPending && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{glossary ? 'Edit glossary' : 'New glossary'}</DialogTitle>
          <DialogDescription>A glossary holds required term translations for one language pair.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <FormField id="gl-name" label="Name" error={errors.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="Product terminology" />}
          </FormField>
          <FormField id="gl-desc" label="Description" error={errors.description}>
            {(p) => <Textarea {...p} value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="gl-source" label="Source language" error={errors.sourceLang}>
              {(p) => <LanguageSelect {...p} className="w-full" value={sourceLang} onChange={setSourceLang} languages={languages} />}
            </FormField>
            <FormField id="gl-target" label="Target language" error={errors.targetLang}>
              {(p) => <LanguageSelect {...p} className="w-full" value={targetLang} onChange={setTargetLang} languages={languages} />}
            </FormField>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              {glossary ? 'Save' : 'Create glossary'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
