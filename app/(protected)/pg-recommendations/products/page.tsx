import { redirect } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { ConfirmButton } from '@/components/ConfirmButton';
import { ProductBrowser } from '@/components/ProductBrowser';
import { requireAdminSession } from '@/lib/auth/admin-session';
import { hasPermission } from '@/lib/auth/permissions';
import { industryDisplay } from '@/lib/industry-display';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import { deletePgRecommendationProductAction, savePgRecommendationProductAction } from '@/lib/server/actions/admin/pgRecommendationProducts';
import { listPgRecommendationGroups, listPgRecommendationProducts, type PgRecommendationProductRow } from '@/lib/server/queries/admin/pgRecommendations';
import { Notices, inputClass, primaryButtonClass } from '../_forms';

export const metadata = { title: '상품 관리' };

const HERE = '/pg-recommendations/products';

async function save(form: FormData) {
  'use server';
  const id = form.get('id');
  const groupId = String(form.get('groupId') ?? '');
  const result = await savePgRecommendationProductAction(actionDb(), {
    id: typeof id === 'string' && id ? id : undefined,
    name: String(form.get('name') ?? ''),
    category: String(form.get('category') ?? ''),
    examples: String(form.get('examples') ?? ''),
    keywords: String(form.get('keywords') ?? '').split(',').map(value => value.trim()).filter(Boolean),
    groupId: groupId || null,
    sortOrder: Number(form.get('sortOrder')),
  });
  if (!result.ok) redirect(`${HERE}?error=${encodeURIComponent(result.error)}`);
  redirect(`${HERE}?saved=1`);
}

type GroupOption = { id: string; label: string };

