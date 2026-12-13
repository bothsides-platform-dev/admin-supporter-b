import { AdminPageHeader } from '@/components/AdminPageHeader';
import { ArticleEditor } from '@/components/docs-content/ArticleEditor';
import { DocsUnavailable } from '@/components/docs-content/DocsUnavailable';
import { getDocsContentState } from '@/lib/server/queries/admin/docsContent';
import { editorOptions } from '../editor-props';

export const dynamic = 'force-dynamic';
export const metadata = { title: '새 도입 가이드' };

export default async function NewDocsArticlePage() {
  const result = await getDocsContentState();
  return <div className="mx-auto max-w-5xl space-y-6">
    <AdminPageHeader title="새 글 작성" breadcrumbs={[{ label: '도입 가이드', href: '/docs-content/articles' }]}
      description="초안으로 저장하면 공개되지 않아요. 요약·본문·날짜·참고 자료를 채운 뒤 발행해요." />
    {result.ok ? <ArticleEditor article={null} {...editorOptions(result.data)} />
      : <DocsUnavailable message={result.message} retryHref="/docs-content/articles/new" />}
  </div>;
}
