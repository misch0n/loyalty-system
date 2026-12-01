import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const navigate = vi.fn();
let params: { token?: string } = { token: 'tok-card-1' };
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
  useParams: () => params,
}));

import { Card } from './Card';
import { ServicesProvider } from '../../../common/ServicesContext';
import type { Services } from '../../../../services/Services';
import type { CustomerState } from '../../../../services/LoyaltyService';
import { ApiError } from '../../../../services/errors';
import type { Customer, ProgramConfig, Reward } from '@cafe/shared/domain/models';
import { fakeChanges, type FakeChanges } from '../../../../../tests/helpers/fakeChanges';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  params = { token: 'tok-card-1' };
});

const customer: Customer = {
  id: 'c1',
  token: 'tok-card-1',
  shortCode: 'ABCD1234',
  displayName: 'Maria',
  status: 'active',
  createdAt: new Date().toISOString(),
};

const config = {
  pointsPerReward: 10,
  rewardDescription: 'free coffee',
  pointsPerPurchase: 1,
  maxPointsPerTransaction: 5,
  cardInactivityDays: 365,
} as ProgramConfig;

function reward(n: number): Reward {
  return {
    id: `r${n}`,
    token: `rtok-${n}`,
    shortCode: `CODE${n}`,
    ownerId: 'c1',
    status: 'unspent',
    issuedAt: `2026-01-0${n}T00:00:00.000Z`,
    sourceTxnId: `tx${n}`,
    descriptionSnapshot: 'free coffee',
  };
}

function state(current: number, rewards: Reward[], token = 'tok-card-1'): CustomerState {
  return {
    customer: { ...customer, token },
    config,
    transactions: [],
    balance: current,
    rewardAvailable: rewards.length > 0,
    rewards,
    progress: { current, threshold: 10, rewardsAvailable: rewards.length },
  };
}

/** What the liveness tests reach into: the stream and the quiet re-reads. */
type LiveServices = Services & {
  changes: FakeChanges;
  background: {
    loyalty: { getState: ReturnType<typeof vi.fn> };
    identity: { get: ReturnType<typeof vi.fn> };
  };
};

// The Card resolves token → id via getStateByToken, then reads the reward-aware
// view via getState(id) — both return the same fake state here. A change signal's
// re-read goes through `background` instead.
function fakeServices(
  cs: CustomerState,
  get: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue('tok-card-1'),
): LiveServices {
  return {
    loyalty: {
      getStateByToken: vi.fn().mockResolvedValue(cs),
      getState: vi.fn().mockResolvedValue(cs),
    },
    identity: { get, set: vi.fn(), clear: vi.fn() },
    customers: { selfDelete: vi.fn() },
    changes: fakeChanges(),
    background: {
      loyalty: { getState: vi.fn().mockResolvedValue(cs) },
      identity: { get: vi.fn().mockResolvedValue(cs.customer.token) },
    },
  } as unknown as LiveServices;
}

async function render(services: Services) {
  await act(async () => {
    root.render(
      <ServicesProvider value={services}>
        <Card />
      </ServicesProvider>,
    );
  });
  // Let the async state fetch settle.
  await settle();
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mount(services: Services) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await render(services);
}

const button = (label: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent === label) as
    | HTMLButtonElement
    | undefined;
async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? '';

