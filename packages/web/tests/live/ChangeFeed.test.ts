/**
 * The change feed against the real server (UI-5, register X6): the real
 * `EventSourceChangeFeed` reading the real `GET /events`, and the real
 * background reads a signal triggers.
 *
 * What this pins that the unit tests cannot: that the server's frames are the
 * shape `parseChange` accepts, that a stream's subjects really come from the
 * session (a phone hears its card, a till its own account), and that the ends
 * a stream can come to — a deleted card, "Sign out all devices", no session at
 * all — reach the client as the `resync` its screens re-read on.
 */

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Services } from '../../src/services/Services';
import type { ChangeSignal } from '../../src/services/changes';
import type { ApiEvent } from '../../src/services/errors';
import { isApiError } from '../../src/services/errors';
import { adminDevice, customerPhone, device, signedIn } from './harness';

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** Opens a device's feed and records what it hears. */
function listen(services: Services) {
  const heard: ChangeSignal[] = [];
  closers.push(services.changes.open((signal) => heard.push(signal)));

  /** Resolves with the first signal at or after `from` that matches. */
  async function until(
    match: (signal: ChangeSignal) => boolean,
    from = 0,
    timeoutMs = 5_000,
  ): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = heard.findIndex((signal, i) => i >= from && match(signal));
      if (index >= 0) return index;
      if (Date.now() > deadline) {
        throw new Error(`no matching signal; heard ${JSON.stringify(heard)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  return { heard, until };
}

const isResync = (signal: ChangeSignal) => signal.type === 'resync';
const isChange =
  (scope: string, id: string, reason: string) =>
  (signal: ChangeSignal): boolean =>
    signal.type === 'change' &&
    signal.change.scope === scope &&
    signal.change.id === id &&
    signal.change.reason === reason;

async function failureKind(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (err) {
    return isApiError(err) ? err.failure.kind : 'not an ApiError';
  }
  throw new Error('expected the call to fail');
}

describe('a stream that opens', () => {
  it('resyncs at once — the hello says "you may have missed something"', async () => {
    const phone = await customerPhone();
    await listen(phone.services).until(isResync);
  });
});

describe('a counter commit', () => {
  it('reaches the card’s phone and the till’s own account, and the quiet re-reads confirm it', async () => {
    const phone = await customerPhone();
    const till = await signedIn('staff');
    const onPhone = listen(phone.services);
    const onTill = listen(till.services);
    await onPhone.until(isResync);
    await onTill.until(isResync);

    await till.services.loyalty.commit(till.actor, {
      customerId: phone.customer.id,
      pointsDelta: 2,
      redeemRewardIds: [],
      idempotencyKey: randomUUID(),
      source: 'a',
    });

    await onPhone.until(isChange('customer', phone.customer.id, 'commit'));
    await onTill.until(isChange('staff', till.actor.id, 'activity'));

    const card = await phone.services.background.loyalty.getState(phone.customer.id);
    expect(card.balance).toBe(2);
    const mine = await till.services.background.audit.list({ actorId: till.actor.id });
    expect(mine.some((row) => row.action === 'loyalty.accrue' && row.targetId === phone.customer.id)).toBe(
      true,
    );
  });

  it('is not heard by someone else’s phone', async () => {
    const phone = await customerPhone();
    const bystander = await customerPhone();
    const till = await signedIn('staff');
    const onBystander = listen(bystander.services);
    const onPhone = listen(phone.services);
    await onBystander.until(isResync);
    await onPhone.until(isResync);

    await till.services.loyalty.commit(till.actor, {
      customerId: phone.customer.id,
      pointsDelta: 1,
      redeemRewardIds: [],
      idempotencyKey: randomUUID(),
      source: 'a',
    });
    await onPhone.until(isChange('customer', phone.customer.id, 'commit'));
    expect(onBystander.heard.filter((signal) => signal.type === 'change')).toEqual([]);
  });
});

describe('a re-issued card', () => {
  it('tells its phone the card changed, and the re-read carries the new code', async () => {
    const phone = await customerPhone();
    const till = await signedIn('staff');
    const onPhone = listen(phone.services);
    await onPhone.until(isResync);

    await till.services.customers.reissue(phone.customer.id);
    await onPhone.until(isChange('customer', phone.customer.id, 'card'));

    const card = await phone.services.background.loyalty.getState(phone.customer.id);
    expect(card.customer.token).not.toBe(phone.customer.token);
    // Still this phone's card: the binding is to the card, not to its old code.
    expect(await phone.services.background.identity.get()).toBe(card.customer.token);
  });
});

describe('a deleted card', () => {
  it('its phone hears it, then the stream is refused — and /me knows no card', async () => {
    const phone = await customerPhone();
    const onPhone = listen(phone.services);
    await onPhone.until(isResync);

    await phone.services.customers.selfDelete(phone.customer.token);
    const deleted = await onPhone.until(isChange('customer', phone.customer.id, 'deleted'));
    // The server ends the stream; the reconnect has no session to stand on.
    await onPhone.until(isResync, deleted + 1);

    expect(await phone.services.background.identity.get()).toBeNull();
  });

  it('deleted by an admin while the phone was not listening: its next re-read is a tombstone', async () => {
    // An admin's deletion does not end the phone's session, so the phone's next
    // stream is accepted and its re-read answers 200 — the card, erased. The
    // card screen must read that as deleted, not as a new code.
    const phone = await customerPhone();
    const admin = await adminDevice();
    await admin.services.customers.deleteCustomer(phone.customer.id);

    await listen(phone.services).until(isResync);
    const card = await phone.services.background.loyalty.getState(phone.customer.id);
    expect(card.customer.status).toBe('deleted');
    expect(card.customer.token).toBe('');
  });
});

describe('a stream with nothing to listen to', () => {
  it('an anonymous device is refused, and told to re-read (the retry is the unit tests’)', async () => {
    const stranger = await device();
    const onStranger = listen(stranger.services);
    await onStranger.until(isResync);
    expect(onStranger.heard.every(isResync)).toBe(true);
  });
});

// Last: "Sign out all devices" ends every staff session on the server, so it
// must not run before a test that still needs its till.
describe('"Sign out all devices"', () => {
  it('ends a till’s stream, and the resync’s quiet re-read still reports the session as ended', async () => {
    const till = await signedIn('staff');
    const onTill = listen(till.services);
    const opened = await onTill.until(isResync);
    const reported: ApiEvent[] = [];
    till.services.connection.subscribe((event) => reported.push(event));

    const admin = await adminDevice();
    await admin.services.staff.revokeAllSessions();
    await onTill.until(isResync, opened + 1);

    expect(await failureKind(till.services.background.audit.list({ actorId: till.actor.id }))).toBe(
      'signed_out',
    );
    expect(
      reported.some((event) => event.type === 'failure' && event.error.failure.kind === 'signed_out'),
    ).toBe(true);
  });
});
