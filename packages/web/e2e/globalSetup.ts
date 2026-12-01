/**
 * e2e global setup: find the bundle under test, and the admin who can drive it.
 *
 * The suite starts nothing. It drives a **running Compose bundle** — nginx
 * serving the built SPA at `/` and the API at `/api`, on one origin, with the
 * real server image and its database behind it (UI-6, register X5). That is the
 * deploy target, and the only setup where the cookies, the same-origin check
 * and the SSE proxy are all the real ones. Bring it up first:
 *
 *   docker compose --profile web up -d --build --wait
 *
 * Environment:
 *   E2E_URL             the bundle's SPA     (default http://localhost:${WEB_PORT:-8080}/)
 *   E2E_ADMIN_USERNAME  an admin on it       (default: BOOTSTRAP_ADMIN_USERNAME from the root .env)
 *   E2E_ADMIN_PASSWORD  its password         (default: BOOTSTRAP_ADMIN_PASSWORD from the root .env)
 *
 * The credentials fall back to the `.env` Compose itself read, exactly as
 * `ops/smoke.sh` does, so after a `docker compose up` this runs with no
 * arguments. Run it against a development or CI bundle, never production: it
 * creates (and afterwards deletes) cards and staff accounts.
 *
 * It fails — never skips — when the bundle is not there or the admin cannot sign
 * in, and says which.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { GlobalSetupContext } from 'vitest/node';
import { createServices } from '../src/services/Services';
import { CSRF_COOKIE } from '../src/adapters/http/ApiClient';
import { cookieJarFetch } from '../dev/jarFetch';

declare module 'vitest' {
  export interface ProvidedContext {
    e2eUrl: string;
    e2eAdminUsername: string;
    e2eAdminPassword: string;
  }
}

const ROOT_ENV = fileURLToPath(new URL('../../../.env', import.meta.url));

/** A value from the root `.env` — read, never sourced, as `ops/smoke.sh` does. */
function envFileValue(name: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(ROOT_ENV, 'utf8');
  } catch {
    return undefined;
  }
  let found: string | undefined;
  for (const line of text.split('\n')) {
    const match = new RegExp(`^\\s*${name}=(.*)$`).exec(line);
    if (match) found = match[1]!.trim().replace(/^"(.*)"$/, '$1');
  }
  return found || undefined;
}

const UP = 'Bring the bundle up with: docker compose --profile web up -d --build --wait';

export default async function setup({ provide }: GlobalSetupContext): Promise<void> {
  const port = process.env.WEB_PORT ?? envFileValue('WEB_PORT') ?? '8080';
  const url = (process.env.E2E_URL ?? `http://localhost:${port}/`).replace(/\/*$/, '/');
  const username = process.env.E2E_ADMIN_USERNAME ?? envFileValue('BOOTSTRAP_ADMIN_USERNAME');
  const password = process.env.E2E_ADMIN_PASSWORD ?? envFileValue('BOOTSTRAP_ADMIN_PASSWORD');

  // The SPA, as nginx serves it.
  let shell: string;
  try {
    const response = await fetch(url);
    shell = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (err) {
    throw new Error(`e2e: nothing is serving the SPA at ${url} (${String(err)}). ${UP}`);
  }
  if (!shell.includes('id="root"')) {
    throw new Error(`e2e: ${url} answered, but not with the SPA's shell. ${UP}`);
  }

  // The API, through the same nginx — the path every screen takes.
  const ready = await fetch(`${url}api/readyz`).catch(() => null);
  if (!ready?.ok) {
    throw new Error(`e2e: ${url}api/readyz is not ready (${ready?.status ?? 'no answer'}). ${UP}`);
  }

  if (!username || !password) {
    throw new Error(
      'e2e: no admin to drive the bundle with. Set E2E_ADMIN_USERNAME and E2E_ADMIN_PASSWORD, ' +
        'or BOOTSTRAP_ADMIN_USERNAME / BOOTSTRAP_ADMIN_PASSWORD in the root .env.',
    );
  }
  const { fetch: jarFetch, jar } = cookieJarFetch();
  const services = await createServices({
    baseUrl: `${url}api`,
    fetch: jarFetch,
    readCsrfToken: () => jar.get(CSRF_COOKIE) ?? null,
  });
  const login = await services.staff.login(username, password);
  if (!login.ok || login.actor?.role !== 'admin') {
    throw new Error(`e2e: could not sign in to ${url} as the admin "${username}" (${login.reason ?? 'not an admin'}).`);
  }
  await services.staff.logout();

  provide('e2eUrl', url);
  provide('e2eAdminUsername', username);
  provide('e2eAdminPassword', password);
}
