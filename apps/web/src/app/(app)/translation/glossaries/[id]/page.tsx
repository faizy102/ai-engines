'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Download, Loader2, Pencil, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { glossaryTermBody, type GlossaryTermDto, type ImportResult } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Input } from '@xy/ui/components/input';
import { Skeleton } from '@xy/ui/components/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { GlossaryDialog } from '@/components/translation/glossary-dialog';
import { ImportDialog } from '@/components/translation/import-dialog';
import { useLanguageNames } from '@/components/translation/language-select';
import { useDebouncedValue } from '@/hooks/use-debounce';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatNumber, formatRelative } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { languageLabel } from '@/lib/translation';
import { exportGlossary, useGlossary, useGlossaryTerms, useTranslationLanguages } from '@/lib/translation-queries';

interface TermDraft {
  sourceTerm: string;
  targetTerm: string;
  doNotTranslate: boolean;
  caseSensitive: boolean;
  notes: string;
}

const emptyDraft: TermDraft = { sourceTerm: '', targetTerm: '', doNotTranslate: false, caseSensitive: false, notes: '' };

const toDraft = (t: GlossaryTermDto): TermDraft => ({
  sourceTerm: t.sourceTerm,
  targetTerm: t.targetTerm,
  doNotTranslate: t.doNotTranslate,
  caseSensitive: t.caseSensitive,
  notes: t.notes ?? '',
});

function parseDraft(d: TermDraft) {
  const parsed = glossaryTermBody.safeParse({ ...d, notes: d.notes.trim() || null });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Invalid term');
  if (!parsed.data.doNotTranslate && !parsed.data.targetTerm) throw new Error('Enter a target term, or mark the term as do-not-translate');
  return parsed.data;
}

/** Inline editor cells for one term (new or existing). Enter saves, Escape cancels. */
function TermEditorCells({
  draft,
  onChange,
  onSave,
  onCancel,
  busy,
  saveLabel,
  idPrefix,
}: {
  draft: TermDraft;
  onChange: (d: TermDraft) => void;
  onSave: () => void;
  onCancel?: () => void;
  busy: boolean;
  saveLabel: string;
  idPrefix: string;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onSave();
    } else if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
    }
  };
  return (
    <>
      <TableCell className="align-top">
        <Input
          aria-label="Source term"
          value={draft.sourceTerm}
          onChange={(e) => onChange({ ...draft, sourceTerm: e.target.value })}
          onKeyDown={onKeyDown}
          className="h-8"
          placeholder="Source term"
          autoFocus={idPrefix !== 'new'}
        />
      </TableCell>
      <TableCell className="align-top">
        <Input
          aria-label="Target term"
          value={draft.doNotTranslate ? draft.sourceTerm : draft.targetTerm}
          onChange={(e) => onChange({ ...draft, targetTerm: e.target.value })}
          onKeyDown={onKeyDown}
          className="h-8"
          placeholder="Target term"
          disabled={draft.doNotTranslate}
        />
      </TableCell>
      <TableCell className="align-top">
        <div className="grid gap-1.5 pt-1">
          <label className="flex items-center gap-1.5 text-xs whitespace-nowrap">
            <Checkbox checked={draft.doNotTranslate} onCheckedChange={(c) => onChange({ ...draft, doNotTranslate: c === true })} />
            Do not translate
          </label>
          <label className="flex items-center gap-1.5 text-xs whitespace-nowrap">
            <Checkbox checked={draft.caseSensitive} onCheckedChange={(c) => onChange({ ...draft, caseSensitive: c === true })} />
            Case-sensitive
          </label>
        </div>
      </TableCell>
      <TableCell className="align-top">
        <Input
          aria-label="Notes"
          value={draft.notes}
          onChange={(e) => onChange({ ...draft, notes: e.target.value })}
          onKeyDown={onKeyDown}
          className="h-8"
          placeholder="Notes"
        />
      </TableCell>
      <TableCell colSpan={2} className="align-top">
        <div className="flex justify-end gap-1">
          {onCancel && (
            <Button type="button" size="icon-sm" variant="ghost" onClick={onCancel} aria-label="Cancel editing" disabled={busy}>
              <X />
            </Button>
          )}
          <Button type="button" size="sm" onClick={onSave} disabled={busy || !draft.sourceTerm.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : saveLabel === 'Add' ? <Plus /> : <Check />}
            {saveLabel}
          </Button>
        </div>
      </TableCell>
    </>
  );
}

