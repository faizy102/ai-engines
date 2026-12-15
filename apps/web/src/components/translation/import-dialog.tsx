'use client';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileUp, Loader2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { ImportResult } from '@xy/shared';
import { Button } from '@xy/ui/components/button';
import { Checkbox } from '@xy/ui/components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@xy/ui/components/dialog';
import { FormField } from '@xy/ui/components/form-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xy/ui/components/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { Textarea } from '@xy/ui/components/textarea';
import { StatTile } from '@/components/common/stat-tile';
import { errorMessage } from '@/lib/api-client';
import { formatBytes, formatNumber } from '@/lib/format';
import { importFormatFromFileName, type ImportFormat } from '@/lib/translation';

const MAX_BYTES = 10 * 1024 * 1024;

const FORMAT_LABELS: Record<ImportFormat, string> = {
  csv: 'CSV',
  tsv: 'TSV (tab-separated)',
  json: 'JSON',
  tmx: 'TMX',
};

export interface ImportInput {
  format: ImportFormat;
  content: string;
  replace: boolean;
}

/** File-or-paste import with a result view (counts and row errors) for glossaries and TM. */
export function ImportDialog({
  open,
  onOpenChange,
  title,
  description,
  formats = ['csv', 'tsv', 'json', 'tmx'],
  formatHelp,
  allowReplace = false,
  extra,
  onImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  formats?: ImportFormat[];
  formatHelp?: Partial<Record<ImportFormat, ReactNode>>;
  allowReplace?: boolean;
  /** Extra fields (e.g. default languages for TM imports). */
  extra?: ReactNode;
  onImport: (input: ImportInput) => Promise<ImportResult>;
}) {
  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [format, setFormat] = useState<ImportFormat>(formats[0] ?? 'csv');
  const [file, setFile] = useState<{ name: string; size: number; content: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const [replace, setReplace] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const reset = () => {
    setTab('file');
    setFormat(formats[0] ?? 'csv');
    setFile(null);
    setPasted('');
    setReplace(false);
    setFileError(null);
    setResult(null);
  };

  useEffect(() => {
    // Start from a clean form each time the dialog opens.
    if (open) reset();
  }, [open]);

  const content = tab === 'file' ? (file?.content ?? '') : pasted;

  const run = useMutation({
    mutationFn: () => onImport({ format, content, replace }),
    onSuccess: setResult,
  });

  const onFile = async (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setFile(null);
      setFileError(`The file is ${formatBytes(f.size)}; the limit is 10 MB.`);
      return;
    }
    const detected = importFormatFromFileName(f.name);
    if (detected && formats.includes(detected)) setFormat(detected);
    try {
      setFile({ name: f.name, size: f.size, content: await f.text() });
    } catch (err) {
      setFileError(errorMessage(err));
    }
  };

  const busy = run.isPending;

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        {result ? (
          <div className="grid gap-4" aria-live="polite">
            <p className="flex items-center gap-2 text-sm font-medium">
              <CheckCircle2 className="size-4 text-success" aria-hidden /> Import finished
            </p>
            <div className="grid grid-cols-3 gap-3">
              <StatTile label="Imported" value={formatNumber(result.imported)} />
              <StatTile label="Updated" value={formatNumber(result.updated)} />
              <StatTile label="Skipped" value={formatNumber(result.skipped)} />
            </div>
            {result.errors.length > 0 && (
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-warning">
                  <AlertTriangle className="size-4" aria-hidden /> {result.errors.length} {result.errors.length === 1 ? 'problem' : 'problems'}
                  {result.errors.length >= 100 && ' (first 100 shown)'}
                </p>
                <ul className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 p-2 font-mono text-xs">
                  {result.errors.map((e, i) => (
                    <li key={i} className="py-0.5">
                      {e}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={reset}>
                Import another
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (content.trim()) run.mutate();
            }}
          >
            <Tabs value={tab} onValueChange={(v) => setTab(v as 'file' | 'paste')}>
              <TabsList>
                <TabsTrigger value="file">Upload file</TabsTrigger>
                <TabsTrigger value="paste">Paste</TabsTrigger>
              </TabsList>
              <TabsContent value="file" className="mt-2">
                <label
                  htmlFor="import-file"
                  className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground transition-colors hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring/50"
                >
                  <FileUp className="size-5" aria-hidden />
                  <span className="font-medium text-foreground">{file ? file.name : `Choose a ${formats.map((f) => `.${f}`).join(', ')} file`}</span>
                  <span className="text-xs">{file ? formatBytes(file.size) : 'Up to 10 MB'}</span>
                  <input
                    id="import-file"
                    type="file"
                    accept={formats.map((f) => `.${f}`).join(',')}
                    className="sr-only"
                    onChange={(e) => void onFile(e.target.files?.[0])}
                  />
                </label>
                {fileError && <p className="mt-1.5 text-xs text-destructive">{fileError}</p>}
              </TabsContent>
              <TabsContent value="paste" className="mt-2">
                <Textarea
                  aria-label="Content to import"
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  className="max-h-64 min-h-32 font-mono text-xs"
                  placeholder={format === 'json' ? '[{"source": "…", "target": "…"}]' : format === 'tmx' ? '<tmx version="1.4">…</tmx>' : 'source,target\n…'}
                />
              </TabsContent>
            </Tabs>

            <FormField id="import-format" label="Format" hint={formatHelp?.[format]}>
              {(p) => (
                <Select value={format} onValueChange={(v) => setFormat(v as ImportFormat)}>
                  <SelectTrigger id={p.id} className="w-full" aria-describedby={p['aria-describedby']}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {formats.map((f) => (
                      <SelectItem key={f} value={f}>
                        {FORMAT_LABELS[f]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>

            {extra}

            {allowReplace && (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={replace} onCheckedChange={(c) => setReplace(c === true)} className="mt-0.5" />
                <span>
                  Replace all existing entries
                  <span className="block text-xs text-muted-foreground">Otherwise new entries are added and matching ones are updated.</span>
                </span>
              </label>
            )}
            {replace && (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                Every existing entry is deleted before the import. This cannot be undone.
              </p>
            )}

            {run.isError && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(run.error)}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !content.trim()}>
                {busy && <Loader2 className="animate-spin" />}
                Import
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
