/**
 * Staff panel (Ckyka view 09) — the landing a signed-in till boots into.
 * Camera is closed here.
 *
 * Header: the forest `<TopBar>` (gesture-bearing mark + "Counter" pill) with an
 * `.onshift` line showing the signed-in staff name. Primary action: a forest
 * "Scan a customer's code" button → the scan workflow. Below: "Recent on this
 * terminal" — the loyalty.* audit feed, resolved to staff NAMES + target
 * customer names (read-only; never written to the log). Footer: a discreet
 * "End shift / switch staff" ghost button → logout → sign-in.
 *
 * UI → services only. Reads via `services.audit/staff/customers`; the session
 * via `useAuth`. Reuses the old StaffPanel + activity.ts wiring, restyled to the
 * reference.
 *
 * LIVENESS (UI-5, register X6). The list listens to `GET /events` while the
 * till is signed in ({@link useChanges}). The till hears its own account's
 * `activity` — the same account signed in at a second terminal — and re-reads
 * the list on that and on every `resync`. Those re-reads are **background**
 * (`services.background`): a failure is silent and the list on screen stays
 * (X2) — with one quiet second try ({@link useQuietRetry}) — except a session
 * that ended, which the global handler still routes to sign-in. That is also how a till signed out by "Sign out all devices" leaves
 * promptly: the server ends the stream, the refused reconnect is a `resync`,
 * and its re-read answers `signed_out`.
 *
 * A list that failed to load says so, with Try again — it never shows the
 * "Nothing in the last hour" empty state, which would be a false statement
 * (UI-4). A customer whose name could not be fetched costs that row its name,
 * not the whole list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../../components/Button/Button';
import { useAuth } from '../../../app/AuthContext';
import { ROUTES } from '../../../app/routes';
import { useServices } from '../../../common/ServicesContext';
import { useChanges } from '../../../common/useChanges';
import { useQuietRetry } from '../../../common/useQuietRetry';
import type { BackgroundReads } from '../../../../services/Services';
import { failureMessage, isSessionFailure, retryAfterOf } from '../../../common/failure';
import { formatWait, useRetryCountdown } from '../../../common/useRetryCountdown';
import { TopBar, OnShift } from '../_parts';
import { useStaffGuard } from '../useStaffGuard';
import { actionLabel, isLoyaltyAction, relativeTime } from '../activity';
import './Panel.css';

/**
 * Appendix E — "recent and local". The counter's activity list is bounded to the
 * SIGNED-IN actor's own actions in the LAST HOUR, hard-capped at this many rows,
 * with no pager and no "Load all": the bound IS the safeguard. A terminal is for
 * catching a mistake you just made, not for browsing the shop's history — that
 * lives behind the admin export workflow. Actor+time scoping also means a
 * logout/login still only ever shows that staffer's own last hour.
 */
const RECENT_CAP = 10;
const RECENT_WINDOW_MS = 60 * 60 * 1000;
/** The row label for a customer whose name could not be fetched. */
const UNNAMED_CUSTOMER = 'a customer';
const LOAD_FAILED = 'Couldn’t load your last hour. Try again.';

/** True when an ISO timestamp falls inside the trailing one-hour window. */
function withinWindow(iso: string): boolean {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return false;
  return Date.now() - then <= RECENT_WINDOW_MS;
}

/** The two reads the list is built from — foreground, or `services.background`. */
type ActivityReads = Pick<BackgroundReads, 'audit' | 'customers'>;

interface ActivityItem {
  id: string;
  action: string;
  kind: 'add' | 'red';
  customerName?: string;
  timestamp: string;
}

const PlusIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
    <path d="M12 5v14M5 12h14" strokeLinecap="round" />
  </svg>
);

const StarIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 2l2.4 6.3L21 9l-5 4.2L17.6 20 12 16.4 6.4 20 8 13.2 3 9l6.6-.7z" />
  </svg>
);

