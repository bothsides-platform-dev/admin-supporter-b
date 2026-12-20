import Link from 'next/link';
import { RecommendationOrder } from './RecommendationOrder';
import { referenceBrand } from '@/lib/pg-customer-directory';
import { customerCatalog, selectCustomers } from '@/lib/pg-customer-catalog';
import { CustomerFields } from './CustomerFields';
import { redirect } from 'next/navigation';
import { MERCHANT_TIERS, MERCHANT_TIER_LABELS } from '@/lib/types/bid';
import { parseMatchingFeesForm, parseMatchingTextForm, type MatchingPolicy } from '@/lib/pg-matching-policy';
import { savePgMatchingPolicyAction, savePgMatchingDefaultsAction } from '@/lib/server/actions/admin/pgMatchingPolicy';
import { savePgRecommendationGroupAction } from '@/lib/server/actions/admin/pgRecommendationGroups';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import type { PgRecommendationGroupRow } from '@/lib/server/queries/admin/pgRecommendations';
import type { listSellers } from '@/lib/server/queries/admin/sellers';

// 업종 관리의 세 화면(목록·업종 상세·상품 관리)이 함께 쓰는 안내와 폼.

const ERRORS: Record<string, string> = {
  REFERENCES_NOT_READY: '구매사 앱의 가맹점 설정 지원 여부를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.',
  INVALID_REFERENCES: '해당 PG사의 가맹점 목록에서 다시 선택해 주세요.',
  INVALID_INPUT: '입력한 내용을 확인해주세요. 이름·한 줄 요약·상세 설명·연회비·등급별 요율과 적용 조건을 다시 봐주세요.',
  PG_WORKSPACE_REQUIRED: 'PG사 목록이 바뀌었어요. 새로고침 후 다시 선택해주세요.',
  ELIGIBILITY_IN_USE: '적용 중이거나 예약된 입점 제한이 있어 상품 추가, 이름이나 연결 업종 변경, 삭제를 할 수 없어요. 관련 PG사와 항목을 먼저 확인해 주세요. 제한을 중지하면 다시 적용할 때까지 해당 기준으로는 신청을 막지 않아요.',
  GROUP_NOT_FOUND: '해당 업종을 찾을 수 없어요. 새로고침해주세요.',
  DUPLICATE_GROUP_NAME: '같은 이름의 업종이 이미 있어요.',
  PRODUCT_NOT_FOUND: '해당 상품을 찾을 수 없어요. 새로고침해주세요.',
  DUPLICATE_PRODUCT_NAME: '같은 이름의 상품이 이미 있어요. 띄어쓰기·문장부호·대소문자만 다른 이름도 같은 상품으로 봐요.',
  CATEGORIES_CHANGED: '순서를 정하는 사이 분류가 바뀌었어요. 새로고침한 뒤 다시 정해주세요.',
  CATEGORY_ORDER_TABLE_MISSING: '분류 순서를 담을 테이블이 아직 없어 저장하지 못했어요. 메인 앱의 DDL을 먼저 적용해주세요.',
};

export const RISK_LABELS: Record<MatchingPolicy['risk'], string> = {
  unconfigured: '미설정',
  white: 'White · 일반',
  gray: 'Gray · 추가 검토',
  black: 'Black · 접수 불가',
};

export const inputClass = 'w-full rounded border border-outline-variant bg-surface px-3 py-2 text-body-small text-on-surface';
export const primaryButtonClass = 'rounded bg-primary px-4 py-2 text-label-small text-on-primary hover:bg-primary/90';

/** 리디렉트 뒤의 저장·오류 안내. `savedMessage` 는 화면마다 다른 성공 문구이고, `errors` 는 그 화면의 오류 문구로 기본 문구보다 먼저 찾는다. */
export function Notices({ error, saved, savedMessage = '저장했어요.', errors, restrictionNames = [] }: {
  error?: string; saved?: string; savedMessage?: string; errors?: Record<string, string>;
  restrictionNames?: (string | undefined)[];
}) {
  const names = [...new Set(restrictionNames.filter((name): name is string => !!name))];
  return <>
    {error && <p role="alert" className="rounded border border-error px-4 py-3 text-body-small text-error">
      {errors?.[error] ?? ERRORS[error] ?? '저장하지 못했어요. 다시 시도해주세요.'}
      {error === 'ELIGIBILITY_IN_USE' && <span className="mt-2 flex flex-wrap gap-x-4">
        {(names.length ? names : ['']).map(name => (
          <Link key={name} className="inline-flex min-h-11 items-center break-words text-primary underline underline-offset-4"
            href={'/pg-recommendations/restrictions?view=products' + (name ? '&q=' + encodeURIComponent(name) : '')}>
            {name ? '‘' + name + '’ 입점 제한 찾기' : 'PG사별 입점 제한 찾기'}
          </Link>
        ))}
      </span>}
    </p>}
    {saved && !error && <p role="status" className="rounded border border-outline-variant px-4 py-3 text-body-small text-on-surface">{savedMessage}</p>}
  </>;
}

