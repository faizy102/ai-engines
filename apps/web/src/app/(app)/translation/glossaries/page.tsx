'use client';
import { useQueryClient } from '@tanstack/react-query';
import { BookA, Download, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { GlossaryDto } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@xy/ui/components/dropdown-menu';
import { Input } from '@xy/ui/components/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Page, PageHeader } from '@/components/common/page';
import { EmptyState, ErrorState, NoAccess, TableSkeleton } from '@/components/common/states';
import { GlossaryDialog } from '@/components/translation/glossary-dialog';
import { useLanguageNames } from '@/components/translation/language-select';
import { useCan, useOrgId } from '@/hooks/use-permission';
import { api, errorMessage } from '@/lib/api-client';
import { formatNumber, formatRelative } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import { languageLabel } from '@/lib/translation';
import { exportGlossary, useGlossaries, useTranslationLanguages } from '@/lib/translation-queries';

export default function GlossariesPage() {
  const canUse = useCan('translation:use');
  const canManage = useCan('translation:manage');
  const org = useOrgId();
  const router = useRouter();
  const queryClient = useQueryClient();
  const glossaries = useGlossaries(canUse);
  const languages = useTranslationLanguages({}, canUse);
  const names = useLanguageNames(languages.data?.languages);
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<GlossaryDto | null>(null);
  const [deleting, setDeleting] = useState<GlossaryDto | null>(null);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (glossaries.data ?? []).filter(
      (g) => !q || [g.name, g.description ?? '', g.sourceLang, g.targetLang].some((f) => f.toLowerCase().includes(q)),
    );
  }, [glossaries.data, search]);

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Glossaries" />
        <NoAccess what="glossaries" />
      </Page>
    );
  }

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  return (
    <Page>
      <PageHeader
        title="Glossaries"
        description="Required term translations per language pair. MT keeps glossary targets through placeholders; LLMs receive them as instructions; QA checks them."
        actions={
          canManage && (
            <Button size="sm" onClick={openCreate}>
              <Plus /> New glossary
            </Button>
          )
        }
      />

      <div className="mb-3 sm:w-72">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter glossaries" className="h-8 pl-8" aria-label="Filter glossaries" />
        </div>
      </div>

      {glossaries.isError ? (
        <ErrorState error={glossaries.error} onRetry={() => void glossaries.refetch()} />
      ) : (
        <div className="rounded-lg border bg-card shadow-xs">
          {glossaries.isPending ? (
            <TableSkeleton rows={3} cols={4} />
          ) : rows.length === 0 ? (
            <EmptyState
              className="m-4"
              icon={BookA}
              title={search ? 'No glossaries match' : 'No glossaries yet'}
              description={search ? 'Try a different filter.' : 'Create a glossary, then add terms or import them from CSV, TSV, JSON or TMX.'}
              action={
                !search &&
                canManage && (
                  <Button size="sm" onClick={openCreate}>
                    <Plus /> New glossary
                  </Button>
                )
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Glossary</TableHead>
                  <TableHead>Language pair</TableHead>
                  <TableHead className="text-right">Terms</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead className="w-10">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell className="max-w-72">
                      <Link
                        href={`/translation/glossaries/${g.id}`}
                        className="rounded-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                      >
                        {g.name}
                      </Link>
                      {g.description && <p className="truncate text-xs text-muted-foreground">{g.description}</p>}
                    </TableCell>
                    <TableCell className="text-sm">
                      {languageLabel(g.sourceLang, names)} → {languageLabel(g.targetLang, names)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(g.termCount)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatRelative(g.updatedAt)}</TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${g.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => router.push(`/translation/glossaries/${g.id}`)}>
                            <BookA /> Open terms
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void exportGlossary(g).catch((err) => toast.error(errorMessage(err)))}>
                            <Download /> Export CSV
                          </DropdownMenuItem>
                          {canManage && (
                            <>
                              <DropdownMenuItem
                                onSelect={() => {
                                  setEditing(g);
                                  setDialogOpen(true);
                                }}
                              >
                                <Pencil /> Edit
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(g)}>
                                <Trash2 /> Delete
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {canManage && (
        <GlossaryDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          glossary={editing}
          languages={languages.data?.languages ?? []}
          onSaved={(g, created) => created && router.push(`/translation/glossaries/${g.id}`)}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'glossary'}?`}
        description={`All ${formatNumber(deleting?.termCount ?? 0)} terms are deleted. Requests that reference this glossary will fail. This cannot be undone.`}
        confirmLabel="Delete glossary"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.delete(`/v1/translation/glossaries/${deleting.id}`);
            toast.success(`Deleted ${deleting.name}`);
            void queryClient.invalidateQueries({ queryKey: qk.glossaries(org) });
          } catch (err) {
            toast.error(errorMessage(err));
            throw err;
          }
        }}
      />
    </Page>
  );
}
