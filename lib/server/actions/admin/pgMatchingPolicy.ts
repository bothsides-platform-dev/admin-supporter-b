'use server';

import { validReferences } from '@/lib/pg-customer-directory';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { pgMatchingDefaults, pgMatchingPolicies, pgRecommendationGroups, workspaces, adminAuditLogs } from '@/lib/db/schema';
import { matchingPolicySchema } from '@/lib/pg-matching-policy';

// 구버전 구매사 앱은 알 수 없는 후보 필드가 있으면 추천 정책 전체를 거부한다.
async function canSaveReferences(candidates: { customerNames?: string[] }[]) {
  if (!candidates.some(candidate => candidate.customerNames)) return true;
  try {
    const origin = process.env.PUBLIC_APP_URL ?? 'https://support-b.com';
    const response = await fetch(new URL('/images/pg-customers/policy-v1.json', origin), {
      cache: 'no-store', signal: AbortSignal.timeout(3000),
    });
    return response.ok && (await response.json()).customerNames === true;
  } catch {
    return false;
  }
}

const Input = z.object({ groupId: z.string().uuid(), policy: matchingPolicySchema }).strict();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

export async function savePgMatchingDefaultsAction(db: DB, input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireAdminPermission('recommendation.edit');
  const parsed = matchingPolicySchema.safeParse(input);
  if (!parsed.success || parsed.data.risk !== 'gray' || parsed.data.candidates.length === 0) return { ok: false, error: 'INVALID_INPUT' };
  const policy = parsed.data;
  if (!await canSaveReferences(policy.candidates)) return { ok: false, error: 'REFERENCES_NOT_READY' };
  const result = await db.transaction(async (tx: DB) => {
    const ids = policy.candidates.map(c => c.pgWorkspaceId);
    const pgs = await tx.select({ id: workspaces.id, name: workspaces.name, type: workspaces.type, status: workspaces.status }).from(workspaces).where(inArray(workspaces.id, ids));
    if (pgs.length !== ids.length || pgs.some((p: { type: string; status: string }) => p.type !== 'pg' || p.status !== 'active')) return { ok: false as const, error: 'PG_WORKSPACE_REQUIRED' };
    if (!validReferences(policy.candidates, pgs)) return { ok: false as const, error: 'INVALID_REFERENCES' };
    await tx.insert(pgMatchingDefaults).values({ id: 'default', policy }).onConflictDoUpdate({ target: pgMatchingDefaults.id, set: { policy, updatedAt: new Date() } });
    await tx.insert(adminAuditLogs).values({ actor: session.adminId, action: 'pg_matching.defaults_save', entityType: 'pg_matching_defaults', entityId: '00000000-0000-4000-8000-000000000000', payloadJson: { after: policy } });
    return { ok: true as const };
  });
  if (result.ok) revalidatePath('/pg-recommendations');
  return result;
}

export async function savePgMatchingPolicyAction(db: DB, input: z.input<typeof Input>): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireAdminPermission('recommendation.edit');
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'INVALID_INPUT' };
  const { groupId, policy } = parsed.data;
  if (!await canSaveReferences(policy.candidates)) return { ok: false, error: 'REFERENCES_NOT_READY' };
  const result = await db.transaction(async (tx: DB) => {
    const [group] = await tx.select({ id: pgRecommendationGroups.id }).from(pgRecommendationGroups).where(eq(pgRecommendationGroups.id, groupId)).for('update');
    if (!group) return { ok: false as const, error: 'GROUP_NOT_FOUND' };
    const ids = policy.candidates.map(c => c.pgWorkspaceId);
    const pgs = ids.length ? await tx.select({ id: workspaces.id, name: workspaces.name, type: workspaces.type }).from(workspaces).where(inArray(workspaces.id, ids)) : [];
    if (pgs.length !== ids.length || pgs.some((p: { type: string }) => p.type !== 'pg')) return { ok: false as const, error: 'PG_WORKSPACE_REQUIRED' };
    if (!validReferences(policy.candidates, pgs)) return { ok: false as const, error: 'INVALID_REFERENCES' };
    const [before] = await tx.select({ policy: pgMatchingPolicies.policy }).from(pgMatchingPolicies).where(eq(pgMatchingPolicies.groupId, groupId));
    await tx.insert(pgMatchingPolicies).values({ groupId, policy }).onConflictDoUpdate({ target: pgMatchingPolicies.groupId, set: { policy, updatedAt: new Date() } });
    await tx.insert(adminAuditLogs).values({ actor: session.adminId, action: 'pg_matching.policy_save', entityType: 'pg_recommendation_group', entityId: groupId, payloadJson: { before: before?.policy ?? {}, after: policy } });
    return { ok: true as const };
  });
  if (result.ok) revalidatePath('/pg-recommendations');
  return result;
}
