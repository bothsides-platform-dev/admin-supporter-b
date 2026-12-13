import Link from 'next/link';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { AdminDataTable } from '@/components/AdminDataTable';
import { Chip } from '@/components/primitives/Chip';
import { DocsUnavailable } from '@/components/docs-content/DocsUnavailable';
import { getDocsGlossary } from '@/lib/server/queries/admin/docsContent';

export const dynamic = 'force-dynamic';
export const metadata = { title: '용어 사전' };

export default async function DocsGlossaryPage() {
  const result = await getDocsGlossary();
  return <div className="space-y-4">
    <AdminPageHeader title="용어 사전" description="docs.support-b.com/glossary 의 용어 설명을 고쳐요. 새 용어 추가는 아직 문서 저장소에서 직접 해요." />
    {result.ok ? <AdminDataTable caption="용어 목록" rows={result.data.terms} getKey={row => row.slug} emptyMessage="용어가 없어요."
      columns={[
        { key: 'title', label: '용어', render: row => <Link prefetch={false} href={`/docs-content/glossary/${row.slug}`} className="text-primary hover:underline">{row.data.title}</Link> },
        { key: 'category', label: '분류', render: row => row.data.category },
        { key: 'status', label: '상태', render: row => row.data.draft ? <Chip label="비공개 초안" color="warning" /> : <Chip label="공개" color="tertiary" /> },
        { key: 'updated', label: '수정일', cellClassName: 'whitespace-nowrap', render: row => row.data.updated },
      ]} /> : <DocsUnavailable message={result.message} retryHref="/docs-content/glossary" />}
  </div>;
}
