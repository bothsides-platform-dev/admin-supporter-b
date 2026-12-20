import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { DB } from '@/lib/db';
import {
  adminAuditLogs,
  pgEligibilityPolicies,
  pgMatchingDefaults,
  pgMatchingPolicies,
  pgRecommendationGroups,
  pgRecommendationProducts,
  workspaces,
} from '@/lib/db/schema';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import {
  draftSchema,
  emptyState,
  stateSchema,
  type PgRow,
  type PreviewCatalog,
  type Revision,
} from '@/lib/eligibility-editor';
import { storedMatchingPolicySchema } from '@/lib/pg-matching-policy';
import { signupPartnerKeys, billingPartnerKey } from '@/lib/product-routing';
import { isTestWorkspaceName } from '@/lib/metrics/rules';
import { actionDb } from '@/lib/server/actions/auth/_shared';

export type EligibilityTx = Pick<DB, 'select'>;
const candidates = (p: unknown) => {
  const parsed = storedMatchingPolicySchema.safeParse(p);
  return parsed.success && ['white', 'gray'].includes(parsed.data.risk)
    ? parsed.data.candidates.map((c) => c.pgWorkspaceId)
    : [];
};
export async function eligibilityCatalog(tx: EligibilityTx): Promise<PreviewCatalog> {
  const [products, groups, [fallback], partners] = await Promise.all([
    tx
      .select({
        id: pgRecommendationProducts.id,
        name: pgRecommendationProducts.name,
        groupId: pgRecommendationProducts.groupId,
      })
      .from(pgRecommendationProducts)
      .orderBy(asc(pgRecommendationProducts.name)),
    tx
      .select({
        id: pgRecommendationGroups.id,
        name: pgRecommendationGroups.name,
        policy: pgMatchingPolicies.policy,
      })
      .from(pgRecommendationGroups)
      .leftJoin(pgMatchingPolicies, eq(pgMatchingPolicies.groupId, pgRecommendationGroups.id))
      .orderBy(asc(pgRecommendationGroups.name)),
    tx
      .select({ policy: pgMatchingDefaults.policy })
      .from(pgMatchingDefaults)
      .where(eq(pgMatchingDefaults.id, 'default')),
    tx
      .select({
        id: workspaces.id,
        key: workspaces.canonicalPgKey,
        status: workspaces.status,
        name: workspaces.name,
      })
      .from(workspaces)
      .where(eq(workspaces.type, 'pg')),
  ]);
  const defaults = fallback?.policy.risk === 'gray' ? candidates(fallback.policy) : [];
  return {
    products,
    groups: groups.map(({ id, name, policy }) => ({ id, name, black: policy?.risk === 'black' })),
    candidates: Object.fromEntries(groups.map((g) => [g.id, candidates(g.policy)])),
    defaults,
    missingSignupDefaults: signupPartnerKeys
      .filter(
        (key) =>
          !partners.some(
            (p) =>
              p.key === key &&
              p.status === 'active' &&
              !isTestWorkspaceName(p.name) &&
              defaults.includes(p.id),
          ),
      )
      .map((key) => partners.find((p) => p.key === key)?.name ?? key),
    billing: partners.filter((p) => p.key === billingPartnerKey).map((p) => p.id),
    white: groups.filter((g) => g.policy?.risk === 'white').map((g) => g.id),
    partners: partners.filter((p) => signupPartnerKeys.some((key) => key === p.key)).map((p) => p.id),
  };
}
// Return only lifecycle flags. The actor, reason and snapshots stay behind audit.view.
// A paused rule may subsequently have been republished. Its published version takes precedence.
export async function pausedDrafts(tx: EligibilityTx, pgId?: string) {
  const events = await tx
    .select({
      pgId: adminAuditLogs.entityId,
      ruleId: sql<string | null>`${adminAuditLogs.payloadJson} #>> '{after,draft,rule,id}'`,
    })
    .from(adminAuditLogs)
    .where(
      and(
        eq(adminAuditLogs.entityType, 'pg_eligibility'),
        eq(adminAuditLogs.action, 'pg_eligibility.pause'),
        pgId ? eq(adminAuditLogs.entityId, pgId) : undefined,
      ),
    );
  const ids = new Map<string, Set<string>>();
  for (const event of events) {
    if (!event.ruleId) continue;
    const group = ids.get(event.pgId) ?? new Set<string>();
    group.add(event.ruleId);
    ids.set(event.pgId, group);
  }
  return ids;
}

export async function listEligibility(
  selectedPgId?: string,
): Promise<{ rows: PgRow[]; catalog: PreviewCatalog } | null> {
  await requireAdminPermission('data.view');
  const db = actionDb();
  try {
    const data = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        status: workspaces.status,
        revision: pgEligibilityPolicies.revision,
        // A directory visit never serializes the source documents. The editor
        // only needs other PGs' published projections for preview and conflicts.
        profile: sql`case when ${workspaces.id}::text = ${selectedPgId ?? ''}
          then ${pgEligibilityPolicies.profile} else ${pgEligibilityPolicies.profile} - 'materials' end`,
        drafts: selectedPgId
          ? sql`case when ${workspaces.id}::text = ${selectedPgId}
          then ${pgEligibilityPolicies.drafts} else '[]'::jsonb end`
          : pgEligibilityPolicies.drafts,
        published: pgEligibilityPolicies.published,
      })
      .from(workspaces)
      .leftJoin(pgEligibilityPolicies, eq(pgEligibilityPolicies.pgId, workspaces.id))
      .where(eq(workspaces.type, 'pg'))
      .orderBy(asc(workspaces.name));
    const paused = await pausedDrafts(db, selectedPgId);
    return {
      rows: data.map(({ id, name, status, ...policy }) => ({
        id,
        name,
        status,
        state:
          policy.revision !== null
            ? {
                ...stateSchema.parse(policy),
                pausedIds: [...(paused.get(id) ?? [])].filter(
                  (ruleId) => !policy.published?.some((r) => r.id === ruleId),
                ),
              }
            : emptyState(),
      })),
      catalog: await eligibilityCatalog(db),
    };
  } catch (error) {
    if (
      (error as { cause?: { code?: string } })?.cause?.code === '42P01' ||
      (error as { code?: string })?.code === '42P01'
    )
      return null;
    throw error;
  }
}

export async function eligibilityHistory(pgId: string): Promise<Revision[]> {
  await requireAdminPermission('audit.view');
  const data = await actionDb()
    .select()
    .from(adminAuditLogs)
    .where(and(eq(adminAuditLogs.entityType, 'pg_eligibility'), eq(adminAuditLogs.entityId, pgId)))
    .orderBy(desc(adminAuditLogs.occurredAt))
    .limit(100);
  return data.map((row) => {
    const payload = row.payloadJson;
    const version = draftSchema.safeParse(payload?.after?.draft);
    return {
      id: row.id,
      at: row.occurredAt.toISOString(),
      actor: row.actor,
      action: row.action,
      reason: payload?.reason ?? '',
      version: Number(payload?.after?.revision ?? 0),
      ...(version.success ? { draft: version.data } : {}),
    };
  });
}
