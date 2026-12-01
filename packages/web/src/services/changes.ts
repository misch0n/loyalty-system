/**
 * The change stream's vocabulary, as the UI may name it (UI-5,
 * `UI-RECONCILIATION.md` X6).
 *
 * Screens talk to services, never to adapters (`CLAUDE.md`); this re-export is
 * how a screen names a {@link ChangeSignal} from `services.changes` without
 * importing from `adapters/` — the same arrangement `errors.ts` makes for
 * `ApiError`.
 */

export type {
  Change,
  ChangeFeed,
  ChangeListener,
  ChangeReason,
  ChangeScope,
  ChangeSignal,
} from '../adapters/http/ChangeFeed';
