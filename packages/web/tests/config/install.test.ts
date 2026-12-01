/**
 * The till installs as a home-screen app (UI-7, register S5) — so the manifest,
 * the icons it names and the tags in `index.html` must agree with each other.
 * Static files, read from disk; the e2e suite asks a real Chrome whether the
 * served bundle is installable.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Not `new URL(path, import.meta.url)`: Vite rewrites that as an asset import.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const web = (path: string) => resolve(root, path);

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}
const manifest = JSON.parse(readFileSync(web('public/manifest.json'), 'utf8')) as {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: ManifestIcon[];
};
const html = readFileSync(web('index.html'), 'utf8');

/** A PNG's width × height, from its IHDR chunk. */
function pngSize(path: string): string {
  const bytes = readFileSync(path);
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

describe('home-screen install', () => {
  it('the manifest opens the app full screen, at the app, under its own name', () => {
    expect(manifest.name).toBe('Ckyka Rewards');
    expect(manifest.short_name).toBe('Ckyka');
    expect(manifest.display).toBe('standalone');
    // Relative, so it is the app whatever VITE_BASE it is served under.
    expect(manifest.start_url).toBe('.');
    expect(manifest.scope).toBe('.');
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('every icon the manifest names exists, at the size it claims', () => {
    for (const icon of manifest.icons) {
      expect(icon.src).not.toMatch(/^\//); // relative to the manifest
      expect(icon.type).toBe('image/png');
      const path = web(`public/${icon.src}`);
      expect(existsSync(path), icon.src).toBe(true);
      expect(pngSize(path), icon.src).toBe(icon.sizes);
    }
  });

  it('it has the 192 and 512 icons an install needs, and a maskable one', () => {
    const any = manifest.icons.filter((i) => (i.purpose ?? 'any') === 'any').map((i) => i.sizes);
    expect(any).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  it('index.html links the manifest and the icons, and asks iOS for a standalone app', () => {
    expect(html).toContain('<link rel="manifest" href="/manifest.json" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Ckyka" />');

    const touch = html.match(/<link rel="apple-touch-icon" href="\/([^"]+)"/);
    expect(touch).not.toBeNull();
    expect(pngSize(web(`public/${touch![1]}`))).toBe('180x180');

    const favicon = html.match(/<link rel="icon" href="\/([^"]+)"/);
    expect(favicon).not.toBeNull();
    expect(existsSync(web(`public/${favicon![1]}`))).toBe(true);
  });
});
