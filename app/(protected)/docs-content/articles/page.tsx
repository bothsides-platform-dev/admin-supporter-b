import Link from 'next/link';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { AdminDataTable } from '@/components/AdminDataTable';
import { Chip } from '@/components/primitives/Chip';
import { DocsUnavailable } from '@/components/docs-content/DocsUnavailable';
import { getDocsContentState } from '@/lib/server/queries/admin/docsContent';

export const dynamic = 'force-dynamic';
export const metadata = { title: '도입 가이드' };

export default async function DocsArticlesPage() {
  const result = await getDocsContentState();
  return <div className="space-y-4">
    <AdminPageHeader title="도입 가이드" description="docs.support-b.com/articles 의 글을 쓰고 고쳐요. 발행하면 문서 저장소에 커밋되고, 자동 배포가 끝나면 사이트에 반영돼요.">
      <Link href="/docs-content/articles/new" className="rounded bg-primary px-3 py-1.5 text-body-small text-on-primary">새 글 작성</Link>
    </AdminPageHeader>
    {result.ok ? <AdminDataTable caption="도입 가이드 목록" rows={result.data.articles} getKey={row => row.slug}
      emptyMessage="아직 글이 없어요."
      columns={[
        { key: 'title', label: '제목', render: row => <Link prefetch={false} href={`/docs-content/articles/${row.slug}`} className="text-primary hover:underline">{row.data.title || '(제목 없음)'}</Link> },
        { key: 'slug', label: '주소', render: row => <code className="text-body-small">{row.slug}</code> },
        { key: 'status', label: '상태', render: row => <span className="flex flex-wrap gap-1">
          {!row.publishedSha ? <Chip label="새 초안" color="warning" /> : row.isPublished ? <Chip label="공개" color="tertiary" /> : <Chip label="비공개" color="surface" />}
          {row.publishedSha && row.draftSha && <Chip label="수정 초안 있음" color="warning" />}
        </span> },
        { key: 'updated', label: '수정일', cellClassName: 'whitespace-nowrap', render: row => row.data.updated },
      ]} /> : <DocsUnavailable message={result.message} retryHref="/docs-content/articles" />}
  </div>;
}
