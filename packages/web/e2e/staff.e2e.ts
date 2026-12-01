import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer';
import {
  bodyText,
  cleanUp,
  freshSession,
  gotoApp,
  holdLogo,
  launchBrowser,
  newStaff,
  signIn,
  unique,
  waitForText,
} from './support';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
  await cleanUp();
});

describe('Staff sign-in (username + password), against the bundle', () => {
  it('long-pressing the logo opens staff sign-in', async () => {
    const { page, close } = await freshSession(browser);
    try {
      await gotoApp(page);
      await waitForText(page, /Every coffee counts/);
      await holdLogo(page);
      await waitForText(page, /Staff sign-in/);
      expect(page.url()).toMatch(/#\/login/);
    } finally {
      await close();
    }
  });

  it('wrong credentials say so, and the form stays usable', async () => {
    const { page, close } = await freshSession(browser);
    try {
      await gotoApp(page, '#/login');
      await waitForText(page, /Staff sign-in/);
      // A name nobody has: a failed sign-in counts against that name's lockout,
      // so a real account must never be the one this test fails on.
      await signIn(page, `nobody-${unique()}`, 'not-the-password');
      await waitForText(page, /Wrong username or password/);
      expect(page.url()).toMatch(/#\/login/);
      expect(await page.$('input[autocomplete="username"]')).not.toBeNull();
    } finally {
      await close();
    }
  });

  it('a real account signs in to the counter, under its own name', async () => {
    const staff = await newStaff();
    const { page, close } = await freshSession(browser);
    try {
      await gotoApp(page, '#/login');
      await waitForText(page, /Staff sign-in/);
      await signIn(page, staff.username, staff.password);
      await waitForText(page, /Scan a customer/);
      expect(page.url()).toMatch(/#\/staff$/);
      // Attribution is the signed-in account (shared till, SCOPE-DECISIONS §6.3).
      // (The on-shift line is uppercased by CSS, and `innerText` follows it.)
      expect((await bodyText(page)).toLowerCase()).toContain(staff.name.toLowerCase());
    } finally {
      await close();
    }
  });
});
