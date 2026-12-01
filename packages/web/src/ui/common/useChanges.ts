/**
 * useChanges — keep a screen live (UI-5, `UI-RECONCILIATION.md` X6).
 *
 * Opens `services.changes` while `subject` is set and hands every signal to
 * `onSignal`; closes it on unmount or when `subject` goes back to `null`. This
 * is what replaced `PairingContext` as the owner of the connection, and it is a
 * hook rather than a provider on purpose:
 *
 *   - **Only two screens listen** — the customer's card and the counter — and
 *     never both at once on one device.
 *   - **A stream needs a session**, and those two screens are the ones that know
 *     one exists: the card once its first load has bound this phone to it, the
 *     counter behind the staff guard. An app-level owner would have to work that
 *     out again, or open streams the server refuses.
 *
 * `subject` is a lifetime key, not a request: the server derives what a stream
 * hears from the session, so the id never leaves the device. It exists so a
 * screen that starts showing a different card, or a different account, gets a
 * fresh stream — and a fresh `resync` — rather than one opened for the last.
 *
 * `onSignal` is read through a ref, so a screen can pass a closure over its
 * current state without reopening the stream on every render.
 */

import { useEffect, useRef } from 'react';
import type { ChangeSignal } from '../../services/changes';
import { useServices } from './ServicesContext';

export function useChanges(
  subject: string | null | undefined,
  onSignal: (signal: ChangeSignal) => void,
): void {
  const { changes } = useServices();
  const handler = useRef(onSignal);
  handler.current = onSignal;

  useEffect(() => {
    if (!subject) return undefined;
    return changes.open((signal) => handler.current(signal));
  }, [changes, subject]);
}
