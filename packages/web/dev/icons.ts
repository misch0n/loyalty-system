/**
 * Draws the home-screen icons (UI-7) from the app's own logo mark, so the icon
 * and the logo cannot drift apart. Re-run after changing `LogoMark`:
 *
 *   npm run icons -w @cafe/web
 *
 * Writes `public/icons/`: `icon.svg` (the favicon), and the PNGs a home screen
 * needs — iOS takes only a PNG `apple-touch-icon` (180), and the manifest
 * names 192 and 512. Rasterised by the e2e suite's headless Chrome; nothing new
 * to install.
 *
 * Every PNG is full-bleed — iOS rounds the corners itself and fills any
 * transparency with black — and the mark sits well inside the centre circle a
 * maskable icon may be cropped to (radius 40%), so the 512 serves as both the
 * `any` and the `maskable` icon.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import puppeteer from 'puppeteer';
import { LogoMark } from '../src/ui/components/Logo/Logo';

const OUT = fileURLToPath(new URL('../public/icons/', import.meta.url));

/** `--forest` and `--cream` (src/ui/theme/tokens.css). */
const FOREST = '#2e4a3a';
const CREAM = '#f8f3e8';

/**
 * The mark's drawn extent in its own 100-unit box: the ring is centred on
 * (50, 46) and the handle reaches x ≈ 86.7, so it reads as centred on (52.5, 46)
 * and is 68.4 units wide.
 */
const MARK_CENTRE = { x: 52.5, y: 46 };
const MARK_WIDTH = 68.4;
/** How much of the icon's width the mark spans. Its furthest point is then ~31% from the centre. */
const MARK_SHARE = 0.62;

function iconSvg(size: number, corner = 0): string {
  const box = (MARK_SHARE * size * 100) / MARK_WIDTH;
  const x = size / 2 - (MARK_CENTRE.x * box) / 100;
  const y = size / 2 - (MARK_CENTRE.y * box) / 100;
  const mark = renderToStaticMarkup(createElement(LogoMark)).replace(
    /^<svg[^>]*>/,
    `<svg x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${box.toFixed(2)}" height="${box.toFixed(2)}" viewBox="0 0 100 100" fill="none" color="${CREAM}">`,
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${corner}" fill="${FOREST}"/>${mark}</svg>\n`
  );
}

const PNGS = [
  { file: 'apple-touch-icon.png', size: 180 },
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
];

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  // The favicon is the only one drawn with its own rounded corners.
  await writeFile(`${OUT}icon.svg`, iconSvg(64, 14));

  const browser = await puppeteer.launch({ args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    for (const { file, size } of PNGS) {
      await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
      await page.setContent(
        `<!doctype html><body style="margin:0">${iconSvg(size)}</body>`,
      );
      await page.screenshot({
        path: `${OUT}${file}`,
        clip: { x: 0, y: 0, width: size, height: size },
      });
      console.log(`wrote public/icons/${file} (${size}×${size})`);
    }
  } finally {
    await browser.close();
  }
  console.log('wrote public/icons/icon.svg');
}

void main();
