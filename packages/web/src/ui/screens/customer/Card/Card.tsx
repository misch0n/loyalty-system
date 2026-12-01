/**
 * Card — the customer hub (Ckyka reference views 04 collecting + 05 reward).
 *
 * Reads derived state via `loyalty.getStateByToken(token)` and renders the
 * shared LoyaltyCard: member name, cup stamps bound to the program threshold
 * (NOT a hardcoded 10), a progress note, and a tappable QR tile that opens the
 * enlarged overlay. A discreet "⋯" affordance (corner) opens the card menu.
 *
 * Background: blush while collecting, sage once the reward is available. `/card`
 * (no token) self-resolves from IdentityStore, and goes to welcome when the
 * device is not bound.
 *
 * Failure states (UI-4 — a customer never meets a dead end or an endless
 * skeleton; each failure says what happened, that the card is safe where that
 * is true, and offers one action):
 *   - **First load fails** (or the `/card` self-resolve cannot ask) → an error
 *     state with the {@link failureMessage} sentence and **Try again**. Never
 *     welcome: a phone that is merely offline must not be told to make a card.
 *   - **The card is gone** — `null` from the lookup, or a thrown `not_found` →
 *     the "We couldn't find this card" state.
 *
 * Opening a card link **is** binding it: `GET /customers/by-token/:token` sets
 * this device's identity cookie to the card it shows (`UI-RECONCILIATION.md`
 * C6). So there is no "viewing someone else's card" state any more — the
 * card on screen is the card this device remembers.
 *
 * LIVENESS (UI-5, register X6). Once a card is on screen the page listens to
 * `GET /events` ({@link useChanges}) — the binding the first load made is the
 * session the stream needs — and re-reads `GET /customers/:id/state` when told:
 *   - **`commit` / `ledger`**, a `resync`, and anything else → re-read. A
 *     customer at the counter sees the stamp land without touching the phone.
 *   - **`card`** → the same re-read, which also notices a **new code**: when the
 *     state comes back with a different token the card was re-issued, the QR on
 *     screen no longer scans, and the page moves to the new one — with the state
 *     it already holds, so no second load — and a note saying so.
 *   - **`deleted`** → "This card has been deleted", a terminal state. So is a
 *     re-read that comes back a **tombstone** (`status: 'deleted'`, no token):
 *     an admin's deletion leaves this phone's session in place, so a phone that
 *     was not listening at the time learns it from its next re-read, not from
 *     the event.
 * The re-reads are **background** reads (`services.background`): a failure is
 * silent (X2) and the last-known card stays — nobody asked. Silent is not given
 * up: a failed re-read is tried once more a few seconds later
 * ({@link useQuietRetry}), and the stream's next `resync` (it reconnects, and
 * reopens when the page is shown again) re-reads anyway. A re-read the server
 * answers `not_found` asks `GET /me` which card this phone is now: another →
 * that card; none → "We couldn't find this card" — not "deleted", because a
 * binding can also end without the card going anywhere.
 * Either terminal state waits while the card menu is open: that is this phone
 * deleting its own card, and the menu finishes that flow itself.
 * (UI-4's "showing your card as last seen" banner was built for this trigger
 * and retired here: X2 settled that a re-read nobody asked for stays silent.)
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Eyebrow, Title, Sub } from '../../../components/Heading/Heading';
import { Button } from '../../../components/Button/Button';
import { LoyaltyCard } from '../../../components/LoyaltyCard/LoyaltyCard';
import { ContextBanner } from '../../../components/ContextBanner/ContextBanner';
import { FindUs } from '../../../components/FindUs/FindUs';
import { formatShortCode } from '@cafe/shared/domain/tokens';
import { LogoMark } from '../../../components/Logo/Logo';
import { GestureLogo } from '../../../app/LogoGestures';
import { ROUTES, cardPath } from '../../../app/routes';
import { useServices } from '../../../common/ServicesContext';
import { useChanges } from '../../../common/useChanges';
import { useQuietRetry } from '../../../common/useQuietRetry';
import { failureMessage, type FailureOverrides } from '../../../common/failure';
import { isApiError } from '../../../../services/errors';
import type { ChangeSignal } from '../../../../services/changes';
import type { CustomerState } from '../../../../services/LoyaltyService';
import { EnlargedQr } from '../EnlargedQr/EnlargedQr';
import { CardMenu } from '../CardMenu/CardMenu';
import './Card.css';

type Phase = 'loading' | 'ready' | 'missing' | 'failed' | 'deleted';

/** The card lives on the server, so a connection failure never touches it. */
const LOAD_FAILED: FailureOverrides = {
  offline:
    'Couldn’t reach the café’s server. Your card and cups are safe — try again when you’re back online.',
  server:
    'The café’s server had a problem just now. Your card and cups are safe — try again in a moment.',
};

