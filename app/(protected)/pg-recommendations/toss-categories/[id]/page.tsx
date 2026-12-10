import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { ConfirmButton } from '@/components/ConfirmButton';
import { requireAdminSession } from '@/lib/auth/admin-session';
import { hasPermission } from '@/lib/auth/permissions';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import { deleteTossProductCategoryAction } from '@/lib/server/actions/admin/tossProductCategories';
import { listTossProductCategories } from '@/lib/server/queries/admin/tossProductCategories';
import { changedFromToss, tossCategoryOptions } from '@/lib/toss-product-categories';
import { Notices } from '../../_forms';
import { TOSS_CATEGORIES_PATH, TOSS_CATEGORY_ERRORS, TossCategoryForm, TossOriginalPanel, errorPath } from '../_forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 묶음·구분 값 선택지가 테이블 전체에서 나오므로 한 행이 아니라 목록을 읽는다. generateMetadata 와 본문이 한 번만 읽도록 요청 단위로 캐시한다.
const loadCategories = cache(() => listTossProductCategories());

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const list = UUID.test(id) ? await loadCategories() : undefined;
  const row = list?.status === 'ready' ? list.rows.find(item => item.id === id) : undefined;
  return { title: row ? `${row.originName} · 토스 상품 분류` : '토스 상품 분류' };
}

export default async function TossCategoryDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string; created?: string }>;
}) {
  const session = await requireAdminSession();
  const canEdit = hasPermission(session, 'recommendation.edit');
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [{ error, saved, created }, list] = await Promise.all([searchParams, loadCategories()]);
  if (list.status === 'missing') redirect(TOSS_CATEGORIES_PATH);
  const rows = list.rows;
  const row = rows.find(item => item.id === id);
  if (!row) notFound();
  const options = tossCategoryOptions(rows);
  const nextOrder = Math.min(100000, Math.max(0, ...rows.map(item => item.sortOrder)) + 1);
  const changed = changedFromToss(row);

  async function remove() {
    'use server';
    const result = await deleteTossProductCategoryAction(actionDb(), id);
    if (!result.ok) redirect(`${errorPath(id, result.error)}?error=${encodeURIComponent(result.error)}`);
    redirect(`${TOSS_CATEGORIES_PATH}?saved=1&deleted=1`);
  }

  return (
    <div className="max-w-5xl space-y-6">
      <AdminPageHeader
        title={row.originName}
        breadcrumbs={[{ label: '업종 관리', href: '/pg-recommendations' }, { label: '토스 상품 분류', href: TOSS_CATEGORIES_PATH }]}
        badges={<>
          <span className="rounded border border-outline-variant px-2 py-0.5 text-label-small md-numeric">{row.code}</span>
          {changed === null
            ? <span className="rounded border border-outline-variant px-2 py-0.5 text-label-small">여기서 더함</span>
            : changed.length > 0 && <span className="rounded border border-outline-variant px-2 py-0.5 text-label-small">고침: {changed.join(', ')}</span>}
        </>}
        description={row.fullName}
      />
      <Notices error={error} saved={saved} errors={TOSS_CATEGORY_ERRORS}
        savedMessage={created ? `추가했어요. 분류 코드는 ${row.code}예요.` : '저장했어요.'} />
      {!canEdit && <p className="text-body-small text-on-surface-variant">조회 전용입니다. 변경은 수수료 담당자에게 요청해 주세요.</p>}

      <fieldset disabled={!canEdit} className="space-y-6 disabled:opacity-75">
        <section className="space-y-3 rounded border border-outline-variant p-4">
          <h2 className="text-title-small font-semibold">분류 정보</h2>
          <p className="text-body-small text-on-surface-variant">코드는 바꿀 수 없어요. 이름이나 묶음을 바꾸면 전체 이름이 ‘묶음 &gt; 이름’으로 다시 만들어져요.</p>
          <TossCategoryForm row={row} options={options} nextOrder={nextOrder} />
        </section>

        <TossOriginalPanel row={row} options={options} />

        {canEdit && <section className="space-y-2 rounded border border-outline-variant p-4">
          <h2 className="text-title-small font-semibold">분류 삭제</h2>
          <p className="text-body-small text-on-surface-variant">지우면 토스 원본도 함께 지워져요. 이전 값과 원본은 감사 로그에만 남아요.</p>
          <ConfirmButton
            action={remove}
            label="분류 삭제"
            confirmMessage="이 분류를 삭제할까요? 토스 원본까지 함께 지워지고, 이전 값은 감사 로그에만 남아요."
            confirmLabel="삭제"
            labelClassName="text-label-small text-error hover:underline"
            confirmClassName="rounded bg-error px-3 py-1.5 text-label-small text-on-error hover:bg-error/90"
          />
        </section>}
      </fieldset>
    </div>
  );
}
