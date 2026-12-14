import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-redirect';

describe('safeNext', () => {
  it('accepts relative paths', () => expect(safeNext('/chat/abc?x=1')).toBe('/chat/abc?x=1'));
  it('rejects absolute and protocol-relative URLs', () => {
    expect(safeNext('https://evil.example')).toBe('/');
    expect(safeNext('//evil.example')).toBe('/');
    expect(safeNext('/\\evil.example')).toBe('/');
  });
  it('avoids redirect loops to auth pages', () => expect(safeNext('/login?next=/')).toBe('/'));
  it('falls back when empty', () => expect(safeNext(null, '/chat')).toBe('/chat'));
});
