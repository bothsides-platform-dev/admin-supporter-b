import { integer, jsonb, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';
import { workspaces } from './workspaces';
import type { EligibilityRule } from '@/lib/product-eligibility';

// DDL owned by bidit. Buyer queries select only the published projection.
export const pgEligibilityPolicies = pgTable('pg_eligibility_policies', {
  pgId: uuid('pg_id')
    .primaryKey()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull().default(0),
  profile: jsonb('profile').notNull().default({}),
  drafts: jsonb('drafts').notNull().default([]),
  pausedIds: uuid('paused_ids').array().notNull().default([]),
  published: jsonb('published').$type<EligibilityRule[]>().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
