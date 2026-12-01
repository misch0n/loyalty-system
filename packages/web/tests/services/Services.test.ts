/**
 * Composition root smoke test.
 *
 * It used to boot the whole prototype graph — IndexedDB, PeerJS, a wallet
 * provider — and then prove an action was visible end to end through it. Phase 6
 * deleted all three adapters, and the one store left is `ApiStore`, which needs
 * a running server — the service suites have one, in `tests/live/`. So what is worth
 * pinning here is the *wiring*, and in particular the choices that are easy to
 * get quietly wrong.
 */
import { describe, it, expect, vi } from 'vitest';
import { createServices } from '../../src/services/Services';
import { ApiStore } from '../../src/adapters/storage/ApiStore';
import { NoopMailer } from '../../src/adapters/email/NoopMailer';
import { EventSourceChangeFeed } from '../../src/adapters/http/ChangeFeed';
import type { ApiEvent } from '../../src/services/errors';

describe('createServices', () => {
  it('wires every service', async () => {
    const services = await createServices();
    expect(services.audit).toBeDefined();
    expect(services.config).toBeDefined();
    expect(services.staff).toBeDefined();
    expect(services.customers).toBeDefined();
    expect(services.loyalty).toBeDefined();
    expect(services.recovery).toBeDefined();
    expect(services.identity).toBeDefined();
  });

  it('wires the one store there is', async () => {
    expect((await createServices()).store).toBeInstanceOf(ApiStore);
  });

  it('exposes the API client’s events, for the global failure handlers', async () => {
    const { connection } = await createServices();
    const off = connection.subscribe(() => undefined);
    expect(typeof off).toBe('function');
    off();
  });

  it('wires a NoopMailer, because the routes are the only sender', async () => {
    // `POST /customers` sends the welcome mail and the commit route sends the
    // reward-available one. A client-side mailer here means every customer gets
    // each of them twice (`UI-RECONCILIATION.md` P3).
    expect((await createServices()).mailer).toBeInstanceOf(NoopMailer);
  });

  it('wires the change feed (UI-5)', async () => {
    expect((await createServices()).changes).toBeInstanceOf(EventSourceChangeFeed);
  });

  it('wires the background reads to the quiet client — a failed re-read raises no banner', async () => {
    // Every request fails as if offline. The foreground read tells the global
    // handlers; the same read through `background` must not (X2).
    const services = await createServices({
      baseUrl: '/api',
      fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
      readCsrfToken: () => null,
    });
    const heard: ApiEvent[] = [];
    services.connection.subscribe((event) => heard.push(event));

    await services.background.loyalty.getState('c1').catch(() => undefined);
    await services.background.identity.get().catch(() => undefined);
    await services.background.audit.list({ actorId: 's1' }).catch(() => undefined);
    await services.background.customers.getById('c1').catch(() => undefined);
    expect(heard).toEqual([]);

    await services.loyalty.getState('c1').catch(() => undefined);
    expect(heard.map((event) => event.type)).toEqual(['failure']);
  });
});
