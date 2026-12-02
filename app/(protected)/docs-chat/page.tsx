import Link from 'next/link';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { AdminListControls } from '@/components/AdminListControls';
import { AdminListPagination } from '@/components/AdminListPagination';
import { AdminDataTable } from '@/components/AdminDataTable';
import { listDocsChats } from '@/lib/server/queries/admin/docsChat';
import { clearedListHref, hasListFilters, listQuery, type ListParams } from '@/lib/admin-list';
import { docsChatTime } from '@/lib/docs-chat-display';

export const dynamic = 'force-dynamic';
export const metadata = { title: '문서 사이트 대화' };

export default async function DocsChatPage({ searchParams }: { searchParams: Promise<ListParams> }) {
  const params = await searchParams;
  const result = await listDocsChats(params);
  const returnTo = `/docs-chat?${listQuery(params)}`;
  return <div className="space-y-4">
    <AdminPageHeader title="문서 사이트 대화" description="docs.support-b.com에서 방문자가 모아에게 한 질문과 답변을 확인해요. 최근 30일간 기록된 대화가 표시돼요.">
      <a href={returnTo} className="text-body-small text-primary hover:underline">새로고침</a>
    </AdminPageHeader>
    <AdminListControls path="/docs-chat" params={params} dateLabel="마지막 대화일">
      <input name="q" aria-label="질문·답변 검색" placeholder="질문·답변 내용 검색" defaultValue={params.q ?? ''} maxLength={200} className="w-72 max-w-full rounded border border-outline-variant bg-surface px-3 py-1.5 text-body-small" />
    </AdminListControls>
    {result.state === 'ready' ? <>
      <AdminDataTable caption="모아 대화 목록" rows={result.data.rows} getKey={row => row.id}
        emptyMessage={hasListFilters(params) ? '조건에 맞는 대화가 없어요.' : '아직 기록된 대화가 없어요. 기록 기능을 켠 이후의 대화부터 표시돼요.'}
        emptyAction={hasListFilters(params) ? { label: '필터 초기화', href: clearedListHref('/docs-chat', params) } : undefined}
        columns={[
          { key: 'question', label: '첫 질문', render: row => <Link prefetch={false} href={`/docs-chat/${row.id}?${new URLSearchParams({ returnTo })}`} className="block max-w-xl whitespace-pre-wrap break-words text-primary hover:underline">{row.firstQuestion}</Link> },
          { key: 'count', label: '질문·답변', align: 'right', render: row => `${row.turnCount.toLocaleString()}회` },
          { key: 'started', label: '시작 (KST)', cellClassName: 'whitespace-nowrap', render: row => docsChatTime(row.startedAt) },
          { key: 'last', label: '마지막 대화 (KST)', cellClassName: 'whitespace-nowrap', render: row => docsChatTime(row.lastMessageAt) },
        ]} />
      <AdminListPagination path="/docs-chat" params={params} page={result.data.page} total={result.data.total} />
    </> : <div role="status" className="rounded border border-outline-variant bg-surface p-6 text-body-medium">
      <p>{result.state === 'not_found' ? '대화 기록을 찾을 수 없어요.' : result.message}</p>
      {result.state === 'error' && <a href={returnTo} className="mt-3 inline-block text-primary hover:underline">다시 불러오기</a>}
    </div>}
    <p className="text-body-small text-on-surface-variant">개인정보로 탐지된 부분은 가려져요. 방문자는 익명 대화로 구분하며, 브라우저에서만 처리한 인사와 차단된 입력은 기록되지 않아요.</p>
  </div>;
}
