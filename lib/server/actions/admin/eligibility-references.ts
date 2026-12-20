import { sql } from 'drizzle-orm';
import type { DB } from '@/lib/db';
import { pgEligibilityPolicies } from '@/lib/db/schema';
import { kstDay } from '@/lib/product-eligibility';

// The JSON policy cannot have a foreign key. Lock before reading the catalog
// or its references so publication and a destructive edit cannot pass together.
export async function lockEligibilityCatalog(tx: Pick<DB, 'execute'>) {
  await tx.execute(sql`select pg_advisory_xact_lock(7341,20261220)`);
}

export async function isEligibilityReference(
  tx: Pick<DB, 'select'>,
  target: 'product' | 'industry',
  id: string,
) {
  const today = kstDay();
  const policies = await tx.select({ rules: pgEligibilityPolicies.published }).from(pgEligibilityPolicies);
  return policies.some(({ rules }) =>
    rules.some((rule) => {
      if (rule.ends && rule.ends < today) return false;
      return (
        (rule.target === target && rule.targetId === id) ||
        (target === 'product' && rule.question?.choices.some((choice) => choice.productId === id))
      );
    }),
  );
}
