/**
 * Shared Puppeteer helpers for the e2e suite (UI-6).
 *
 * Every test drives the **running Compose bundle** `globalSetup.ts` found — the
 * real nginx, the real server image, its real database — in headless Chrome,
 * and asserts on the rendered page. Each test gets an isolated browser context
 * (its own cookies), which is what "another device" means to this app: the
 * session and the card binding are both cookies.
 *
 * Fixtures (a staff account to sign in with, cleanup of the cards a test made)
 * go through the API with the same `createServices` the SPA uses — never SQL —
 * and everything a test creates is deleted again in `afterAll` via
 * {@link cleanUp}, because the bundle may be someone's development database.
 */

import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer';
import { createServices, type Services } from '../src/services/Services';
import { CSRF_COOKIE } from '../src/adapters/http/ApiClient';
import { cookieJarFetch } from '../dev/jarFetch';
import type { Actor } from '../src/services/types';

export const baseUrl = (): string => inject('e2eUrl');

/**
 * Headless Chrome. With `camera`, it has one: Chrome's fake capture device (a
 * moving test pattern — nothing in it decodes as a QR) with the permission
 * prompt answered "allow", which is the till after its one-time setup.
 */
export async function launchBrowser(options: { camera?: boolean } = {}): Promise<Browser> {
  const camera = options.camera
    ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    : [];
  return puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', ...camera],
  });
}

export interface Session {
  page: Page;
  context: BrowserContext;
  close: () => Promise<void>;
}

/** A fresh, isolated device: its own cookies, so tests never bleed into each other. */
export async function freshSession(browser: Browser): Promise<Session> {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 390, height: 820 });
  return { page, context, close: () => context.close() };
}

/** Open the app at a hash route (`''`, `'#/register'`, …). */
export async function gotoApp(page: Page, hash = ''): Promise<void> {
  await page.goto(baseUrl() + hash, { waitUntil: 'networkidle2', timeout: 30000 });
}

/**
 * Wait until the visible body text matches `re`, ignoring case: `innerText`
 * follows CSS `text-transform`, and the design uppercases labels ("ON SHIFT ·",
 * "ABOUT TO SAVE") that the source writes in sentence case.
 */
export async function waitForText(page: Page, re: RegExp, timeout = 15000): Promise<void> {
  await page.waitForFunction(
    (src: string) => new RegExp(src, 'i').test(document.body.innerText),
    { timeout },
    re.source,
  );
}

/** The visible body text — as rendered, so possibly uppercased by CSS. */
export function bodyText(page: Page): Promise<string> {
  return page.evaluate(() => document.body.innerText);
}

/** Click the first <button>/<a> whose visible text contains `text`. */
export async function clickText(page: Page, text: string): Promise<void> {
  const clicked = await page.evaluate((needle: string) => {
    const els = Array.from(document.querySelectorAll('button, a')) as HTMLElement[];
    const el = els.find((e) => (e.innerText || '').trim().includes(needle) && !(e as HTMLButtonElement).disabled);
    if (!el) return false;
    el.click();
    return true;
  }, text);
  if (!clicked) throw new Error(`no enabled clickable element with text "${text}"`);
}

async function centreOf(page: Page, selector: string): Promise<{ x: number; y: number }> {
  return page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
}

/** Tap the logo (a tap → home). */
export async function tapLogo(page: Page): Promise<void> {
  const c = await centreOf(page, '.logo-gesture');
  await page.mouse.click(c.x, c.y);
}

/** Press and hold an element for `ms` — the logo's long-press, a `HoldButton`. */
export async function hold(page: Page, selector: string, ms: number): Promise<void> {
  const c = await centreOf(page, selector);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await new Promise((r) => setTimeout(r, ms));
  await page.mouse.up();
}

/** Long-press the logo (≥600ms) → staff sign-in. */
export function holdLogo(page: Page, ms = 800): Promise<void> {
  return hold(page, '.logo-gesture', ms);
}

