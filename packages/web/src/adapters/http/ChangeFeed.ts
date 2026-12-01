/**
 * ChangeFeed — the SPA's end of `GET /events` (UI-5, `UI-RECONCILIATION.md` X6).
 *
 * The server streams a **signal, never data**: `event: changed` with
 * `{ scope, id, reason }`, and the screen re-reads through the routes it already
 * uses (`packages/server/src/routes/events.ts`). What a device hears is derived
 * from its session — a customer's phone hears about its own card, a till about
 * its own account — so nothing here names a subject; opening the stream is the
 * whole request.
 *
 * A listener hears two things:
 *
 *   - **`change`** — one `changed` event, parsed. A screen decides what each
 *     `reason` means for it.
 *   - **`resync`** — "you may have missed something; re-read". Sent on every
 *     `hello` (a stream that has just (re)subscribed cannot know what happened
 *     while it was not listening), on a `changed` event this client does not
 *     understand, and when the server turns the stream away. That last one
 *     matters: a stream ends on sign-out, "sign out all devices", a disabled or
 *     deleted account and a deleted card, and the re-read is how a screen finds
 *     out which — through the routes and the session handling it already has,
 *     not through a second account of the session's state here.
 *
 * Three things a browser's `EventSource` does not do on its own:
 *
 *   - **A refused stream is retried.** `EventSource` reconnects after a dropped
 *     connection, but gives up for good on a non-2xx answer — and a restarting
 *     API answers 502 through nginx. So a refusal is retried here, backing off
 *     from {@link FIRST_RETRY_MS} to {@link MAX_RETRY_MS}.
 *   - **The stream is open only while the page is visible.** A phone in a
 *     pocket keeps nothing useful open, and iOS suspends a hidden page without
 *     telling the socket — a dead connection the server holds until TCP gives
 *     up, counting against the session's three streams. Closing on `hidden`
 *     hangs up cleanly while the page can still run; reopening on `visible`
 *     brings a `hello`, so a page that was away re-reads.
 *   - **Unparseable input is never trusted.** {@link parseChange} accepts only
 *     the shape the server sends; anything else is treated as "something
 *     changed" — a resync — rather than dropped or believed.
 */

/** What kind of subject changed. Mirrors `ChangeScope` in the server's `events/hub.ts`. */
export type ChangeScope = 'customer' | 'staff';

/**
 * Why it changed. Mirrors the server's `ChangeReason`:
 *
 *   - `commit`   — a counter commit moved points, minted or spent rewards.
 *   - `ledger`   — a single entry was appended (an accrual, or a reversal).
 *   - `card`     — the card's details or its token changed; a shown QR may be stale.
 *   - `deleted`  — the card is gone. Terminal.
 *   - `activity` — this account's own audit trail gained rows.
 */
export type ChangeReason = 'commit' | 'ledger' | 'card' | 'deleted' | 'activity';

export interface Change {
  scope: ChangeScope;
  /** The customer id or the staff account id. Never a token, never PII. */
  id: string;
  reason: ChangeReason;
}

export type ChangeSignal = { type: 'change'; change: Change } | { type: 'resync' };

export type ChangeListener = (signal: ChangeSignal) => void;

/** The feed as the services expose it: open a stream, get back the function that closes it. */
export interface ChangeFeed {
  open(listener: ChangeListener): () => void;
}

/** The part of `EventSource` this adapter uses — so a test, or Node, can supply one. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export type EventSourceFactory = (url: string) => EventSourceLike;

/** Page visibility, as this adapter needs it. Defaults to `document`. */
export interface Visibility {
  hidden(): boolean;
  /** Calls `listener` on every visibility change; returns the unsubscribe. */
  onChange(listener: () => void): () => void;
}

export interface ChangeFeedOptions {
  /** Where the API is mounted — the same base the {@link ApiClient} uses. */
  baseUrl: string;
  eventSource?: EventSourceFactory;
  visibility?: Visibility;
}

/** `EventSource.CLOSED` — the browser will not reconnect by itself. */
export const CLOSED = 2;
/** The server's own `retry:` value; the first wait after a refusal. */
export const FIRST_RETRY_MS = 3_000;
/** The longest wait between attempts at a stream the server keeps refusing. */
export const MAX_RETRY_MS = 60_000;

const SCOPES: ReadonlySet<unknown> = new Set<ChangeScope>(['customer', 'staff']);
const REASONS: ReadonlySet<unknown> = new Set<ChangeReason>([
  'commit',
  'ledger',
  'card',
  'deleted',
  'activity',
]);

/** A `changed` event's data, or `null` when it is not the shape the server sends. */
export function parseChange(data: unknown): Change | null {
  if (typeof data !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { scope, id, reason } = value as Record<string, unknown>;
  if (!SCOPES.has(scope) || !REASONS.has(reason)) return null;
  if (typeof id !== 'string' || id === '') return null;
  return { scope: scope as ChangeScope, id, reason: reason as ChangeReason };
}

export class EventSourceChangeFeed implements ChangeFeed {
  private readonly url: string;
  private readonly create: EventSourceFactory;
  private readonly visibility: Visibility;

  constructor(options: ChangeFeedOptions) {
    this.url = `${options.baseUrl.replace(/\/+$/, '')}/events`;
    this.create = options.eventSource ?? browserEventSource;
    this.visibility = options.visibility ?? documentVisibility();
  }

  open(listener: ChangeListener): () => void {
    let source: EventSourceLike | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let delay = FIRST_RETRY_MS;
    let stopped = false;

    const emit = (signal: ChangeSignal): void => {
      if (stopped) return;
      try {
        listener(signal);
      } catch {
        // A broken screen handler must not take the stream down with it.
      }
    };

    const disconnect = (): void => {
      if (retry) {
        clearTimeout(retry);
        retry = null;
      }
      if (source) {
        source.close();
        source = null;
      }
    };

    const connect = (): void => {
      disconnect();
      const current = this.create(this.url);
      source = current;
      // Each handler checks it still belongs to the live stream: a closed
      // source can still deliver an event that was already queued.
      current.addEventListener('hello', () => {
        if (source !== current) return;
        delay = FIRST_RETRY_MS;
        emit({ type: 'resync' });
      });
      current.addEventListener('changed', (event) => {
        if (source !== current) return;
        const change = parseChange(event.data);
        emit(change ? { type: 'change', change } : { type: 'resync' });
      });
      current.addEventListener('error', () => {
        // CONNECTING means the browser is already reconnecting a dropped
        // stream, and its `hello` will resync. Only a refusal is ours to handle.
        if (source !== current || current.readyState !== CLOSED) return;
        source = null;
        emit({ type: 'resync' });
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      });
    };

    const unwatch = this.visibility.onChange(() => {
      if (this.visibility.hidden()) {
        disconnect();
      } else if (!source) {
        delay = FIRST_RETRY_MS;
        connect();
      }
    });
    if (!this.visibility.hidden()) connect();

    return () => {
      stopped = true;
      unwatch();
      disconnect();
    };
  }
}

/**
 * The browser's own `EventSource`. `withCredentials` is what sends the session
 * cookie should the API ever sit on another origin; same-origin, it changes
 * nothing.
 */
function browserEventSource(url: string): EventSourceLike {
  return new EventSource(url, { withCredentials: true });
}

function documentVisibility(): Visibility {
  if (typeof document === 'undefined') {
    return { hidden: () => false, onChange: () => () => undefined };
  }
  return {
    hidden: () => document.visibilityState === 'hidden',
    onChange: (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
  };
}
