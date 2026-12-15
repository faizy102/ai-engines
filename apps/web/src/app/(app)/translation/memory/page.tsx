'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Database, Download, Loader2, MoreHorizontal, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { tmSearchBody, type ImportResult, type TmEntryDto, type TmOrigin } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { FormField } from '@xy/ui/components/form-field';
import { Input } from '@xy/ui/components/input';
import { Label } from '@xy/ui/components/label';
import { Progress } from '@xy/ui/components/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { Textarea } from '@xy/ui/components/textarea';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader, SectionTitle } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { ImportDialog } from '@/components/translation/import-dialog';
import { LanguageSelect, type LanguageOption } from '@/components/translation/language-select';
import { TmEntryDialog } from '@/components/translation/tm-entry-dialog';
import { useDebouncedValue } from '@/hooks/use-debounce';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatNumber, formatRelative } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { downloadFromApi, useTranslationLanguages, useTranslationMemory } from '@/lib/translation-queries';

const ORIGIN_LABELS: Record<TmOrigin, string> = { IMPORT: 'Imported', MANUAL: 'Manual', JOB: 'From jobs' };

function FuzzySearch({ languages, defaults }: { languages: readonly LanguageOption[]; defaults: { sourceLang: string; targetLang: string } }) {
  const [sourceLang, setSourceLang] = useState(defaults.sourceLang);
  const [targetLang, setTargetLang] = useState(defaults.targetLang);
  const [text, setText] = useState('');
  const [minScore, setMinScore] = useState('0.6');
  const [limit, setLimit] = useState('5');
  const [error, setError] = useState<string | null>(null);

  const search = useMutation({
    mutationFn: async () => {
      setError(null);
      const parsed = tmSearchBody.safeParse({ sourceLang, targetLang, text, minScore: Number(minScore), limit: Number(limit) });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const msg = `${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`;
        setError(msg);
        throw new Error(msg);
      }
      return api.post<{ data: TmEntryDto[] }>('/v1/translation/memory/search', parsed.data);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const results = search.data?.data;

  return (
    <div className="rounded-lg border bg-card p-4 shadow-xs">
      <form
        className="grid gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          search.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="grid gap-1.5">
            <Label htmlFor="fz-source">Source language</Label>
            <LanguageSelect id="fz-source" className="w-full" value={sourceLang} onChange={setSourceLang} languages={languages} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fz-target">Target language</Label>
            <LanguageSelect id="fz-target" className="w-full" value={targetLang} onChange={setTargetLang} languages={languages} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fz-min">Minimum score</Label>
            <Input id="fz-min" type="number" min={0.3} max={1} step={0.05} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="fz-limit">Max matches</Label>
            <Input id="fz-limit" type="number" min={1} max={20} value={limit} onChange={(e) => setLimit(e.target.value)} />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="fz-text">Source text</Label>
          <Textarea
            id="fz-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                search.mutate();
              }
            }}
            placeholder="Text to look up in the translation memory"
            className="max-h-40 min-h-16"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">Trigram similarity, the same matching AI translation uses for TM context.</p>
          <Button type="submit" size="sm" disabled={search.isPending || !text.trim() || !sourceLang || !targetLang}>
            {search.isPending ? <Loader2 className="animate-spin" /> : <Search />} Search
          </Button>
        </div>
      </form>
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {results && (
        <div className="mt-4" aria-live="polite">
          {results.length === 0 ? (
            <p className="text-sm text-muted-foreground">No entries reach the minimum score.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {results.map((r) => {
                const pct = Math.round((r.score ?? 0) * 100);
                return (
                  <li key={r.id} className="grid gap-2 px-3 py-2.5 sm:grid-cols-[6rem_1fr_1fr]">
                    <div>
                      <p className="text-sm font-semibold tabular-nums">{pct}%</p>
                      <Progress value={pct} aria-label={`Match score ${pct}%`} className="mt-1" indicatorClassName={pct >= 95 ? 'bg-success' : undefined} />
                    </div>
                    <p className="text-sm whitespace-pre-wrap break-words">{r.sourceText}</p>
                    <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">{r.targetText}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default function TranslationMemoryPage() {
  const canUse = useCan('translation:use');
  const canManage = useCan('translation:manage');
  const org = useOrgId();
  const queryClient = useQueryClient();
  const languages = useTranslationLanguages({}, canUse);
  const langs = languages.data?.languages ?? [];
  const [sourceLang, setSourceLang] = useState('');
  const [targetLang, setTargetLang] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebouncedValue(search.trim(), 300);
  const entries = useTranslationMemory(
    { sourceLang: sourceLang || undefined, targetLang: targetLang || undefined, q: q || undefined },
    canUse,
  );
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<TmEntryDto | null>(null);
  const [deleting, setDeleting] = useState<TmEntryDto | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importLangs, setImportLangs] = useState({ sourceLang: '', targetLang: '', domain: '' });
  const [exportOpen, setExportOpen] = useState(false);
  const [exportLangs, setExportLangs] = useState({ sourceLang: '', targetLang: '' });
  const [exporting, setExporting] = useState(false);

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Translation memory" />
        <NoAccess what="translation memory" />
      </Page>
    );
  }

  const rows = entries.data?.pages.flatMap((p) => p.data) ?? [];
  const filtered = !!(sourceLang || targetLang || q);

  const doExport = async () => {
    setExporting(true);
    try {
      await downloadFromApi('/v1/translation/memory/export', `tm-${exportLangs.sourceLang}-${exportLangs.targetLang}.tmx`, exportLangs);
      setExportOpen(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Page wide>
      <PageHeader
        title="Translation memory"
        description="Approved translations reused as context by AI translation and saved from jobs and the playground when “save to TM” is on."
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setExportLangs({ sourceLang, targetLang });
                setExportOpen(true);
              }}
            >
              <Download /> Export TMX
            </Button>
            {canManage && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setImportLangs({ sourceLang, targetLang, domain: '' });
                    setImportOpen(true);
                  }}
                >
                  <Upload /> Import
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setEditing(null);
                    setDialogOpen(true);
                  }}
                >
                  <Plus /> Add entry
                </Button>
              </>
            )}
          </>
        }
      />

      <section>
        <SectionTitle>Fuzzy search</SectionTitle>
        <FuzzySearch languages={langs} defaults={{ sourceLang: 'en', targetLang: 'de' }} />
      </section>

      <section className="mt-8">
        <SectionTitle>Entries</SectionTitle>
        <div className="mb-3 flex flex-col gap-2 sm:flex-row">
          <LanguageSelect size="sm" className="sm:w-52" value={sourceLang} onChange={setSourceLang} languages={langs} emptyLabel="Any source language" aria-label="Source language filter" />
          <LanguageSelect size="sm" className="sm:w-52" value={targetLang} onChange={setTargetLang} languages={langs} emptyLabel="Any target language" aria-label="Target language filter" />
          <div className="relative sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search source or translation" className="h-8 pl-8" aria-label="Search entries" />
          </div>
        </div>

        {entries.isError ? (
          <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />
        ) : (
          <div className="rounded-lg border bg-card shadow-xs">
            {entries.isPending ? (
              <TableSkeleton rows={5} cols={5} />
            ) : rows.length === 0 ? (
              <EmptyState
                className="m-4"
                icon={Database}
                title={filtered ? 'No entries match these filters' : 'The translation memory is empty'}
                description={
                  filtered ? 'Try other languages or another search.' : 'Import a TMX file, add entries by hand, or turn on “save to TM” for jobs.'
                }
              />
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-64">Source</TableHead>
                      <TableHead className="min-w-64">Translation</TableHead>
                      <TableHead>Pair</TableHead>
                      <TableHead>Origin</TableHead>
                      <TableHead className="text-right">Uses</TableHead>
                      <TableHead>Updated</TableHead>
                      {canManage && (
                        <TableHead className="w-10">
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((e) => (
                      <TableRow key={e.id} className="align-top">
                        <TableCell className="max-w-96 text-sm whitespace-pre-wrap break-words">{e.sourceText}</TableCell>
                        <TableCell className="max-w-96 text-sm whitespace-pre-wrap break-words">{e.targetText}</TableCell>
                        <TableCell className="font-mono text-xs whitespace-nowrap">
                          {e.sourceLang} → {e.targetLang}
                          {e.domain && <p className="font-sans text-muted-foreground">{e.domain}</p>}
                        </TableCell>
                        <TableCell>
                          <Badge variant={e.origin === 'MANUAL' ? 'secondary' : 'muted'}>{ORIGIN_LABELS[e.origin]}</Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(e.usageCount)}</TableCell>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{formatRelative(e.updatedAt)}</TableCell>
                        {canManage && (
                          <TableCell>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-xs" aria-label="Entry actions">
                                  <MoreHorizontal />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  onSelect={() => {
                                    setEditing(e);
                                    setDialogOpen(true);
                                  }}
                                >
                                  <Pencil /> Edit
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(e)}>
                                  <Trash2 /> Delete
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {entries.hasNextPage && (
                  <div className="flex justify-center border-t p-2">
                    <Button variant="ghost" size="sm" onClick={() => void entries.fetchNextPage()} disabled={entries.isFetchingNextPage}>
                      {entries.isFetchingNextPage && <Loader2 className="animate-spin" />}
                      Load more
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {canManage && (
        <>
          <TmEntryDialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            entry={editing}
            languages={langs}
            defaults={{ sourceLang: sourceLang || undefined, targetLang: targetLang || undefined }}
          />
          <ImportDialog
            open={importOpen}
            onOpenChange={setImportOpen}
            title="Import translation memory"
            description="Existing entries with the same source text and language pair are updated."
            formats={['tmx', 'csv', 'tsv', 'json']}
            formatHelp={{
              tmx: 'Language variants are read from the file; the languages below pick the pair when a unit has more than two.',
              csv: 'Columns: source, target, and optionally source_lang, target_lang. Without language columns, set the languages below.',
              tsv: 'Same columns as CSV, separated by tabs.',
              json: 'An array of objects with "source" and "target" (optional "source_lang", "target_lang").',
            }}
            extra={
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField id="tmi-source" label="Source language">
                  {(p) => (
                    <LanguageSelect
                      {...p}
                      className="w-full"
                      value={importLangs.sourceLang}
                      onChange={(v) => setImportLangs((s) => ({ ...s, sourceLang: v }))}
                      languages={langs}
                      emptyLabel="From the file"
                    />
                  )}
                </FormField>
                <FormField id="tmi-target" label="Target language">
                  {(p) => (
                    <LanguageSelect
                      {...p}
                      className="w-full"
                      value={importLangs.targetLang}
                      onChange={(v) => setImportLangs((s) => ({ ...s, targetLang: v }))}
                      languages={langs}
                      emptyLabel="From the file"
                    />
                  )}
                </FormField>
                <FormField id="tmi-domain" label="Domain">
                  {(p) => <Input {...p} value={importLangs.domain} onChange={(e) => setImportLangs((s) => ({ ...s, domain: e.target.value }))} placeholder="Optional" />}
                </FormField>
              </div>
            }
            onImport={async ({ format, content }) => {
              const r = await api.post<ImportResult>('/v1/translation/memory/import', {
                format,
                content,
                ...(importLangs.sourceLang ? { sourceLang: importLangs.sourceLang } : {}),
                ...(importLangs.targetLang ? { targetLang: importLangs.targetLang } : {}),
                ...(importLangs.domain.trim() ? { domain: importLangs.domain.trim() } : {}),
              });
              void queryClient.invalidateQueries({ queryKey: qk.translationMemory(org) });
              return r;
            }}
          />
        </>
      )}

      <Dialog open={exportOpen} onOpenChange={(o) => !exporting && setExportOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Export translation memory</DialogTitle>
            <DialogDescription>Downloads every entry of one language pair as TMX 1.4.</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void doExport();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="tme-source" label="Source language">
                {(p) => (
                  <LanguageSelect {...p} className="w-full" value={exportLangs.sourceLang} onChange={(v) => setExportLangs((s) => ({ ...s, sourceLang: v }))} languages={langs} />
                )}
              </FormField>
              <FormField id="tme-target" label="Target language">
                {(p) => (
                  <LanguageSelect {...p} className="w-full" value={exportLangs.targetLang} onChange={(v) => setExportLangs((s) => ({ ...s, targetLang: v }))} languages={langs} />
                )}
              </FormField>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setExportOpen(false)} disabled={exporting}>
                Cancel
              </Button>
              <Button type="submit" disabled={exporting || !exportLangs.sourceLang || !exportLangs.targetLang}>
                {exporting ? <Loader2 className="animate-spin" /> : <Download />} Download TMX
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this entry?"
        description={deleting ? `“${deleting.sourceText.slice(0, 120)}${deleting.sourceText.length > 120 ? '…' : ''}” is removed from the translation memory.` : undefined}
        confirmLabel="Delete entry"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.delete(`/v1/translation/memory/${deleting.id}`);
            toast.success('Entry deleted');
            void queryClient.invalidateQueries({ queryKey: qk.translationMemory(org) });
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />
    </Page>
  );
}
