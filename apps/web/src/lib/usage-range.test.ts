import { describe, expect, it } from 'vitest';
import { rangeFor } from './usage-range';

describe('rangeFor', () => {
  const now = Date.parse('2026-03-10T09:17:42Z');

  it('rounds the end up to the hour so query keys stay stable', () => {
    expect(rangeFor('24h', now)).toEqual({ from: '2026-03-09T10:00:00.000Z', to: '2026-03-10T10:00:00.000Z', interval: 'hour' });
    expect(rangeFor('24h', now + 60_000)).toEqual(rangeFor('24h', now));
  });

  it('uses daily buckets for longer ranges', () => {
    expect(rangeFor('7d', now)).toMatchObject({ from: '2026-03-03T10:00:00.000Z', interval: 'day' });
    expect(rangeFor('30d', now)).toMatchObject({ from: '2026-02-08T10:00:00.000Z', interval: 'day' });
  });
});