describe('Card', () => {
  it('renders the collecting state on a blush background', async () => {
    await mount(fakeServices(state(7, [])));
    expect(container.querySelector('.screen.bg-blush')).not.toBeNull();
    expect(container.querySelector('.progress-note')).not.toBeNull();
    expect(container.textContent).toContain('Maria');
    expect(container.querySelector('.ready-banner')).toBeNull();
  });

  it('renders the reward state on a sage background when an unspent reward is owned', async () => {
    await mount(fakeServices(state(0, [reward(1)])));
    expect(container.querySelector('.screen.bg-sage')).not.toBeNull();
    expect(container.querySelector('.ready-banner')).not.toBeNull();
  });

  it('shows the multi-reward count badge for 2+ unspent rewards', async () => {
    await mount(fakeServices(state(2, [reward(1), reward(2)])));
    expect(container.querySelector('.ready-badge')?.textContent).toContain('2');
  });

  it('shows no "viewing someone else’s card" banner — opening a card link binds it', async () => {
    // Even a device that remembers a different card: the server rebinds on view.
    const services = fakeServices(state(3, []), vi.fn().mockResolvedValue('tok-other'));
    await mount(services);
    expect(container.textContent).not.toContain('Viewing');
    expect(container.querySelector('.context-banner')).toBeNull();
    expect(services.identity.get).not.toHaveBeenCalled();
  });

  describe('/card self-resolve', () => {
    it('opens the card this device is bound to', async () => {
      params = {};
      await mount(fakeServices(state(0, []), vi.fn().mockResolvedValue('tok-bound')));
      expect(navigate).toHaveBeenCalledWith('/card/tok-bound', { replace: true });
    });

    it('goes to welcome when the device is not bound', async () => {
      params = {};
      await mount(fakeServices(state(0, []), vi.fn().mockResolvedValue(null)));
      expect(navigate).toHaveBeenCalledWith('/welcome', { replace: true });
    });

    it('never sends an offline phone to welcome — it offers Try again instead', async () => {
      params = {};
      const get = vi
        .fn()
        .mockRejectedValueOnce(new ApiError({ kind: 'offline' }))
        .mockResolvedValueOnce('tok-bound');
      await mount(fakeServices(state(0, []), get));
      expect(navigate).not.toHaveBeenCalled();
      expect(alertText()).toContain('Your card and cups are safe');
      expect(container.querySelector('[aria-busy="true"]')).toBeNull();

      await click(button('Try again')!);
      expect(get).toHaveBeenCalledTimes(2);
      expect(navigate).toHaveBeenCalledWith('/card/tok-bound', { replace: true });
    });
  });

  describe('first load fails', () => {
    function failing(err: unknown, then?: CustomerState) {
      const getStateByToken = vi.fn().mockRejectedValueOnce(err);
      if (then) getStateByToken.mockResolvedValue(then);
      return {
        loyalty: { getStateByToken, getState: vi.fn().mockResolvedValue(then) },
        identity: { get: vi.fn(), set: vi.fn(), clear: vi.fn() },
        changes: fakeChanges(),
      } as unknown as LiveServices;
    }

    it('offline: no endless skeleton — says the card is safe and offers Try again', async () => {
      await mount(failing(new ApiError({ kind: 'offline' })));
      expect(container.querySelector('.card-skeleton')).toBeNull();
      expect(container.textContent).toContain('We couldn’t load your card');
      expect(alertText()).toBe(
        'Couldn’t reach the café’s server. Your card and cups are safe — try again when you’re back online.',
      );
      expect(button('Try again')).toBeDefined();
    });

    it('server: blames the server, not the connection', async () => {
      await mount(failing(new ApiError({ kind: 'server', status: 500 })));
      expect(alertText()).toContain('server had a problem');
      expect(alertText()).not.toMatch(/online|connection/i);
    });

    it('anything else gets the plain fallback', async () => {
      await mount(failing(new TypeError('boom')));
      expect(alertText()).toBe('Something went wrong loading your card. Try again.');
    });

    it('Try again re-fetches and shows the card', async () => {
      const services = failing(new ApiError({ kind: 'offline' }), state(4, []));
      await mount(services);
      expect(services.changes.open).not.toHaveBeenCalled();
      await click(button('Try again')!);
      expect(services.changes.openCount).toBe(1);
      expect(services.loyalty.getStateByToken).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain('Maria');
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(container.querySelector('.context-banner')).toBeNull();
    });
  });

  describe('a card that is not there', () => {
    it('shows "couldn’t find" when the lookup answers null', async () => {
      const services = fakeServices(state(0, []));
      (services.loyalty.getStateByToken as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      await mount(services);
      expect(container.textContent).toContain('We couldn’t find this card');
    });

    it('treats a thrown not_found the same way, not as a failure', async () => {
      const services = fakeServices(state(0, []));
      (services.loyalty.getState as ReturnType<typeof vi.fn>).mockRejectedValue(
        new ApiError({ kind: 'not_found', code: 'customer_not_found' }),
      );
      await mount(services);
      expect(container.textContent).toContain('We couldn’t find this card');
      expect(button('Try again')).toBeUndefined();
    });
  });

  describe('liveness (UI-5)', () => {
    /** A promise the test settles by hand, to order two re-reads. */
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    async function signal(services: LiveServices, fire: (changes: FakeChanges) => void) {
      await act(async () => {
        fire(services.changes);
      });
      await settle();
    }

    it('listens only once a card is on screen — the first load is what binds the phone', async () => {
      const pending = fakeServices(state(7, []));
      (pending.loyalty.getStateByToken as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise(() => undefined),
      );
      await mount(pending);
      expect(pending.changes.open).not.toHaveBeenCalled();
      act(() => root.unmount());
      container.remove();

      const missing = fakeServices(state(7, []));
      (missing.loyalty.getStateByToken as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      await mount(missing);
      expect(missing.changes.open).not.toHaveBeenCalled();
      act(() => root.unmount());
      container.remove();

      const ready = fakeServices(state(7, []));
      await mount(ready);
      expect(ready.changes.openCount).toBe(1);
    });

    it('a commit at the counter lands without a reload — through a quiet re-read', async () => {
      const services = fakeServices(state(8, []));
      await mount(services);
      expect(container.querySelector('.screen.bg-blush')).not.toBeNull();

      services.background.loyalty.getState.mockResolvedValue(state(0, [reward(1)]));
      await signal(services, (c) => c.change('commit'));

      expect(services.background.loyalty.getState).toHaveBeenCalledWith('c1');
      expect(container.querySelector('.screen.bg-sage')).not.toBeNull();
      // The re-read is the background one; the first load did not run again.
      expect(services.loyalty.getStateByToken).toHaveBeenCalledTimes(1);
      expect(services.loyalty.getState).toHaveBeenCalledTimes(1);
    });

    it('re-reads on a ledger entry, a card change and a resync too', async () => {
      const services = fakeServices(state(3, []));
      await mount(services);
      await signal(services, (c) => c.change('ledger'));
      await signal(services, (c) => c.change('card'));
      await signal(services, (c) => c.resync());
      expect(services.background.loyalty.getState).toHaveBeenCalledTimes(3);
    });

    it('a re-read that fails stays silent and keeps the card (X2)', async () => {
      for (const err of [
        new ApiError({ kind: 'offline' }),
        new ApiError({ kind: 'server', status: 502 }),
        new ApiError({ kind: 'rate_limited', retryAfterSec: 5 }),
      ]) {
        const services = fakeServices(state(7, []));
        await mount(services);
        services.background.loyalty.getState.mockRejectedValue(err);
        await signal(services, (c) => c.change('commit'));

        expect(container.textContent).toContain('Maria');
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(container.querySelector('.context-banner')).toBeNull();
        expect(services.changes.openCount).toBe(1);
        act(() => root.unmount());
        container.remove();
      }
      await mount(fakeServices(state(7, [])));
    });

    it('a late answer never puts an older card back on screen', async () => {
      const services = fakeServices(state(8, []));
      await mount(services);
      const older = deferred<CustomerState>();
      const newer = deferred<CustomerState>();
      services.background.loyalty.getState
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise);
      await signal(services, (c) => c.change('commit'));
      await signal(services, (c) => c.change('commit'));

      await act(async () => newer.resolve(state(0, [reward(1)])));
      await settle();
      await act(async () => older.resolve(state(8, [])));
      await settle();
      expect(container.querySelector('.screen.bg-sage')).not.toBeNull();
    });

    it('a re-issued card moves to its new code — no second load — and says the old one stopped working', async () => {
      const services = fakeServices(state(3, []));
      await mount(services);
      services.background.loyalty.getState.mockResolvedValue(state(3, [], 'tok-card-2'));
      await signal(services, (c) => c.change('card'));
      expect(navigate).toHaveBeenCalledWith('/card/tok-card-2', { replace: true });

      // The route follows, and the card shows at once from the re-read it already
      // has: no skeleton, no foreground load, the same stream.
      params = { token: 'tok-card-2' };
      await render(services);
      expect(services.loyalty.getStateByToken).toHaveBeenCalledTimes(1);
      expect(container.querySelector('.card-skeleton')).toBeNull();
      expect(container.textContent).toContain('Maria');
      expect(services.changes.open).toHaveBeenCalledTimes(1);
      const note = container.querySelector('[role="status"]')?.textContent ?? '';
      expect(note).toContain('Your card has a new code');
      expect(note).toContain('won’t scan any more');

      // …and keeps listening under the new code.
      services.background.loyalty.getState.mockResolvedValue(state(0, [reward(1)], 'tok-card-2'));
      await signal(services, (c) => c.change('commit'));
      expect(container.querySelector('.screen.bg-sage')).not.toBeNull();
      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('a re-read that comes back a tombstone means deleted — not a new code', async () => {
      // An admin's deletion leaves this phone's session in place, so a phone that
      // was not listening learns it here: 200, status deleted, token erased.
      const services = fakeServices(state(5, []));
      await mount(services);
      const tombstone = state(0, []);
      tombstone.customer = { ...tombstone.customer, token: '', shortCode: '', status: 'deleted' };
      services.background.loyalty.getState.mockResolvedValue(tombstone);
      await signal(services, (c) => c.resync());

      expect(navigate).not.toHaveBeenCalled();
      expect(container.textContent).toContain('This card has been deleted');
      expect(services.changes.openCount).toBe(0);
    });

    it('a failed re-read is tried once more, quietly, a few seconds later', async () => {
      const services = fakeServices(state(8, []));
      await mount(services);
      vi.useFakeTimers();
      services.background.loyalty.getState
        .mockRejectedValueOnce(new ApiError({ kind: 'server', status: 502 }))
        .mockResolvedValue(state(0, [reward(1)]));
      await signal(services, (c) => c.change('commit'));
      expect(services.background.loyalty.getState).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[role="alert"]')).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await settle();
      expect(services.background.loyalty.getState).toHaveBeenCalledTimes(2);
      expect(container.querySelector('.screen.bg-sage')).not.toBeNull();
    });

    it('… only once: a second failure waits for the next signal', async () => {
      const services = fakeServices(state(8, []));
      await mount(services);
      vi.useFakeTimers();
      services.background.loyalty.getState.mockRejectedValue(new ApiError({ kind: 'offline' }));
      await signal(services, (c) => c.change('commit'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(services.background.loyalty.getState).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain('Maria');
    });

    it('opening a different card shows no such note', async () => {
      const services = fakeServices(state(3, []));
      await mount(services);
      params = { token: 'tok-card-2' };
      await render(services);
      expect(container.textContent).not.toContain('new code');
    });

    it('a card deleted under the customer says so, and stops listening', async () => {
      const services = fakeServices(state(5, []));
      await mount(services);
      await signal(services, (c) => c.change('deleted'));

      expect(container.textContent).toContain('This card has been deleted');
      expect(container.textContent).not.toContain('Maria');
      expect(services.changes.openCount).toBe(0);
      await click(button('Create a card')!);
      expect(navigate).toHaveBeenCalledWith('/register');
    });

    it('while the card menu is open, a deletion waits — that is this phone deleting its own card', async () => {
      const services = fakeServices(state(5, []));
      await mount(services);
      await click(container.querySelector('[aria-label="Card options"]')!);
      await signal(services, (c) => c.change('deleted'));
      expect(container.textContent).toContain('Maria');
      expect(container.textContent).not.toContain('This card has been deleted');

      // The menu closed without leaving the page (the delete did not finish
      // here): now the card says it is gone.
      await click(container.querySelector('.sheet-back')!);
      expect(container.textContent).toContain('This card has been deleted');
    });

    it('a re-read answered not_found asks which card this phone is — none means "couldn’t find", not "deleted"', async () => {
      const services = fakeServices(state(5, []));
      await mount(services);
      services.background.loyalty.getState.mockRejectedValue(
        new ApiError({ kind: 'not_found', code: 'customer_not_found' }),
      );
      services.background.identity.get.mockResolvedValue(null);
      await signal(services, (c) => c.resync());
      // The binding ended, which a deletion is only one way of: say what is known.
      expect(container.textContent).toContain('We couldn’t find this card');
      expect(container.textContent).not.toContain('deleted');
      expect(services.changes.openCount).toBe(0);
    });

    it('… and another card means this phone moved to it', async () => {
      const services = fakeServices(state(5, []));
      await mount(services);
      services.background.loyalty.getState.mockRejectedValue(
        new ApiError({ kind: 'not_found', code: 'customer_not_found' }),
      );
      services.background.identity.get.mockResolvedValue('tok-other');
      await signal(services, (c) => c.resync());
      expect(navigate).toHaveBeenCalledWith('/card/tok-other', { replace: true });
      expect(container.textContent).toContain('Maria');
    });

    it('… and a failure to ask stays silent', async () => {
      const services = fakeServices(state(5, []));
      await mount(services);
      services.background.loyalty.getState.mockRejectedValue(
        new ApiError({ kind: 'not_found', code: 'customer_not_found' }),
      );
      services.background.identity.get.mockRejectedValue(new ApiError({ kind: 'offline' }));
      await signal(services, (c) => c.resync());
      expect(container.textContent).toContain('Maria');
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });
  });
});
