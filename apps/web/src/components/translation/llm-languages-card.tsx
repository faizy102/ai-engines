'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Pencil } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Textarea } from '@xy/ui/components/textarea';
import { ErrorState } from '@/components/common/states';
import { useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { LANGUAGE_CODE_RE } from '@/lib/translation';
import { useLlmLanguages } from '@/lib/translation-queries';

const parseCodes = (text: string) => [...new Set(text.split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean))];

/** Languages offered for LLM translation (platform-wide). Super admins edit the list. */
export function LlmLanguagesCard({ canEdit }: { canEdit: boolean }) {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const languages = useLlmLanguages();
  const [draft, setDraft] = useState<string | null>(null);

  const codes = draft === null ? [] : parseCodes(draft);
  const invalid = codes.filter((c) => !LANGUAGE_CODE_RE.test(c));

  const save = useMutation({
    mutationFn: () => api.put<{ languages: Array<{ code: string; name: string }> }>('/v1/translation/llm-languages', { languages: codes }),
    onSuccess: (r) => {
      toast.success(`LLM language list saved (${r.languages.length} languages)`);
      setDraft(null);
      queryClient.setQueryData(qk.llmLanguages(org), r);
      void queryClient.invalidateQueries({ queryKey: qk.translation(org) });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (languages.isPending) return <Skeleton className="h-24" />;
  if (languages.isError) return <ErrorState error={languages.error} onRetry={() => void languages.refetch()} />;

  if (draft !== null) {
    return (
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (invalid.length === 0 && codes.length > 0) save.mutate();
        }}
      >
        <label htmlFor="llm-langs" className="text-sm font-medium">
          Language codes
        </label>
        <Textarea
          id="llm-langs"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="max-h-60 min-h-28 font-mono text-xs"
          aria-invalid={invalid.length > 0}
          aria-describedby="llm-langs-hint"
        />
        <p id="llm-langs-hint" className={invalid.length ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {invalid.length
            ? `Invalid codes: ${invalid.slice(0, 10).join(', ')}`
            : `${codes.length} codes. Separate them with spaces, commas or new lines (BCP-47, e.g. en, pt-BR, zh-Hant).`}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={save.isPending || invalid.length > 0 || codes.length === 0}>
            {save.isPending && <Loader2 className="animate-spin" />}
            Save list
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-1">
        {languages.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No languages are configured for LLM translation.</p>
        ) : (
          languages.data.map((l) => (
            <Badge key={l.code} variant="secondary" className="font-normal" title={l.code}>
              {l.name} <span className="font-mono text-muted-foreground">{l.code}</span>
            </Badge>
          ))
        )}
      </div>
      {canEdit && (
        <div>
          <Button size="sm" variant="outline" onClick={() => setDraft(languages.data.map((l) => l.code).join(', '))}>
            <Pencil /> Edit list
          </Button>
        </div>
      )}
    </div>
  );
}