function ProductForm({ product, groupOptions, nextOrder }: { product?: PgRecommendationProductRow; groupOptions: GroupOption[]; nextOrder: number }) {
  const prefix = product?.id ?? 'new';
  return <form action={save} className="grid gap-3 sm:grid-cols-2">
    {product && <input type="hidden" name="id" value={product.id} />}
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-name`}><span className="block">상품 이름</span>
      <input id={`${prefix}-name`} name="name" required maxLength={100} defaultValue={product?.name ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-category`}><span className="block">분류</span>
      <input id={`${prefix}-category`} name="category" required maxLength={40} list="product-categories" defaultValue={product?.category ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${prefix}-examples`}><span className="block">예시 (구매사 목록에서 이름 아래에 보여요)</span>
      <input id={`${prefix}-examples`} name="examples" maxLength={200} defaultValue={product?.examples ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${prefix}-keywords`}><span className="block">검색어 (쉼표로 구분. 목록에는 안 보이지만 검색에 쓰여 구매사 브라우저로 전달돼요. 내부 메모는 적지 마세요)</span>
      <input id={`${prefix}-keywords`} name="keywords" defaultValue={product?.keywords.join(', ') ?? ''} className={inputClass} />
    </label>
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-group`}><span className="block">연결 업종</span>
      <select id={`${prefix}-group`} name="groupId" defaultValue={product?.groupId ?? ''} className={inputClass}>
        <option value="">연결 없음 — 기본 추천 PG 사용</option>
        {groupOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
    <label className="space-y-1 text-body-small" htmlFor={`${prefix}-order`}><span className="block">표시 순서</span>
      <input id={`${prefix}-order`} name="sortOrder" type="number" min={0} max={10000} required defaultValue={product?.sortOrder ?? nextOrder} className={`${inputClass} md-numeric`} />
    </label>
    <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>{product ? '변경 저장' : '상품 추가'}</button></div>
  </form>;
}

export default async function ProductManagementPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; deleted?: string }>;
}) {
  const session = await requireAdminSession();
  const canEdit = hasPermission(session, 'recommendation.edit');
  const [{ error, saved, deleted }, groups, products] = await Promise.all([
    searchParams,
    listPgRecommendationGroups(),
    listPgRecommendationProducts(),
  ]);
  const groupOptions = groups.map(group => ({ id: group.id, label: industryDisplay(group).displayName }));
  const groupName = new Map(groupOptions.map(option => [option.id, option.label]));
  const categories = [...new Set(products.map(product => product.category))];
  const nextOrder = Math.min(10000, Math.max(-1, ...products.map(product => product.sortOrder)) + 1);

  return (
    <div className="max-w-5xl space-y-6">
      <AdminPageHeader title="상품 관리" breadcrumbs={[{ label: '업종 관리', href: '/pg-recommendations' }]}
        description="구매사가 견적을 작성할 때 고르는 판매 상품이에요. 상품을 업종에 연결하면 구매사가 그 상품을 골랐을 때 연결 업종의 접수 기준과 추천 PG를 적용해요." />
      <Notices error={error} saved={saved} savedMessage={deleted ? '상품을 삭제했어요.' : '저장했어요.'} />
      <p role="note" className="rounded border border-outline px-4 py-3 text-body-small">
        {products.length === 0
          ? '지금은 등록된 상품이 없어 구매사에게 업종을 직접 물어봐요. 상품을 한 개라도 등록하면 그때부터 구매사 견적 작성이 업종 질문 대신 상품 질문을 보여줘요. 목록을 갖춘 뒤에 공개하려면 초기 목록 SQL을 먼저 적용해주세요.'
          : '등록된 상품은 저장하는 즉시 구매사 견적 작성에 보여요. 상품을 모두 지우면 구매사에게 다시 업종을 직접 물어봐요. 상품권·충전금처럼 PG사마다 따로 심사하는 상품은 업종에 연결하지 말고 기본 추천 PG로 안내해주세요.'}
      </p>
      {!canEdit && <p className="text-body-small text-on-surface-variant">조회 전용입니다. 변경은 수수료 담당자에게 요청해 주세요.</p>}
      <datalist id="product-categories">{categories.map(category => <option key={category} value={category} />)}</datalist>

      {canEdit && <section className="space-y-3">
        <h2 className="text-title-small font-semibold">상품 추가</h2>
        <div className="rounded border border-outline-variant p-4"><ProductForm groupOptions={groupOptions} nextOrder={nextOrder} /></div>
      </section>}

      <section className="space-y-3">
        <h2 className="text-title-small font-semibold">등록된 상품 ({products.length}개)</h2>
        {products.length === 0
          ? <p className="rounded border border-outline-variant px-4 py-8 text-center text-body-small text-on-surface-variant">등록된 상품이 없어요.</p>
          : <ProductBrowser entries={products.map(product => {
            async function remove() {
              'use server';
              const result = await deletePgRecommendationProductAction(actionDb(), product.id);
              if (!result.ok) redirect(`${HERE}?error=${encodeURIComponent(result.error)}`);
              redirect(`${HERE}?saved=1&deleted=1`);
            }
            return {
              id: product.id, name: product.name, category: product.category, examples: product.examples, keywords: product.keywords,
              groupName: product.groupId ? groupName.get(product.groupId) ?? null : null,
              content: <fieldset disabled={!canEdit} className="space-y-3 disabled:opacity-75">
                <ProductForm product={product} groupOptions={groupOptions} nextOrder={nextOrder} />
                <div className="border-t border-outline-variant pt-3">
                  <ConfirmButton
                    action={remove}
                    label="상품 삭제"
                    confirmMessage="이 상품을 삭제하면 구매사 목록에서 사라져요. 이미 접수한 견적 요청은 그대로 남아요. 삭제할까요?"
                    confirmLabel="삭제"
                    labelClassName="text-label-small text-error hover:underline"
                    confirmClassName="rounded bg-error px-3 py-1.5 text-label-small text-on-error hover:bg-error/90"
                  />
                </div>
              </fieldset>,
            };
          })} />}
      </section>
    </div>
  );
}
