import { isTestWorkspaceName } from './metrics/rules';
import { sampleFacts, type PgRow, type PreviewCatalog } from './eligibility-editor';
import {
  assessProducts,
  type PgRules,
  type ProductFacts,
  type PurchaserQuestion,
} from './product-eligibility';
import { productRoute, type ProductPurpose } from './product-routing';

type PreviewInput = {
  rows: PgRow[];
  catalog: PreviewCatalog;
  pgId: string;
  facts: ProductFacts;
  day: string;
  policies: PgRules[];
};

/** Reuse the buyer decision on the public set of PGs for a new contract.
 * Fees, the application URL and other instant underwriting are checked by bidit. */
export function previewRoutes({ rows, catalog, pgId, facts: input, day, policies }: PreviewInput) {
  const facts = sampleFacts(catalog, input);
  const available = rows.filter((row) => row.status === 'active' && !isTestWorkspaceName(row.name));
  const active = available.map((row) => ({
    pgId: row.id,
    published: policies.find((p) => p.pgId === row.id)?.rules ?? [],
  }));
  const billing = catalog.billing.filter((id) => active.some((p) => p.pgId === id));
  const name = (id: string) => available.find((row) => row.id === id)?.name;
  const questions = new Map<string, PurchaserQuestion>();
  // A new offer considers all candidates. A previously issued offer
  // is checked again for its own PG when the buyer opens its link.
  type Stage = ProductPurpose | 'instantRecheck';
  const results = new Map<Stage, ReturnType<typeof productRoute>>();
  const summary = (stage: Stage) => {
    const purpose = stage === 'instantRecheck' ? 'instant' : stage;
    if (purpose === 'billing' && (billing.length !== 1 || billing[0] !== pgId)) return '연결 대상 아님';
    if (purpose === 'signup' && !catalog.partners.includes(pgId)) return '제휴 대상 아님';
    if (!name(pgId) && purpose !== 'entry') return '노출 대상 아님';
    try {
      const result = productRoute({
        active,
        catalog,
        facts,
        day,
        purpose,
        initialGroupId: facts.industryGroupId ?? null,
        targetPgId:
          stage === 'instantRecheck' || purpose === 'billing' || purpose === 'signup' ? pgId : undefined,
      });
      results.set(stage, result);
      const a = result.assessment;
      if (a.black) return '전체 접수 불가';
      if (a.error) return a.error;
      if (a.questions.length) {
        for (const q of a.questions) questions.set(q.id, q);
        return '답변 확인 필요';
      }
      if (purpose === 'entry')
        return (
          (result.primary.length ? '업종 후보 ' : '기본 후보 ') +
          (result.selected.map(name).join(', ') || '없음') +
          (a.consultOnly ? ' · 상담만 가능' : '')
        );
      if (a.consultOnly && purpose !== 'consult') return '상담만 가능';
      if (purpose === 'instant' && (!result.groupId || !catalog.white.includes(result.groupId)))
        return '업종 대상 아님';
      return result.selected.includes(pgId) && (purpose !== 'signup' || result.signup.includes(pgId))
        ? '후보 유지'
        : '후보 제외';
    } catch {
      return '규칙 연결 확인 필요';
    }
  };
  const entry = summary('entry');
  const channels = {
    consult: summary('consult'),
    instant: summary('instant'),
    signup: summary('signup'),
    billing: summary('billing'),
  };
  const instantRecheck = summary('instantRecheck');
  const evidence = new Map<string, string>();
  const checks = [...results.values()].map(({ assessment }) => ({ assessment, individual: false }));
  // The actual result above always respects Black. Operators also need to see
  // overlapping PG restrictions that would survive a future industry change.
  if (checks.some(({ assessment }) => assessment.black)) {
    const individual = assessProducts(
      facts,
      {
        ...catalog,
        groups: catalog.groups.map((g) => ({ ...g, black: false })),
      },
      policies.filter((p) => p.pgId === pgId),
      day,
    );
    checks.push({ assessment: individual, individual: true });
  }
  for (const { assessment, individual } of checks)
    for (const item of assessment.evidence) {
      if (item.pgId !== pgId) continue;
      const rule = policies
        .find((p) => p.pgId === pgId)
        ?.rules.find((r) => r.id === item.ruleId && r.revision === item.revision);
      const excluded = assessment.blocked.some((b) => b.pgId === pgId && b.ruleId === item.ruleId);
      const words = item.expressions.length ? ' · 표현 ' + item.expressions.join(', ') : '';
      const exceptions = item.exceptions.length ? ' · 예외 ' + item.exceptions.join(', ') : '';
      evidence.set(
        item.ruleId,
        (rule?.title ?? '항목') +
          ' · ' +
          (individual ? '개별 규칙만 보면 ' : '') +
          (excluded ? '제외' : item.applied ? '조건 미해당' : '예외') +
          words +
          exceptions,
      );
    }
  return {
    entry,
    channels,
    instantRecheck,
    questions: [...questions.values()],
    evidence: [...evidence.values()],
  };
}
