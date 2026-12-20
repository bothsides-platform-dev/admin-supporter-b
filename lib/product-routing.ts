// Shared verbatim by bidit and admin-supporter-b. Only active, visible PGs
// enter this function. Matching fees and private admin notes stay in their apps.
import {
  allowsProduct,
  assessProducts,
  publishedSchema,
  type Catalog,
  type Channel,
  type PgRules,
  type ProductAssessment,
  type ProductFacts,
} from './product-eligibility';

// Keep the admin preview and the buyer's server-side destination registry in sync.
export const signupPartnerKeys = ['tosspayments', 'kcp'] as const;
export const billingPartnerKey = 'tosspayments';

export type ProductPurpose = Channel | 'entry';
export type RoutingCatalog = Catalog & {
  candidates: Record<string, string[]>;
  defaults: string[];
  partners: string[];
};
export type RoutingPg = { pgId: string; published: unknown };
type RouteInput = {
  facts: ProductFacts;
  catalog: RoutingCatalog;
  active: RoutingPg[];
  day: string;
  initialGroupId: string | null;
  purpose: ProductPurpose;
  targetPgId?: string;
};
export class ProductPolicyError extends Error {
  constructor(cause?: unknown) {
    super('PRODUCT_POLICY_UNAVAILABLE', { cause });
  }
}

export function productRoute({
  facts,
  catalog,
  active,
  day,
  initialGroupId,
  purpose,
  targetPgId,
}: RouteInput) {
  const partners = new Set(catalog.partners);
  const entry = purpose === 'entry' || purpose === 'signup';
  const relevant = (pgId: string, channels: Channel[]) => {
    if (purpose === 'billing') return pgId === targetPgId && channels.includes('billing');
    if (purpose === 'instant' && targetPgId && pgId !== targetPgId) return false;
    if (entry) return channels.includes('consult') || (partners.has(pgId) && channels.includes('signup'));
    return (
      channels.includes(purpose) ||
      (purpose === 'instant' && partners.has(pgId) && channels.includes('signup'))
    );
  };
  const checked = (list: PgRules[]) => {
    const result = assessProducts(facts, catalog, list, day);
    if (result.configurationError) throw new ProductPolicyError();
    return result;
  };
  const groupOf = (result: ProductAssessment) =>
    result.consultOnly
      ? null
      : result.groupIds.length === 1
        ? result.groupIds[0]
        : result.names.length
          ? null
          : initialGroupId;
  const considered = new Map<string, PgRules>();
  const seen = new Set<string>();
  let assessment = checked([]);
  let groupId = groupOf(assessment);
  let fallback = false;
  for (;;) {
    const primary = groupId ? (catalog.candidates[groupId] ?? []) : [];
    const pool =
      purpose === 'billing'
        ? targetPgId
          ? [targetPgId]
          : []
        : fallback || !groupId
          ? [...primary, ...catalog.defaults]
          : primary;
    const ids = pool.filter((id) => active.some((p) => p.pgId === id));
    // When an answer changes the industry, its question still supplies evidence.
    // Only the new industry's own candidates can be returned.
    for (const pg of active) {
      if (!ids.includes(pg.pgId) || considered.has(pg.pgId)) continue;
      const parsed = publishedSchema.safeParse(pg.published ?? []);
      if (!parsed.success) throw new ProductPolicyError();
      considered.set(pg.pgId, {
        pgId: pg.pgId,
        rules: parsed.data.filter((r) => relevant(pg.pgId, r.channels)),
      });
    }
    const key = JSON.stringify([groupId, fallback, considered.size]);
    if (seen.has(key)) throw new ProductPolicyError();
    seen.add(key);
    const policies = [...considered.values()];
    const direct = purpose === 'signup' && targetPgId && ids.includes(targetPgId) && !fallback;
    assessment = checked(
      direct
        ? policies
            .filter((p) => p.pgId === targetPgId)
            .map((p) => ({ ...p, rules: p.rules.filter((r) => r.channels.includes('signup')) }))
        : purpose === 'signup'
          ? policies.map((p) =>
              p.pgId === targetPgId
                ? { ...p, rules: p.rules.filter((r) => r.channels.includes('signup')) }
                : p,
            )
          : policies,
    );
    const pending: string[] = [];
    const signupBlocked = new Set<string>();
    if (purpose === 'entry' && assessment.questions.length && !assessment.black) {
      // A condition used only at sign-up must not hold up an available consultation.
      const consult = checked(
        policies.map((p) => ({ ...p, rules: p.rules.filter((r) => r.channels.includes('consult')) })),
      );
      if (!consult.questions.length && !consult.error && !consult.black) {
        for (const p of policies) {
          if (!partners.has(p.pgId)) continue;
          const signup = checked([{ ...p, rules: p.rules.filter((r) => r.channels.includes('signup')) }]);
          if (signup.questions.length) pending.push(p.pgId);
          else if (!allowsProduct(signup, p.pgId, 'signup')) signupBlocked.add(p.pgId);
        }
        assessment = consult;
      }
    }
    const next = groupOf(assessment);
    if (!assessment.black && !assessment.error && !assessment.questions.length && next !== groupId) {
      groupId = next;
      fallback = false;
      continue;
    }
    const signup = ids.filter(
      (id) => partners.has(id) && !signupBlocked.has(id) && allowsProduct(assessment, id, 'signup'),
    );
    const permitted = ids.filter((id) =>
      entry
        ? allowsProduct(assessment, id, 'consult') || signup.includes(id)
        : allowsProduct(assessment, id, purpose, partners.has(id)),
    );
    const candidates = primary.filter((id) => permitted.includes(id));
    const defaults = catalog.defaults.filter((id) => permitted.includes(id));
    if (
      groupId &&
      !fallback &&
      purpose !== 'billing' &&
      purpose !== 'instant' &&
      !assessment.black &&
      !assessment.error &&
      !assessment.questions.length &&
      !candidates.length
    ) {
      fallback = true;
      continue;
    }
    return {
      assessment,
      groupId,
      primary: candidates,
      defaults,
      permitted,
      signup,
      pending,
      selected:
        purpose === 'billing'
          ? permitted
          : candidates.length || purpose === 'instant'
            ? candidates
            : defaults,
    };
  }
}
