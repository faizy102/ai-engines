/**
 * chrF (character n-gram F-score; Popović 2015) with sacreBLEU's defaults: character orders
 * 1–6, beta 2, whitespace removed, statistics summed over the corpus. Verified against
 * sacrebleu 2.6.0 (see translation.test.ts). Used by the benchmark CLI to compare engines against references; it is
 * an automatic metric, not a substitute for human evaluation.
 */

const ORDER = 6;
const BETA = 2;

function ngrams(text: string, n: number): Map<string, number> {
  const chars = [...text.replace(/\s+/gu, '')];
  const out = new Map<string, number>();
  for (let i = 0; i + n <= chars.length; i++) {
    const g = chars.slice(i, i + n).join('');
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Per order: [hypothesis n-grams, reference n-grams, matches]. */
export type ChrfStats = Array<[number, number, number]>;

export function chrfStats(hypothesis: string, reference: string): ChrfStats {
  const stats: ChrfStats = [];
  for (let n = 1; n <= ORDER; n++) {
    const h = ngrams(hypothesis, n);
    const r = ngrams(reference, n);
    let hyp = 0;
    let ref = 0;
    let match = 0;
    for (const c of h.values()) hyp += c;
    for (const [g, c] of r) {
      ref += c;
      match += Math.min(c, h.get(g) ?? 0);
    }
    stats.push([hyp, ref, match]);
  }
  return stats;
}

/**
 * sacreBLEU's default (eps_smoothing=False, the original chrF++.py definition): precision and
 * recall are averaged over the n-gram orders first, then combined into one F-beta score.
 */
export function chrfFromStats(stats: ChrfStats): number {
  const eps = 1e-16;
  const factor = BETA * BETA;
  let avgPrec = 0;
  let avgRec = 0;
  let effective = 0;
  for (const [hyp, ref, match] of stats) {
    avgPrec += hyp > 0 ? match / hyp : eps;
    avgRec += ref > 0 ? match / ref : eps;
    if (hyp > 0 && ref > 0) effective++;
  }
  if (effective === 0) return 0;
  avgPrec /= effective;
  avgRec /= effective;
  if (avgPrec + avgRec === 0) return 0;
  return (100 * (1 + factor) * avgPrec * avgRec) / (factor * avgPrec + avgRec);
}

/** Corpus chrF over aligned hypotheses and references (0–100). */
export function corpusChrf(hypotheses: readonly string[], references: readonly string[]): number {
  if (hypotheses.length !== references.length) throw new Error('hypotheses and references differ in length');
  const total: ChrfStats = Array.from({ length: ORDER }, () => [0, 0, 0] as [number, number, number]);
  hypotheses.forEach((h, i) => {
    chrfStats(h, references[i]!).forEach(([a, b, c], n) => {
      total[n]![0] += a;
      total[n]![1] += b;
      total[n]![2] += c;
    });
  });
  return chrfFromStats(total);
}

export const sentenceChrf = (hypothesis: string, reference: string) => chrfFromStats(chrfStats(hypothesis, reference));