/** Shown over a card that has just moved to a new code (a re-issue). */
const NEW_CODE =
  'Your card has a new code. The old one won’t scan any more — use this one at the counter.';

/** The card on screen, as the change stream's re-reads need it. */
interface LiveCard {
  token: string;
  customerId: string;
}

export function Card() {
  const { token: routeToken } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { loyalty, identity, background } = useServices();

  const [phase, setPhase] = useState<Phase>('loading');
  const [state, setState] = useState<CustomerState | null>(null);
  // Why the first load failed (phase 'failed').
  const [failure, setFailure] = useState<unknown>(null);
  // A note over the card — set when the page followed a re-issued card's new code.
  const [notice, setNotice] = useState<string | null>(null);
  // A load (first or retry) is in flight.
  const [busy, setBusy] = useState(false);
  // Bumped by Try again; re-runs the self-resolve or the fetch.
  const [attempt, setAttempt] = useState(0);
  const [enlarged, setEnlarged] = useState(false);
  // The enlarged QR opens in two modes: the plain card view (tap the QR) and a
  // special "redeem" view (tap a reward entry) — which shows the REWARD QR for
  // the reward token(s) the card selected.
  const [redeemMode, setRedeemMode] = useState(false);
  const [redeemTokens, setRedeemTokens] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);

  // The card on screen, for the re-reads a change signal triggers. Refs, because
  // those run from the stream's callback, later than the render that set it.
  const liveRef = useRef<LiveCard | null>(null);
  // Re-reads are numbered; one lands only if nothing newer has landed, so a late
  // answer never puts an older balance back on screen.
  const readSeqRef = useRef(0);
  const landedSeqRef = useRef(0);
  // The re-issued card this page is moving to, with the state that revealed it:
  // the route change shows it under NEW_CODE instead of loading it again.
  const followedRef = useRef<{ token: string; state: CustomerState } | null>(null);
  // A terminal state that arrived while the card menu was open (see the file comment).
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
  const endedWhileMenuOpenRef = useRef<'deleted' | 'missing' | null>(null);
  const quietRetry = useQuietRetry();

  const retry = () => setAttempt((n) => n + 1);

  /** The card on screen ended. Terminal: nothing on this page reads it again. */
  const cardEnded = (how: 'deleted' | 'missing') => {
    liveRef.current = null;
    quietRetry.cancel();
    if (menuOpenRef.current) {
      endedWhileMenuOpenRef.current = how;
      return;
    }
    setState(null);
    setPhase(how);
  };

  const closeMenu = () => {
    setMenuOpen(false);
    const ended = endedWhileMenuOpenRef.current;
    if (ended) {
      endedWhileMenuOpenRef.current = null;
      setState(null);
      setPhase(ended);
    }
  };

  /**
   * The background re-read. Silent on failure (X2), with one quiet second try —
   * except `not_found`, which means this phone can no longer read the card, and
   * asks `GET /me` why.
   */
  const refresh = async (secondTry = false) => {
    const live = liveRef.current;
    if (!live) return;
    quietRetry.cancel();
    const seq = ++readSeqRef.current;
    const current = () => liveRef.current === live && seq > landedSeqRef.current;
    try {
      const fresh = await background.loyalty.getState(live.customerId);
      if (!current()) return;
      landedSeqRef.current = seq;
      if (fresh.customer.status !== 'active' || !fresh.customer.token) {
        // A tombstone: deleted while this phone was not listening.
        cardEnded('deleted');
      } else if (fresh.customer.token !== live.token) {
        // Re-issued: the QR on screen stopped scanning. Move to the new one.
        followedRef.current = { token: fresh.customer.token, state: fresh };
        navigate(cardPath(fresh.customer.token), { replace: true });
      } else {
        setState(fresh);
      }
    } catch (err) {
      if (!current()) return;
      if (!isApiError(err) || err.failure.kind !== 'not_found') {
        if (!secondTry) quietRetry.schedule(() => void refresh(true));
        return;
      }
      try {
        const bound = await background.identity.get();
        if (!current()) return;
        if (bound === null) cardEnded('missing');
        else if (bound !== live.token) navigate(cardPath(bound), { replace: true });
      } catch {
        // Silent, like the re-read that led here.
      }
    }
  };

  const onSignal = (signal: ChangeSignal) => {
    if (signal.type === 'change' && signal.change.reason === 'deleted') cardEnded('deleted');
    else void refresh();
  };
  useChanges(phase === 'ready' ? state?.customer.id : null, onSignal);

  // Self-resolve `/card` → `/card/:token` from the remembered card.
  useEffect(() => {
    if (routeToken) return;
    let active = true;
    setBusy(true);
    identity
      .get()
      .then((saved) => {
        if (!active) return;
        navigate(saved ? cardPath(saved) : ROUTES.welcome, { replace: true });
      })
      .catch((err: unknown) => {
        if (!active) return;
        // Could not ask — not "no card". Never send an offline phone to welcome.
        setFailure(err);
        setPhase('failed');
        setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [routeToken, identity, navigate, attempt]);

  // A different card starts from the skeleton, never over the last one — unless
  // it is this card under its new code, which shows at once (the load below
  // skips it: no foreground load for a move nobody asked for).
  useEffect(() => {
    const followed = followedRef.current?.token === routeToken ? followedRef.current : null;
    liveRef.current = null;
    endedWhileMenuOpenRef.current = null;
    quietRetry.cancel();
    setFailure(null);
    if (followed) {
      liveRef.current = { token: followed.token, customerId: followed.state.customer.id };
      setNotice(NEW_CODE);
      setState(followed.state);
      setPhase('ready');
      return;
    }
    setNotice(null);
    setState(null);
    setPhase('loading');
  }, [routeToken, quietRetry]);

  // The first load (and Try again). Re-reads after that are `refresh`'s.
  useEffect(() => {
    if (!routeToken) return;
    if (followedRef.current?.token === routeToken) {
      followedRef.current = null;
      return;
    }
    let active = true;

    const showMissing = () => {
      setState(null);
      setPhase('missing');
    };

    setBusy(true);
    void (async () => {
      try {
        const found = await loyalty.getStateByToken(routeToken);
        if (!active) return;
        if (!found) {
          showMissing();
          return;
        }
        // Resolve token → id, then read the reward-aware state (settled balance +
        // discrete unspent rewards) — the same path the staff Scan uses.
        const fresh = await loyalty.getState(found.customer.id);
        if (!active) return;
        liveRef.current = { token: routeToken, customerId: fresh.customer.id };
        setState(fresh);
        setFailure(null);
        setPhase('ready');
      } catch (err) {
        if (!active) return;
        if (isApiError(err) && err.failure.kind === 'not_found') {
          showMissing();
        } else {
          setFailure(err);
          setPhase('failed');
        }
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [routeToken, loyalty, attempt]);

  if (phase === 'failed') {
    return (
      <div className="screen bg-blush">
        <div className="screen-pad">
          <Eyebrow>Your Ckyka card</Eyebrow>
          <Title>We couldn’t load your card</Title>
          <Sub>
            <span role="alert">
              {failureMessage(failure, 'Something went wrong loading your card. Try again.', LOAD_FAILED)}
            </span>
          </Sub>
          <div className="card-missing-actions stack-sm">
            <Button variant="forest" disabled={busy} onClick={retry}>
              {busy ? 'Trying…' : 'Try again'}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!routeToken || phase === 'loading') {
    return (
      <div className="screen bg-blush" aria-busy="true">
        <div className="screen-pad">
          <div className="card-skeleton" aria-hidden="true" />
        </div>
      </div>
    );
  }

  if (phase === 'deleted') {
    return (
      <div className="screen bg-cream">
        <div className="screen-pad">
          <Eyebrow>Your Ckyka card</Eyebrow>
          <Title>This card has been deleted</Title>
          <Sub>
            Its cups and rewards are gone, and its code no longer scans at the counter. You can
            start a new card any time.
          </Sub>
          <div className="card-missing-actions stack-sm">
            <Button variant="forest" onClick={() => navigate(ROUTES.register)}>
              Create a card
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'missing' && !state) {
    return (
      <div className="screen bg-cream">
        <div className="screen-pad">
          <Eyebrow>Card</Eyebrow>
          <Title>We couldn’t find this card</Title>
          <Sub>
            This card code doesn’t match an active card here. Create a new card or recover an
            existing one.
          </Sub>
          <div className="card-missing-actions stack-sm">
            <Button variant="forest" onClick={() => navigate(ROUTES.register)}>
              Create a card
            </Button>
            <Button variant="ghost" onClick={() => navigate(ROUTES.lost)}>
              I already have one
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!state) return null;

  const { customer, progress } = state;
  const rewards = state.rewards ?? [];
  const rewardReady = rewards.length > 0;
  const name = customer.displayName || 'Your card';
  const code = `CKY · ${formatShortCode(customer.shortCode)}`;

  return (
    <div className={`screen ${rewardReady ? 'bg-sage' : 'bg-blush'}`}>
      <div className="screen-pad card-main">
        <div className="card-topline">
          <Eyebrow className="center card-eyebrow">Your Ckyka card</Eyebrow>
          <GestureLogo className="card-gesture">
            <LogoMark size="sm" />
          </GestureLogo>
        </div>

        {notice !== null && (
          <div className="card-banner" role="status">
            <ContextBanner>{notice}</ContextBanner>
          </div>
        )}

        <div className="card-gap" />

        <LoyaltyCard
          name={name}
          filled={progress.current}
          total={progress.threshold}
          token={routeToken}
          code={code}
          rewards={rewards}
          onEnlarge={() => {
            setRedeemMode(false);
            setEnlarged(true);
          }}
          onRedeem={(tokens) => {
            setRedeemTokens(tokens);
            setRedeemMode(true);
            setEnlarged(true);
          }}
          onMenu={() => setMenuOpen(true)}
        />

        <p className="card-hint">
          {rewardReady
            ? 'Show your free coffee at the counter — tap the reward to enlarge it.'
            : 'Tap your code to enlarge it for the counter.'}
        </p>
        <div className="spacer" />
        <div className="card-scroll-hint">scroll for hours &amp; location ↓</div>
      </div>

      <FindUs />

      <EnlargedQr
        open={enlarged}
        onClose={() => setEnlarged(false)}
        token={routeToken}
        name={name}
        code={code}
        redeem={redeemMode}
        rewardTokens={redeemTokens}
      />

      <CardMenu open={menuOpen} onClose={closeMenu} token={routeToken} />
    </div>
  );
}

export default Card;
