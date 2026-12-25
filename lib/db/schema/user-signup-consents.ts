import { pgTable, uuid } from 'drizzle-orm/pg-core';

// Read-side reference for deletion checks. DDL belongs to bidit; rows go with the user.
export const userSignupConsents = pgTable('user_signup_consents', {
  userId: uuid('user_id').primaryKey(),
});
