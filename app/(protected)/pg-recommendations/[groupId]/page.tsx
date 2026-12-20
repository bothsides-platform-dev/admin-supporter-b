import { cache } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { ConfirmButton } from '@/components/ConfirmButton';
import { requireAdminSession } from '@/lib/auth/admin-session';
import { hasPermission } from '@/lib/auth/permissions';
import { pgMatchingPolicies } from '@/lib/db/schema';
import { industryDisplay } from '@/lib/industry-display';
import { storedMatchingPolicySchema } from '@/lib/pg-matching-policy';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import { deletePgRecommendationGroupAction } from '@/lib/server/actions/admin/pgRecommendationGroups';
import { setPgRecommendationGroupProductsAction } from '@/lib/server/actions/admin/pgRecommendationProducts';
import { listPgRecommendationGroups, listPgRecommendationProducts } from '@/lib/server/queries/admin/pgRecommendations';
import { listSellers } from '@/lib/server/queries/admin/sellers';
import { GroupForm, Notices, PolicyForm, RISK_LABELS, primaryButtonClass } from '../_forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// generateMetadata 와 본문이 같은 조회를 한 번만 하도록 요청 단위로 캐시한다.
const loadGroups = cache(() => listPgRecommendationGroups());

export async function generateMetadata({ params }: { params: Promise<{ groupId: string }> }): Promise<Metadata> {
  const { groupId } = await params;
  const group = UUID.test(groupId) ? (await loadGroups()).find(item => item.id === groupId) : undefined;
  return { title: group ? industryDisplay(group).displayName : '업종 관리' };
}

