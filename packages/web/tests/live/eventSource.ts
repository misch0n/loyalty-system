/**
 * An `EventSource` for Node, over a device's cookie-jar `fetch`.
 *
 * Node 22 has no `EventSource` (it is behind a flag), and the one it would have
 * could not use the harness's cookie jar anyway — so the live suite brings its
 * own, small enough to read in one sitting. It behaves as a browser's does in
 * the three ways `EventSourceChangeFeed` depends on:
 *
 *   - a non-2xx answer, or one that is not `text/event-stream`, **fails the
 *     connection**: `readyState` goes to CLOSED, `error` fires, and nothing
 *     retries;
 *   - a stream that ends, or drops, goes back to CONNECTING, fires `error`, and
 *     reconnects by itself;
 *   - `event:` names the event, `data:` lines join with a newline, `:` lines are
 *     comments, and a blank line dispatches.
 *
 * One deliberate difference: it reconnects after {@link RECONNECT_MS}, not the
 * server's `retry:` (3 s), so a test that waits on a reconnect does not wait
 * on a timer.
 */

import type { EventSourceFactory, EventSourceLike } from '../../src/adapters/http/ChangeFeed';

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;
const RECONNECT_MS = 50;

type Listener = (event: { data?: unknown }) => void;

class FetchEventSource implements EventSourceLike {
  readyState = CONNECTING;
  private readonly listeners = new Map<string, Set<Listener>>();
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly url: string,
    private readonly fetchImpl: typeof fetch,
  ) {
    void this.run();
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  close(): void {
    this.readyState = CLOSED;
    if (this.timer) clearTimeout(this.timer);
    this.controller.abort();
  }

  private dispatch(type: string, data?: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ data });
  }

  private async run(): Promise<void> {
    this.controller = new AbortController();
    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        headers: { accept: 'text/event-stream' },
        signal: this.controller.signal,
      });
    } catch {
      this.dropped();
      return;
    }

    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !type.startsWith('text/event-stream') || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      if (this.readyState === CLOSED) return;
      this.readyState = CLOSED;
      this.dispatch('error');
      return;
    }

    if (this.readyState === CLOSED) return;
    this.readyState = OPEN;
    this.dispatch('open');

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          this.frame(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
        }
      }
    } catch {
      // Aborted by close(), or the connection dropped — handled below.
    }
    this.dropped();
  }

  private frame(text: string): void {
    let event = 'message';
    const data: string[] = [];
    for (const line of text.split('\n')) {
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0 && this.readyState === OPEN) this.dispatch(event, data.join('\n'));
  }

  /** The stream ended or never connected: reconnect, as a browser would. */
  private dropped(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CONNECTING;
    this.dispatch('error');
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.readyState !== CLOSED) void this.run();
    }, RECONNECT_MS);
  }
}

export function fetchEventSource(fetchImpl: typeof fetch): EventSourceFactory {
  return (url) => new FetchEventSource(url, fetchImpl);
}
