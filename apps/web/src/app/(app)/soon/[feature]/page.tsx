import { ArrowLeft, Construction } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@xy/ui/components/badge';
import { Button } from '@xy/ui/components/button';
import { Page } from '@/components/common/page';
import { PLANNED_FEATURES } from '@/lib/nav';

type Params = Promise<{ feature: string }>;

export function generateStaticParams() {
  return Object.keys(PLANNED_FEATURES).map((feature) => ({ feature }));
}

export const dynamicParams = false;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { feature } = await params;
  return { title: PLANNED_FEATURES[feature]?.title ?? 'Coming soon' };
}

export default async function PlannedFeaturePage({ params }: { params: Params }) {
  const { feature } = await params;
  const info = PLANNED_FEATURES[feature];
  if (!info) notFound();

  return (
    <Page>
      <div className="mx-auto max-w-xl py-12 text-center">
        <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-muted">
          <Construction className="size-6 text-muted-foreground" aria-hidden />
        </div>
        <Badge variant="accent">Planned · Phase {info.phase}</Badge>
        <h1 className="mt-3 text-xl font-semibold tracking-tight">{info.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{info.description}</p>
        <p className="mt-4 text-xs text-muted-foreground">
          This module is not available yet. Nothing on this page is functional and no data is shown for it.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/">
              <ArrowLeft /> Back to overview
            </Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/chat">Open AI Chat</Link>
          </Button>
        </div>
      </div>
    </Page>
  );
}
