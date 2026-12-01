import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSED,
  EventSourceChangeFeed,
  FIRST_RETRY_MS,
  MAX_RETRY_MS,
  parseChange,
  type ChangeSignal,
  type EventSourceLike,
  type Visibility,
} from '../../src/adapters/http/ChangeFeed';

const CONNECTING = 0;
const OPEN = 1;

/** An `EventSource` the test drives by hand. */
class FakeSource implements EventSourceLike {
  readyState = CONNECTING;
  closed = false;
  private readonly listeners = new Map<string, ((event: { data?: unknown }) => void)[]>();

  constructor(readonly url: string) {}

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
    this.readyState = CLOSED;
  }

  fire(type: string, data?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }

  hello(): void {
    this.readyState = OPEN;
    this.fire('hello', JSON.stringify({ scopes: ['customer:c1'] }));
  }

  changed(data: unknown): void {
    this.fire('changed', typeof data === 'string' ? data : JSON.stringify(data));
  }

  /** The browser is reconnecting by itself (a dropped stream). */
  dropped(): void {
    this.readyState = CONNECTING;
    this.fire('error');
  }

  /** The server refused the stream (a 401, a 429, nginx's 502) — the browser gives up. */
  refused(): void {
    this.readyState = CLOSED;
    this.fire('error');
  }
}

class FakeVisibility implements Visibility {
  isHidden = false;
  private readonly listeners = new Set<() => void>();
  hidden(): boolean {
    return this.isHidden;
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(hidden: boolean): void {
    this.isHidden = hidden;
    for (const listener of [...this.listeners]) listener();
  }
  get watchers(): number {
    return this.listeners.size;
  }
}

let sources: FakeSource[];
let visibility: FakeVisibility;
let signals: ChangeSignal[];

function feed(baseUrl = '/api') {
  return new EventSourceChangeFeed({
    baseUrl,
    visibility,
    eventSource: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
  });
}

const latest = () => sources[sources.length - 1]!;
const listen = (signal: ChangeSignal) => signals.push(signal);

beforeEach(() => {
  vi.useFakeTimers();
  sources = [];
  visibility = new FakeVisibility();
  signals = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('parseChange', () => {
  it('accepts exactly the shape the server sends', () => {
    expect(parseChange('{"scope":"customer","id":"c1","reason":"commit"}')).toEqual({
      scope: 'customer',
      id: 'c1',
      reason: 'commit',
    });
    expect(parseChange('{"scope":"staff","id":"s1","reason":"activity"}')).toEqual({
      scope: 'staff',
      id: 's1',
      reason: 'activity',
    });
  });

  it('rejects anything else rather than believing it', () => {
    for (const data of [
      undefined,
      42,
      'not json',
      'null',
      '"customer"',
      '{"scope":"program","id":"c1","reason":"commit"}',
      '{"scope":"customer","id":"c1","reason":"exploded"}',
      '{"scope":"customer","id":"","reason":"commit"}',
      '{"scope":"customer","id":7,"reason":"commit"}',
      '{"scope":"customer","reason":"commit"}',
    ]) {
      expect(parseChange(data)).toBeNull();
    }
  });
});

describe('EventSourceChangeFeed', () => {
  it('opens the stream on the API base, whatever its trailing slash', () => {
    feed('/api/').open(listen);
    expect(latest().url).toBe('/api/events');
    feed('https://cafe.example/api').open(listen);
    expect(latest().url).toBe('https://cafe.example/api/events');
  });

  it('turns every hello into a resync — a fresh stream cannot know what it missed', () => {
    feed().open(listen);
    latest().hello();
    expect(signals).toEqual([{ type: 'resync' }]);
  });

  it('passes a changed event on, parsed', () => {
    feed().open(listen);
    latest().hello();
    latest().changed({ scope: 'customer', id: 'c1', reason: 'commit' });
    expect(signals[1]).toEqual({
      type: 'change',
      change: { scope: 'customer', id: 'c1', reason: 'commit' },
    });
  });

  it('treats a changed event it cannot read as "something changed"', () => {
    feed().open(listen);
    latest().changed('{"scope":"customer","id":"c1","reason":"teleported"}');
    latest().changed('garbage');
    expect(signals).toEqual([{ type: 'resync' }, { type: 'resync' }]);
  });

  it('leaves a dropped stream to the browser, whose own hello will resync', () => {
    feed().open(listen);
    latest().dropped();
    expect(signals).toEqual([]);
    vi.advanceTimersByTime(MAX_RETRY_MS);
    expect(sources).toHaveLength(1);
  });

  it('resyncs on a refusal, then retries — backing off, and resetting on success', () => {
    feed().open(listen);
    latest().refused();
    expect(signals).toEqual([{ type: 'resync' }]);
    expect(sources).toHaveLength(1);

    vi.advanceTimersByTime(FIRST_RETRY_MS - 1);
    expect(sources).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sources).toHaveLength(2);

    latest().refused();
    vi.advanceTimersByTime(FIRST_RETRY_MS);
    expect(sources).toHaveLength(2);
    vi.advanceTimersByTime(FIRST_RETRY_MS);
    expect(sources).toHaveLength(3);

    // A stream that gets through starts the backoff again.
    latest().hello();
    latest().refused();
    vi.advanceTimersByTime(FIRST_RETRY_MS);
    expect(sources).toHaveLength(4);
  });

  it('never waits longer than the cap between attempts', () => {
    feed().open(listen);
    for (let i = 0; i < 10; i += 1) {
      latest().refused();
      vi.advanceTimersByTime(MAX_RETRY_MS);
    }
    expect(sources).toHaveLength(11);
  });

  it('closes cleanly: the source, the pending retry, and every later signal', () => {
    const close = feed().open(listen);
    const first = latest();
    first.refused();
    close();
    vi.advanceTimersByTime(MAX_RETRY_MS);
    expect(sources).toHaveLength(1);
    expect(visibility.watchers).toBe(0);

    const before = signals.length;
    first.hello();
    first.changed({ scope: 'customer', id: 'c1', reason: 'commit' });
    expect(signals).toHaveLength(before);
  });

  it('hangs up while the page is hidden and reopens when it is shown', () => {
    feed().open(listen);
    const first = latest();
    visibility.set(true);
    expect(first.closed).toBe(true);

    visibility.set(false);
    expect(sources).toHaveLength(2);
    latest().hello();
    expect(signals).toEqual([{ type: 'resync' }]);
  });

  it('does not open while the page starts hidden', () => {
    visibility.isHidden = true;
    feed().open(listen);
    expect(sources).toHaveLength(0);
    visibility.set(false);
    expect(sources).toHaveLength(1);
  });

  it('a page shown again retries a refused stream at once, not after the backoff', () => {
    feed().open(listen);
    latest().refused();
    visibility.set(true);
    visibility.set(false);
    expect(sources).toHaveLength(2);
    vi.advanceTimersByTime(MAX_RETRY_MS);
    expect(sources).toHaveLength(2);
  });

  it('ignores events from a stream it has already replaced', () => {
    feed().open(listen);
    const first = latest();
    visibility.set(true);
    visibility.set(false);
    first.hello();
    first.refused();
    expect(signals).toEqual([]);
    vi.advanceTimersByTime(MAX_RETRY_MS);
    expect(sources).toHaveLength(2);
  });

  it('survives a listener that throws', () => {
    let calls = 0;
    feed().open(() => {
      calls += 1;
      throw new Error('screen bug');
    });
    latest().hello();
    latest().changed({ scope: 'customer', id: 'c1', reason: 'commit' });
    expect(calls).toBe(2);
    expect(latest().closed).toBe(false);
  });
});
