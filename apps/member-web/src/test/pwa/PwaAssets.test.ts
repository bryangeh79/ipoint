import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
const config = readFileSync(resolve(root, 'vite.config.ts'), 'utf8');
const icons = [
  ...config.matchAll(/src: '(\/icons\/[^']+)',\s+sizes: '(\d+)x(\d+)'/gu),
].map(
  ([, src, width, height]) => [src!, Number(width), Number(height)] as const,
);

/** Width and height from the PNG header chunk. */
function pngSize(path: string) {
  const bytes = readFileSync(resolve(root, 'public', path.slice(1)));
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe('Installable member app assets', () => {
  it('declares regular and maskable icons', () => {
    expect(icons).toHaveLength(3);
    expect(config).toContain("purpose: 'maskable'");
  });

  it.each(icons)('ships %s at %d x %d', (src, width, height) => {
    expect(pngSize(src)).toEqual([width, height]);
  });

  it('ships the Apple icon linked from the entry page', () => {
    expect(readFileSync(resolve(root, 'index.html'), 'utf8')).toContain(
      'rel="apple-touch-icon" href="/icons/apple-touch-icon.png"',
    );
    expect(pngSize('/icons/apple-touch-icon.png')).toEqual([180, 180]);
  });

  it('ships a bilingual offline page that retries the requested address', () => {
    const page = readFileSync(resolve(root, 'public/offline.html'), 'utf8');
    expect(page).toContain('您已离线');
    expect(page).toContain("You're offline");
    expect(page).toContain('<a href="">');
  });
});
