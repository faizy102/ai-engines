'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { TranslationJobDto } from '@xy/shared';
import { qk } from '@/lib/query-keys';
import { streamEvents } from '@/lib/sse';
import { useOrgId } from './use-permission';

export type LiveState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'failed';

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

/**
 * Follows GET /v1/jobs/:id/events (fetch-based SSE, because EventSource cannot send the
 * Authorization header) and writes every "progress"/"done" payload into the job query cache.
 * Reconnects with backoff while the job is still running; after repeated failures the state is
 * "failed" and callers fall back to polling.
 */
export function useJobEvents(jobId: string, active: boolean): LiveState {
  const org = useOrgId();
  const queryClient = useQueryClient();
  const [state, setState] = useState<LiveState>('idle');

  useEffect(() => {
    if (!active || !org || !jobId) {
      setState('idle');
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      let failures = 0;
      while (!signal.aborted) {
        setState(failures === 0 ? 'connecting' : 'reconnecting');
        let finished = false;
        let received = false;
        try {
          for await (const frame of streamEvents(`/v1/jobs/${jobId}/events`, { signal })) {
            if (frame.event !== 'progress' && frame.event !== 'done') continue;
            received = true;
            let job: TranslationJobDto;
            try {
              job = JSON.parse(frame.data) as TranslationJobDto;
            } catch {
              continue;
            }
            failures = 0;
            setState('live');
            queryClient.setQueryData(qk.translationJob(org, jobId), job);
            if (frame.event === 'done') {
              finished = true;
              void queryClient.invalidateQueries({ queryKey: ['org', org, 'translation', 'jobs', 'results', jobId] });
              void queryClient.invalidateQueries({ queryKey: ['org', org, 'translation', 'jobs', 'list'] });
              void queryClient.invalidateQueries({ queryKey: ['org', org, 'translation', 'stats'] });
            }
          }
          if (!received) failures++;
        } catch {
          if (signal.aborted) return;
          failures++;
        }
        if (finished || signal.aborted) break;
        // The server closes the stream after 30 minutes; reconnect quickly in that case.
        if (failures >= 5) {
          setState('failed');
          return;
        }
        await sleep(failures === 0 ? 500 : Math.min(15_000, 1000 * 2 ** failures), signal);
      }
      if (!signal.aborted) setState('idle');
    })();

    return () => controller.abort();
  }, [jobId, active, org, queryClient]);

  return state;
}
