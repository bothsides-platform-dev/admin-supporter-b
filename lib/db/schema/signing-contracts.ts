import { pgTable, uuid } from 'drizzle-orm/pg-core';

// bidit owns the signing lifecycle. Follow-ups reference a specific contract round;
// deletion checks read who and what each contract belongs to.
export const signingContracts = pgTable('signing_contracts', {
  id: uuid('id').primaryKey(),
  rfpId: uuid('rfp_id'),
  createdBy: uuid('created_by'),
  claimedForSendBy: uuid('claimed_for_send_by'),
});
export const signingParticipants = pgTable('signing_participants', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id'),
});
export const contractArchives = pgTable('contract_archives', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id'),
  createdBy: uuid('created_by'),
});