/** 업종 이름·표시 순서. 새 업종은 만든 뒤 그 업종의 상세로 이동해 추천 PG 를 이어서 정한다. */
export function GroupForm({ group, returnTo }: { group?: PgRecommendationGroupRow; returnTo: string }) {
  async function save(formData: FormData) {
    'use server';
    const result = await savePgRecommendationGroupAction(actionDb(), {
      id: group?.id,
      name: String(formData.get('name') ?? ''),
      sortOrder: Number(formData.get('sortOrder')),
      // 예전 PG 연결(pg_recommendation_members)은 이 화면에서 바꾸지 않는다 — 그대로 다시 보낸다.
      pgWorkspaceIds: group?.pgWorkspaceIds ?? [],
    });
    if (!result.ok) redirect(`${returnTo}?error=${encodeURIComponent(result.error)}`);
    redirect(group ? `${returnTo}?saved=1` : `/pg-recommendations/${result.id}?saved=1`);
  }
  const prefix = group?.id ?? 'new';
  return (
    <form action={save} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:items-end">
      <label className="space-y-1 text-label-small text-on-surface-variant" htmlFor={`${prefix}-name`}>
        <span className="block">업종 이름</span>
        <input id={`${prefix}-name`} name="name" required maxLength={60} defaultValue={group?.name ?? ''} className={inputClass} />
      </label>
      <label className="space-y-1 text-label-small text-on-surface-variant" htmlFor={`${prefix}-order`}>
        <span className="block">표시 순서</span>
        <input id={`${prefix}-order`} name="sortOrder" type="number" min={0} max={1000} required defaultValue={group?.sortOrder ?? 0} className={`${inputClass} md-numeric`} />
      </label>
      <button type="submit" className={primaryButtonClass}>{group ? '변경 저장' : '업종 만들기'}</button>
    </form>
  );
}

type SellerOption = Awaited<ReturnType<typeof listSellers>>[number];

