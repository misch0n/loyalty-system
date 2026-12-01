/**
 * A `services.changes` stand-in for screen tests (UI-5).
 *
 * Screens are tested at the services level (`CLAUDE.md`), so a screen's
 * liveness is driven by emitting the signals the real feed would produce —
 * `change` and `resync` — into whichever streams the screen has open.
 */

import { vi } from 'vitest';
import type {
  ChangeFeed,
  ChangeListener,
  ChangeReason,
  ChangeScope,
  ChangeSignal,
} from '../../src/services/changes';

export interface FakeChanges extends ChangeFeed {
  open: ReturnType<typeof vi.fn<(listener: ChangeListener) => () => void>>;
  /** Streams the screen has open right now. */
  readonly openCount: number;
  emit(signal: ChangeSignal): void;
  change(reason: ChangeReason, id?: string, scope?: ChangeScope): void;
  resync(): void;
}

export function fakeChanges(): FakeChanges {
  const listeners = new Set<ChangeListener>();
  const emit = (signal: ChangeSignal) => {
    for (const listener of [...listeners]) listener(signal);
  };
  return {
    open: vi.fn((listener: ChangeListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    get openCount() {
      return listeners.size;
    },
    emit,
    change: (reason, id = 'c1', scope = reason === 'activity' ? 'staff' : 'customer') =>
      emit({ type: 'change', change: { scope, id, reason } }),
    resync: () => emit({ type: 'resync' }),
  };
}
