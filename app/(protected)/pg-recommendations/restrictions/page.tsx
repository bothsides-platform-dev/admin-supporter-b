import { notFound } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { hasPermission } from '@/lib/auth/permissions';
import { eligibilityHistory, listEligibility } from '@/lib/server/queries/admin/pgEligibility';
import { listTossProductCategories } from '@/lib/server/queries/admin/tossProductCategories';
import { tossReference } from '@/lib/toss-eligibility-reference';
import { Directory, PgEditor } from './Console';

export const metadata = { title: 'PG사별 입점 불가 항목' };
export default async function Restrictions({
  searchParams,
}: {
  searchParams: Promise<{ pg?: string; item?: string; view?: string; q?: string }>;
}) {
  const session = await requireAdminPermission('data.view');
  const params = await searchParams;
  if (params.pg && typeof params.pg !== 'string') notFound();
  const data = await listEligibility(params.pg);
  const canEdit = hasPermission(session, 'recommendation.edit');
  const pg = data?.rows.find((r) => r.id === params.pg);
  if (params.pg && data && !pg) notFound();
  const toss = pg && data?.catalog.billing.includes(pg.id) ? await listTossProductCategories() : undefined;
  const reference = toss?.status === 'ready' ? tossReference(toss.rows) : undefined;
  const history = pg && hasPermission(session, 'audit.view') ? await eligibilityHistory(pg.id) : [];
  return (
    <div className="max-w-6xl space-y-6">
      <AdminPageHeader
        title={pg ? pg.name + ' 입점 불가 항목' : 'PG사별 입점 불가 항목'}
        breadcrumbs={[
          { label: '업종 관리', href: '/pg-recommendations' },
          ...(pg ? [{ label: 'PG사별 입점 불가 항목', href: '/pg-recommendations/restrictions' }] : []),
        ]}
        description={
          pg
            ? '검수 후 적용한 항목만 이 PG사의 추천과 신청에 반영돼요.'
            : '회신을 기다리는 PG사와 적용 중인 항목을 확인해요. 자료를 받지 못한 PG사의 기존 추천은 유지돼요.'
        }
      />
      {!canEdit && (
        <p className="text-body-small text-on-surface-variant">
          조회 전용이에요. 변경은 수수료 담당자에게 요청해 주세요.
        </p>
      )}
      {!data ? (
        <p role="alert">
          입점 불가 항목을 저장할 테이블이나 열이 없어요. 구매사 앱의{' '}
          <code className="break-all">20261220-pg-product-eligibility.sql</code>을 적용해 주세요. 이전에
          적용했다면 최신 파일로 다시 실행해 주세요.
        </p>
      ) : pg ? (
        <PgEditor
          key={pg.id + ':' + (params.item ?? '')}
          pg={pg}
          rows={data.rows}
          catalog={data.catalog}
          history={history}
          reference={reference}
          canEdit={canEdit}
          initialItem={params.item}
        />
      ) : (
        <Directory
          {...data}
          products={params.view === 'products'}
          initialQuery={typeof params.q === 'string' ? params.q : ''}
        />
      )}
    </div>
  );
}
