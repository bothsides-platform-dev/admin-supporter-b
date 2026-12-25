import { pgTable, uuid } from 'drizzle-orm/pg-core';

// Read-side references for deletion checks. DDL and lifecycle belong to bidit.
export const instantRequests = pgTable('instant_requests', {
  id: uuid('id').primaryKey(),
  buyerId: uuid('buyer_id'),
  creator: uuid('creator'),
});
export const instantAttempts = pgTable('instant_attempts', {
  id: uuid('id').primaryKey(),
  pgId: uuid('pg_id'),
  consentBy: uuid('consent_by'),
  selectedBy: uuid('selected_by'),
});
