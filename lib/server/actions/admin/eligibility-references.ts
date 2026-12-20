import { sql } from 'drizzle-orm';
import type { DB } from '@/lib/db';
import { pgEligibilityPolicies } from '@/lib/db/schema';
import { kstDay } from '@/lib/product-eligibility';

// The JSON policy cannot have a foreign key. Lock before reading the catalog
// or its references so publication and a destructive edit cannot pass together.
export async function lockEligibilityCatalog(tx: Pick<DB, 'execute'>) {
  await tx.execute(sql`select pg_advisory_xact_lock(7341,20261220)`);
}

// A move affects the product, its previous industry, and its new industry.
// Check the entire changed set in one pass, including scheduled rules and linked choices.
export async function hasEligibilityReferences(
  tx: Pick<DB, 'select'>,
  { products = [], industries = [] }: { products?: string[]; industries?: (string | null)[] },
) {
  const productIds = new Set(products);
  const industryIds = new Set(industries.filter((id) => id !== null));
  if (!productIds.size && !industryIds.size) return false;
  // The admin can ship before the buyer migration. Only a missing table means
  // there are no references. A failed read must still abort the edit.
  const [table] = await tx
    .select({ missing: sql<boolean>`policy_table.oid is null` })
    .from(sql`pg_catalog.to_regclass('pg_eligibility_policies') as policy_table(oid)`);
  if (table?.missing === true) return false;

  const today = kstDay();
  const policies = await tx.select({ rules: pgEligibilityPolicies.published }).from(pgEligibilityPolicies);
  return policies.some(({ rules }) =>
    rules.some((rule) => {
      if (rule.ends && rule.ends < today) return false;
      return (
        (rule.target === 'industry' && !!rule.targetId && industryIds.has(rule.targetId)) ||
        (rule.target === 'product' && !!rule.targetId && productIds.has(rule.targetId)) ||
        rule.question?.choices.some((choice) => !!choice.productId && productIds.has(choice.productId))
      );
    }),
  );
}
