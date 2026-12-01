import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer';
import {
  adminServices,
  bodyText,
  cleanUp,
  clickText,
  freshSession,
  gotoApp,
  hold,
  launchBrowser,
  registerCard,
  waitForText,
} from './support';

let browser: Browser;
/** The program's reward threshold, as the server has it — the card is drawn from it. */
let threshold: number;

beforeAll(async () => {
  browser = await launchBrowser();
  threshold = (await (await adminServices()).config.get()).pointsPerReward;
});
afterAll(async () => {
  await browser?.close();
  await cleanUp();
});

describe('Card view (the customer hub), against the bundle', () => {
  it('registering — name, email, consent — lands on a fresh card with the free cup pre-stamped', async () => {
    const { page, close } = await freshSession(browser);
    try {
      const card = await registerCard(page);
      expect(page.url()).toMatch(/#\/card\//);
      expect(await bodyText(page)).toContain(card.name);

      // The earnable cups plus the FREE reward cup, which is pre-stamped as the
      // prize. A brand-new card has earned nothing, so only the free one is lit.
      expect(await page.$$eval('.stamp', (els) => els.length)).toBe(threshold + 1);
      expect(await page.$$eval('.stamp.on', (els) => els.length)).toBe(1);
      expect(await page.$$eval('.stamp.on.free', (els) => els.length)).toBe(1);

      const t = await bodyText(page);
      expect(t).toMatch(new RegExp(`1\\s*/\\s*${threshold + 1}`));
      expect(t).toMatch(new RegExp(`${threshold} more for a free coffee`));
      expect(t).not.toMatch(/coffee1/);

      // The QR tile is cream (#F8F3E8), and the "⋯" a discreet corner control.
      const bg = await page.$eval('.qrwrap', (el) => getComputedStyle(el).backgroundColor);
      expect(bg).toBe('rgb(248, 243, 232)');
      const w = await page.$eval('.dots-btn', (el) => el.getBoundingClientRect().width);
      expect(w).toBeLessThan(48);
    } finally {
      await close();
    }
  });

  it('tapping the QR opens the enlarged overlay; the ⋯ opens the card menu', async () => {
    const { page, close } = await freshSession(browser);
    try {
      await registerCard(page);
      await page.click('.qrwrap');
      await page.waitForSelector('.qr-enlarge', { timeout: 8000 });
      await page.keyboard.press('Escape');

      await page.click('.dots-btn');
      await page.waitForSelector('.sheet', { timeout: 8000 });
      expect(await bodyText(page)).toMatch(/Delete my card/);
    } finally {
      await close();
    }
  });

  it('the phone remembers its card: opening the app again goes straight to it', async () => {
    // The binding is the server's HttpOnly cookie (`GET /me`), not script storage.
    const { page, close } = await freshSession(browser);
    try {
      const card = await registerCard(page);
      await gotoApp(page);
      await waitForText(page, /for a free coffee/);
      expect(page.url()).toContain(`#/card/${encodeURIComponent(card.token)}`);
    } finally {
      await close();
    }
  });

  it('deleting the card takes a 3-second hold, and the phone forgets it', async () => {
    const { page, close } = await freshSession(browser);
    try {
      await registerCard(page);
      await page.click('.dots-btn');
      await page.waitForSelector('.sheet', { timeout: 8000 });
      await clickText(page, 'Delete my card');
      await waitForText(page, /Delete your card\?/);
      await hold(page, '.hold-btn.hold', 3400);

      await waitForText(page, /Every coffee counts/);
      expect(page.url()).toMatch(/#\/welcome/);
      // Nothing left to recognise: a fresh visit is a stranger again.
      await gotoApp(page);
      await waitForText(page, /Every coffee counts/);
      expect(page.url()).toMatch(/#\/welcome/);
    } finally {
      await close();
    }
  });
});
