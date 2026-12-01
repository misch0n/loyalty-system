/**
 * The till as a home-screen app, and its camera (UI-7, register S5).
 *
 * Installability is asked of Chrome itself — DevTools'
 * `Page.getInstallabilityErrors`, the check that decides whether Chrome offers
 * "Install app". iOS has no such question to put, and Safari is not driven
 * here; the tags it reads are checked in `tests/config/install.test.ts`.
 *
 * The camera is Chrome's fake capture device (`launchBrowser({ camera: true })`),
 * a test pattern nothing decodes, so cards are looked up by their typed code.
 * That is enough to watch what S5's code half is about: whether the till keeps
 * one camera for a visit to the scan screen — pausing it, not releasing it,
 * between lookups — or opens a new one after every read, which is what makes a
 * browser ask for permission again. (A saved commit returns to the counter and
 * so releases it; the next customer's camera is a new one, and what keeps that
 * from prompting is the one-time till setup in `ops/README.md`.)
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'puppeteer';
import {
  baseUrl,
  cleanUp,
  clickText,
  freshSession,
  gotoApp,
  launchBrowser,
  newStaff,
  registerCard,
  signIn,
  waitForText,
} from './support';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser({ camera: true });
});
afterAll(async () => {
  await browser?.close();
  await cleanUp();
});

describe('installing the app', () => {
  it('the served app is installable, by Chrome’s own check', async () => {
    // The browser's own context, not `freshSession`'s: those are incognito, and
    // Chrome never installs from incognito (`in-incognito`).
    const page = await browser.newPage();
    try {
      await gotoApp(page);
      await waitForText(page, /Every coffee counts/);
      const cdp = await page.createCDPSession();

      const manifest = await cdp.send('Page.getAppManifest');
      expect(manifest.url).toBe(new URL('manifest.json', baseUrl()).href);
      expect(manifest.errors).toEqual([]);
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      expect(installabilityErrors).toEqual([]);

      // And nginx serves what the manifest and the iOS tags point at.
      for (const [path, type] of [
        ['manifest.json', 'application/json'],
        ['icons/icon-192.png', 'image/png'],
        ['icons/icon-512.png', 'image/png'],
        ['icons/apple-touch-icon.png', 'image/png'],
        ['icons/icon.svg', 'image/svg+xml'],
      ]) {
        const res = await fetch(new URL(path, baseUrl()));
        expect(res.status, path).toBe(200);
        expect(res.headers.get('content-type'), path).toContain(type);
      }
    } finally {
      await page.close();
    }
  });
});

/**
 * Every camera the page opened, kept on `window` so tests can count them. The
 * track itself is kept, not its stream: html5-qrcode removes the track from the
 * stream as it stops it.
 */
async function recordCameras(page: Page): Promise<void> {
  await page.evaluateOnNewDocument(() => {
    const opened: MediaStreamTrack[] = [];
    (window as unknown as { __e2eCameras: MediaStreamTrack[] }).__e2eCameras = opened;
    const media = navigator.mediaDevices;
    const original = media.getUserMedia.bind(media);
    media.getUserMedia = async (constraints) => {
      const stream = await original(constraints);
      opened.push(...stream.getVideoTracks());
      return stream;
    };
  });
}

/** One entry per camera the page opened: `live` while held, `ended` once released. */
function cameras(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as unknown as { __e2eCameras: MediaStreamTrack[] }).__e2eCameras.map(
      (track) => track.readyState,
    ),
  );
}

/** Whether the scan screen's camera preview is playing (not paused), once it settles. */
async function previewPlaying(page: Page, playing: boolean): Promise<void> {
  await page.waitForFunction(
    (want: boolean) => {
      const video = document.querySelector<HTMLVideoElement>('#staff-scan-region video');
      return video !== null && video.readyState >= 2 && video.paused === !want;
    },
    { timeout: 10000 },
    playing,
  );
}

async function lookUp(page: Page, shortCode: string): Promise<void> {
  const field = 'input[placeholder="e.g. K39X-Q4T7"]';
  await page.waitForSelector(field, { visible: true });
  await page.type(field, shortCode); // "Scan next" empties the field
  await clickText(page, 'Look up');
  await waitForText(page, /Coffees to add/);
}

describe('the till’s camera on one visit to the scan screen', () => {
  it('opens once, is paused — not released — between lookups, and is released on leaving', async () => {
    const staff = await newStaff();
    const phone = await freshSession(browser);
    const till = await freshSession(browser);
    try {
      const card = await registerCard(phone.page);

      await recordCameras(till.page);
      await gotoApp(till.page, '#/login');
      await waitForText(till.page, /Staff sign-in/);
      await signIn(till.page, staff.username, staff.password);
      await waitForText(till.page, /Scan a customer/);
      await clickText(till.page, 'Scan a customer');
      await previewPlaying(till.page, true);
      expect(await cameras(till.page)).toEqual(['live']);

      // A card looked up: the camera is hidden and paused, and still held.
      await lookUp(till.page, card.shortCode);
      await previewPlaying(till.page, false);
      expect(await till.page.$eval('.staff-scan__camera', (el) => (el as HTMLElement).hidden)).toBe(
        true,
      );
      expect(await cameras(till.page)).toEqual(['live']);

      // "Scan next" (another card, without saving this one): the same camera,
      // resumed — no second request for it. The old screen opened a new one.
      await clickText(till.page, 'Scan next');
      await previewPlaying(till.page, true);
      expect(await cameras(till.page)).toEqual(['live']);

      // Looked up again and served to the end: the commit returns to the
      // counter, which leaves the scan screen, which lets the camera go.
      await lookUp(till.page, card.shortCode);
      await clickText(till.page, 'Add 1 coffee');
      await waitForText(till.page, /About to save/);
      await clickText(till.page, 'Commit now');
      await till.page.waitForFunction(() => location.hash === '#/staff', { timeout: 10000 });
      await till.page.waitForFunction(
        () =>
          (window as unknown as { __e2eCameras: MediaStreamTrack[] }).__e2eCameras.every(
            (track) => track.readyState === 'ended',
          ),
        { timeout: 10000 },
      );
      expect(await cameras(till.page)).toEqual(['ended']);
    } finally {
      await phone.close();
      await till.close();
    }
  });
});
