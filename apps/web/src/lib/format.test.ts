import { describe, expect, it } from 'vitest';
import { formatBytes, formatCompact, formatDuration, formatMs, formatPercent, formatRelative, formatUsd, initials } from './format';

describe('format helpers', () => {
  it('renders missing values as an em dash', () => {
    for (const fn of [formatBytes, formatCompact, formatDuration, formatMs, formatPercent, formatUsd]) {
      expect(fn(null)).toBe('—');
      expect(fn(undefined)).toBe('—');
    }
    expect(formatRelative(null)).toBe('—');
  });

  it('formats durations and latencies', () => {
    expect(formatMs(250)).toBe('250 ms');
    expect(formatMs(1500)).toBe('1.50 s');
    expect(formatMs(125_000)).toBe('2m 5s');
    expect(formatDuration(42)).toBe('42s');
    expect(formatDuration(3 * 3600 + 5 * 60)).toBe('3h 5m');
    expect(formatDuration(2 * 86_400 + 3600)).toBe('2d 1h');
  });

  it('formats sizes, percentages and cost', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(3.4 * 1024 ** 3)).toBe('3.4 GB');
    expect(formatPercent(0.987)).toBe('98.7%');
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.0012)).toBe('$0.0012');
    expect(formatCompact(9_999)).toBe('9,999');
    expect(formatCompact(25_000)).toBe('25K');
  });

  it('formats relative times', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    expect(formatRelative('2026-01-01T11:59:50Z', now)).toBe('just now');
    expect(formatRelative('2026-01-01T10:00:00Z', now)).toBe('2 hours ago');
    expect(formatRelative('2026-01-01T12:05:00Z', now)).toBe('in 5 minutes');
  });

  it('builds initials', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('  ')).toBe('?');
    expect(initials(null)).toBe('?');
  });
});
