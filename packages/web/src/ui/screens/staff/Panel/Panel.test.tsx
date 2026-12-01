import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { Services } from '../../../../services/Services';
import type { Actor } from '../../../../services/types';
import { ServicesProvider } from '../../../common/ServicesContext';
import { AuthProvider } from '../../../app/AuthContext';
import { LogoGesturesProvider } from '../../../app/LogoGestures';
import { ToastProvider } from '../../../components/Toast/Toast';
import { ApiError } from '../../../../services/errors';
import { Panel } from './Panel';
import { fakeChanges, type FakeChanges } from '../../../../../tests/helpers/fakeChanges';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION_KEY = 'cafe-loyalty.staffSession';
const STAFFER: Actor = { id: 's1', username: 'Sam', role: 'staff' };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
});

function fakeServices(auditRows?: unknown[]): Services {
  const rows = auditRows ?? [
    { id: 'a1', actorId: 's1', actorRole: 'staff', action: 'loyalty.accrue', targetId: 'c1', details: '2', timestamp: new Date().toISOString() },
    { id: 'a2', actorId: 's1', actorRole: 'staff', action: 'loyalty.redeem', targetId: 'c2', timestamp: new Date().toISOString() },
  ];
  return {
    staff: {
      list: vi.fn().mockResolvedValue([
        { id: 's1', username: 'Sam', role: 'staff', active: true, createdAt: '2026-01-01T00:00:00Z' },
      ]),
      session: vi.fn().mockResolvedValue({ status: 'active', actor: STAFFER, epoch: 1, remembered: false }),
      logout: vi.fn().mockResolvedValue(undefined),
    },
    audit: {
      // The Panel scopes its query to the signed-in actor; honour that here so
      // the assertion on the filter is meaningful.
      list: vi.fn().mockResolvedValue(rows),
    },
    customers: {
      getById: vi.fn().mockImplementation((id: string) =>
        Promise.resolve(id === 'c1' ? { id: 'c1', displayName: 'Maria' } : { id: 'c2', displayName: 'Tom' }),
      ),
    },
    changes: fakeChanges(),
    // A change signal's re-read — the same reads, made quietly (X2).
    background: {
      audit: { list: vi.fn().mockResolvedValue(rows) },
      customers: {
        getById: vi.fn().mockImplementation((id: string) =>
          Promise.resolve(id === 'c1' ? { id: 'c1', displayName: 'Maria' } : { id: 'c2', displayName: 'Tom' }),
        ),
      },
    },
  } as unknown as Services;
}

/** The fakes the liveness tests reach into. */
function live(services: Services) {
  return services as unknown as {
    changes: FakeChanges;
    audit: { list: ReturnType<typeof vi.fn> };
    background: { audit: { list: ReturnType<typeof vi.fn> } };
  };
}

async function signal(services: Services, fire: (changes: FakeChanges) => void) {
  await act(async () => {
    fire(live(services).changes);
  });
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
}

const accrual = (id: string, targetId = 'c1') => ({
  id,
  actorId: 's1',
  actorRole: 'staff',
  action: 'loyalty.accrue',
  targetId,
  details: '1',
  timestamp: new Date().toISOString(),
});

function seedSession() {
  sessionStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      actorId: STAFFER.id,
      username: STAFFER.username,
      role: STAFFER.role,
      epoch: 1,
    }),
  );
}

