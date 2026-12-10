import { AdminPageHeader } from '@/components/AdminPageHeader';
import { TossCategoryBrowser } from '@/components/TossCategoryBrowser';
import { requireAdminSession } from '@/lib/auth/admin-session';
import { hasPermission } from '@/lib/auth/permissions';
import { listTossProductCategories } from '@/lib/server/queries/admin/tossProductCategories';
import { changedFromToss, tossCategoryOptions } from '@/lib/toss-product-categories';
import { Notices } from '../_forms';
import { TOSS_CATEGORIES_PATH, TOSS_CATEGORY_ERRORS, TossCategoryForm } from './_forms';

export const metadata = { title: '토스 상품 분류' };

export default async function TossCategoryPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; deleted?: string }>;
}) {
  const session = await requireAdminSession();
  const canEdit = hasPermission(session, 'recommendation.edit');
  const [{ error, saved, deleted }, list] = await Promise.all([searchParams, listTossProductCategories()]);

  const header = <AdminPageHeader title="토스 상품 분류" breadcrumbs={[{ label: '업종 관리', href: '/pg-recommendations' }]}
    description="토스페이먼츠 가입 화면의 상품 분류를 바탕으로 우리가 다듬어 가는 분류예요. 분류를 눌러 이름·묶음·검색어·설명과 구분 값을 고치거나 지우고, 아래에서 새 분류를 더해요." />;
  if (list.status === 'missing') {
    return <div className="max-w-5xl space-y-6">
      {header}
      <p role="alert" className="rounded border border-error px-4 py-3 text-body-small text-error">
        분류를 담을 테이블이 아직 없어요. 메인 앱(bidit)의 <code>scripts/migrations/20261210-toss-product-categories.sql</code>을 먼저 적용해주세요.
      </p>
    </div>;
  }

  const rows = list.rows;
  const options = tossCategoryOptions(rows);
  const nextOrder = Math.min(100000, Math.max(0, ...rows.map(row => row.sortOrder)) + 1);

  return (
    <div className="max-w-5xl space-y-6">
      {header}
      <Notices error={error} saved={saved} errors={TOSS_CATEGORY_ERRORS}
        savedMessage={deleted ? '분류를 삭제했어요. 이전 값은 감사 로그에 남아요.' : '저장했어요.'} />
      <p role="note" className="rounded border border-outline px-4 py-3 text-body-small">
        {rows.length === 0
          ? '아직 분류가 없어요. 토스 목록은 메인 앱의 적재 스크립트로 빈 테이블에 한 번 넣어요. 여기서 먼저 추가하면 그 스크립트가 넣지 않으니, 토스 목록부터 넣어주세요.'
          : '아직 구매사 화면·PG 추천·판매 상품에는 쓰이지 않아요. 여기서 고쳐도 구매사가 보는 화면은 바뀌지 않아요. 토스에서 받은 원본은 고쳐도 그대로 남아 분류마다 비교할 수 있어요.'}
      </p>
      {!canEdit && <p className="text-body-small text-on-surface-variant">조회 전용입니다. 변경은 수수료 담당자에게 요청해 주세요.</p>}

      <section className="space-y-3">
        <h2 className="text-title-small font-semibold">등록된 분류 ({rows.length}개)</h2>
        {rows.length === 0
          ? <p className="rounded border border-outline-variant px-4 py-8 text-center text-body-small text-on-surface-variant">등록된 분류가 없어요.</p>
          : <TossCategoryBrowser entries={rows.map(row => ({
            id: row.id, code: row.code, name: row.originName, groupName: row.groupName, keywords: row.keywords,
            description: row.description, cautionName: row.cautionName, changed: changedFromToss(row),
            href: `${TOSS_CATEGORIES_PATH}/${row.id}`,
          }))} />}
      </section>

      {canEdit && <section className="space-y-3">
        <h2 className="text-title-small font-semibold">분류 추가</h2>
        <p className="text-body-small text-on-surface-variant">코드는 저장할 때 ‘묶음 코드-다음 번호’로 정해지고 바꿀 수 없어요. 구분 값은 지금 목록에 있는 값 중에서 골라요.</p>
        <div className="rounded border border-outline-variant p-4"><TossCategoryForm options={options} nextOrder={nextOrder} /></div>
      </section>}
    </div>
  );
}
