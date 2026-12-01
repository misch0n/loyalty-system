/**
 * useQuietRetry — one silent second try for a background re-read (UI-5, X2).
 *
 * A re-read a change signal triggered fails silently: nobody asked for it, so
 * nobody is told. But silent must not mean "given up" — a customer at the
 * counter whose re-read hit a one-off 5xx would never see the stamp land while
 * the stream stays open. So a failed re-read is tried once more, a few seconds
 * later, and still silently. A newer re-read cancels the pending one; so does
 * unmounting.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';

export const QUIET_RETRY_MS = 5_000;

export interface QuietRetry {
  /** Runs `again` after the delay, replacing any try already pending. */
  schedule(again: () => void): void;
  cancel(): void;
}

export function useQuietRetry(delayMs = QUIET_RETRY_MS): QuietRetry {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const schedule = useCallback(
    (again: () => void) => {
      cancel();
      timer.current = setTimeout(() => {
        timer.current = null;
        again();
      }, delayMs);
    },
    [cancel, delayMs],
  );

  useEffect(() => cancel, [cancel]);

  // Stable, so a screen can list it as an effect dependency.
  return useMemo(() => ({ schedule, cancel }), [schedule, cancel]);
}