async function mountPanel(injected?: Services) {
  seedSession();
  const services = injected ?? fakeServices();
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/staff']}>
        <ServicesProvider value={services}>
          <ToastProvider>
            <AuthProvider>
              <LogoGesturesProvider value={{}}>
                <Routes>
                  <Route path="/staff" element={<Panel />} />
                  <Route path="/staff/scan" element={<div>SCAN ROUTE</div>} />
                  <Route path="/login" element={<div>LOGIN ROUTE</div>} />
                </Routes>
              </LogoGesturesProvider>
            </AuthProvider>
          </ToastProvider>
        </ServicesProvider>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Staff Panel', () => {
  it('renders the on-shift name, scan button and recent feed', async () => {
    await mountPanel();
    expect(container.querySelector('.topbar')).not.toBeNull();
    expect(container.querySelector('.onshift')?.textContent).toContain('Sam');
    const scan = Array.from(container.querySelectorAll('button.btn-forest')).find((b) =>
      b.textContent?.includes('Scan'),
    );
    expect(scan).toBeDefined();
    // Feed resolved to target names + add/red rows.
    expect(container.querySelectorAll('.feed .row').length).toBe(2);
    expect(container.querySelector('.feed')?.textContent).toContain('Maria');
    expect(container.querySelector('.row.red')).not.toBeNull();
  });

  it('scopes the recent list to the signed-in actor and the last hour', async () => {
    const now = Date.now();
    const hoursAgo = (h: number) => new Date(now - h * 3600_000).toISOString();
    const services = fakeServices([
      { id: 'fresh', actorId: 's1', actorRole: 'staff', action: 'loyalty.accrue', targetId: 'c1', details: '1', timestamp: hoursAgo(0) },
      { id: 'stale', actorId: 's1', actorRole: 'staff', action: 'loyalty.accrue', targetId: 'c2', details: '1', timestamp: hoursAgo(3) },
    ]);
    await mountPanel(services);

    // The audit query is filtered by actor — a staffer never sees a colleague's work.
    expect(services.audit.list).toHaveBeenCalledWith({ actorId: 's1' });
    // …and the 3-hour-old row is outside the one-hour window.
    expect(container.querySelectorAll('.feed .row').length).toBe(1);
    expect(container.querySelector('.section-h')?.textContent).toBe('Your last hour');
  });

  it('caps the recent list at 10 rows with no pager and no "Load all"', async () => {
    const services = fakeServices(
      Array.from({ length: 25 }, (_, i) => ({
        id: `r${i}`,
        actorId: 's1',
        actorRole: 'staff',
        action: 'loyalty.accrue',
        targetId: 'c1',
        details: '1',
        timestamp: new Date().toISOString(),
      })),
    );
    await mountPanel(services);

    expect(container.querySelectorAll('.feed .row').length).toBe(10);
    // The bound IS the safeguard — there is deliberately no way to widen it.
    const buttons = Array.from(container.querySelectorAll('button')).map((b) => b.textContent);
    expect(buttons.some((t) => /load more|load all/i.test(t ?? ''))).toBe(false);
  });

  it('Scan button navigates to the scan workflow', async () => {
    await mountPanel();
    const scan = Array.from(container.querySelectorAll('button.btn-forest')).find((b) =>
      b.textContent?.includes('Scan'),
    ) as HTMLButtonElement;
    await act(async () => {
      scan.click();
    });
    expect(container.textContent).toContain('SCAN ROUTE');
  });

  it('"End shift" ends the server session as well as the local one', async () => {
    const services = fakeServices();
    await mountPanel(services);
    const signOut = container.querySelector('.staff-panel__signout') as HTMLButtonElement;
    await act(async () => {
      signOut.click();
    });
    expect(services.staff.logout).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    expect(container.textContent).toContain('LOGIN ROUTE');
  });

  it('says the list failed to load — not that the hour was empty — and retries', async () => {
    const services = fakeServices();
    const list = services.audit.list as ReturnType<typeof vi.fn>;
    const rows = await list();
    list.mockReset();
    list.mockRejectedValueOnce(new ApiError({ kind: 'offline' })).mockResolvedValue(rows);
    await mountPanel(services);

    expect(container.textContent).not.toContain('Nothing in the last hour');
    expect(container.querySelector('.staff-panel__error')?.textContent).toContain(
      'Couldn’t reach the server',
    );
    expect(container.querySelector('.feed')).toBeNull();

    const retry = container.querySelector('.staff-panel__retry') as HTMLButtonElement;
    expect(retry.textContent).toBe('Try again');
    await act(async () => {
      retry.click();
    });
    await act(async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });

    expect(list).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.staff-panel__error')).toBeNull();
    expect(container.querySelectorAll('.feed .row').length).toBe(2);
  });

  it('keeps the list when one customer name cannot be fetched', async () => {
    const services = fakeServices();
    (services.customers.getById as ReturnType<typeof vi.fn>).mockImplementation((id: string) =>
      id === 'c1'
        ? Promise.resolve({ id: 'c1', displayName: 'Maria' })
        : Promise.reject(new ApiError({ kind: 'server', status: 500 })),
    );
    await mountPanel(services);

    const rows = Array.from(container.querySelectorAll('.feed .row')).map((r) => r.textContent);
    expect(rows.length).toBe(2);
    expect(rows.some((t) => t?.includes('Maria'))).toBe(true);
    expect(rows.some((t) => t?.includes('a customer'))).toBe(true);
    expect(container.querySelector('.staff-panel__error')).toBeNull();
  });

  describe('liveness (UI-5)', () => {
    it('listens while signed in, and not before', async () => {
      const services = fakeServices();
      await mountPanel(services);
      expect(live(services).changes.openCount).toBe(1);
      act(() => root.unmount());
      expect(live(services).changes.openCount).toBe(0);
      root = createRoot(container);

      // No session: the guard sends the till to sign-in and nothing listens.
      const signedOut = fakeServices();
      (signedOut.staff.session as ReturnType<typeof vi.fn>).mockResolvedValue({ status: 'anon' });
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/staff']}>
            <ServicesProvider value={signedOut}>
              <ToastProvider>
                <AuthProvider>
                  <Routes>
                    <Route path="/staff" element={<Panel />} />
                    <Route path="/login" element={<div>LOGIN ROUTE</div>} />
                  </Routes>
                </AuthProvider>
              </ToastProvider>
            </ServicesProvider>
          </MemoryRouter>,
        );
      });
      expect(live(signedOut).changes.open).not.toHaveBeenCalled();
    });

    it('the same account at another terminal: activity re-reads the last hour, quietly', async () => {
      const services = fakeServices([accrual('a1')]);
      await mountPanel(services);
      expect(container.querySelectorAll('.feed .row').length).toBe(1);

      live(services).background.audit.list.mockResolvedValue([accrual('a2', 'c2'), accrual('a1')]);
      await signal(services, (c) => c.change('activity', 's1'));

      expect(live(services).background.audit.list).toHaveBeenCalledWith({ actorId: 's1' });
      expect(container.querySelectorAll('.feed .row').length).toBe(2);
      expect(container.querySelector('.feed')?.textContent).toContain('Tom');
      // The first load did not run again; the re-read was the background one.
      expect(live(services).audit.list).toHaveBeenCalledTimes(1);
    });

    it('a resync re-reads too — a stream that reconnected may have missed something', async () => {
      const services = fakeServices();
      await mountPanel(services);
      await signal(services, (c) => c.resync());
      expect(live(services).background.audit.list).toHaveBeenCalledTimes(1);
    });

    it('a re-read that fails stays silent and keeps the list (X2)', async () => {
      const services = fakeServices();
      await mountPanel(services);
      live(services).background.audit.list.mockRejectedValue(new ApiError({ kind: 'offline' }));
      await signal(services, (c) => c.change('activity', 's1'));

      expect(container.querySelectorAll('.feed .row').length).toBe(2);
      expect(container.querySelector('.staff-panel__error')).toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it('a re-read that succeeds clears an earlier load error', async () => {
      const services = fakeServices();
      live(services).audit.list.mockReset();
      live(services).audit.list.mockRejectedValue(new ApiError({ kind: 'offline' }));
      await mountPanel(services);
      expect(container.querySelector('.staff-panel__error')).not.toBeNull();

      await signal(services, (c) => c.resync());
      expect(container.querySelector('.staff-panel__error')).toBeNull();
      expect(container.querySelectorAll('.feed .row').length).toBe(2);
    });

    it('a slow first load never replaces a fresher re-read', async () => {
      const services = fakeServices();
      let answerFirst!: (rows: unknown[]) => void;
      live(services).audit.list.mockReset();
      live(services).audit.list.mockReturnValue(
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
      );
      live(services).background.audit.list.mockResolvedValue([accrual('a1'), accrual('a2'), accrual('a3')]);
      await mountPanel(services);
      await signal(services, (c) => c.resync());
      expect(container.querySelectorAll('.feed .row').length).toBe(3);

      await act(async () => answerFirst([accrual('old')]));
      await act(async () => {
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
      });
      expect(container.querySelectorAll('.feed .row').length).toBe(3);
    });

    it('a failed re-read is tried once more, quietly — but not a session that ended', async () => {
      const services = fakeServices([accrual('a1')]);
      await mountPanel(services);
      vi.useFakeTimers();
      const quiet = live(services).background.audit.list;
      quiet
        .mockRejectedValueOnce(new ApiError({ kind: 'server', status: 503 }))
        .mockResolvedValue([accrual('a2', 'c2'), accrual('a1')]);
      await signal(services, (c) => c.change('activity', 's1'));
      expect(quiet).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await signal(services, () => undefined);
      expect(quiet).toHaveBeenCalledTimes(2);
      expect(container.querySelectorAll('.feed .row').length).toBe(2);

      quiet.mockReset();
      quiet.mockRejectedValue(new ApiError({ kind: 'signed_out' }));
      await signal(services, (c) => c.resync());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(quiet).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });
  });
});
