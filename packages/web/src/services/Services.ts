/**
 * Composition root.
 *
 * The ONLY place that names concrete adapters. Phase 6 left it with very little
 * to decide: the triage deleted the wallet and transport seams, and retiring the
 * IndexedDB prototype left one store. Five seams became three, and each of the
 * three now has one implementation.
 *
 *   - `DataStore`     → `ApiStore` (the Fastify API). There is no other.
 *   - `Mailer`        → `NoopMailer`. **The routes send the mail now** — the
 *                       welcome mail from `POST /customers`, the
 *                       reward-available one from the commit — so a client-side
 *                       mailer here would mean every customer got each one
 *                       twice. `EmailJsMailer` is gone; it shipped its provider
 *                       credential in the bundle, where anyone could drive it.
 *   - `IdentityStore` → `ServerIdentityStore` (`/me`). The device is bound by
 *                       an HttpOnly cookie the server sets, the recognition
 *                       that survives iOS ITP; `LocalStorageIdentityStore` is
 *                       gone (UI-3, `UI-RECONCILIATION.md` C6).
 *
 * `ApiStore` sits on one `ApiClient`, which is also exposed — as its subscribe
 * half only — as `connection`: the global handlers listen there for a session
 * that ended and for the server going away (`UI-RECONCILIATION.md` X2). The
 * services that need a route the port does not carry — sign-in, recovery,
 * alerts — and the identity adapter get the same client, so those calls share
 * its cookies, its CSRF header and its one typed failure.
 *
 * No service writes an audit row or sends mail: the routes do both, from the
 * session (UI-2, `UI-RECONCILIATION.md` P7).
 *
 * **Liveness (UI-5, X6).** `changes` is the `GET /events` stream
 * (`EventSourceChangeFeed`): a signal that something changed, after which a
 * screen re-reads. Those re-reads go through `background` — the same reads on
 * {@link ApiClient.background}, whose failures stay silent unless the session
 * ended (X2), because nobody asked for them. It carries only the reads the live
 * screens make, so a write can never be made quietly by mistake.
 *
 * `options` exists for the test harness, which drives the real server from Node
 * and so needs its own `fetch` (a cookie jar), its own CSRF reader and — Node
 * having no `EventSource` — its own stream.
 */

import type { DataStore } from '@cafe/shared/ports/DataStore';
import type { Mailer } from '@cafe/shared/ports/Mailer';
import type { IdentityStore } from '@cafe/shared/ports/IdentityStore';
import { apiBaseUrl } from '../config/env';
import { ApiClient, type ApiClientOptions, type ApiEvents } from '../adapters/http/ApiClient';
import {
  EventSourceChangeFeed,
  type ChangeFeed,
  type EventSourceFactory,
} from '../adapters/http/ChangeFeed';
import { ApiStore } from '../adapters/storage/ApiStore';
import { NoopMailer } from '../adapters/email/NoopMailer';
import { ServerIdentityStore } from '../adapters/identity/ServerIdentityStore';

import { AuditService } from './AuditService';
import { ConfigService } from './ConfigService';
import { StaffService } from './StaffService';
import { CustomerService } from './CustomerService';
import { LoyaltyService } from './LoyaltyService';
import { RecoveryService } from './RecoveryService';

/**
 * The re-reads a change signal triggers, and nothing else — each one quiet
 * (see the file comment). Named for the screen that needs it: the card reads its
 * state and, when that fails, which card this device is; the counter reads its
 * own last hour and the names in it.
 */
export interface BackgroundReads {
  loyalty: Pick<LoyaltyService, 'getState'>;
  identity: Pick<IdentityStore, 'get'>;
  audit: Pick<AuditService, 'list'>;
  customers: Pick<CustomerService, 'getById'>;
}

export interface Services {
  store: DataStore;
  /** What the API client saw — for the global session and connectivity handlers. */
  connection: ApiEvents;
  /** The `GET /events` stream (UI-5). */
  changes: ChangeFeed;
  /** Reads for a change signal's re-read; their failures stay silent (X2). */
  background: BackgroundReads;
  mailer: Mailer;
  identity: IdentityStore;
  audit: AuditService;
  config: ConfigService;
  staff: StaffService;
  customers: CustomerService;
  loyalty: LoyaltyService;
  recovery: RecoveryService;
}

export interface ServicesOptions extends ApiClientOptions {
  /** Node has no `EventSource`; the live harness supplies one over its cookie jar. */
  eventSource?: EventSourceFactory;
}

export async function createServices(
  options: ServicesOptions = { baseUrl: apiBaseUrl },
): Promise<Services> {
  const { eventSource, ...clientOptions } = options;
  const api = new ApiClient(clientOptions);
  const store: DataStore = new ApiStore(api);
  const quiet = api.background();
  const quietStore: DataStore = new ApiStore(quiet);

  return {
    store,
    connection: api,
    changes: new EventSourceChangeFeed({ baseUrl: clientOptions.baseUrl, eventSource }),
    background: {
      loyalty: new LoyaltyService(quietStore, quiet),
      identity: new ServerIdentityStore(quiet),
      audit: new AuditService(quietStore),
      customers: new CustomerService(quietStore),
    },
    mailer: new NoopMailer() satisfies Mailer,
    identity: new ServerIdentityStore(api) satisfies IdentityStore,
    audit: new AuditService(store),
    config: new ConfigService(store),
    staff: new StaffService(store, api),
    customers: new CustomerService(store),
    loyalty: new LoyaltyService(store, api),
    recovery: new RecoveryService(api),
  };
}