/** 접수 기준과 추천 PG. `groupId` 가 없으면 기본 추천 PG(항상 추가 검토)를 저장한다. */
export function PolicyForm({ groupId, industry, sellers, policy = { risk: 'unconfigured', candidates: [] }, returnTo }: {
  groupId?: string; industry?: string; sellers: SellerOption[]; policy?: MatchingPolicy; returnTo: string;
}) {
  async function savePolicy(form: FormData) {
    'use server';
    const selected = form.getAll('candidate').map(String);
    const candidates = selected.map(id => {
      const customerNames = form.getAll(`${id}:customer`).map(String).filter(Boolean);
      const annualFeeWon = String(form.get(`${id}:annualFeeWon`) ?? '').trim();
      return {
        pgWorkspaceId: id,
        ...parseMatchingTextForm(form, id),
        ...(customerNames.length ? { customerNames } : {}),
        ...(annualFeeWon === '' ? {} : { annualFeeWon: Number(annualFeeWon) }),
        feesByTier: parseMatchingFeesForm(form, id),
        feeNote: String(form.get(`${id}:note`) ?? ''),
      };
    }).sort((a, b) => Number(form.get(`${a.pgWorkspaceId}:order`)) - Number(form.get(`${b.pgWorkspaceId}:order`)));
    const result = groupId
      ? await savePgMatchingPolicyAction(actionDb(), { groupId, policy: { risk: String(form.get('risk')) as MatchingPolicy['risk'], candidates } })
      : await savePgMatchingDefaultsAction(actionDb(), { risk: 'gray', candidates });
    if (!result.ok) redirect(`${returnTo}?error=${encodeURIComponent(result.error)}`);
    redirect(`${returnTo}?saved=1`);
  }
  const rank = (id: string) => { const i = policy.candidates.findIndex(c => c.pgWorkspaceId === id); return i < 0 ? 10000 : i; };
  const ordered = [...sellers].sort((a, b) => rank(a.id) - rank(b.id));
  const sellerLabel = (seller: SellerOption) => seller.status === 'active' ? seller.name : `${seller.name} (비활성)`;
  const recommended = ordered
    .filter(seller => rank(seller.id) < 10000 && (groupId || seller.status === 'active'))
    .map(seller => ({ id: seller.id, name: sellerLabel(seller) }));
  const fields = <div className="space-y-2">
      {ordered.map(seller => {
        const brand = referenceBrand(seller.name);
        const candidate = policy.candidates.find(c => c.pgWorkspaceId === seller.id);
        return <details key={seller.id} open={!!candidate} className="rounded border border-outline-variant p-3">
          <summary className="cursor-pointer text-body-small">{sellerLabel(seller)}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-body-small"><input type="checkbox" name="candidate" data-name={sellerLabel(seller)} value={seller.id} disabled={!groupId && seller.status !== 'active'} defaultChecked={!!candidate} />추천에 포함하기</label>
            <label className="text-body-small sm:col-span-2">한 줄 요약<input className={inputClass} maxLength={300} placeholder="추천하는 이유를 한 문장으로 적어 주세요." name={`${seller.id}:reason`} defaultValue={candidate?.reason ?? ''} /></label>
            <label className="text-body-small sm:col-span-2">상세 설명 (선택)<textarea className={inputClass} rows={4} maxLength={500} placeholder="요약을 뒷받침하는 근거를 적어 주세요." name={`${seller.id}:detail`} defaultValue={candidate?.detail ?? ''} /></label>
            {brand && <CustomerFields
              key={JSON.stringify(candidate?.customerNames)}
              id={seller.id}
              options={customerCatalog[brand]}
              initial={candidate?.customerNames}
              automatic={industry ? selectCustomers(brand, industry) : undefined}
            />}
            {MERCHANT_TIERS.map(tier => <label key={tier} className="text-body-small">{MERCHANT_TIER_LABELS[tier]} 판가 수수료 (%)<input className={`${inputClass} md-numeric`} type="number" step="any" min={0} max={100} name={`${seller.id}:${tier}`} defaultValue={candidate?.feesByTier[tier] ?? ''} /></label>)}
            <div>
              <label className="text-body-small">연회비 (원)
                <input className={`${inputClass} md-numeric`} type="number" min={0} step={1} name={`${seller.id}:annualFeeWon`} defaultValue={candidate?.annualFeeWon ?? ''} aria-describedby={`${seller.id}-annual-fee-help`} />
              </label>
              <p id={`${seller.id}-annual-fee-help`} className="mt-1 text-label-small text-on-surface-variant">0원을 입력하면 ‘면제’, 비워 두면 ‘개별 안내’로 표시해요.</p>
            </div>
            <label className="text-body-small sm:col-span-2">요율 적용 조건 (요율 입력 시 필수)<input className={inputClass} maxLength={300} placeholder="부가세, 결제수단, 심사 조건 등" name={`${seller.id}:note`} defaultValue={candidate?.feeNote ?? ''} /></label>
          </div>
        </details>;
      })}
    </div>;
  return <form action={savePolicy} className="space-y-4">
    {groupId ? <label className="block space-y-1 text-body-small">접수 기준
      <select name="risk" defaultValue={policy.risk} className={inputClass}>
        <option value="unconfigured">미설정 — 기본 추천 PG 사용</option>
        <option value="white">White: 일반 업종</option>
        <option value="gray">Gray: 추가 검토</option>
        <option value="black">Black: 접수 불가</option>
      </select>
    </label> : <p className="text-body-small">기본 추천은 추가 검토 대상으로 안내해요. 활성 PG사를 한 곳 이상 선택해주세요.</p>}
    {groupId && <p className="text-body-small text-on-surface-variant">활성 PG사만 구매사에게 보여요. 접수 불가 업종은 추천하지 않아요.</p>}
    <RecommendationOrder key={JSON.stringify([groupId, recommended])} initial={recommended} industry={!!groupId}>
      {fields}
    </RecommendationOrder>
    <p className="text-body-small text-on-surface-variant">한 줄 요약은 구매사 추천 화면의 모든 PG사에 보여요. 상세 설명은 500자까지 적을 수 있고, 우선순위가 가장 높아 우선 추천으로 보이는 PG사에만 요약 아래에 보여요.</p>
    <p className="text-body-small text-on-surface-variant">구매사가 상담할 PG사를 처음 고를 때는 등급과 무관하게 영세 판가를 “영세 기준 수수료”로 강조해요. 거절·철회 뒤 다음 PG사를 고를 때는 구매사의 현재 등급 판가를 안내해요. 안내할 요율을 비우면 수수료는 견적에서 안내한다고 표시해요.</p>
    <button type="submit" className={primaryButtonClass}>{groupId ? '접수 기준과 추천 PG 저장' : '기본 추천 PG 저장'}</button>
  </form>;
}