export function Panel(): JSX.Element {
  const guard = useStaffGuard();
  const services = useServices();
  const navigate = useNavigate();
  const { logout } = useAuth();

  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Bumped by Try again to re-run the load. */
  const [attempt, setAttempt] = useState(0);
  const [recentOpen, setRecentOpen] = useState(true);
  const wait = useRetryCountdown();
  const startWait = wait.start;
  // Loads are numbered; one lands only if nothing newer has landed, so a slow
  // answer never replaces a fresher list.
  const readSeqRef = useRef(0);
  const landedSeqRef = useRef(0);
  const quietRetry = useQuietRetry();

  const actorId = guard.actor?.id;

  const loadActivity = useCallback(async (reads: ActivityReads) => {
    if (!actorId) return [];
    // Scoped to THIS actor (newest first), then trimmed to the last hour and
    // capped — see RECENT_CAP. No pager: there is deliberately no way to widen it.
    const entries = await reads.audit.list({ actorId });
    const loyalty = entries
      .filter((e) => isLoyaltyAction(e.action) && withinWindow(e.timestamp))
      .slice(0, RECENT_CAP);

    // Resolve customer names for targets (read-only; never written to the log).
    // One lookup failing costs that row its name, not the whole list.
    const customerNames = new Map<string, string>();
    await Promise.all(
      [...new Set(loyalty.map((e) => e.targetId).filter((id): id is string => Boolean(id)))].map(
        async (id) => {
          try {
            const customer = await reads.customers.getById(id);
            if (customer?.displayName) customerNames.set(id, customer.displayName);
          } catch {
            // Fall through to the neutral label below.
          }
        },
      ),
    );

    return loyalty.map<ActivityItem>((e) => ({
      id: e.id,
      action: actionLabel(e.action, e.details),
      kind: e.action === 'loyalty.redeem' ? 'red' : 'add',
      customerName: e.targetId ? (customerNames.get(e.targetId) ?? UNNAMED_CUSTOMER) : undefined,
      timestamp: e.timestamp,
    }));
  }, [actorId]);

  /** Claims the next load number; `land` says whether that load may still show. */
  const nextRead = useCallback(() => {
    const seq = ++readSeqRef.current;
    return {
      land: () => {
        if (seq <= landedSeqRef.current) return false;
        landedSeqRef.current = seq;
        return true;
      },
      stale: () => seq <= landedSeqRef.current,
    };
  }, []);

  useEffect(() => {
    if (!actorId) return;
    let cancelled = false;
    const read = nextRead();
    void loadActivity(services)
      .then((rows) => {
        if (!cancelled && read.land()) {
          setItems(rows);
          setLoadError(null);
          setLoaded(true);
        }
      })
      .catch((err: unknown) => {
        if (cancelled || read.stale()) return;
        // A session failure is the global handler's (X2): it leaves this screen.
        if (isSessionFailure(err)) return;
        const retryAfter = retryAfterOf(err);
        if (retryAfter !== null) startWait(retryAfter);
        setItems([]);
        setLoadError(failureMessage(err, LOAD_FAILED));
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [actorId, loadActivity, attempt, startWait, services, nextRead]);

  // The background re-read a change signal triggers: lands like any load, and
  // fails silently (X2) — the list on screen stays, error or not — with one
  // quiet second try. A session that ended is not retried: the till is leaving.
  const reread = (secondTry = false) => {
    quietRetry.cancel();
    const read = nextRead();
    loadActivity(services.background)
      .then((rows) => {
        if (!read.land()) return;
        setItems(rows);
        setLoadError(null);
        setLoaded(true);
      })
      .catch((err: unknown) => {
        if (!secondTry && !read.stale() && !isSessionFailure(err)) {
          quietRetry.schedule(() => reread(true));
        }
      });
  };
  useChanges(actorId, () => reread());

  if (guard.redirect) return guard.redirect;
  const actor = guard.actor;

  const onScan = () => {
    navigate(ROUTES.staffScan);
  };

  const onRetryLoad = () => {
    setLoaded(false);
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  const onSignOut = () => {
    logout();
    navigate(ROUTES.login, { replace: true });
  };

  return (
    <div className="screen bg-cream staff-panel">
      <TopBar
        role={actor.role === 'admin' ? 'Admin' : 'Counter'}
        action={
          actor.role === 'admin' ? (
            <button type="button" className="topbar-go" onClick={() => navigate(ROUTES.admin)}>
              Go to admin
            </button>
          ) : undefined
        }
      />
      <div className="screen-pad staff-panel__body">
        <OnShift name={actor.name ?? actor.username} />

        <Button variant="forest" className="staff-panel__scan" onClick={onScan}>
          Scan a customer’s code
        </Button>

        <button
          type="button"
          className="staff-panel__recent-h"
          aria-expanded={recentOpen}
          onClick={() => setRecentOpen((o) => !o)}
        >
          <span className="section-h">Your last hour</span>
          <span className="staff-panel__chev" aria-hidden="true">
            {recentOpen ? '⌄' : '›'}
          </span>
        </button>
        {recentOpen &&
          (!loaded ? (
            <p className="staff-panel__empty">Loading…</p>
          ) : loadError ? (
            <div className="staff-panel__load-error">
              <p className="staff-panel__error" role="alert">
                {loadError}
              </p>
              <button
                type="button"
                className="staff-panel__retry"
                onClick={onRetryLoad}
                disabled={wait.waiting}
              >
                {wait.waiting ? `Try again in ${formatWait(wait.secondsLeft)}` : 'Try again'}
              </button>
            </div>
          ) : items.length === 0 ? (
            <p className="staff-panel__empty">
              Nothing in the last hour. Scan a customer’s code to add their first coffee.
            </p>
          ) : (
            <div className="feed">
              {items.map((item) => (
                <div key={item.id} className={`row ${item.kind}`}>
                  <span className="ri">{item.kind === 'red' ? <StarIcon /> : <PlusIcon />}</span>
                  <div className="rt">
                    {capitalize(item.action)}
                    {item.customerName ? <span> · {item.customerName}</span> : null}
                  </div>
                  <span className="rtime">{relativeTime(item.timestamp)}</span>
                </div>
              ))}
            </div>
          ))}

        <div className="spacer" />
        <Button variant="ghost" className="staff-panel__signout" onClick={onSignOut}>
          End shift / switch staff
        </Button>
      </div>
    </div>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
