export type RangePreset = '24h' | '7d' | '30d';

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

/** Stable range rounded to the hour so query keys don't change on every render. */
export function rangeFor(preset: RangePreset, now = Date.now()): { from: string; to: string; interval: 'hour' | 'day' } {
  const hour = 3_600_000;
  const end = Math.ceil(now / hour) * hour;
  const span = preset === '24h' ? 24 * hour : preset === '7d' ? 7 * 24 * hour : 30 * 24 * hour;
  return {
    from: new Date(end - span).toISOString(),
    to: new Date(end).toISOString(),
    interval: preset === '24h' ? 'hour' : 'day',
  };
}
