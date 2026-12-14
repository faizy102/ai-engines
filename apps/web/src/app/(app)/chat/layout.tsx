import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ChatWorkspace } from '@/components/chat/chat-workspace';

export const metadata: Metadata = { title: 'AI Chat' };

/**
 * The workspace lives in the layout so it persists when the URL moves from /chat to /chat/[id]
 * after the first message creates a conversation: the stream keeps running without a remount.
 * The page segments only exist to define the routes.
 */
export default function ChatLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ChatWorkspace />
      {children}
    </>
  );
}
