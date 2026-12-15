'use client';
import { AlertTriangle, ArrowLeftRight, ClipboardCheck, Columns3, Languages, SpellCheck, Tags, WandSparkles } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { Button } from '@xy/ui/components/button';
import { Label } from '@xy/ui/components/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xy/ui/components/tabs';
import { Page, PageHeader } from '@/components/common/page';
import { NoAccess } from '@/components/common/states';
import { LanguageSelect } from '@/components/translation/language-select';
import { PostEditPanel, ProofreadPanel, QaPanel, TerminologyPanel, type BilingualText } from '@/components/translation/playground/ai-tasks';
import { ComparePanel } from '@/components/translation/playground/compare-panel';
import { DEFAULT_OPTIONS, type PlaygroundOptions } from '@/components/translation/playground/shared';
import { TranslatePanel } from '@/components/translation/playground/translate-panel';
import { useCan } from '@/hooks/use-permission';
import { splitSegments, type SegmentMode } from '@/lib/translation';
import { useGlossaries, useTranslationLanguages } from '@/lib/translation-queries';

const TABS = ['translate', 'compare', 'post-edit', 'proofread', 'qa', 'terminology'] as const;
type Tab = (typeof TABS)[number];
const LLM_TABS: readonly Tab[] = ['post-edit', 'proofread', 'terminology'];
const AI_TABS: readonly Tab[] = ['post-edit', 'proofread', 'qa', 'terminology'];

export default function PlaygroundPage() {
  return (
    <Suspense fallback={null}>
      <Playground />
    </Suspense>
  );
}

function Playground() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canUse = useCan('translation:use');
  const canUseLlm = useCan('ai_translation:use');

  const raw = params.get('tab');
  const tab: Tab = TABS.includes(raw as Tab) && (canUseLlm || !LLM_TABS.includes(raw as Tab)) ? (raw as Tab) : 'translate';
  const setTab = (v: string) => router.replace(v === 'translate' ? pathname : `${pathname}?tab=${v}`, { scroll: false });

  const [source, setSource] = useState('auto');
  const [target, setTarget] = useState('de');
  const [text, setText] = useState('');
  const [mode, setMode] = useState<SegmentMode>('lines');
  const [options, setOptions] = useState<PlaygroundOptions>(DEFAULT_OPTIONS);
  const [bilingual, setBilingual] = useState<BilingualText>({ source: '', translation: '' });

  const all = useTranslationLanguages({}, canUse);
  const glossaries = useGlossaries(canUse);
  const segments = useMemo(() => splitSegments(text, mode), [text, mode]);
  const languages = all.data?.languages ?? [];
  const engines = all.data?.engines ?? [];
  const glossaryList = glossaries.data ?? [];

  if (!canUse) {
    return (
      <Page>
        <PageHeader title="Playground" description="Try machine and AI translation interactively." />
        <NoAccess what="the translation playground" />
      </Page>
    );
  }

  const shared = { source, target, options, onOptionsChange: setOptions, glossaries: glossaryList };
  const textProps = { text, onTextChange: setText, mode, onModeChange: setMode, segments, all: all.data };
  const taskProps = { ...shared, bilingual, onBilingualChange: setBilingual, engines };
  const aiTab = AI_TABS.includes(tab);

  return (
    <Page wide>
      <PageHeader
        title="Playground"
        description="Translate text with any engine, compare engines side by side, and try the AI post-editing, proofreading, QA and terminology tools."
      />

      <div className="mb-6 grid gap-3 rounded-lg border bg-card p-4 shadow-xs sm:grid-cols-[1fr_auto_1fr] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="pg-source">Source language</Label>
          <LanguageSelect id="pg-source" className="w-full" value={source} onChange={setSource} languages={languages} allowAuto />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Swap languages"
          disabled={source === 'auto' || !target}
          onClick={() => {
            setSource(target);
            setTarget(source);
          }}
        >
          <ArrowLeftRight />
        </Button>
        <div className="grid gap-1.5">
          <Label htmlFor="pg-target">Target language</Label>
          <LanguageSelect id="pg-target" className="w-full" value={target} onChange={setTarget} languages={languages} />
        </div>
        {aiTab && source === 'auto' && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground sm:col-span-3">
            <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
            AI tasks need an explicit source language. Choose one above.
          </p>
        )}
        {source !== 'auto' && source === target && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground sm:col-span-3">
            <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
            Source and target are the same language.
          </p>
        )}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="overflow-x-auto">
          <TabsList>
            <TabsTrigger value="translate">
              <Languages /> Translate
            </TabsTrigger>
            <TabsTrigger value="compare">
              <Columns3 /> Compare
            </TabsTrigger>
            {canUseLlm && (
              <>
                <TabsTrigger value="post-edit">
                  <WandSparkles /> Post-edit
                </TabsTrigger>
                <TabsTrigger value="proofread">
                  <SpellCheck /> Proofread
                </TabsTrigger>
              </>
            )}
            <TabsTrigger value="qa">
              <ClipboardCheck /> QA
            </TabsTrigger>
            {canUseLlm && (
              <TabsTrigger value="terminology">
                <Tags /> Terminology
              </TabsTrigger>
            )}
          </TabsList>
        </div>
        {!canUseLlm && (
          <p className="text-xs text-muted-foreground">Post-editing, proofreading, terminology and LLM review need AI translation access.</p>
        )}

        {/* Panels stay mounted so results survive switching tabs. */}
        <TabsContent value="translate" forceMount className="mt-4 data-[state=inactive]:hidden">
          <TranslatePanel
            {...shared}
            {...textProps}
            onReview={(src, translation) => {
              setBilingual({ source: src, translation });
              setTab('qa');
            }}
          />
        </TabsContent>
        <TabsContent value="compare" forceMount className="mt-4 data-[state=inactive]:hidden">
          <ComparePanel {...shared} {...textProps} />
        </TabsContent>
        {canUseLlm && (
          <>
            <TabsContent value="post-edit" forceMount className="mt-4 data-[state=inactive]:hidden">
              <PostEditPanel {...taskProps} />
            </TabsContent>
            <TabsContent value="proofread" forceMount className="mt-4 data-[state=inactive]:hidden">
              <ProofreadPanel {...taskProps} />
            </TabsContent>
          </>
        )}
        <TabsContent value="qa" forceMount className="mt-4 data-[state=inactive]:hidden">
          <QaPanel {...taskProps} />
        </TabsContent>
        {canUseLlm && (
          <TabsContent value="terminology" forceMount className="mt-4 data-[state=inactive]:hidden">
            <TerminologyPanel source={source} target={target} text={text} onTextChange={setText} options={options} engines={engines} />
          </TabsContent>
        )}
      </Tabs>
    </Page>
  );
}
