import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const viewport = html.match(/<meta name="viewport" content="([^"]*)"\s*\/>/)?.[1] ?? '';

describe('viewport meta — zoom law (SIL-557 superseded by acbe14eb, 2026-12-10)', () => {
  it('blocks iOS zoom-on-focus via maximum-scale=1 while keeping pinch zoom (no user-scalable)', () => {
    expect(viewport).not.toBe('');
    expect(viewport).toContain('maximum-scale=1');
    expect(viewport).not.toContain('user-scalable');
  });

  it('keeps responsive width, initial scale and safe-area fit', () => {
    expect(viewport).toContain('width=device-width');
    expect(viewport).toContain('initial-scale=1');
    expect(viewport).toContain('viewport-fit=cover');
  });
});