export default function GlossaryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const canUse = useCan('translation:use');
  const canManage = useCan('translation:manage');
  const org = useOrgId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const glossary = useGlossary(id, canUse);
  const languages = useTranslationLanguages({}, canUse);
  const names = useLanguageNames(languages.data?.languages);
  const [search, setSearch] = useState('');
  const q = useDebouncedValue(search.trim(), 300);
  const terms = useGlossaryTerms(id, { q: q || undefined }, canUse && glossary.isSuccess);
  const [newDraft, setNewDraft] = useState<TermDraft>(emptyDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<TermDraft>(emptyDraft);
  const [deletingTerm, setDeletingTerm] = useState<GlossaryTermDto | null>(null);
  const [deleteGlossaryOpen, setDeleteGlossaryOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: qk.glossaries(org) });

  const add = useMutation({
    mutationFn: () => api.post<GlossaryTermDto>(`/v1/translation/glossaries/${id}/terms`, parseDraft(newDraft)),
    onSuccess: (t) => {
      toast.success(`Added “${t.sourceTerm}”`);
      setNewDraft(emptyDraft);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const update = useMutation({
    mutationFn: (termId: string) => api.patch<GlossaryTermDto>(`/v1/translation/glossaries/${id}/terms/${termId}`, parseDraft(editDraft)),
    onSuccess: () => {
      toast.success('Term saved');
      setEditingId(null);
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Glossary" />
        <NoAccess what="glossaries" />
      </Page>
    );
  }

  const back = (
    <Button asChild variant="ghost" size="xs" className="mb-2 -ml-2">
      <Link href="/translation/glossaries">
        <ArrowLeft /> Glossaries
      </Link>
    </Button>
  );

  if (glossary.isPending) {
    return (
      <Page>
        {back}
        <Skeleton className="mb-6 h-10 w-72" />
        <Skeleton className="h-64" />
      </Page>
    );
  }
  if (glossary.isError) {
    return (
      <Page>
        {back}
        <ErrorState error={glossary.error} onRetry={() => void glossary.refetch()} title="Could not load this glossary" />
      </Page>
    );
  }

  const g = glossary.data;
  const rows = terms.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <Page>
      {back}
      <PageHeader
        title={g.name}
        description={
          <>
            {languageLabel(g.sourceLang, names)} → {languageLabel(g.targetLang, names)} · {formatNumber(g.termCount)} {g.termCount === 1 ? 'term' : 'terms'}
            {g.description && <span className="block">{g.description}</span>}
          </>
        }
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={exporting}
              onClick={async () => {
                setExporting(true);
                try {
                  await exportGlossary(g);
                } catch (err) {
                  toast.error(errorMessage(err));
                } finally {
                  setExporting(false);
                }
              }}
            >
              {exporting ? <Loader2 className="animate-spin" /> : <Download />} Export CSV
            </Button>
            {canManage && (
              <>
                <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                  <Upload /> Import
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
                  <Pencil /> Edit
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDeleteGlossaryOpen(true)} aria-label="Delete glossary">
                  <Trash2 />
                </Button>
              </>
            )}
          </>
        }
      />

      <div className="mb-3 sm:w-72">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search terms" className="h-8 pl-8" aria-label="Search terms" />
        </div>
      </div>

      {terms.isError ? (
        <ErrorState error={terms.error} onRetry={() => void terms.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-1/4">Source term</TableHead>
                <TableHead className="w-1/4">Target term</TableHead>
                <TableHead>Options</TableHead>
                <TableHead>Notes</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead className="w-20">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {canManage && (
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TermEditorCells
                    idPrefix="new"
                    draft={newDraft}
                    onChange={setNewDraft}
                    onSave={() => add.mutate()}
                    busy={add.isPending}
                    saveLabel="Add"
                  />
                </TableRow>
              )}
              {terms.isPending ? (
                <TableRow>
                  <TableCell colSpan={6} className="p-0">
                    <TableSkeleton rows={4} cols={4} />
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6}>
                    <EmptyState
                      icon={Search}
                      title={q ? 'No terms match' : 'No terms yet'}
                      description={q ? 'Try a different search.' : canManage ? 'Add a term above or import a file.' : 'This glossary has no terms.'}
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((t) =>
                  editingId === t.id ? (
                    <TableRow key={t.id}>
                      <TermEditorCells
                        idPrefix={t.id}
                        draft={editDraft}
                        onChange={setEditDraft}
                        onSave={() => update.mutate(t.id)}
                        onCancel={() => setEditingId(null)}
                        busy={update.isPending}
                        saveLabel="Save"
                      />
                    </TableRow>
                  ) : (
                    <TableRow key={t.id}>
                      <TableCell className="max-w-56 font-medium break-words whitespace-normal">{t.sourceTerm}</TableCell>
                      <TableCell className="max-w-56 break-words whitespace-normal">{t.targetTerm}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {t.doNotTranslate && <Badge variant="accent">Do not translate</Badge>}
                          {t.caseSensitive && <Badge variant="secondary">Case-sensitive</Badge>}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-48 truncate text-xs text-muted-foreground" title={t.notes ?? undefined}>
                        {t.notes ?? ''}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{formatRelative(t.updatedAt)}</TableCell>
                      <TableCell>
                        {canManage && (
                          <div className="flex justify-end gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`Edit ${t.sourceTerm}`}
                              onClick={() => {
                                setEditingId(t.id);
                                setEditDraft(toDraft(t));
                              }}
                            >
                              <Pencil />
                            </Button>
                            <Button variant="ghost" size="icon-xs" aria-label={`Delete ${t.sourceTerm}`} onClick={() => setDeletingTerm(t)}>
                              <Trash2 />
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ),
                )
              )}
            </TableBody>
          </Table>
          {terms.hasNextPage && (
            <div className="flex justify-center border-t p-2">
              <Button variant="ghost" size="sm" onClick={() => void terms.fetchNextPage()} disabled={terms.isFetchingNextPage}>
                {terms.isFetchingNextPage && <Loader2 className="animate-spin" />}
                Load more
              </Button>
            </div>
          )}
        </div>
      )}

      {canManage && (
        <>
          <GlossaryDialog open={editOpen} onOpenChange={setEditOpen} glossary={g} languages={languages.data?.languages ?? []} />
          <ImportDialog
            open={importOpen}
            onOpenChange={setImportOpen}
            title={`Import terms into ${g.name}`}
            description="Rows with a source term that already exists update that term."
            allowReplace
            formatHelp={{
              csv: 'Columns: source, target, do_not_translate, case_sensitive, notes (a header row is optional).',
              tsv: 'Same columns as CSV, separated by tabs.',
              json: 'An array of objects with "source" and "target" (optional do_not_translate, case_sensitive, notes).',
              tmx: `Translation units with ${g.sourceLang} and ${g.targetLang} variants.`,
            }}
            onImport={async (input) => {
              const r = await api.post<ImportResult>(`/v1/translation/glossaries/${g.id}/import`, input);
              invalidate();
              return r;
            }}
          />
        </>
      )}

      <ConfirmDialog
        open={!!deletingTerm}
        onOpenChange={(o) => !o && setDeletingTerm(null)}
        title={`Delete “${deletingTerm?.sourceTerm ?? ''}”?`}
        confirmLabel="Delete term"
        destructive
        onConfirm={async () => {
          if (!deletingTerm) return;
          try {
            await api.delete(`/v1/translation/glossaries/${g.id}/terms/${deletingTerm.id}`);
            toast.success('Term deleted');
            invalidate();
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />

      <ConfirmDialog
        open={deleteGlossaryOpen}
        onOpenChange={setDeleteGlossaryOpen}
        title={`Delete ${g.name}?`}
        description={`All ${formatNumber(g.termCount)} terms are deleted. Requests that reference this glossary will fail. This cannot be undone.`}
        confirmLabel="Delete glossary"
        destructive
        onConfirm={async () => {
          try {
            await api.delete(`/v1/translation/glossaries/${g.id}`);
            toast.success(`Deleted ${g.name}`);
            router.push('/translation/glossaries');
            queryClient.removeQueries({ queryKey: qk.glossary(org, g.id) });
            void queryClient.invalidateQueries({ queryKey: qk.glossaries(org), exact: true });
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />
    </Page>
  );
}
