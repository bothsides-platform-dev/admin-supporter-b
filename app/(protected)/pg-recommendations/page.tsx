import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { IndustryList, type IndustryListEntry } from '@/components/IndustryList';
import { MccIndustryPicker } from '@/components/MccIndustryPicker';
import { hasPermission } from '@/lib/auth/permissions';
import { requireAdminSession } from '@/lib/auth/admin-session';
import { pgMatchingDefaults, pgMatchingPolicies } from '@/lib/db/schema';
import { storedMatchingPolicySchema } from '@/lib/pg-matching-policy';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import { importMccIndustriesAction } from '@/lib/server/actions/admin/pgRecommendationGroups';
import { listPgRecommendationGroups, listPgRecommendationProducts } from '@/lib/server/queries/admin/pgRecommendations';
import { listSellers } from '@/lib/server/queries/admin/sellers';
import { GroupForm, Notices, PolicyForm } from './_forms';

export const metadata = { title: '업종 관리' };

const HERE = '/pg-recommendations';

export default async function IndustryManagementPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; added?: string; skipped?: string; deleted?: string }>;
}) {
  const session = await requireAdminSession();
  const canEdit = hasPermission(session, 'recommendation.edit');
  const [{ error, saved, added, skipped, deleted }, groups, sellers, products] = await Promise.all([
    searchParams,
    listPgRecommendationGroups(),
    listSellers(),
    listPgRecommendationProducts(),
  ]);
  const policyRows: { groupId: string; policy: unknown }[] = await actionDb().select().from(pgMatchingPolicies);
  const [defaults] = await actionDb().select({ policy: pgMatchingDefaults.policy }).from(pgMatchingDefaults);
  const defaultPolicy = defaults ? storedMatchingPolicySchema.parse(defaults.policy) : undefined;
  const sellerName = new Map(sellers.map(seller => [seller.id, seller.name]));

  const entries: IndustryListEntry[] = groups.map(group => {
    const row = policyRows.find(item => item.groupId === group.id);
    const policy = row ? storedMatchingPolicySchema.parse(row.policy) : undefined;
    return {
      id: group.id,
      name: group.name,
      mccCode: group.mccCode,
      risk: policy?.risk ?? 'unconfigured',
      pgNames: (policy?.candidates ?? []).map(candidate => sellerName.get(candidate.pgWorkspaceId) ?? '삭제된 PG사'),
      productNames: products.filter(product => product.groupId === group.id).map(product => product.name),
    };
  });
  const unlinked = products.filter(product => !product.groupId).length;

  async function importIndustries(form: FormData) {
    'use server';
    const result = await importMccIndustriesAction(actionDb(), form.getAll('mccCodes'));
    if (!result.ok) redirect(`${HERE}?error=${encodeURIComponent(result.error)}`);
    redirect(`${HERE}?saved=1&added=${result.added}&skipped=${result.skipped}`);
  }

  return (
    <div className="max-w-5xl space-y-6">
      <AdminPageHeader title="업종 관리" description="업종마다 접수 기준과 추천할 PG사, 그 업종에 속한 판매 상품을 정해요. 구매사가 판매 상품을 고르면 연결된 업종의 추천 PG를 안내해요. 확인된 입점 조건과 요율만 등록해주세요.">
        <Link href="/pg-recommendations/restrictions" className="rounded border border-outline-variant px-4 py-2 text-label-small hover:bg-surface-container">PG사별 입점 불가 항목</Link>
        <Link href="/pg-recommendations/products" className="rounded border border-outline-variant px-4 py-2 text-label-small hover:bg-surface-container">상품 관리</Link>
        <Link href="/pg-recommendations/toss-categories" className="rounded border border-outline-variant px-4 py-2 text-label-small hover:bg-surface-container">토스 상품 분류</Link>
      </AdminPageHeader>

      <Notices error={error} saved={saved} savedMessage={
        added !== undefined ? `업종 ${Number(added) || 0}개를 등록했어요. ${Number(skipped) || 0}개는 이미 등록되어 건너뛰었어요.`
          : deleted ? '업종을 삭제했어요. 이 업종에 속했던 상품은 연결 없는 상품으로 남아요.' : '저장했어요.'} />
      {!canEdit && <p className="text-body-small text-on-surface-variant">조회 전용입니다. 변경은 수수료 담당자에게 요청해 주세요.</p>}

      <section className="space-y-3">
        <h2 className="text-title-small font-semibold">업종 ({groups.length}개)</h2>
        <p className="text-body-small text-on-surface-variant">
          업종을 누르면 추천 PG와 소속 상품을 정할 수 있어요. 판매 상품 <span className="md-numeric">{products.length}</span>개 중 <span className="md-numeric">{unlinked}</span>개는 연결된 업종이 없어 기본 추천 PG로 안내해요.
        </p>
        {groups.length === 0
          ? <p className="rounded border border-outline-variant px-4 py-8 text-center text-body-small text-on-surface-variant">등록된 업종이 없어요. 아래에서 업종을 등록해주세요.</p>
          : <IndustryList entries={entries} />}
      </section>

      {canEdit && <section className="space-y-3">
        <h2 className="text-title-small font-semibold">업종 추가</h2>
        <div className="rounded border border-outline-variant p-4"><GroupForm returnTo={HERE} /></div>
        <details className="rounded border border-outline-variant p-4">
          <summary className="cursor-pointer text-body-small">표준 업종에서 골라 한꺼번에 등록하기</summary>
          <div className="mt-3"><MccIndustryPicker action={importIndustries} registered={groups} /></div>
        </details>
      </section>}

      <section className="space-y-3">
        <h2 className="text-title-small font-semibold">기본 추천 PG</h2>
        <p className="text-body-small text-on-surface-variant">업종에 추천 PG가 없거나, 연결된 업종이 없는 상품·직접 입력한 상품이면 아래 PG사를 추천해요. 접수 불가 업종은 제외하고, 이전에 상담한 PG사는 다시 추천하지 않아요. 구매사가 한 곳을 골라 상담을 요청해요.</p>
        {!defaults && <p role="status" className="text-body-small text-error">기본 추천 PG를 먼저 설정해주세요. 미설정 상태에서는 업종별 후보가 없는 상담을 접수할 수 없어요.</p>}
        <details open={!defaults} className="rounded border border-outline-variant p-4">
          <summary className="cursor-pointer text-body-small">
            {defaultPolicy?.candidates.length ? `추천 중: ${defaultPolicy.candidates.map(candidate => sellerName.get(candidate.pgWorkspaceId) ?? '삭제된 PG사').join(' → ')}` : '기본 추천 PG 설정하기'}
          </summary>
          <fieldset disabled={!canEdit} className="mt-3 disabled:opacity-75">
            <PolicyForm sellers={sellers} policy={defaultPolicy} returnTo={HERE} />
          </fieldset>
        </details>
      </section>
    </div>
  );
}
