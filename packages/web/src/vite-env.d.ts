/// <reference types="vite/client" />

/**
 * The build-time variables the SPA reads (register X5; `.env.example` says what
 * each is for). The adapter flags that used to be here went with Phase 6.
 */
interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
  readonly VITE_BASE?: string;
  readonly VITE_GOOGLE_PLACE_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
