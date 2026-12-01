/**
 * Two devices, one server: the till and the customer's phone (UI-5 liveness,
 * driven for the first time through a browser — UI-6).
 *
 * The phone and the till are separate browser contexts — separate cookie jars,
 * so separate sessions, exactly as two devices are. Nothing reloads the phone's
 * page: a marker set on its `window` must survive, which is what proves the card
 * changed under the customer's eyes rather than on a fresh load. The signal
 * travels the real way: the commit route publishes, `GET /events` streams it out
 * through nginx's unbuffered proxy, and the card re-reads.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'puppeteer';
import {
  adminServices,
  bodyText,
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
let threshold: number;

beforeAll(async () => {
  browser = await launchBrowser();
  threshold = (await (await adminServices()).config.get()).pointsPerReward;
});
afterAll(async () => {
  await browser?.close();
  await cleanUp();
});

const MARKER = '__e2eSamePage';

async function markPage(page: Page): Promise<void> {
  await page.evaluate((key: string) => {
    (window as unknown as Record<string, boolean>)[key] = true;
  }, MARKER);
}

async function stillSamePage(page: Page): Promise<boolean> {
  return page.evaluate(
    (key: string) => (window as unknown as Record<string, boolean>)[key] === true,
    MARKER,
  );
}

describe('a stamp lands on the phone while the customer watches', () => {
  it('staff add a coffee at the till; the open card updates without a reload', async () => {
    const staff = await newStaff();
    const phone = await freshSession(browser);
    const till = await freshSession(browser);
    try {
      const card = await registerCard(phone.page);
      expect(await bodyText(phone.page)).toMatch(new RegExp(`1\\s*/\\s*${threshold + 1}`));
      await markPage(phone.page);

      // The till: sign in, open the scanner, and — no camera in a headless
      // browser, as on a till whose camera is blocked — type the card's code.
      await gotoApp(till.page, '#/login');
      await waitForText(till.page, /Staff sign-in/);
      await signIn(till.page, staff.username, staff.password);
      await waitForText(till.page, /Scan a customer/);
      await clickText(till.page, 'Scan a customer');
      await till.page.waitForSelector('input[placeholder="e.g. K39X-Q4T7"]');
      await till.page.type('input[placeholder="e.g. K39X-Q4T7"]', card.shortCode);
      await clickText(till.page, 'Look up');
      await waitForText(till.page, /Coffees to add/);
      expect((await bodyText(till.page)).toLowerCase()).toContain(card.name.toLowerCase());

      // Stage, then skip the rest of the 3-second hold.
      await clickText(till.page, 'Add 1 coffee');
      await waitForText(till.page, /About to save/);
      await clickText(till.page, 'Commit now');
      await till.page.waitForFunction(() => location.hash === '#/staff', { timeout: 10000 });

      // The phone, untouched: the second cup lights up on the same page.
      await waitForText(phone.page, new RegExp(`2\\s*/\\s*${threshold + 1}`), 10000);
      expect(await phone.page.$$eval('.stamp.on', (els) => els.length)).toBe(2);
      expect(await stillSamePage(phone.page)).toBe(true);

      // And the till's own last hour names what it just did.
      await waitForText(till.page, new RegExp(card.name));
    } finally {
      await phone.close();
      await till.close();
    }
  });

  it('a card an admin deletes says so on the phone that is showing it', async () => {
    const phone = await freshSession(browser);
    try {
      const card = await registerCard(phone.page);
      await markPage(phone.page);

      // No wait for the stream: if it is already listening it hears `deleted`;
      // if it subscribes after, its `hello` re-reads and gets the tombstone — an
      // admin's deletion leaves the phone's session in place. Either way, this.
      const admin = await adminServices();
      const state = await admin.loyalty.getStateByToken(card.token);
      await admin.customers.deleteCustomer(state!.customer.id);

      await waitForText(phone.page, /This card has been deleted/, 10000);
      expect(await stillSamePage(phone.page)).toBe(true);
    } finally {
      await phone.close();
    }
  });
});
