'use client';
import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { cn } from '@xy/ui/lib/utils';
import { CopyButton } from '@/components/common/copy-button';

interface HastNode {
  type: string;
  value?: string;
  children?: HastNode[];
  properties?: { className?: unknown };
}

function hastText(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(hastText).join('');
}

function languageOf(node: HastNode | undefined): string | null {
  const code = node?.children?.find((c) => c.type === 'element');
  const cls = code?.properties?.className;
  const list = Array.isArray(cls) ? cls.map(String) : [];
  const lang = list.find((c) => c.startsWith('language-'));
  return lang ? lang.slice('language-'.length) : null;
}

const components: Components = {
  pre({ node, children, className, ...props }) {
    const hast = node as unknown as HastNode | undefined;
    const lang = languageOf(hast);
    const text = hastText(hast).replace(/\n$/, '');
    return (
      <div className="not-prose group/code my-3 overflow-hidden rounded-lg border bg-code">
        <div className="flex h-8 items-center justify-between border-b px-3 text-xs text-muted-foreground">
          <span className="font-mono">{lang ?? 'text'}</span>
          <CopyButton value={text} label="Copy code" />
        </div>
        <pre className={cn('overflow-x-auto p-3 text-[13px] leading-relaxed', className)} {...props}>
          {children}
        </pre>
      </div>
    );
  },
  code({ className, children, ...props }) {
    const isBlock = typeof className === 'string' && className.includes('language-');
    if (isBlock || (typeof className === 'string' && className.includes('hljs'))) {
      return (
        <code className={cn('font-mono', className)} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] before:content-none after:content-none" {...props}>
        {children}
      </code>
    );
  },
  a({ children, href, ...props }) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow" {...props}>
        {children}
      </a>
    );
  },
  table({ children, ...props }) {
    return (
      <div className="not-prose my-3 overflow-x-auto rounded-lg border">
        <table className="w-full text-sm [&_td]:border-t [&_td]:px-3 [&_td]:py-2 [&_th]:bg-muted/50 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium" {...props}>
          {children}
        </table>
      </div>
    );
  },
};

/**
 * Renders model output as GitHub-flavored Markdown. Raw HTML is not interpreted (no rehype-raw),
 * and react-markdown's default URL transform strips javascript: and similar schemes.
 */
export const Markdown = memo(function Markdown({ content, className }: { content: string; className?: string }) {
  return (
    <div
      className={cn(
        'prose prose-sm max-w-none dark:prose-invert prose-headings:font-semibold prose-headings:tracking-tight prose-p:leading-relaxed prose-pre:m-0 prose-pre:bg-transparent prose-pre:p-0 prose-a:text-primary',
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
