// Shared helpers for server actions and queries: DB handle, main-app origin, Postgres error check.
import { db as prodDb } from '@/lib/db/index';
import type { DB } from '@/lib/db/index';

export function actionDb(): DB {
  return prodDb;
}

// User-facing app origin — for email links pointing to the MAIN app
// (login, signup). Set PUBLIC_APP_URL=https://support-b.com in .env.production.
export function appBaseUrl(): string {
  return (
    process.env.PUBLIC_APP_URL ??
    process.env.NEXT_PUBLIC_BASE_URL ??
    'http://localhost:3000'
  );
}

// Postgres unique-violation (23505) detector that works in BOTH runtimes:
// postgres-js (prod) exposes `.code` directly; pglite (tests) nests it under
// `.cause.code`. Use this so a duplicate-key catch maps to a friendly error
// while genuinely unexpected DB errors are re-thrown (→ onRequestError/Sentry).
export function isUniqueViolation(err: unknown): boolean {
  const direct = (err as { code?: unknown } | null)?.code;
  const nested = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return direct === '23505' || nested === '23505';
}