export default async function IndustryDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const session = await requireAdminSession();
  const canEdit = hasPermission(session, 'recommendation.edit');
  const { groupId } = await params;
  if (!UUID.test(groupId)) notFound();
  const [{ error, saved }, groups, sellers, products] = await Promise.all([
    searchParams,
    loadGroups(),
    listSellers(),
    listPgRecommendationProducts(),
  ]);
  const group = groups.find(item => item.id === groupId);
  if (!group) notFound();
  const [policyRow]: { policy: unknown }[] = await actionDb().select({ policy: pgMatchingPolicies.policy }).from(pgMatchingPolicies).where(eq(pgMatchingPolicies.groupId, groupId));
  const policy = policyRow ? storedMatchingPolicySchema.parse(policyRow.policy) : undefined;
  const display = industryDisplay(group);
  const here = `/pg-recommendations/${groupId}`;
  const groupName = new Map(groups.map(item => [item.id, industryDisplay(item).displayName]));
  const categories = [...new Set(products.map(product => product.category))];
  const linkedCount = products.filter(product => product.groupId === groupId).length;

  async function saveProducts(form: FormData) {
    'use server';
    const result = await setPgRecommendationGroupProductsAction(actionDb(), {
      groupId,
      productIds: form.getAll('productIds').filter((value): value is string => typeof value === 'string'),
    });
    if (!result.ok) redirect(`${here}?error=${encodeURIComponent(result.error)}`);
    redirect(`${here}?saved=1`);
  }
  async function remove() {
    'use server';
    const result = await deletePgRecommendationGroupAction(actionDb(), groupId);
    if (!result.ok) redirect(`${here}?error=${encodeURIComponent(result.error)}`);
    redirect('/pg-recommendations?saved=1&deleted=1');
  }

  return (
    <div className="max-w-5xl space-y-6">
      <AdminPageHeader
        title={display.displayName}
        breadcrumbs={[{ label: '업종 관리', href: '/pg-recommendations' }]}
        badges={<span className={`rounded border px-2 py-0.5 text-label-small ${policy?.risk === 'black' ? 'border-error text-error' : 'border-outline-variant'}`}>{RISK_LABELS[policy?.risk ?? 'unconfigured']}</span>}
        description={display.examples || undefined}>
        <Link className="text-primary hover:underline" href={'/pg-recommendations/restrictions?view=products&q='+encodeURIComponent(group.name)}>이 업종의 PG사별 불가 항목을 확인해요</Link>
      </AdminPageHeader>
      <Notices error={error} saved={saved} restrictionNames={[group.name]} />
      {!canEdit && <p className="text-body-small text-on-surface-variant">조회 전용입니다. 변경은 수수료 담당자에게 요청해 주세요.</p>}

      <fieldset disabled={!canEdit} className="space-y-6 disabled:opacity-75">
        <section className="space-y-3 rounded border border-outline-variant p-4">
          <h2 className="text-title-small font-semibold">업종 정보</h2>
          <GroupForm group={group} returnTo={here} />
          {group.mccCode && <details className="text-body-small text-on-surface-variant"><summary className="cursor-pointer">분류 정보</summary><p>상담용 MCC <span className="md-numeric">{group.mccCode}</span>, {group.mccVersion}</p></details>}
        </section>

        <section className="space-y-3 rounded border border-outline-variant p-4">
          <h2 className="text-title-small font-semibold">접수 기준과 추천 PG</h2>
          <p className="text-body-small text-on-surface-variant">이 업종의 구매사에게 어떤 PG사를 어떤 순서로 추천할지 정해요. 같은 PG사를 여러 업종에서 추천할 수 있어요.</p>
          <PolicyForm groupId={groupId} industry={group.name} sellers={sellers} policy={policy} returnTo={here} />
        </section>

        <section className="space-y-3 rounded border border-outline-variant p-4">
          <h2 className="text-title-small font-semibold">이 업종의 판매 상품 ({linkedCount}개)</h2>
          <p className="text-body-small text-on-surface-variant">
            구매사가 여기서 선택한 상품을 고르면 이 업종의 접수 기준과 추천 PG를 적용해요. 다른 업종에 속한 상품을 선택하면 이 업종으로 옮겨요. 상품의 이름·분류·검색어는 <Link href="/pg-recommendations/products" className="text-primary hover:underline">상품 관리</Link>에서 고쳐요.
          </p>
          {products.length === 0
            ? <p className="text-body-small text-on-surface-variant">등록된 판매 상품이 없어요. 상품 관리에서 상품을 먼저 등록해주세요.</p>
            : <form action={saveProducts} className="space-y-4">
              {categories.map(category => {
                const items = products.filter(product => product.category === category);
                const linked = items.filter(product => product.groupId === groupId).length;
                return <details key={category} open={linked > 0} className="rounded border border-outline-variant p-3">
                  <summary className="cursor-pointer text-body-small">{category} <span className="text-on-surface-variant">— 선택 <span className="md-numeric">{linked}</span> / <span className="md-numeric">{items.length}</span></span></summary>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {items.map(product => {
                      const other = product.groupId && product.groupId !== groupId ? groupName.get(product.groupId) : undefined;
                      return <label key={product.id} className="flex items-start gap-2 text-body-small">
                        <input type="checkbox" name="productIds" value={product.id} defaultChecked={product.groupId === groupId} className="mt-1" />
                        <span>{product.name}
                          {product.examples && <span className="block text-on-surface-variant">{product.examples}</span>}
                          {other && <span className="block text-on-surface-variant">지금은 ‘{other}’ 업종</span>}
                        </span>
                      </label>;
                    })}
                  </div>
                </details>;
              })}
              <button type="submit" className={primaryButtonClass}>소속 상품 저장</button>
            </form>}
        </section>

        <section className="space-y-2 rounded border border-outline-variant p-4">
          <h2 className="text-title-small font-semibold">업종 삭제</h2>
          <p className="text-body-small text-on-surface-variant">삭제하면 이 업종의 신규 추천과 다음 추천이 중단돼요. 진행 중인 상담 이력은 남고, 소속 상품은 연결 없는 상품으로 남아 기본 추천 PG로 안내해요.</p>
          <ConfirmButton
            action={remove}
            label="업종 삭제"
            confirmMessage="이 업종을 삭제하면 신규 추천과 다음 추천이 중단돼요. 진행 중인 상담 이력은 남아요. 삭제할까요?"
            confirmLabel="삭제"
            labelClassName="text-label-small text-error hover:underline"
            confirmClassName="rounded bg-error px-3 py-1.5 text-label-small text-on-error hover:bg-error/90"
          />
        </section>
      </fieldset>
    </div>
  );
}
