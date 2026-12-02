import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { AdminListPagination } from '@/components/AdminListPagination';
import { DocsChatTranscript } from '@/components/DocsChatTranscript';
import { getDocsChat } from '@/lib/server/queries/admin/docsChat';
import { safeListReturnTo } from '@/lib/admin-return-to';
import { docsChatTime } from '@/lib/docs-chat-display';

export const dynamic = 'force-dynamic';
export const metadata = { title: '모아 대화 상세' };

export default async function DocsChatDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ page?: string; returnTo?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const result = await getDocsChat(id, query.page);
  if (result.state === 'not_found') notFound();
  const returnTo = safeListReturnTo(query.returnTo, '/docs-chat');
  const pageHref = (page: number) => `/docs-chat/${id}?${new URLSearchParams({ page: String(page), returnTo })}`;
  return <div className="mx-auto max-w-5xl space-y-6">
    <AdminPageHeader title="모아 대화 상세" breadcrumbs={[{ label: '문서 사이트 대화', href: returnTo }]}
      description="방문자의 질문과 모아의 답변을 시간순으로 표시해요."
      meta={result.state === 'ready' ? `${docsChatTime(result.data.startedAt)}부터 · 질문·답변 ${result.data.total}회` : undefined}>
      <Link href={returnTo} className="text-body-small text-primary hover:underline">목록으로</Link>
      <a href={pageHref(result.state === 'ready' ? result.data.page : 1)} className="text-body-small text-primary hover:underline">새로고침</a>
    </AdminPageHeader>
    {result.state === 'ready' ? <>
      <DocsChatTranscript turns={result.data.turns} />
      <AdminListPagination path={`/docs-chat/${id}`} page={result.data.page} total={result.data.total} hrefFor={pageHref} />
    </> : <p role="status" className="rounded border border-outline-variant p-6 text-body-medium">{result.message}</p>}
  </div>;
}
