import { AdminPageHeader } from '@/components/AdminPageHeader';
import { AuthorEditor } from '@/components/docs-content/AuthorEditor';
import { DocsUnavailable } from '@/components/docs-content/DocsUnavailable';
import { getDocsContentState } from '@/lib/server/queries/admin/docsContent';

export const dynamic = 'force-dynamic';
export const metadata = { title: '저자' };

export default async function DocsAuthorsPage() {
  const result = await getDocsContentState();
  return <div className="mx-auto max-w-4xl space-y-6">
    <AdminPageHeader title="저자" description="도입 가이드에 표시되는 작성자 프로필이에요. 관리자 계정과는 별개예요. 실제 이름과 이력만 등록해요." />
    {result.ok ? <>
      {result.data.authors.map(author => <details key={author.slug} className="rounded border border-outline-variant bg-surface p-4">
        <summary className="cursor-pointer text-body-medium font-medium">{author.data.name} <code className="text-body-small text-on-surface-variant">{author.slug}</code></summary>
        <div className="mt-4"><AuthorEditor key={author.sha} author={author} /></div>
      </details>)}
      <section className="space-y-3 rounded border border-outline-variant bg-surface p-4">
        <h2 className="text-title-medium">새 저자 추가</h2>
        <AuthorEditor author={null} />
      </section>
    </> : <DocsUnavailable message={result.message} retryHref="/docs-content/authors" />}
  </div>;
}