/** Fill the staff sign-in form (username + password) and submit. */
export async function signIn(page: Page, username: string, password: string): Promise<void> {
  await page.type('input[autocomplete="username"]', username);
  await page.type('input[autocomplete="current-password"]', password);
  await clickText(page, 'Sign in');
}

/** A short random suffix: fixtures on a shared database must never collide. */
export function unique(): string {
  return randomBytes(4).toString('hex');
}

// ── fixtures, through the API ────────────────────────────────────────────────

/** A device that talks to the bundle's API from Node, keeping its own cookies. */
async function apiDevice(): Promise<Services> {
  const { fetch, jar } = cookieJarFetch();
  return createServices({
    baseUrl: `${baseUrl()}api`,
    fetch,
    readCsrfToken: () => jar.get(CSRF_COOKIE) ?? null,
  });
}

let admin: { services: Services; actor: Actor } | null = null;

/** The bundle's admin, signed in once per test file. */
export async function adminServices(): Promise<Services> {
  if (admin) return admin.services;
  const services = await apiDevice();
  const login = await services.staff.login(inject('e2eAdminUsername'), inject('e2eAdminPassword'));
  if (!login.ok || !login.actor) throw new Error('e2e: the admin could not sign in');
  admin = { services, actor: login.actor };
  return services;
}

const createdStaff: string[] = [];
const createdCards: string[] = [];

export interface StaffLogin {
  username: string;
  password: string;
  name: string;
}

/** A brand-new staff account, deleted again by {@link cleanUp}. */
export async function newStaff(): Promise<StaffLogin> {
  const services = await adminServices();
  const login = {
    username: `e2e-${unique()}`,
    password: `e2e-pw-${unique()}-${unique()}`,
    name: `E2E Barista ${unique()}`,
  };
  const account = await services.staff.create(login.username, login.password, 'staff', login.name);
  createdStaff.push(account.id);
  return login;
}

/** Remember a card a test registered through the browser, so {@link cleanUp} deletes it. */
export async function trackCard(token: string): Promise<void> {
  const services = await adminServices();
  const state = await services.loyalty.getStateByToken(token);
  if (state) createdCards.push(state.customer.id);
}

/**
 * Delete what this file created. Cards become tombstones (the ledger keeps its
 * integrity); staff accounts go. A card the test already deleted is fine.
 */
export async function cleanUp(): Promise<void> {
  if (!admin) return;
  const { services, actor } = admin;
  for (const id of createdCards.splice(0)) {
    await services.customers.deleteCustomer(id).catch(() => undefined);
  }
  for (const id of createdStaff.splice(0)) {
    await services.staff.remove(actor, id).catch(() => undefined);
  }
  await services.staff.logout().catch(() => undefined);
  admin = null;
}

// ── customer flows, through the browser ──────────────────────────────────────

export interface RegisteredCard {
  token: string;
  name: string;
  /** The human code the card shows, `XXXX-XXXX` — what staff type when the camera fails. */
  shortCode: string;
}

/** Register a card on this device through the Register screen; lands on the card. */
export async function registerCard(page: Page): Promise<RegisteredCard> {
  const name = `E2E Guest ${unique()}`;
  await gotoApp(page, '#/register');
  await waitForText(page, /Join the club/);
  await page.type('input[autocomplete="name"]', name);
  await page.type('input[autocomplete="email"]', `e2e-${unique()}@example.test`);
  // `.consent` is the row wrapper; `.consent-box` is the actual checkbox control.
  await page.click('.consent-box');
  await clickText(page, 'Create my card');
  await waitForText(page, /for a free coffee/);

  const token = decodeURIComponent(/#\/card\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
  if (!token) throw new Error(`registration did not land on a card: ${page.url()}`);
  const shortCode = /CKY · ([0-9A-Z]{4}-[0-9A-Z]{4})/.exec(await bodyText(page))?.[1];
  if (!shortCode) throw new Error('the card shows no short code');
  await trackCard(token);
  return { token, name, shortCode };
}
